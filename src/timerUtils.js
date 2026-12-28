const DEFAULT_TIMEZONE = 'Asia/Kolkata';

function parseDuration(input) {
  const raw = String(input || '').trim().toLowerCase();
  if (!raw) return null;
  if (['0', 'off', 'none', 'disable', 'disabled'].includes(raw)) return 0;

  // Match compound durations like "1h30m", "3hrs", "45m", "2d12h", "90s", "1.5h"
  const tokenRegex = /(\d+(?:\.\d+)?)\s*(days|day|d|hours|hour|hrs|hr|h|minutes|minute|mins|min|m|seconds|second|secs|sec|s)/g;
  let totalMs = 0;
  let matched = false;
  let match;
  let consumed = '';

  while ((match = tokenRegex.exec(raw)) !== null) {
    matched = true;
    consumed += match[0];
    const value = Number.parseFloat(match[1]);
    const unit = match[2];
    if (!Number.isFinite(value) || value < 0) return null;

    if (unit.startsWith('d')) totalMs += value * 86400000;
    else if (unit.startsWith('h')) totalMs += value * 3600000;
    else if (unit.startsWith('m')) totalMs += value * 60000;
    else if (unit.startsWith('s')) totalMs += value * 1000;
  }

  // Ensure the input didn't contain unexpected trailing garbage
  if (matched && raw.replace(/\s+/g, '') === consumed.replace(/\s+/g, '')) {
    return Math.round(totalMs);
  }

  return null;
}

function parseTimeOfDay(input) {
  const raw = String(input || '')
    .trim()
    .toLowerCase()
    .replace(/^at\s+/, '');
  const match = raw.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!match) return null;

  let hour = Number.parseInt(match[1], 10);
  const minute = match[2] ? Number.parseInt(match[2], 10) : 0;
  const meridiem = match[3] ? match[3].toLowerCase() : null;

  if (minute < 0 || minute > 59) return null;

  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
  } else {
    if (hour < 0 || hour > 23) return null;
    // Bare hour without colon or am/pm is ambiguous with durations — require ':' or am/pm
    if (!match[2]) return null;
  }

  return {
    hour,
    minute,
    label: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

function getTzParts(date, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = {};
  for (const p of dtf.formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = Number.parseInt(p.value, 10);
  }
  return parts;
}

function getMsUntilTimeOfDay(timeSpec, timeZone = DEFAULT_TIMEZONE, nowMs = Date.now()) {
  const now = new Date(nowMs);
  const safeTz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const nowParts = getTzParts(now, safeTz);

  // Offset (ms) = tzWallTimeAsUTC - actualUTC
  const wallAsUtc = Date.UTC(
    nowParts.year,
    nowParts.month - 1,
    nowParts.day,
    nowParts.hour,
    nowParts.minute,
    nowParts.second
  );
  const offsetMs = wallAsUtc - nowMs;

  let targetUtcMs = Date.UTC(
    nowParts.year,
    nowParts.month - 1,
    nowParts.day,
    timeSpec.hour,
    timeSpec.minute,
    0
  ) - offsetMs;

  // If the time already passed (or is < 2s away), schedule for the next day
  if (targetUtcMs <= nowMs + 2000) {
    targetUtcMs += 86400000;
  }

  return targetUtcMs - nowMs;
}

function isValidTimeZone(tz) {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function formatDuration(ms) {
  if (!ms || ms < 0) return '0s';
  const totalSec = Math.floor(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const parts = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (mins > 0) parts.push(`${mins}m`);
  if (secs > 0 || parts.length === 0) parts.push(`${secs}s`);
  return parts.join(' ');
}

function formatClockTime(timestampMs, timeZone = DEFAULT_TIMEZONE) {
  if (!timestampMs) return '-';
  const safeTz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: safeTz,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    day: '2-digit',
    month: 'short',
    hour12: true,
  }).format(new Date(timestampMs));
}

module.exports = {
  DEFAULT_TIMEZONE,
  parseDuration,
  parseTimeOfDay,
  getMsUntilTimeOfDay,
  isValidTimeZone,
  formatDuration,
  formatClockTime,
};
