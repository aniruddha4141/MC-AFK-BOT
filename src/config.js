const fs = require('fs');
const path = require('path');
require('dotenv').config();
const { DEFAULT_TIMEZONE, parseDuration, parseTimeOfDay, isValidTimeZone } = require('./timerUtils');

const DATA_DIR = path.join(__dirname, '..', 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

function toBool(value, defaultValue) {
  if (value === undefined || value === null || value === '') return defaultValue;
  const normalized = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  return defaultValue;
}

function toInt(value, defaultValue) {
  if (value === undefined || value === null || value === '') return defaultValue;
  const parsed = Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : defaultValue;
}

function parseHostPort(rawHost, fallbackPort = 25565) {
  const input = String(rawHost || '').trim();
  if (!input) return { host: '', port: fallbackPort };

  // Bracketed IPv6: [2001:db8::1]:25565
  const ipv6Match = input.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (ipv6Match) {
    const port = ipv6Match[2] ? Number.parseInt(ipv6Match[2], 10) : fallbackPort;
    return { host: ipv6Match[1].trim(), port: port > 0 && port <= 65535 ? port : fallbackPort };
  }

  // Standard host:port (single colon)
  const colonIdx = input.lastIndexOf(':');
  if (colonIdx > 0 && input.indexOf(':') === colonIdx) {
    const maybePort = input.slice(colonIdx + 1).trim();
    if (/^\d+$/.test(maybePort)) {
      const parsedPort = Number.parseInt(maybePort, 10);
      if (parsedPort > 0 && parsedPort <= 65535) {
        return { host: input.slice(0, colonIdx).trim(), port: parsedPort };
      }
    }
  }

  return { host: input, port: fallbackPort };
}

function loadSavedState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return {};
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.warn('[Config] Failed to read state.json, using defaults:', err.message);
    return {};
  }
}

function saveState(state) {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const payload = {
      mcHost: state.mcHost,
      mcPort: state.mcPort,
      mcUsername: state.mcUsername,
      mcVersion: state.mcVersion,
      autoAfk: state.autoAfk,
      autoReconnect: state.autoReconnect,
      chatForwarding: state.chatForwarding,
      allowedChatId: state.allowedChatId || null,
      // Persist dynamically set password only if user updated it via /setpass
      // Environment variable MC_LOGIN_PASSWORD is always preferred when present.
      savedLoginPassword: state.savedLoginPassword || null,
      autoDisconnectAfterMs: state.autoDisconnectAfterMs || 0,
      autoReconnectAfterMs: state.autoReconnectAfterMs || 0,
      autoReconnectAt: state.autoReconnectAt || '',
      timerLoop: state.timerLoop !== undefined ? Boolean(state.timerLoop) : true,
      timezone: state.timezone || DEFAULT_TIMEZONE,
      autoEat: state.autoEat !== undefined ? Boolean(state.autoEat) : true,
      autoEatThreshold: state.autoEatThreshold || 14,
      autoArmor: state.autoArmor !== undefined ? Boolean(state.autoArmor) : true,
      autoDefense: state.autoDefense !== undefined ? Boolean(state.autoDefense) : true,
      webUrl: state.webUrl || '',
    };
    fs.writeFileSync(STATE_FILE, JSON.stringify(payload, null, 2), { mode: 0o600 });
  } catch (err) {
    console.warn('[Config] Failed to write state.json:', err.message);
  }
}

function normalizeWebUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withProto.replace(/\/+$/, '');
}

function createConfig() {
  const saved = loadSavedState();

  const envHost = (process.env.MC_HOST || '').trim();
  const envPort = toInt(process.env.MC_PORT, 0);
  const envUsername = (process.env.MC_USERNAME || '').trim();
  const envVersion = (process.env.MC_VERSION || '').trim();
  const envPassword = process.env.MC_LOGIN_PASSWORD || '';
  const envAllowedChatId = (process.env.TELEGRAM_ALLOWED_CHAT_ID || '').trim();
  const envWebUrl = normalizeWebUrl(process.env.WEB_URL || process.env.RENDER_EXTERNAL_URL || '');

  const rawHost = envHost || saved.mcHost || '';
  const fallbackPort = envPort > 0 ? envPort : saved.mcPort || 25565;
  const parsed = parseHostPort(rawHost, fallbackPort);

  const state = {
    // Minecraft connection settings
    mcHost: parsed.host,
    mcPort: parsed.port,
    mcUsername: envUsername || saved.mcUsername || '',
    mcVersion: envVersion || saved.mcVersion || '1.20.1',
    mcAuth: (process.env.MC_AUTH || 'offline').trim().toLowerCase(),

    // Login & AFK timing
    envLoginPassword: envPassword,
    savedLoginPassword: saved.savedLoginPassword || null,
    loginDelayMs: toInt(process.env.LOGIN_DELAY_MS, 2500),
    afkCommand: (process.env.AFK_COMMAND || '/afk').trim() || '/afk',
    afkDelayMs: toInt(process.env.AFK_DELAY_MS, 2500),
    autoAfk: saved.autoAfk !== undefined ? Boolean(saved.autoAfk) : toBool(process.env.AUTO_AFK, true),
    autoJoinOnStart: toBool(process.env.AUTO_JOIN_ON_START, false),
    autoReconnect:
      saved.autoReconnect !== undefined ? Boolean(saved.autoReconnect) : toBool(process.env.AUTO_RECONNECT, true),
    reconnectBaseMs: toInt(process.env.RECONNECT_BASE_MS, 5000),
    reconnectMaxMs: toInt(process.env.RECONNECT_MAX_MS, 60000),

    // Telegram settings
    telegramToken: (process.env.TELEGRAM_BOT_TOKEN || '').trim(),
    allowedChatId: envAllowedChatId || saved.allowedChatId || '',
    autoPairFirstUser: toBool(process.env.TELEGRAM_AUTO_PAIR, false),
    chatForwarding:
      saved.chatForwarding !== undefined
        ? Boolean(saved.chatForwarding)
        : toBool(process.env.CHAT_FORWARDING, true),
    chatFlushMs: toInt(process.env.CHAT_FLUSH_MS, 1500),

    // HTTP health server & public Render URL
    port: toInt(process.env.PORT, 8080) || 8080,
    webUrl: envWebUrl || normalizeWebUrl(saved.webUrl || ''),

    // Scheduled disconnect / reconnect timers
    autoDisconnectAfterMs: (() => {
      const envVal = parseDuration(process.env.AUTO_DISCONNECT_AFTER);
      if (envVal !== null) return envVal;
      return typeof saved.autoDisconnectAfterMs === 'number' && saved.autoDisconnectAfterMs >= 0
        ? saved.autoDisconnectAfterMs
        : 0;
    })(),
    autoReconnectAfterMs: (() => {
      const envVal = parseDuration(process.env.AUTO_RECONNECT_AFTER);
      if (envVal !== null) return envVal;
      return typeof saved.autoReconnectAfterMs === 'number' && saved.autoReconnectAfterMs >= 0
        ? saved.autoReconnectAfterMs
        : 0;
    })(),
    autoReconnectAt: (() => {
      const envAt = (process.env.AUTO_RECONNECT_AT || '').trim();
      if (envAt) {
        const parsedAt = parseTimeOfDay(envAt);
        return parsedAt ? parsedAt.label : '';
      }
      return typeof saved.autoReconnectAt === 'string' ? saved.autoReconnectAt : '';
    })(),
    timerLoop:
      saved.timerLoop !== undefined ? Boolean(saved.timerLoop) : toBool(process.env.TIMER_LOOP, true),
    timezone: (() => {
      const envTz = (process.env.TIMEZONE || '').trim();
      if (envTz && isValidTimeZone(envTz)) return envTz;
      if (saved.timezone && isValidTimeZone(saved.timezone)) return saved.timezone;
      return DEFAULT_TIMEZONE;
    })(),

    // Auto-eat settings
    autoEat: saved.autoEat !== undefined ? Boolean(saved.autoEat) : toBool(process.env.AUTO_EAT, true),
    autoEatThreshold: (() => {
      const envThr = toInt(process.env.AUTO_EAT_THRESHOLD, 0);
      const val = envThr > 0 ? envThr : typeof saved.autoEatThreshold === 'number' ? saved.autoEatThreshold : 14;
      return Math.min(19, Math.max(1, val));
    })(),

    // Auto-armor settings
    autoArmor: saved.autoArmor !== undefined ? Boolean(saved.autoArmor) : toBool(process.env.AUTO_ARMOR, true),

    // Self-defense
    autoDefense:
      saved.autoDefense !== undefined ? Boolean(saved.autoDefense) : toBool(process.env.AUTO_DEFENSE, true),
  };

  return {
    state,
    getLoginPassword() {
      return state.envLoginPassword || state.savedLoginPassword || '';
    },
    hasLoginPassword() {
      return Boolean(state.envLoginPassword || state.savedLoginPassword);
    },
    update(patch) {
      Object.assign(state, patch);
      saveState(state);
      return state;
    },
  };
}

module.exports = { createConfig, parseHostPort, normalizeWebUrl };
