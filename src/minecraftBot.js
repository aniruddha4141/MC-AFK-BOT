const EventEmitter = require('events');
const mineflayer = require('mineflayer');
const { renderBotScreenshot } = require('./screenshotRenderer');
const {
  parseTimeOfDay,
  getMsUntilTimeOfDay,
  formatDuration,
  formatClockTime,
} = require('./timerUtils');
const {
  listSafeFoods,
  pickBestFood,
  getEquippedArmor,
  equipBestArmor,
  pickBestWeapon,
} = require('./inventoryUtils');
const { jitterDelay, smoothLook, humanAttackDelayMs } = require('./humanBehavior');
const { exportEconomyShop, debugShopMenu } = require('./shopExporter');

function formatReason(reason) {
  if (!reason) return 'Unknown reason';
  if (typeof reason === 'string') {
    try {
      const parsed = JSON.parse(reason);
      return extractComponentText(parsed) || reason;
    } catch {
      return reason;
    }
  }
  return extractComponentText(reason) || JSON.stringify(reason);
}

function extractComponentText(component) {
  if (!component) return '';
  if (typeof component === 'string') return component;
  if (Array.isArray(component)) return component.map(extractComponentText).join('');
  let text = '';
  if (typeof component.text === 'string') text += component.text;
  if (typeof component.translate === 'string') {
    text += component.translate;
    if (Array.isArray(component.with)) {
      text += ' ' + component.with.map(extractComponentText).join(' ');
    }
  }
  if (Array.isArray(component.extra)) {
    text += component.extra.map(extractComponentText).join('');
  }
  return text.replace(/§[0-9a-fk-or]/gi, '').trim();
}

class MinecraftAfkBot extends EventEmitter {
  constructor(config) {
    super();
    this.config = config;
    this.bot = null;
    this.state = 'disconnected'; // disconnected | connecting | connected | reconnecting
    this.manualDisconnect = false;
    this.connectedAt = null;
    this.lastError = null;
    this.lastDisconnectReason = null;
    this.loginSent = false;
    this.afkSent = false;
    this.reconnectAttempts = 0;

    this.loginTimer = null;
    this.afkTimer = null;
    this.reconnectTimer = null;

    // Scheduled disconnect / reconnect timers
    this.scheduledDisconnectTimer = null;
    this.scheduledDisconnectAt = null;
    this.scheduledReconnectTimer = null;
    this.scheduledReconnectAt = null;
    this.scheduledPause = false;

    // Auto-eat & auto-armor
    this.isEating = false;
    this.eatInterval = null;
    this.armorDebounceTimer = null;
    this.lastNoFoodAlertAt = 0;

    // Self-defense state
    this.isDefending = false;
    this.lastDefenseAlertAt = 0;
  }

  clearTimers() {
    if (this.loginTimer) {
      clearTimeout(this.loginTimer);
      this.loginTimer = null;
    }
    if (this.afkTimer) {
      clearTimeout(this.afkTimer);
      this.afkTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.eatInterval) {
      clearInterval(this.eatInterval);
      this.eatInterval = null;
    }
    if (this.armorDebounceTimer) {
      clearTimeout(this.armorDebounceTimer);
      this.armorDebounceTimer = null;
    }
    this.isEating = false;
  }

  clearScheduledDisconnectTimer() {
    if (this.scheduledDisconnectTimer) {
      clearTimeout(this.scheduledDisconnectTimer);
      this.scheduledDisconnectTimer = null;
    }
    this.scheduledDisconnectAt = null;
  }

  clearScheduledReconnectTimer() {
    if (this.scheduledReconnectTimer) {
      clearTimeout(this.scheduledReconnectTimer);
      this.scheduledReconnectTimer = null;
    }
    this.scheduledReconnectAt = null;
  }

  connect() {
    const { mcHost, mcPort, mcUsername, mcVersion, mcAuth } = this.config.state;

    if (!mcHost || !mcUsername) {
      const msg = 'Server IP (MC_HOST) and Username (MC_USERNAME) must be set before connecting.';
      this.lastError = msg;
      this.state = 'disconnected';
      this.emit('notice', `⚠️ ${msg}`);
      return false;
    }

    this.manualDisconnect = false;
    this.scheduledPause = false;
    this.clearTimers();
    this.clearScheduledDisconnectTimer();
    this.clearScheduledReconnectTimer();

    if (this.bot) {
      this._destroyCurrentBot();
    }

    this.state = 'connecting';
    this.loginSent = false;
    this.afkSent = false;
    this.lastError = null;

    console.log(`[MC] Connecting to ${mcHost}:${mcPort} as ${mcUsername} (version ${mcVersion}, auth ${mcAuth})...`);
    this.emit('notice', `🔌 Connecting to \`${mcHost}:${mcPort}\` as \`${mcUsername}\` (v${mcVersion})...`);

    let bot;
    try {
      bot = mineflayer.createBot({
        host: mcHost,
        port: mcPort,
        username: mcUsername,
        version: mcVersion,
        auth: mcAuth === 'microsoft' ? 'microsoft' : 'offline',
        hideErrors: false,
      });
    } catch (err) {
      this.lastError = err.message;
      this.state = 'disconnected';
      console.error('[MC] Failed to create bot:', err.message);
      this.emit('notice', `❌ Failed to create bot: ${err.message}`);
      this._scheduleReconnect('createBot error');
      return false;
    }

    this.bot = bot;

    bot.once('spawn', () => {
      if (this.bot !== bot) return;
      this.state = 'connected';
      this.connectedAt = Date.now();
      this.reconnectAttempts = 0;
      this.lastDisconnectReason = null;
      console.log(`[MC] Spawned in ${mcHost}:${mcPort} as ${bot.username}`);
      this.emit('notice', `✅ Joined \`${mcHost}:${mcPort}\` as \`${bot.username}\` (v${mcVersion})`);
      this._runPostJoinSequence(bot);
      if (this.config.state.autoDisconnectAfterMs > 0) {
        this._armDisconnectTimer(this.config.state.autoDisconnectAfterMs, false);
      }

      // Start periodic auto-eat check
      this.eatInterval = setInterval(() => {
        if (this.bot !== bot || this.state !== 'connected') return;
        this.maybeAutoEat();
      }, 10000);

      // Equip best armor shortly after spawning (once inventory packets arrive)
      if (this.config.state.autoArmor) {
        this.armorDebounceTimer = setTimeout(() => {
          if (this.bot !== bot || this.state !== 'connected') return;
          this.equipArmorNow({ silentIfNone: true });
        }, 3000);
      }
    });

    bot.on('health', () => {
      if (this.bot !== bot || this.state !== 'connected') return;
      this.maybeAutoEat();
    });

    bot.on('playerCollect', (collector) => {
      if (this.bot !== bot || this.state !== 'connected') return;
      if (!this.config.state.autoArmor) return;
      if (!collector || collector !== bot.entity) return;
      if (this.armorDebounceTimer) clearTimeout(this.armorDebounceTimer);
      this.armorDebounceTimer = setTimeout(() => {
        if (this.bot !== bot || this.state !== 'connected') return;
        this.equipArmorNow({ silentIfNone: true });
      }, 1000);
    });

    bot.on('entityHurt', (entity) => {
      if (this.bot !== bot || this.state !== 'connected') return;
      if (!entity || entity !== bot.entity) return;
      if (!this.config.state.autoDefense) return;
      this.defendAgainstNearestAttacker();
    });

    bot.on('message', (jsonMsg, position) => {
      if (this.bot !== bot) return;
      // Forward every chat & system message verbatim; skip repeating action-bar ticks (game_info)
      if (position === 'game_info') return;
      const raw = typeof jsonMsg.toString === 'function' ? jsonMsg.toString() : String(jsonMsg || '');
      const text = raw.replace(/§[0-9a-fk-or]/gi, '');
      if (!text.trim()) return;
      console.log(`[MC Chat] ${text}`);
      this.emit('chat', text);
    });

    bot.on('kicked', (reason) => {
      if (this.bot !== bot) return;
      const readable = formatReason(reason);
      this.lastDisconnectReason = `Kicked: ${readable}`;
      console.warn(`[MC] Kicked: ${readable}`);
      this.emit('notice', `🚫 Kicked from server: ${readable}`);
    });

    bot.on('error', (err) => {
      if (this.bot !== bot) return;
      this.lastError = err.message;
      console.error('[MC] Error:', err.message);
      this.emit('notice', `⚠️ Connection error: ${err.message}`);
    });

    bot.once('end', (reason) => {
      if (this.bot !== bot) return;
      this.bot = null;
      this.clearTimers();
      this.connectedAt = null;
      this.loginSent = false;
      this.afkSent = false;

      const readable = this.lastDisconnectReason || formatReason(reason);
      this.lastDisconnectReason = readable;
      console.log(`[MC] Disconnected: ${readable}`);

      if (this.scheduledPause) {
        this.state = 'disconnected';
        this.emit('notice', '⏰ Disconnected on schedule.');
      } else if (this.manualDisconnect) {
        this.state = 'disconnected';
        this.emit('notice', '⏹ Disconnected manually.');
      } else {
        this.emit('notice', `🔴 Disconnected: ${readable}`);
        this._scheduleReconnect(readable);
      }
    });

    return true;
  }

  _runPostJoinSequence(bot) {
    const { loginDelayMs, afkDelayMs, autoAfk, afkCommand } = this.config.state;
    const hasPassword = this.config.hasLoginPassword();

    if (hasPassword) {
      this.loginTimer = setTimeout(() => {
        if (this.bot !== bot || this.state !== 'connected') return;
        const ok = this.sendLogin();
        if (ok && autoAfk) {
          this.afkTimer = setTimeout(() => {
            if (this.bot !== bot || this.state !== 'connected') return;
            this.sendAfk();
          }, afkDelayMs);
        }
      }, loginDelayMs);
    } else {
      console.log('[MC] No MC_LOGIN_PASSWORD set; skipping automatic /login.');
      this.emit('notice', 'ℹ️ No login password configured. Use `/setpass <password>` or `/login <password>` if the server requires login.');
      if (autoAfk) {
        this.afkTimer = setTimeout(() => {
          if (this.bot !== bot || this.state !== 'connected') return;
          this.sendAfk();
        }, afkDelayMs);
      }
    }

    if (!autoAfk) {
      console.log(`[MC] AUTO_AFK is disabled; skipping automatic ${afkCommand}.`);
    }
  }

  _scheduleReconnect(reason) {
    if (!this.config.state.autoReconnect || this.manualDisconnect || this.scheduledPause) {
      this.state = 'disconnected';
      return;
    }

    this.state = 'reconnecting';
    const { reconnectBaseMs, reconnectMaxMs } = this.config.state;
    const delay = Math.min(reconnectBaseMs * Math.pow(2, this.reconnectAttempts), reconnectMaxMs);
    this.reconnectAttempts += 1;

    console.log(`[MC] Reconnecting in ${Math.round(delay / 1000)}s (attempt ${this.reconnectAttempts})... Reason: ${reason}`);
    this.emit('notice', `🔄 Reconnecting in ${Math.round(delay / 1000)}s (attempt #${this.reconnectAttempts})...`);

    this.reconnectTimer = setTimeout(() => {
      if (this.manualDisconnect || this.scheduledPause) return;
      this.connect();
    }, delay);
  }

  _destroyCurrentBot() {
    const oldBot = this.bot;
    this.bot = null;
    this.connectedAt = null;
    this.loginSent = false;
    this.afkSent = false;
    if (oldBot) {
      try {
        oldBot.removeAllListeners();
        oldBot.quit('Reconnecting');
      } catch {
        try {
          oldBot.end();
        } catch {
          // ignore cleanup errors
        }
      }
    }
  }

  disconnect({ isScheduled = false } = {}) {
    this.manualDisconnect = !isScheduled;
    this.scheduledPause = isScheduled;
    this.clearTimers();
    this.clearScheduledDisconnectTimer();
    if (!isScheduled) {
      this.clearScheduledReconnectTimer();
    }
    this.reconnectAttempts = 0;
    this.state = 'disconnected';

    if (this.bot) {
      const oldBot = this.bot;
      this.bot = null;
      this.connectedAt = null;
      this.loginSent = false;
      this.afkSent = false;
      try {
        oldBot.quit(isScheduled ? 'Scheduled AFK break' : 'Disconnected by Telegram user');
      } catch {
        try {
          oldBot.end();
        } catch {
          // ignore
        }
      }
      if (!isScheduled) {
        this.emit('notice', '⏹ Disconnected from server. Auto-reconnect paused until `/reconnect` or `/connect`.');
      }
      return true;
    }

    return false;
  }

  _armDisconnectTimer(delayMs, announce = true) {
    this.clearScheduledDisconnectTimer();
    if (!delayMs || delayMs <= 0) return;

    this.scheduledDisconnectAt = Date.now() + delayMs;
    const tz = this.config.state.timezone;
    console.log(`[Timer] Auto-disconnect scheduled in ${formatDuration(delayMs)} (${formatClockTime(this.scheduledDisconnectAt, tz)})`);
    if (announce) {
      this.emit(
        'notice',
        `⏱ Scheduled disconnect in \`${formatDuration(delayMs)}\` (${formatClockTime(this.scheduledDisconnectAt, tz)}).`
      );
    }

    this.scheduledDisconnectTimer = setTimeout(() => {
      this.scheduledDisconnectTimer = null;
      this.scheduledDisconnectAt = null;
      console.log('[Timer] Auto-disconnect timer triggered.');
      const hadBot = this.disconnect({ isScheduled: true });
      const { autoReconnectAfterMs, autoReconnectAt, timerLoop } = this.config.state;

      if (hadBot) {
        this.emit('notice', '⏰ Disconnect timer finished — disconnected from server.');
      }

      if (autoReconnectAfterMs > 0) {
        this.scheduleOneShotReconnect({ delayMs: autoReconnectAfterMs, announce: true });
      } else if (autoReconnectAt) {
        const parsed = parseTimeOfDay(autoReconnectAt);
        if (parsed) {
          const waitMs = getMsUntilTimeOfDay(parsed, tz);
          this.scheduleOneShotReconnect({ delayMs: waitMs, announce: true });
        }
      }

      if (!timerLoop) {
        this.config.update({
          autoDisconnectAfterMs: 0,
          autoReconnectAfterMs: 0,
          autoReconnectAt: '',
        });
      }
    }, delayMs);
  }

  scheduleOneShotReconnect({ delayMs, announce = true }) {
    this.clearScheduledReconnectTimer();
    if (!delayMs || delayMs <= 0) return false;

    this.scheduledReconnectAt = Date.now() + delayMs;
    const tz = this.config.state.timezone;
    console.log(`[Timer] Auto-reconnect scheduled in ${formatDuration(delayMs)} (${formatClockTime(this.scheduledReconnectAt, tz)})`);
    if (announce) {
      this.emit(
        'notice',
        `🔁 Will reconnect in \`${formatDuration(delayMs)}\` (${formatClockTime(this.scheduledReconnectAt, tz)}).`
      );
    }

    this.scheduledReconnectTimer = setTimeout(() => {
      this.scheduledReconnectTimer = null;
      this.scheduledReconnectAt = null;
      console.log('[Timer] Scheduled reconnect timer triggered.');
      this.emit('notice', '⏰ Reconnect timer reached — rejoining server...');
      this.reconnect();
    }, delayMs);
    return true;
  }

  setSchedule({ disconnectAfterMs, reconnectAfterMs = 0, reconnectAt = '', loop }) {
    const patch = {
      autoDisconnectAfterMs: disconnectAfterMs || 0,
      autoReconnectAfterMs: reconnectAfterMs || 0,
      autoReconnectAt: reconnectAt || '',
    };
    if (loop !== undefined) {
      patch.timerLoop = Boolean(loop);
    }
    this.config.update(patch);

    this.clearScheduledDisconnectTimer();
    this.clearScheduledReconnectTimer();

    if (disconnectAfterMs > 0) {
      if (this.isConnected()) {
        this._armDisconnectTimer(disconnectAfterMs, false);
      }
    } else if (reconnectAfterMs > 0) {
      this.scheduleOneShotReconnect({ delayMs: reconnectAfterMs, announce: false });
    } else if (reconnectAt) {
      const parsed = parseTimeOfDay(reconnectAt);
      if (parsed) {
        const waitMs = getMsUntilTimeOfDay(parsed, this.config.state.timezone);
        this.scheduleOneShotReconnect({ delayMs: waitMs, announce: false });
      }
    }
    return this.getTimerStatus();
  }

  clearSchedule() {
    this.clearScheduledDisconnectTimer();
    this.clearScheduledReconnectTimer();
    this.scheduledPause = false;
    this.config.update({
      autoDisconnectAfterMs: 0,
      autoReconnectAfterMs: 0,
      autoReconnectAt: '',
    });
    return this.getTimerStatus();
  }

  getTimerStatus() {
    const now = Date.now();
    const { autoDisconnectAfterMs, autoReconnectAfterMs, autoReconnectAt, timerLoop, timezone } = this.config.state;
    return {
      disconnectAfter: autoDisconnectAfterMs > 0 ? formatDuration(autoDisconnectAfterMs) : null,
      reconnectAfter: autoReconnectAfterMs > 0 ? formatDuration(autoReconnectAfterMs) : null,
      reconnectAt: autoReconnectAt || null,
      loop: Boolean(timerLoop),
      timezone,
      nextDisconnectIn:
        this.scheduledDisconnectAt && this.scheduledDisconnectAt > now
          ? formatDuration(this.scheduledDisconnectAt - now)
          : null,
      nextDisconnectAt:
        this.scheduledDisconnectAt && this.scheduledDisconnectAt > now
          ? formatClockTime(this.scheduledDisconnectAt, timezone)
          : null,
      nextReconnectIn:
        this.scheduledReconnectAt && this.scheduledReconnectAt > now
          ? formatDuration(this.scheduledReconnectAt - now)
          : null,
      nextReconnectAt:
        this.scheduledReconnectAt && this.scheduledReconnectAt > now
          ? formatClockTime(this.scheduledReconnectAt, timezone)
          : null,
    };
  }

  reconnect() {
    this.manualDisconnect = false;
    this.reconnectAttempts = 0;
    return this.connect();
  }

  isConnected() {
    return Boolean(this.bot && this.state === 'connected');
  }

  sendChat(message) {
    if (!this.isConnected()) {
      return { ok: false, error: 'Bot is not connected to the server.' };
    }
    const text = String(message || '').trim();
    if (!text) {
      return { ok: false, error: 'Message cannot be empty.' };
    }
    this.bot.chat(text);
    const isSensitive = /^\/(login|l|register|reg|changepassword)\b/i.test(text);
    if (isSensitive) {
      console.log('[MC] Sent sensitive auth command (redacted).');
    } else {
      console.log(`[MC Send] ${text}`);
    }
    return { ok: true };
  }

  sendCommand(rawCommand) {
    const trimmed = String(rawCommand || '').trim();
    if (!trimmed) {
      return { ok: false, error: 'Command cannot be empty.' };
    }
    const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    return this.sendChat(normalized);
  }

  sendLogin(overridePassword) {
    const password = overridePassword || this.config.getLoginPassword();
    if (!password) {
      return false;
    }
    const res = this.sendCommand(`/login ${password}`);
    if (res.ok) {
      this.loginSent = true;
      console.log('[MC] Sent /login command (password hidden).');
      this.emit('notice', '🔑 Sent `/login` command (password hidden).');
      return true;
    }
    return false;
  }

  sendAfk() {
    const cmd = this.config.state.afkCommand || '/afk';
    const res = this.sendCommand(cmd);
    if (res.ok) {
      this.afkSent = true;
      console.log(`[MC] Sent ${cmd} command.`);
      this.emit('notice', `💤 Sent \`${cmd}\` to mark status as AFK.`);
      return true;
    }
    return false;
  }

  captureScreenshot() {
    if (!this.isConnected()) {
      return { ok: false, error: 'Bot is not connected to the server yet.' };
    }
    const { mcHost, mcPort, mcUsername } = this.config.state;
    const server = mcHost ? `${mcHost}:${mcPort}` : '';
    try {
      const buffer = renderBotScreenshot(this.bot, {
        username: this.bot.username || mcUsername || 'BOT',
        server,
      });
      const pos = this.bot.entity && this.bot.entity.position;
      const coords = pos ? `${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}` : 'unknown';
      const caption = `📸 POV of ${this.bot.username || mcUsername}\n📍 XYZ: ${coords} | HP: ${Math.round(this.bot.health ?? 0)} | Food: ${Math.round(this.bot.food ?? 0)}`;
      return { ok: true, buffer, caption };
    } catch (err) {
      console.error('[MC] Screenshot render error:', err.message);
      return { ok: false, error: `Failed to render screenshot: ${err.message}` };
    }
  }

  async maybeAutoEat() {
    if (!this.isConnected() || !this.config.state.autoEat || this.isEating) return;
    const food = typeof this.bot.food === 'number' ? this.bot.food : 20;
    const threshold = this.config.state.autoEatThreshold || 14;
    if (food > threshold) return;
    await this.eatNow({ force: false, silentNoFood: true });
  }

  async eatNow({ force = false, silentNoFood = false } = {}) {
    if (!this.isConnected()) {
      return { ok: false, error: 'Bot is not connected to the server.' };
    }
    if (this.isEating) {
      return { ok: false, error: 'Bot is already eating.' };
    }

    const beforeFood = typeof this.bot.food === 'number' ? Math.round(this.bot.food) : 20;
    const hp = typeof this.bot.health === 'number' ? this.bot.health : 20;
    if (beforeFood >= 20 && !force) {
      return { ok: false, error: 'Hunger bar is already full (20/20).' };
    }

    const allowGoldenApple = force || hp <= 8;
    const item = pickBestFood(this.bot, { allowGoldenApple });
    if (!item) {
      if (silentNoFood) {
        const now = Date.now();
        if (now - this.lastNoFoodAlertAt > 10 * 60 * 1000) {
          this.lastNoFoodAlertAt = now;
          this.emit('notice', `⚠️ Low hunger (${beforeFood}/20) but no safe food found in inventory.`);
        }
      }
      return { ok: false, error: 'No safe food found in inventory.' };
    }

    const activeBot = this.bot;
    this.isEating = true;
    try {
      await activeBot.equip(item, 'hand');
      await activeBot.consume();
      const afterFood = typeof activeBot.food === 'number' ? Math.round(activeBot.food) : beforeFood;
      console.log(`[MC] Ate ${item.name} (Food: ${beforeFood} -> ${afterFood})`);
      this.emit('notice', `🍗 Ate \`${item.name}\` (Food: ${beforeFood} → ${afterFood})`);
      return { ok: true, item: item.name, beforeFood, afterFood };
    } catch (err) {
      console.warn('[MC] Failed to eat:', err.message);
      return { ok: false, error: `Failed to eat ${item.name}: ${err.message}` };
    } finally {
      this.isEating = false;
    }
  }

  getFoodSummary() {
    if (!this.isConnected()) return { foods: [], food: null, health: null };
    return {
      foods: listSafeFoods(this.bot),
      food: typeof this.bot.food === 'number' ? Math.round(this.bot.food) : null,
      health: typeof this.bot.health === 'number' ? Math.round(this.bot.health) : null,
    };
  }

  async equipArmorNow({ silentIfNone = false } = {}) {
    if (!this.isConnected()) {
      return { ok: false, error: 'Bot is not connected to the server.' };
    }
    try {
      const { equipped, current } = await equipBestArmor(this.bot);
      if (equipped.length > 0) {
        const summary = equipped.map((e) => `${e.slot}: \`${e.item}\``).join(', ');
        console.log(`[MC] Equipped armor: ${equipped.map((e) => `${e.slot}=${e.item}`).join(', ')}`);
        this.emit('notice', `🛡 Equipped armor — ${summary}`);
      } else if (!silentIfNone) {
        console.log('[MC] No better armor found in inventory.');
      }
      return { ok: true, equipped, current };
    } catch (err) {
      console.warn('[MC] Failed to equip armor:', err.message);
      return { ok: false, error: `Failed to equip armor: ${err.message}` };
    }
  }

  getArmorSummary() {
    if (!this.isConnected()) return { head: null, torso: null, legs: null, feet: null };
    return getEquippedArmor(this.bot);
  }

  async defendAgainstNearestAttacker() {
    if (!this.isConnected() || this.isDefending) return;
    const bot = this.bot;
    if (!bot || !bot.entity || !bot.entities) return;

    const myPos = bot.entity.position;
    let target = null;
    let bestDist = 6.5;

    for (const ent of Object.values(bot.entities)) {
      if (!ent || ent === bot.entity || !ent.position) continue;
      if (ent.type !== 'hostile' && ent.type !== 'player') continue;
      const dist = myPos.distanceTo(ent.position);
      if (dist < bestDist) {
        bestDist = dist;
        target = ent;
      }
    }

    if (!target) return;

    this.isDefending = true;
    const attackerName = target.username || target.name || target.displayName || 'attacker';
    const now = Date.now();
    if (now - this.lastDefenseAlertAt > 15000) {
      this.lastDefenseAlertAt = now;
      this.emit('notice', `⚔️ Hit by \`${attackerName}\` — defending!`);
    }

    try {
      const weapon = pickBestWeapon(bot);
      if (weapon) {
        await bot.equip(weapon, 'hand');
        await jitterDelay(80, 140);
      }

      const deadline = Date.now() + 20000;
      while (
        this.bot === bot &&
        this.isConnected() &&
        this.config.state.autoDefense &&
        Date.now() < deadline &&
        target.isValid !== false
      ) {
        const liveTarget = bot.entities[target.id];
        if (!liveTarget || !liveTarget.position) break;

        const dist = bot.entity.position.distanceTo(liveTarget.position);
        if (dist > 12) break;

        const aimY = liveTarget.position.y + (liveTarget.height ? liveTarget.height * 0.65 : 1.0);
        const dx = liveTarget.position.x - bot.entity.position.x;
        const dy = aimY - (bot.entity.position.y + 1.62);
        const dz = liveTarget.position.z - bot.entity.position.z;
        const horiz = Math.hypot(dx, dz) || 0.001;
        const yaw = Math.atan2(-dx, -dz);
        const pitch = Math.atan2(dy, horiz);

        await smoothLook(bot, yaw, pitch, 3);

        if (dist <= 3.6) {
          bot.attack(liveTarget);
          await jitterDelay(humanAttackDelayMs(), humanAttackDelayMs() + 90);
        } else {
          bot.setControlState('forward', true);
          await jitterDelay(220, 320);
          bot.setControlState('forward', false);
        }
      }
    } catch (err) {
      console.warn('[Defense] Error during self-defense:', err.message);
    } finally {
      try {
        bot.setControlState('forward', false);
      } catch {
        // ignore
      }
      this.isDefending = false;
    }
  }

  async exportShop({ shopCommand = '/shop', onProgress } = {}) {
    if (!this.isConnected()) {
      return { ok: false, error: 'Bot is not connected to the server.' };
    }
    if (this.isExportingShop) {
      return { ok: false, error: 'A shop export is already running. Please wait...' };
    }
    this.isExportingShop = true;
    try {
      const result = await exportEconomyShop(this.bot, { shopCommand, onProgress });
      return { ok: true, ...result };
    } catch (err) {
      console.error('[Shop] Export failed:', err.message);
      return { ok: false, error: err.message };
    } finally {
      this.isExportingShop = false;
    }
  }

  async debugShop(shopCommand = '/shop') {
    if (!this.isConnected()) {
      return { ok: false, error: 'Bot is not connected to the server.' };
    }
    if (this.isExportingShop) {
      return { ok: false, error: 'A shop export is already running.' };
    }
    try {
      const text = await debugShopMenu(this.bot, shopCommand);
      return { ok: true, text };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  getPlayers() {
    if (!this.isConnected() || !this.bot.players) return [];
    return Object.keys(this.bot.players).sort((a, b) => a.localeCompare(b));
  }

  getStatus() {
    const {
      mcHost,
      mcPort,
      mcUsername,
      mcVersion,
      autoAfk,
      autoReconnect,
      chatForwarding,
      autoEat,
      autoEatThreshold,
      autoArmor,
      autoDefense,
      afkCommand,
      mcAuth,
      webUrl,
    } = this.config.state;
    const connected = this.isConnected();
    const pos = connected && this.bot.entity && this.bot.entity.position
      ? {
          x: Math.round(this.bot.entity.position.x),
          y: Math.round(this.bot.entity.position.y),
          z: Math.round(this.bot.entity.position.z),
        }
      : null;

    return {
      state: this.state,
      connected,
      server: mcHost ? `${mcHost}:${mcPort}` : null,
      host: mcHost || '',
      port: mcPort || 25565,
      username: (connected && this.bot.username) || mcUsername || null,
      version: mcVersion,
      auth: mcAuth,
      afkCommand,
      webUrl: webUrl || '',
      uptime: connected && this.connectedAt ? formatDuration(Date.now() - this.connectedAt) : null,
      health: connected && typeof this.bot.health === 'number' ? Math.round(this.bot.health) : null,
      food: connected && typeof this.bot.food === 'number' ? Math.round(this.bot.food) : null,
      position: pos,
      loginSent: this.loginSent,
      afkSent: this.afkSent,
      autoAfk,
      autoReconnect,
      chatForwarding,
      autoEat,
      autoEatThreshold,
      autoArmor,
      autoDefense,
      defending: this.isDefending,
      armor: connected ? this.getArmorSummary() : null,
      passwordConfigured: this.config.hasLoginPassword(),
      playerCount: connected ? this.getPlayers().length : 0,
      timer: this.getTimerStatus(),
      lastError: this.lastError,
      lastDisconnectReason: this.lastDisconnectReason,
    };
  }
}

module.exports = { MinecraftAfkBot };
