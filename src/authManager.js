const crypto = require('crypto');

const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_OTP_ATTEMPTS = 5;

class OtpAuthManager {
  constructor() {
    this.currentOtp = null; // { code, expiresAt, attempts }
    this.sessions = new Map(); // token -> { expiresAt, createdAt }
  }

  generateOtp() {
    const code = String(crypto.randomInt(100000, 1000000));
    this.currentOtp = {
      code,
      expiresAt: Date.now() + OTP_TTL_MS,
      attempts: 0,
    };
    return { code, expiresInSec: Math.round(OTP_TTL_MS / 1000) };
  }

  verifyOtp(inputCode) {
    if (!this.currentOtp) {
      return { ok: false, error: 'No active OTP. Send /otp to the Telegram bot first.' };
    }
    if (Date.now() > this.currentOtp.expiresAt) {
      this.currentOtp = null;
      return { ok: false, error: 'OTP expired. Send /otp to the Telegram bot for a new code.' };
    }

    const candidate = String(inputCode || '').trim();
    if (!/^\d{6}$/.test(candidate)) {
      return { ok: false, error: 'Enter the 6-digit OTP sent to your Telegram bot.' };
    }

    const a = Buffer.from(candidate);
    const b = Buffer.from(this.currentOtp.code);
    const match = a.length === b.length && crypto.timingSafeEqual(a, b);

    if (!match) {
      this.currentOtp.attempts += 1;
      const remaining = MAX_OTP_ATTEMPTS - this.currentOtp.attempts;
      if (remaining <= 0) {
        this.currentOtp = null;
        return { ok: false, error: 'Too many wrong attempts. Request a new /otp from Telegram.' };
      }
      return { ok: false, error: `Invalid OTP. ${remaining} attempt(s) left.` };
    }

    // Consume OTP on success and issue session token
    this.currentOtp = null;
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = Date.now() + SESSION_TTL_MS;
    this.sessions.set(token, { createdAt: Date.now(), expiresAt });
    return { ok: true, token, expiresAt };
  }

  validateSession(token) {
    if (!token) return false;
    const sess = this.sessions.get(token);
    if (!sess) return false;
    if (Date.now() > sess.expiresAt) {
      this.sessions.delete(token);
      return false;
    }
    return true;
  }

  revokeSession(token) {
    if (token) this.sessions.delete(token);
  }

  cleanup() {
    const now = Date.now();
    if (this.currentOtp && now > this.currentOtp.expiresAt) {
      this.currentOtp = null;
    }
    for (const [token, sess] of this.sessions.entries()) {
      if (now > sess.expiresAt) this.sessions.delete(token);
    }
  }
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

module.exports = { OtpAuthManager, parseCookies, OTP_TTL_MS, SESSION_TTL_MS };
