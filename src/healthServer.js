const http = require('http');
const fs = require('fs');
const path = require('path');
const { Vec3 } = require('vec3');
const { parseCookies } = require('./authManager');
const { normalizeBounds } = require('./claimGuard');

const INDEX_HTML_PATH = path.join(__dirname, 'web', 'index.html');
const SESSION_COOKIE_NAME = 'mc_afk_session';
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function readRawBody(req, maxBytes = MAX_UPLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large (max 15 MB).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readRawBody(req, 1024 * 1024);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

function startHealthServer({ port, getStatus, auth, mcBot, config }) {
  const indexHtml = fs.existsSync(INDEX_HTML_PATH)
    ? fs.readFileSync(INDEX_HTML_PATH, 'utf8')
    : '<h1>MC-AFK Builder Studio</h1>';

  function getSessionToken(req) {
    const cookies = parseCookies(req.headers.cookie);
    return cookies[SESSION_COOKIE_NAME] || '';
  }

  function isAuthenticated(req) {
    if (!auth) return false;
    return auth.validateSession(getSessionToken(req));
  }

  function parseOrigin(obj) {
    if (!obj || typeof obj !== 'object') return null;
    const x = Number(obj.x);
    const y = Number(obj.y);
    const z = Number(obj.z);
    if (![x, y, z].every(Number.isFinite)) return null;
    return new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
  }

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    const method = (req.method || 'GET').toUpperCase();

    try {
      // Unauthenticated health endpoint for Render keep-alive cron pingers
      if (method === 'GET' && (urlPath === '/health' || urlPath === '/status')) {
        sendJson(res, 200, {
          ok: true,
          service: 'minecraft-afk-telegram-bot',
          timestamp: new Date().toISOString(),
          bot: getStatus(),
        });
        return;
      }

      // Main studio HTML (renders OTP login screen until authenticated)
      if (method === 'GET' && (urlPath === '/' || urlPath === '/index.html')) {
        const freshHtml = fs.existsSync(INDEX_HTML_PATH)
          ? fs.readFileSync(INDEX_HTML_PATH, 'utf8')
          : indexHtml;
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(freshHtml);
        return;
      }

      // Procedural 16x16 Minecraft texture generator module
      if (method === 'GET' && urlPath === '/assets/textures.js') {
        const texPath = path.join(__dirname, 'web', 'textures.js');
        if (!fs.existsSync(texPath)) {
          sendJson(res, 404, { ok: false, error: 'Missing textures.js' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
        });
        fs.createReadStream(texPath).pipe(res);
        return;
      }

      // Local Three.js vendor assets (zero external CDN dependency)
      if (method === 'GET' && urlPath.startsWith('/vendor/three/')) {
        const threeRoot = path.resolve(__dirname, '..', 'node_modules', 'three');
        const rel = urlPath.slice('/vendor/three/'.length);
        const resolved = path.resolve(threeRoot, rel);
        if (!resolved.startsWith(threeRoot + path.sep) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
          sendJson(res, 404, { ok: false, error: 'Asset not found' });
          return;
        }
        const ext = path.extname(resolved).toLowerCase();
        const mime = ext === '.js' ? 'application/javascript; charset=utf-8' : 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type': mime,
          'Cache-Control': 'public, max-age=86400',
        });
        fs.createReadStream(resolved).pipe(res);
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

      // Everything below requires valid Telegram OTP session
      if (urlPath.startsWith('/api/')) {
        if (!isAuthenticated(req)) {
          sendJson(res, 401, { ok: false, error: 'Authentication required. Ask Telegram bot /otp.' });
          return;
        }

        if (method === 'GET' && urlPath === '/api/status') {
          sendJson(res, 200, { ok: true, bot: getStatus() });
          return;
        }

        if (method === 'GET' && urlPath === '/api/build/blueprint') {
          const bp = mcBot.builder.getCompactBlueprint(15000);
          const claimCheck = bp ? mcBot.builder.checkClaim() : { configured: Boolean(config.state.claimBounds) };
          sendJson(res, 200, { ok: true, blueprint: bp, claimCheck });
          return;
        }

        if (method === 'POST' && urlPath === '/api/build/upload') {
          const filename = decodeURIComponent(String(req.headers['x-filename'] || 'upload.litematic'));
          if (!filename.toLowerCase().endsWith('.litematic')) {
            sendJson(res, 400, { ok: false, error: 'Only .litematic files are supported.' });
            return;
          }
          const buf = await readRawBody(req, MAX_UPLOAD_BYTES);
          await mcBot.builder.loadBuffer(buf, filename);
          const bp = mcBot.builder.getCompactBlueprint(15000);
          const claimCheck = mcBot.builder.checkClaim();
          sendJson(res, 200, { ok: true, blueprint: bp, claimCheck });
          return;
        }

        if (method === 'POST' && urlPath === '/api/build/start') {
          const body = await readJsonBody(req);
          const origin = parseOrigin(body.origin);
          const resStart = await mcBot.builder.start(origin);
          sendJson(res, resStart.ok ? 200 : 400, resStart);
          return;
        }

        if (method === 'POST' && urlPath === '/api/build/pause') {
          sendJson(res, 200, mcBot.builder.pause());
          return;
        }

        if (method === 'POST' && urlPath === '/api/build/resume') {
          sendJson(res, 200, await mcBot.builder.resume());
          return;
        }

        if (method === 'POST' && urlPath === '/api/build/stop') {
          sendJson(res, 200, mcBot.builder.stop());
          return;
        }

        if (method === 'POST' && urlPath === '/api/build/cleanup') {
          sendJson(res, 200, await mcBot.builder.cleanupScaffolds());
          return;
        }

        if (method === 'POST' && urlPath === '/api/claim') {
          const body = await readJsonBody(req);
          const bounds = normalizeBounds(body);
          if (!bounds) {
            sendJson(res, 400, { ok: false, error: 'Provide numeric x1, z1, x2, z2 claim bounds.' });
            return;
          }
          config.update({ claimBounds: bounds });
          const origin = parseOrigin(body.origin);
          const claimCheck = mcBot.builder.checkClaim(origin);
          sendJson(res, 200, { ok: true, claimBounds: bounds, claimCheck });
          return;
        }

        if (method === 'DELETE' && urlPath === '/api/claim') {
          config.update({ claimBounds: null });
          sendJson(res, 200, { ok: true, claimBounds: null });
          return;
        }

        if (method === 'POST' && urlPath === '/api/settings') {
          const body = await readJsonBody(req);
          const patch = {};
          if (typeof body.autoDefense === 'boolean') patch.autoDefense = body.autoDefense;
          if (typeof body.autoEat === 'boolean') patch.autoEat = body.autoEat;
          if (typeof body.autoArmor === 'boolean') patch.autoArmor = body.autoArmor;
          if (typeof body.bypassClaim === 'boolean') patch.bypassClaim = body.bypassClaim;
          config.update(patch);
          sendJson(res, 200, { ok: true, updated: patch });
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
    console.log(`[Web] Builder Studio & Health server listening on port ${port}`);
  });

  return server;
}

module.exports = { startHealthServer };
