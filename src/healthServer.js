const http = require('http');
const fs = require('fs');
const path = require('path');
const { parseCookies } = require('./authManager');
const { parseHostPort } = require('./config');
const {
  parseDuration,
  parseTimeOfDay,
  getMsUntilTimeOfDay,
  isValidTimeZone,
  formatDuration,
  formatClockTime,
} = require('./timerUtils');

const INDEX_HTML_PATH = path.join(__dirname, 'web', 'index.html');
const SESSION_COOKIE_NAME = 'mc_afk_session';

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 1024 * 1024) {
        reject(new Error('Payload too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function startHealthServer({ port, getStatus, auth, mcBot, config }) {
  function getSessionToken(req) {
    const cookies = parseCookies(req.headers.cookie);
    return cookies[SESSION_COOKIE_NAME] || '';
  }

  function isAuthenticated(req) {
    if (!auth) return false;
    return auth.validateSession(getSessionToken(req));
  }

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    const method = (req.method || 'GET').toUpperCase();

    try {
      // Minimal public health endpoint for Render health checks & keep-alive cron pingers
      if ((method === 'GET' || method === 'HEAD') && urlPath === '/health') {
        const body = '{"ok":true}';
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
          'Cache-Control': 'no-store',
        });
        res.end(method === 'HEAD' ? undefined : body);
        return;
      }

      // Public full status endpoint
      if ((method === 'GET' || method === 'HEAD') && urlPath === '/status') {
        if (method === 'HEAD') {
          res.writeHead(200, { 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        sendJson(res, 200, {
          ok: true,
          service: 'minecraft-afk-telegram-bot',
          timestamp: new Date().toISOString(),
          bot: getStatus(),
        });
        return;
      }

      // Main Bot Settings Dashboard (renders OTP login screen until authenticated)
      if (method === 'GET' && (urlPath === '/' || urlPath === '/index.html')) {
        const html = fs.existsSync(INDEX_HTML_PATH)
          ? fs.readFileSync(INDEX_HTML_PATH, 'utf8')
          : '<h1>MC-AFK Bot Control Panel</h1>';
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      // Auth endpoints
      if (method === 'GET' && urlPath === '/api/auth/me') {
        sendJson(res, 200, { ok: true, authenticated: isAuthenticated(req) });
        return;
      }

      if (method === 'POST' && urlPath === '/api/auth/verify') {
        const body = await readJsonBody(req);
        const result = auth.verifyOtp(body.otp);
        if (!result.ok) {
          sendJson(res, 401, { ok: false, error: result.error });
          return;
        }
        const maxAge = 24 * 60 * 60;
        const cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(result.token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
        return;
      }

      if (method === 'POST' && urlPath === '/api/auth/logout') {
        auth.revokeSession(getSessionToken(req));
        const cookie = `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
        return;
      }

      // All endpoints below require a valid Telegram OTP session
      if (urlPath.startsWith('/api/')) {
        if (!isAuthenticated(req)) {
          sendJson(res, 401, { ok: false, error: 'Authentication required. Send /otp to the Telegram bot.' });
          return;
        }

        if (method === 'GET' && urlPath === '/api/status') {
          sendJson(res, 200, {
            ok: true,
            bot: getStatus(),
            food: mcBot.getFoodSummary(),
            players: mcBot.getPlayers(),
          });
          return;
        }

        if (method === 'GET' && urlPath === '/api/screenshot') {
          const result = mcBot.captureScreenshot();
          if (!result.ok) {
            sendJson(res, 400, { ok: false, error: result.error });
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Cache-Control': 'no-store',
          });
          res.end(result.buffer);
          return;
        }

        if (method === 'POST' && urlPath === '/api/settings') {
          const body = await readJsonBody(req);
          const patch = {};
          for (const key of ['autoAfk', 'autoReconnect', 'chatForwarding', 'autoEat', 'autoArmor', 'autoDefense', 'timerLoop']) {
            if (typeof body[key] === 'boolean') patch[key] = body[key];
          }
          if (body.autoEatThreshold !== undefined) {
            const thr = Number.parseInt(body.autoEatThreshold, 10);
            if (!Number.isFinite(thr) || thr < 1 || thr > 19) {
              sendJson(res, 400, { ok: false, error: 'Hunger threshold must be between 1 and 19.' });
              return;
            }
            patch.autoEatThreshold = thr;
          }
          if (typeof body.afkCommand === 'string' && body.afkCommand.trim()) {
            const cmd = body.afkCommand.trim();
            patch.afkCommand = cmd.startsWith('/') ? cmd : `/${cmd}`;
          }
          if (typeof body.timezone === 'string' && body.timezone.trim()) {
            const tz = body.timezone.trim();
            if (!isValidTimeZone(tz)) {
              sendJson(res, 400, { ok: false, error: 'Invalid IANA timezone (e.g. Asia/Kolkata).' });
              return;
            }
            patch.timezone = tz;
          }
          config.update(patch);
          sendJson(res, 200, { ok: true, updated: patch, bot: getStatus() });
          return;
        }

        if (method === 'POST' && urlPath === '/api/connection') {
          const body = await readJsonBody(req);
          const patch = {};
          if (typeof body.host === 'string' && body.host.trim()) {
            const parsed = parseHostPort(body.host.trim(), Number.parseInt(body.port, 10) || config.state.mcPort || 25565);
            patch.mcHost = parsed.host;
            patch.mcPort = parsed.port;
          } else if (body.port !== undefined) {
            const p = Number.parseInt(body.port, 10);
            if (Number.isFinite(p) && p > 0 && p <= 65535) patch.mcPort = p;
          }
          if (typeof body.username === 'string' && body.username.trim()) {
            patch.mcUsername = body.username.trim();
          }
          if (typeof body.version === 'string' && body.version.trim()) {
            patch.mcVersion = body.version.trim();
          }
          if (typeof body.auth === 'string' && ['offline', 'microsoft'].includes(body.auth.trim().toLowerCase())) {
            patch.mcAuth = body.auth.trim().toLowerCase();
          }
          config.update(patch);
          if (body.reconnect) {
            mcBot.reconnect();
          }
          sendJson(res, 200, { ok: true, bot: getStatus() });
          return;
        }

        if (method === 'POST' && urlPath === '/api/password') {
          const body = await readJsonBody(req);
          const pw = typeof body.password === 'string' ? body.password.trim() : '';
          if (!pw) {
            sendJson(res, 400, { ok: false, error: 'Password cannot be empty.' });
            return;
          }
          config.update({ savedLoginPassword: pw });
          sendJson(res, 200, { ok: true, passwordConfigured: true });
          return;
        }

        if (method === 'POST' && urlPath === '/api/timer') {
          const body = await readJsonBody(req);
          if (body.timezone && isValidTimeZone(body.timezone)) {
            config.update({ timezone: body.timezone.trim() });
          }
          const tz = config.state.timezone;
          const disconnectStr = String(body.disconnectAfter || '').trim();
          const reconnectAfterStr = String(body.reconnectAfter || '').trim();
          const reconnectAtStr = String(body.reconnectAt || '').trim();
          const loop = typeof body.loop === 'boolean' ? body.loop : config.state.timerLoop;

          let disconnectAfterMs = 0;
          if (disconnectStr) {
            const parsed = parseDuration(disconnectStr);
            if (parsed === null || parsed < 0) {
              sendJson(res, 400, { ok: false, error: 'Invalid Disconnect After duration (try 3h, 45m, 1h30m).' });
              return;
            }
            disconnectAfterMs = parsed;
          }

          let reconnectAfterMs = 0;
          let reconnectAt = '';
          if (reconnectAfterStr) {
            const parsed = parseDuration(reconnectAfterStr);
            if (parsed === null || parsed < 0) {
              sendJson(res, 400, { ok: false, error: 'Invalid Reconnect After duration (try 30m, 1h).' });
              return;
            }
            reconnectAfterMs = parsed;
          } else if (reconnectAtStr) {
            const parsedAt = parseTimeOfDay(reconnectAtStr);
            if (!parsedAt) {
              sendJson(res, 400, { ok: false, error: 'Invalid Reconnect At time (try 06:00 or 10:30pm).' });
              return;
            }
            reconnectAt = parsedAt.label;
          }

          // If only a reconnect time/duration is set while disconnected, schedule one-shot reconnect
          if (disconnectAfterMs === 0 && reconnectAfterMs === 0 && reconnectAt) {
            const waitMs = getMsUntilTimeOfDay(parseTimeOfDay(reconnectAt), tz);
            mcBot.scheduleOneShotReconnect({ delayMs: waitMs, announce: false });
            sendJson(res, 200, {
              ok: true,
              timer: mcBot.getTimerStatus(),
              message: `Scheduled reconnect in ${formatDuration(waitMs)} (${formatClockTime(Date.now() + waitMs, tz)}).`,
            });
            return;
          }

          const timer = mcBot.setSchedule({ disconnectAfterMs, reconnectAfterMs, reconnectAt, loop });
          sendJson(res, 200, { ok: true, timer });
          return;
        }

        if (method === 'DELETE' && urlPath === '/api/timer') {
          const timer = mcBot.clearSchedule();
          sendJson(res, 200, { ok: true, timer });
          return;
        }

        if (method === 'POST' && urlPath === '/api/action') {
          const body = await readJsonBody(req);
          const action = String(body.action || '').toLowerCase();

          if (action === 'reconnect' || action === 'connect') {
            mcBot.reconnect();
            sendJson(res, 200, { ok: true, message: 'Reconnecting...' });
            return;
          }
          if (action === 'disconnect') {
            mcBot.disconnect();
            sendJson(res, 200, { ok: true, message: 'Disconnected.' });
            return;
          }
          if (action === 'afk') {
            const ok = mcBot.sendAfk();
            sendJson(res, ok ? 200 : 400, { ok, message: ok ? 'Sent AFK command.' : 'Bot is not connected.' });
            return;
          }
          if (action === 'login') {
            const ok = mcBot.sendLogin();
            sendJson(res, ok ? 200 : 400, {
              ok,
              message: ok ? 'Sent /login command (password hidden).' : 'Not connected or no password saved.',
            });
            return;
          }
          if (action === 'eat') {
            const resEat = await mcBot.eatNow({ force: false });
            sendJson(res, resEat.ok ? 200 : 400, resEat);
            return;
          }
          if (action === 'armor') {
            const resArmor = await mcBot.equipArmorNow({ silentIfNone: false });
            sendJson(res, resArmor.ok ? 200 : 400, resArmor);
            return;
          }
          if (action === 'chat') {
            const text = String(body.text || '').trim();
            if (!text) {
              sendJson(res, 400, { ok: false, error: 'Message cannot be empty.' });
              return;
            }
            const resChat = text.startsWith('/') ? mcBot.sendCommand(text) : mcBot.sendChat(text);
            sendJson(res, resChat.ok ? 200 : 400, resChat);
            return;
          }

          sendJson(res, 400, { ok: false, error: `Unknown action: ${action}` });
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      console.error('[HTTP] Request error:', err.message);
      sendJson(res, 500, { ok: false, error: err.message || 'Internal server error' });
    }
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`[Web] Bot Settings Dashboard & Health server listening on port ${port}`);
  });

  return server;
}

module.exports = { startHealthServer };
