const { Bot, InputFile } = require('grammy');
const { parseHostPort, normalizeWebUrl } = require('./config');
const {
  parseDuration,
  parseTimeOfDay,
  getMsUntilTimeOfDay,
  isValidTimeZone,
  formatDuration,
  formatClockTime,
} = require('./timerUtils');
const {
  TELEGRAM_COMMANDS,
  buildMainMenu,
  buildSettingsMenu,
  buildTimerMenu,
  buildHelpMenu,
} = require('./telegramUi');

function splitLongText(text, maxLen = 3800) {
  if (text.length <= maxLen) return [text];
  const chunks = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let sliceAt = remaining.lastIndexOf('\n', maxLen);
    if (sliceAt < 1) sliceAt = maxLen;
    chunks.push(remaining.slice(0, sliceAt));
    remaining = remaining.slice(sliceAt).replace(/^\n/, '');
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPrivateMessage(text) {
  if (!text) return false;
  return (
    /\bwhispers to you:/i.test(text) ||
    /^\[[^\]]+\s*->\s*(me|you)\]/i.test(text) ||
    /^\(?from\s+[^:)]+[:)]/i.test(text) ||
    /^\[(pm|dm|whisper|msg|private)\]/i.test(text)
  );
}

function isUsernameMention(text, username) {
  const name = String(username || '').trim();
  if (!name || !text) return false;

  // Skip the bot's own normal chat line (e.g. "<BotName> hello")
  const ownChatPrefix = new RegExp(`^<${escapeRegex(name)}>\\s`, 'i');
  if (ownChatPrefix.test(text.trim())) return false;

  const pattern = new RegExp(`(^|[^a-zA-Z0-9_])${escapeRegex(name)}([^a-zA-Z0-9_]|$)`, 'i');
  return pattern.test(text);
}

function classifyImportantMessage(text, username) {
  if (isPrivateMessage(text)) return 'private';
  if (isUsernameMention(text, username)) return 'mention';
  return null;
}

class TelegramBridge {
  constructor({ config, mcBot, auth }) {
    this.config = config;
    this.mcBot = mcBot;
    this.auth = auth;
    this.bot = null;
    this.chatQueue = [];
    this.flushTimer = null;
    this.sending = false;
  }

  start() {
    const token = this.config.state.telegramToken;
    if (!token) {
      console.warn('[Telegram] TELEGRAM_BOT_TOKEN is not set. Telegram bridge is disabled.');
      return false;
    }

    this.bot = new Bot(token);

    this.bot.catch((err) => {
      console.error('[Telegram] Bot error:', err.error ? err.error.message : err.message);
    });

    this._registerHandlers();
    this._bindMinecraftEvents();

    this.flushTimer = setInterval(() => {
      this._flushChatQueue();
    }, this.config.state.chatFlushMs || 1500);

    this.bot.start({
      onStart: async (botInfo) => {
        console.log(`[Telegram] Connected as @${botInfo.username}`);
        try {
          await this.bot.api.setMyCommands(TELEGRAM_COMMANDS);
        } catch (err) {
          console.warn('[Telegram] Failed to setMyCommands:', err.message);
        }
        const target = this.getAuthorizedChatId();
        if (target) {
          const panel = buildMainMenu(this.mcBot.getStatus());
          try {
            await this.bot.api.sendMessage(target, panel.text, {
              parse_mode: 'Markdown',
              reply_markup: panel.reply_markup,
            });
          } catch (err) {
            console.warn('[Telegram] Startup panel error:', err.message);
          }
        } else {
          console.log('[Telegram] Waiting for TELEGRAM_ALLOWED_CHAT_ID (send /start to your bot to get your Chat ID).');
        }
      },
    });

    return true;
  }

  stop() {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.bot) {
      try {
        this.bot.stop();
      } catch {
        // ignore stop errors
      }
      this.bot = null;
    }
  }

  getAuthorizedChatId() {
    return this.config.state.allowedChatId ? String(this.config.state.allowedChatId) : '';
  }

  _checkAuth(ctx) {
    const chatId = String(ctx.chat.id);
    const allowed = this.getAuthorizedChatId();

    if (!allowed) {
      if (this.config.state.autoPairFirstUser) {
        this.config.update({ allowedChatId: chatId });
        console.log(`[Telegram] Auto-paired with Chat ID: ${chatId}`);
        ctx.reply(`✅ Paired this bot to your Telegram Chat ID: \`${chatId}\`\nTip: set TELEGRAM_ALLOWED_CHAT_ID=${chatId} in your cloud env vars.`, {
          parse_mode: 'Markdown',
        });
        return true;
      }
      ctx.reply(
        `🔒 This bot is not paired yet.\nYour Telegram Chat ID is: \`${chatId}\`\n\nSet \`TELEGRAM_ALLOWED_CHAT_ID=${chatId}\` in your environment variables (and restart), then send /start.`,
        { parse_mode: 'Markdown' }
      );
      return false;
    }

    if (chatId !== allowed) {
      ctx.reply('⛔ Unauthorized chat.');
      return false;
    }
    return true;
  }

  _registerHandlers() {
    const bot = this.bot;

    bot.command(['start', 'menu', 'panel'], async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const panel = buildMainMenu(this.mcBot.getStatus());
      await ctx.reply(panel.text, {
        parse_mode: 'Markdown',
        reply_markup: panel.reply_markup,
      });
    });

    bot.command('help', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const help = buildHelpMenu();
      await ctx.reply(help.text, {
        parse_mode: 'Markdown',
        reply_markup: help.reply_markup,
      });
    });

    bot.command('status', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const panel = buildMainMenu(this.mcBot.getStatus());
      await ctx.reply(panel.text, {
        parse_mode: 'Markdown',
        reply_markup: panel.reply_markup,
      });
    });

    bot.command('connect', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const args = (ctx.match || '').trim().split(/\s+/).filter(Boolean);
      if (args.length === 0) {
        const s = this.mcBot.getStatus();
        if (s.server && s.username) {
          this.mcBot.reconnect();
          return;
        }
        await ctx.reply('Usage: `/connect <ip> [port] [username]`\nExample: `/connect play.example.com 25565 MyBot`', {
          parse_mode: 'Markdown',
        });
        return;
      }

      const parsed = parseHostPort(args[0], 25565);
      const patch = { mcHost: parsed.host, mcPort: parsed.port };
      if (args[1]) {
        if (/^\d+$/.test(args[1])) {
          patch.mcPort = Number.parseInt(args[1], 10);
          if (args[2]) patch.mcUsername = args[2];
        } else {
          patch.mcUsername = args[1];
        }
      }

      this.config.update(patch);
      this.mcBot.reconnect();
    });

    bot.command('setuser', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const username = (ctx.match || '').trim();
      if (!username) {
        await ctx.reply('Usage: `/setuser <username>`', { parse_mode: 'Markdown' });
        return;
      }
      this.config.update({ mcUsername: username });
      await ctx.reply(`✅ Username updated to \`${username}\`.`, { parse_mode: 'Markdown' });
      if (this.mcBot.isConnected() || this.config.state.mcHost) {
        this.mcBot.reconnect();
      }
    });

    bot.command('setpass', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const password = (ctx.match || '').trim();
      if (!password) {
        await ctx.reply('Usage: `/setpass <password>`', { parse_mode: 'Markdown' });
        return;
      }
      this.config.update({ savedLoginPassword: password });
      try {
        await ctx.deleteMessage();
      } catch {
        // Might lack permission in group chats; ignore.
      }
      await ctx.reply('✅ Login password saved (message removed for safety if permitted). It will be used automatically on join.');
    });

    bot.command('login', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const override = (ctx.match || '').trim();
      if (override) {
        try {
          await ctx.deleteMessage();
        } catch {
          // ignore
        }
      }
      if (!this.mcBot.isConnected()) {
        await ctx.reply('⚠️ Bot is not connected to the server yet.');
        return;
      }
      const ok = this.mcBot.sendLogin(override || undefined);
      if (!ok) {
        await ctx.reply('⚠️ No login password set. Use `/login <password>` or `/setpass <password>`.', {
          parse_mode: 'Markdown',
        });
      }
    });

    bot.command('afk', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      if (!this.mcBot.isConnected()) {
        await ctx.reply('⚠️ Bot is not connected to the server yet.');
        return;
      }
      this.mcBot.sendAfk();
    });

    bot.command('cmd', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const command = (ctx.match || '').trim();
      if (!command) {
        await ctx.reply('Usage: `/cmd <minecraft command>`\nExample: `/cmd spawn` or `/cmd list`', {
          parse_mode: 'Markdown',
        });
        return;
      }
      const res = this.mcBot.sendCommand(command);
      if (!res.ok) {
        await ctx.reply(`⚠️ ${res.error}`);
        return;
      }
      const normalized = command.startsWith('/') ? command : `/${command}`;
      const isSensitive = /^\/(login|l|register|reg|changepassword)\b/i.test(normalized);
      if (isSensitive) {
        try {
          await ctx.deleteMessage();
        } catch {
          // ignore
        }
        await ctx.reply('📤 Sent sensitive command (redacted).');
      } else {
        await ctx.reply(`📤 Sent command: \`${normalized}\``, { parse_mode: 'Markdown' });
      }
    });

    bot.command(['screenshot', 'screenshop'], async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const result = this.mcBot.captureScreenshot();
      if (!result.ok) {
        await ctx.reply(`⚠️ ${result.error}`);
        return;
      }
      await ctx.replyWithPhoto(new InputFile(result.buffer, 'bot-pov.png'), {
        caption: result.caption,
      });
    });

    bot.command('timer', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const rawArgs = (ctx.match || '').trim();
      const args = rawArgs.split(/\s+/).filter(Boolean);

      const formatSummary = (t) => {
        const lines = ['⏱ *Disconnect / Reconnect Timer*'];
        lines.push(`Disconnect after: \`${t.disconnectAfter || 'OFF'}\``);
        if (t.reconnectAfter) {
          lines.push(`Reconnect after: \`${t.reconnectAfter}\``);
        } else if (t.reconnectAt) {
          lines.push(`Reconnect at: \`${t.reconnectAt}\` (${t.timezone})`);
        } else {
          lines.push('Reconnect: `OFF`');
        }
        lines.push(`Repeat loop: *${t.loop ? 'ON' : 'OFF'}* | Timezone: \`${t.timezone}\``);
        if (t.nextDisconnectIn) {
          lines.push(`Next disconnect: \`${t.nextDisconnectIn}\` (${t.nextDisconnectAt})`);
        }
        if (t.nextReconnectIn) {
          lines.push(`Next reconnect: \`${t.nextReconnectIn}\` (${t.nextReconnectAt})`);
        }
        return lines;
      };

      if (args.length === 0) {
        const t = this.mcBot.getTimerStatus();
        const lines = formatSummary(t);
        lines.push(
          '',
          '*Examples:*',
          '`/timer 3h` — disconnect after 3h',
          '`/timer 3h 30m` — disconnect after 3h, wait 30m, reconnect',
          '`/timer 3h at 06:00` — disconnect after 3h, reconnect at 06:00',
          '`/timer 3h 10:30pm` — disconnect after 3h, reconnect at 10:30 PM',
          '`/timer reconnect 15m` — reconnect in 15m',
          '`/timer reconnect at 07:00` — reconnect at 07:00',
          '`/timer loop on|off` — toggle repeating cycle',
          '`/timer tz Asia/Kolkata` — set timezone',
          '`/timer off` — cancel all timers'
        );
        await ctx.reply(lines.join('\n'), { parse_mode: 'Markdown' });
        return;
      }

      const sub = args[0].toLowerCase();

      if (['off', 'cancel', 'clear', 'stop'].includes(sub)) {
        this.mcBot.clearSchedule();
        await ctx.reply('✅ All scheduled disconnect/reconnect timers cleared.');
        return;
      }

      if (sub === 'loop') {
        const val = (args[1] || '').toLowerCase();
        if (val !== 'on' && val !== 'off') {
          await ctx.reply('Usage: `/timer loop on` or `/timer loop off`', { parse_mode: 'Markdown' });
          return;
        }
        this.config.update({ timerLoop: val === 'on' });
        await ctx.reply(`✅ Timer loop turned *${val.toUpperCase()}*.`, { parse_mode: 'Markdown' });
        return;
      }

      if (sub === 'tz' || sub === 'timezone') {
        const tz = args[1];
        if (!tz || !isValidTimeZone(tz)) {
          await ctx.reply('Usage: `/timer tz Asia/Kolkata` (must be a valid IANA timezone).', {
            parse_mode: 'Markdown',
          });
          return;
        }
        this.config.update({ timezone: tz });
        await ctx.reply(`✅ Timer timezone set to \`${tz}\`.`, { parse_mode: 'Markdown' });
        return;
      }

      if (sub === 'reconnect') {
        const rest = args.slice(1).join(' ').trim();
        if (!rest) {
          await ctx.reply('Usage: `/timer reconnect 30m` or `/timer reconnect at 06:00`', { parse_mode: 'Markdown' });
          return;
        }
        const dur = parseDuration(rest);
        if (dur !== null && dur > 0) {
          this.mcBot.scheduleOneShotReconnect({ delayMs: dur, announce: false });
          const target = formatClockTime(Date.now() + dur, this.config.state.timezone);
          await ctx.reply(`🔁 Scheduled reconnect in \`${formatDuration(dur)}\` (${target}).`, { parse_mode: 'Markdown' });
          return;
        }
        const clock = parseTimeOfDay(rest);
        if (clock) {
          const waitMs = getMsUntilTimeOfDay(clock, this.config.state.timezone);
          this.mcBot.scheduleOneShotReconnect({ delayMs: waitMs, announce: false });
          const target = formatClockTime(Date.now() + waitMs, this.config.state.timezone);
          await ctx.reply(
            `🔁 Scheduled reconnect at \`${clock.label}\` (${this.config.state.timezone}) — in \`${formatDuration(waitMs)}\` (${target}).`,
            { parse_mode: 'Markdown' }
          );
          return;
        }
        await ctx.reply('Could not parse reconnect time. Try `30m`, `1h30m`, `at 06:00`, or `10:30pm`.', {
          parse_mode: 'Markdown',
        });
        return;
      }

      // Parse: /timer <disconnectAfter> [reconnectAfter | at HH:MM | HH:MMam/pm]
      const disconnectMs = parseDuration(args[0]);
      if (disconnectMs === null || disconnectMs <= 0) {
        await ctx.reply(
          'Invalid duration. Try:\n`/timer 3h`\n`/timer 3h 30m`\n`/timer 3h at 06:00`\n`/timer off`',
          { parse_mode: 'Markdown' }
        );
        return;
      }

      let reconnectAfterMs = 0;
      let reconnectAt = '';
      const rest = args.slice(1).join(' ').trim();

      if (rest) {
        const recDur = parseDuration(rest);
        if (recDur !== null && recDur >= 0) {
          reconnectAfterMs = recDur;
        } else {
          const recClock = parseTimeOfDay(rest);
          if (recClock) {
            reconnectAt = recClock.label;
          } else {
            await ctx.reply(
              'Could not parse reconnect time. Try `30m`, `1h`, `at 06:00`, or `10:30pm`.',
              { parse_mode: 'Markdown' }
            );
            return;
          }
        }
      }

      const t = this.mcBot.setSchedule({
        disconnectAfterMs: disconnectMs,
        reconnectAfterMs,
        reconnectAt,
      });

      const lines = ['✅ *Timer updated!*', ...formatSummary(t)];
      if (!this.mcBot.isConnected()) {
        lines.push('\nℹ️ Countdown will start as soon as the bot joins the server.');
      }
      await ctx.reply(lines.join('\n'), { parse_mode: 'Markdown' });
    });

    bot.command('autoeat', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const arg = (ctx.match || '').trim().toLowerCase();

      if (arg === 'on') {
        this.config.update({ autoEat: true });
        await ctx.reply(`✅ Auto-eat turned *ON* (threshold: ≤ \`${this.config.state.autoEatThreshold}\`/20).`, {
          parse_mode: 'Markdown',
        });
        this.mcBot.maybeAutoEat();
        return;
      }
      if (arg === 'off') {
        this.config.update({ autoEat: false });
        await ctx.reply('🔇 Auto-eat turned *OFF*.', { parse_mode: 'Markdown' });
        return;
      }
      if (/^\d+$/.test(arg)) {
        const val = Number.parseInt(arg, 10);
        if (val < 1 || val > 19) {
          await ctx.reply('Please choose a hunger threshold between `1` and `19`.', { parse_mode: 'Markdown' });
          return;
        }
        this.config.update({ autoEatThreshold: val, autoEat: true });
        await ctx.reply(`✅ Auto-eat *ON* — will eat when food ≤ \`${val}\`/20.`, { parse_mode: 'Markdown' });
        this.mcBot.maybeAutoEat();
        return;
      }

      const summary = this.mcBot.getFoodSummary();
      const lines = [
        `🍗 *Auto-Eat:* ${this.config.state.autoEat ? 'ON' : 'OFF'} (threshold: ≤ \`${this.config.state.autoEatThreshold}\`/20)`,
        `Food: \`${summary.food ?? '-'}\`/20 | HP: \`${summary.health ?? '-'}\`/20`,
      ];
      if (summary.foods.length > 0) {
        lines.push('Safe food in inventory:');
        for (const f of summary.foods.slice(0, 12)) {
          lines.push(`• \`${f.name}\` ×${f.count}`);
        }
      } else if (this.mcBot.isConnected()) {
        lines.push('Safe food in inventory: _none_');
      }
      lines.push('', 'Usage: `/autoeat on`, `/autoeat off`, `/autoeat 16`, or `/eat`');
      await ctx.reply(lines.join('\n'), { parse_mode: 'Markdown' });
    });

    bot.command('eat', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const res = await this.mcBot.eatNow({ force: false });
      if (!res.ok) {
        await ctx.reply(`⚠️ ${res.error}`);
      }
    });

    bot.command('armor', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const args = (ctx.match || '').trim().toLowerCase().split(/\s+/).filter(Boolean);

      if (args[0] === 'auto') {
        if (args[1] === 'on') {
          this.config.update({ autoArmor: true });
          await ctx.reply('✅ Auto-armor turned *ON*.', { parse_mode: 'Markdown' });
          await this.mcBot.equipArmorNow({ silentIfNone: true });
          return;
        }
        if (args[1] === 'off') {
          this.config.update({ autoArmor: false });
          await ctx.reply('🔇 Auto-armor turned *OFF*.', { parse_mode: 'Markdown' });
          return;
        }
        await ctx.reply('Usage: `/armor auto on` or `/armor auto off`', { parse_mode: 'Markdown' });
        return;
      }

      if (!this.mcBot.isConnected()) {
        await ctx.reply('⚠️ Bot is not connected to the server.');
        return;
      }

      const res = await this.mcBot.equipArmorNow({ silentIfNone: false });
      if (!res.ok) {
        await ctx.reply(`⚠️ ${res.error}`);
        return;
      }

      const c = res.current;
      const lines = [
        `🛡 *Armor* (auto: *${this.config.state.autoArmor ? 'ON' : 'OFF'}*)`,
        `Helmet: \`${c.head || 'empty'}\``,
        `Chestplate: \`${c.torso || 'empty'}\``,
        `Leggings: \`${c.legs || 'empty'}\``,
        `Boots: \`${c.feet || 'empty'}\``,
      ];
      if (res.equipped.length === 0) {
        lines.push('', '_Already wearing the best armor in inventory._');
      }
      await ctx.reply(lines.join('\n'), { parse_mode: 'Markdown' });
    });

    bot.command('players', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      if (!this.mcBot.isConnected()) {
        await ctx.reply('⚠️ Bot is not connected to the server.');
        return;
      }
      const players = this.mcBot.getPlayers();
      if (players.length === 0) {
        await ctx.reply('No players found.');
        return;
      }
      await ctx.reply(`👥 *Online Players (${players.length}):*\n${players.join(', ')}`, { parse_mode: 'Markdown' });
    });

    bot.command(['exportshop', 'shopdump', 'shopexcel'], async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const customCmd = (ctx.match || '').trim();
      await this._runShopExport(ctx, customCmd || '/shop');
    });

    bot.command('shopdebug', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const customCmd = (ctx.match || '').trim() || '/shop';
      const statusMsg = await ctx.reply(`🔎 Opening \`${customCmd}\` to inspect slots & lore...`, {
        parse_mode: 'Markdown',
      });
      const res = await this.mcBot.debugShop(customCmd);
      if (!res.ok) {
        await ctx.reply(`⚠️ ${res.error}`);
        return;
      }
      const chunks = splitLongText(res.text, 3600);
      for (const chunk of chunks) {
        await ctx.reply(chunk);
      }
      try {
        await ctx.api.deleteMessage(ctx.chat.id, statusMsg.message_id);
      } catch {
        // ignore
      }
    });

    bot.command('chat', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const arg = (ctx.match || '').trim().toLowerCase();
      if (arg === 'on') {
        this.config.update({ chatForwarding: true });
        await ctx.reply('✅ Server chat forwarding turned *ON*.', { parse_mode: 'Markdown' });
      } else if (arg === 'off') {
        this.config.update({ chatForwarding: false });
        await ctx.reply(
          '🔇 Server chat forwarding turned *OFF*.\n📩 Private messages (`/msg`) and username mentions will still be forwarded.',
          { parse_mode: 'Markdown' }
        );
      } else {
        await ctx.reply(
          `Chat forwarding is currently *${this.config.state.chatForwarding ? 'ON' : 'OFF'}*.\n📩 Private messages and username mentions are *always* forwarded.\nUse \`/chat on\` or \`/chat off\`.`,
          { parse_mode: 'Markdown' }
        );
      }
    });

    bot.command('disconnect', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const disconnected = this.mcBot.disconnect();
      if (!disconnected) {
        await ctx.reply('Already disconnected.');
      }
    });

    bot.command('reconnect', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      this.mcBot.reconnect();
    });

    bot.command(['otp', 'web', 'loginweb'], async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      if (!this.auth) {
        await ctx.reply('⚠️ Web OTP manager is not enabled.');
        return;
      }
      const { code, expiresInSec } = this.auth.generateOtp();
      const url = this.config.state.webUrl;
      const lines = [
        `🔐 *Bot Settings Dashboard OTP:* \`${code}\``,
        `Expires in **${Math.round(expiresInSec / 60)} minutes** (single use).`,
      ];
      if (url) {
        lines.push(`🌐 Open: [Minecraft Control Panel](${url})`);
      } else {
        lines.push('Tip: set `WEB_URL` in env (or run `/seturl <url>`) to include the clickable link here.');
      }
      await ctx.reply(lines.join('\n'), { parse_mode: 'Markdown', disable_web_page_preview: true });
    });

    bot.command('seturl', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const raw = (ctx.match || '').trim();
      if (!raw) {
        const cur = this.config.state.webUrl;
        await ctx.reply(
          cur
            ? `Current Render/Web URL: \`${cur}\`\nUse \`/seturl <url>\` to change it, or \`/seturl clear\` to remove.`
            : 'Usage: `/seturl https://your-service.onrender.com`',
          { parse_mode: 'Markdown' }
        );
        return;
      }
      if (['clear', 'off', 'none'].includes(raw.toLowerCase())) {
        this.config.update({ webUrl: '' });
        await ctx.reply('✅ Web URL cleared.');
        return;
      }
      const url = normalizeWebUrl(raw);
      this.config.update({ webUrl: url });
      await ctx.reply(`✅ Web URL saved: [Minecraft Control Panel](${url})`, {
        parse_mode: 'Markdown',
        disable_web_page_preview: true,
      });
    });

    bot.command('defense', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const arg = (ctx.match || '').trim().toLowerCase();
      if (arg === 'on') {
        this.config.update({ autoDefense: true });
        await ctx.reply('⚔️ Self-defense turned *ON* (will fight back against mobs & players who hit the bot).', {
          parse_mode: 'Markdown',
        });
      } else if (arg === 'off') {
        this.config.update({ autoDefense: false });
        await ctx.reply('🔇 Self-defense turned *OFF*.', { parse_mode: 'Markdown' });
      } else {
        await ctx.reply(
          `Self-defense is currently *${this.config.state.autoDefense ? 'ON' : 'OFF'}*.\nUse \`/defense on\` or \`/defense off\`.`,
          { parse_mode: 'Markdown' }
        );
      }
    });

    bot.on('callback_query:data', async (ctx) => {
      if (!this._checkAuth(ctx)) {
        await ctx.answerCallbackQuery({ text: 'Unauthorized', show_alert: true }).catch(() => {});
        return;
      }

      const data = String(ctx.callbackQuery.data || '');

      const safeEdit = async (view) => {
        try {
          await ctx.editMessageText(view.text, {
            parse_mode: 'Markdown',
            reply_markup: view.reply_markup,
          });
        } catch (err) {
          // Ignore Telegram "message is not modified" errors on rapid refresh
          if (!String(err.message || '').includes('not modified')) {
            console.warn('[Telegram] editMessageText warning:', err.message);
          }
        }
      };

      // Sub-menu navigation
      if (data === 'ui:main') {
        await safeEdit(buildMainMenu(this.mcBot.getStatus()));
        await ctx.answerCallbackQuery({ text: 'Panel refreshed' }).catch(() => {});
        return;
      }
      if (data === 'ui:settings') {
        await safeEdit(buildSettingsMenu(this.config.state));
        await ctx.answerCallbackQuery().catch(() => {});
        return;
      }
      if (data === 'ui:timer') {
        await safeEdit(buildTimerMenu(this.mcBot.getTimerStatus()));
        await ctx.answerCallbackQuery().catch(() => {});
        return;
      }
      if (data === 'ui:help') {
        await safeEdit(buildHelpMenu());
        await ctx.answerCallbackQuery().catch(() => {});
        return;
      }

      // Live toggle buttons
      if (data.startsWith('tog:')) {
        const key = data.slice(4);
        const allowedKeys = new Set([
          'autoAfk',
          'autoReconnect',
          'chatForwarding',
          'autoEat',
          'autoArmor',
          'autoDefense',
        ]);
        if (!allowedKeys.has(key)) {
          await ctx.answerCallbackQuery({ text: 'Unknown setting' }).catch(() => {});
          return;
        }
        const nextVal = !Boolean(this.config.state[key]);
        this.config.update({ [key]: nextVal });
        await safeEdit(buildSettingsMenu(this.config.state));
        await ctx.answerCallbackQuery({ text: `${key}: ${nextVal ? 'ON' : 'OFF'}` }).catch(() => {});
        return;
      }

      // Timer quick presets
      if (data.startsWith('tm:')) {
        const sub = data.slice(3);
        if (sub === 'loop') {
          const next = !Boolean(this.config.state.timerLoop);
          this.config.update({ timerLoop: next });
          await safeEdit(buildTimerMenu(this.mcBot.getTimerStatus()));
          await ctx.answerCallbackQuery({ text: `Loop: ${next ? 'ON' : 'OFF'}` }).catch(() => {});
          return;
        }
        if (sub === 'clear') {
          this.mcBot.clearSchedule();
          await safeEdit(buildTimerMenu(this.mcBot.getTimerStatus()));
          await ctx.answerCallbackQuery({ text: 'Timer cleared' }).catch(() => {});
          return;
        }
        const presets = {
          '1h': { disconnectAfterMs: 3600000, reconnectAfterMs: 0 },
          '3h': { disconnectAfterMs: 10800000, reconnectAfterMs: 0 },
          '6h': { disconnectAfterMs: 21600000, reconnectAfterMs: 0 },
          '3h_30m': { disconnectAfterMs: 10800000, reconnectAfterMs: 1800000 },
          '6h_1h': { disconnectAfterMs: 21600000, reconnectAfterMs: 3600000 },
        };
        const preset = presets[sub];
        if (preset) {
          this.mcBot.setSchedule({ ...preset, reconnectAt: '' });
          await safeEdit(buildTimerMenu(this.mcBot.getTimerStatus()));
          await ctx.answerCallbackQuery({ text: `Timer set: ${sub.replace('_', ' + ')}` }).catch(() => {});
          return;
        }
      }

      // Action buttons
      if (data === 'act:connect') {
        const ok = this.mcBot.reconnect();
        await safeEdit(buildMainMenu(this.mcBot.getStatus()));
        await ctx.answerCallbackQuery({ text: ok ? 'Connecting...' : 'Set IP & username first' }).catch(() => {});
        return;
      }
      if (data === 'act:disconnect') {
        this.mcBot.disconnect();
        await safeEdit(buildMainMenu(this.mcBot.getStatus()));
        await ctx.answerCallbackQuery({ text: 'Disconnected' }).catch(() => {});
        return;
      }
      if (data === 'act:afk') {
        const ok = this.mcBot.sendAfk();
        await ctx.answerCallbackQuery({ text: ok ? 'Sent AFK command' : 'Bot is not connected' }).catch(() => {});
        return;
      }
      if (data === 'act:login') {
        const ok = this.mcBot.sendLogin();
        await ctx.answerCallbackQuery({ text: ok ? 'Sent /login' : 'Not connected or no password' }).catch(() => {});
        return;
      }
      if (data === 'act:screenshot') {
        const res = this.mcBot.captureScreenshot();
        if (!res.ok) {
          await ctx.answerCallbackQuery({ text: res.error, show_alert: true }).catch(() => {});
          return;
        }
        await ctx.answerCallbackQuery({ text: 'Sending POV screenshot...' }).catch(() => {});
        await ctx.replyWithPhoto(new InputFile(res.buffer, 'bot-pov.png'), { caption: res.caption });
        return;
      }
      if (data === 'act:players') {
        if (!this.mcBot.isConnected()) {
          await ctx.answerCallbackQuery({ text: 'Bot is not connected', show_alert: true }).catch(() => {});
          return;
        }
        const players = this.mcBot.getPlayers();
        await ctx.answerCallbackQuery({ text: `${players.length} online` }).catch(() => {});
        await ctx.reply(
          players.length
            ? `👥 *Online Players (${players.length}):*\n${players.join(', ')}`
            : 'No players found.',
          { parse_mode: 'Markdown' }
        );
        return;
      }
      if (data === 'act:eat') {
        const res = await this.mcBot.eatNow({ force: false });
        await ctx.answerCallbackQuery({
          text: res.ok ? `Ate ${res.item}` : res.error,
          show_alert: !res.ok,
        }).catch(() => {});
        return;
      }
      if (data === 'act:armor') {
        const res = await this.mcBot.equipArmorNow({ silentIfNone: false });
        if (!res.ok) {
          await ctx.answerCallbackQuery({ text: res.error, show_alert: true }).catch(() => {});
          return;
        }
        const c = res.current;
        await ctx.answerCallbackQuery({
          text: res.equipped.length ? `Equipped ${res.equipped.length} piece(s)` : 'Already wearing best armor',
        }).catch(() => {});
        await ctx.reply(
          [
            `🛡 *Armor* (auto: *${this.config.state.autoArmor ? 'ON' : 'OFF'}*)`,
            `Helmet: \`${c.head || 'empty'}\``,
            `Chestplate: \`${c.torso || 'empty'}\``,
            `Leggings: \`${c.legs || 'empty'}\``,
            `Boots: \`${c.feet || 'empty'}\``,
          ].join('\n'),
          { parse_mode: 'Markdown' }
        );
        return;
      }
      if (data === 'act:exportshop') {
        if (!this.mcBot.isConnected()) {
          await ctx.answerCallbackQuery({ text: 'Bot is not connected', show_alert: true }).catch(() => {});
          return;
        }
        await ctx.answerCallbackQuery({ text: 'Starting /shop scan...' }).catch(() => {});
        await this._runShopExport(ctx, '/shop');
        return;
      }
      if (data === 'act:otp') {
        if (!this.auth) {
          await ctx.answerCallbackQuery({ text: 'OTP manager disabled', show_alert: true }).catch(() => {});
          return;
        }
        const { code, expiresInSec } = this.auth.generateOtp();
        const url = this.config.state.webUrl;
        const lines = [
          `🔐 *Bot Settings Dashboard OTP:* \`${code}\``,
          `Expires in **${Math.round(expiresInSec / 60)} minutes** (single use).`,
        ];
        if (url) {
          lines.push(`🌐 Open: [Minecraft Control Panel](${url})`);
        }
        await ctx.answerCallbackQuery({ text: 'OTP generated!' }).catch(() => {});
        await ctx.reply(lines.join('\n'), { parse_mode: 'Markdown', disable_web_page_preview: true });
        return;
      }

      await ctx.answerCallbackQuery().catch(() => {});
    });

    bot.on('message:text', async (ctx) => {
      const text = (ctx.message.text || '').trim();
      if (!text) return;
      if (!this._checkAuth(ctx)) return;

      // Any /command not matched by a built-in bot command is sent directly to Minecraft
      if (text.startsWith('/')) {
        const cleaned = text.replace(/^(\/[a-zA-Z0-9_]+)@[a-zA-Z0-9_]+/, '$1');
        const res = this.mcBot.sendCommand(cleaned);
        if (!res.ok) {
          await ctx.reply(`⚠️ ${res.error}`);
          return;
        }
        const isSensitive = /^\/(login|l|register|reg|changepassword)\b/i.test(cleaned);
        if (isSensitive) {
          try {
            await ctx.deleteMessage();
          } catch {
            // ignore if bot lacks delete permission
          }
          await ctx.reply('📤 Sent sensitive command (redacted).');
        } else {
          await ctx.reply(`📤 Sent command: \`${cleaned}\``, { parse_mode: 'Markdown' });
        }
        return;
      }

      const res = this.mcBot.sendChat(text);
      if (!res.ok) {
        await ctx.reply(`⚠️ ${res.error}`);
      }
    });
  }

  _bindMinecraftEvents() {
    this.mcBot.on('notice', (msg) => {
      this.sendNotice(msg);
    });

    this.mcBot.on('chat', (line) => {
      if (!this.getAuthorizedChatId()) return;

      if (this.config.state.chatForwarding) {
        this.chatQueue.push(line);
        if (this.chatQueue.length > 1000) {
          this.chatQueue.splice(0, this.chatQueue.length - 1000);
        }
        return;
      }

      // Even when /chat is OFF, always forward private messages and bot username mentions
      const activeUsername =
        (this.mcBot.bot && this.mcBot.bot.username) || this.config.state.mcUsername || '';
      const kind = classifyImportantMessage(line, activeUsername);
      if (kind === 'private') {
        this.chatQueue.push(`📩 [PM] ${line}`);
      } else if (kind === 'mention') {
        this.chatQueue.push(`🔔 [Mention] ${line}`);
      }
      if (this.chatQueue.length > 1000) {
        this.chatQueue.splice(0, this.chatQueue.length - 1000);
      }
    });
  }

  async _runShopExport(ctx, shopCommand = '/shop') {
    if (!this.mcBot.isConnected()) {
      await ctx.reply('⚠️ Bot is not connected to the server yet.');
      return;
    }

    const statusMsg = await ctx.reply(
      `📊 Scanning \`${shopCommand}\` categories & prices...\n_Read-only scan — bot will not buy or sell anything._`,
      { parse_mode: 'Markdown' }
    );

    let lastProgressAt = 0;
    const res = await this.mcBot.exportShop({
      shopCommand,
      onProgress: (text) => {
        const now = Date.now();
        if (now - lastProgressAt < 2500) return;
        lastProgressAt = now;
        ctx.api.editMessageText(ctx.chat.id, statusMsg.message_id, `📊 ${text}`).catch(() => {});
      },
    });

    if (!res.ok) {
      await ctx.api
        .editMessageText(ctx.chat.id, statusMsg.message_id, `❌ Shop export failed: ${res.error}`)
        .catch(() => ctx.reply(`❌ Shop export failed: ${res.error}`));
      return;
    }

    const st = res.stats;
    const caption = [
      `📊 *EconomyShopGUI Price Sheet*`,
      `Categories: **${st.categories}** | Items: **${st.items}**`,
      `Buy prices: **${st.withBuyPrice}** | Sell prices: **${st.withSellPrice}**`,
      `Sheets: \`All Items\`, \`Summary\`, plus one tab per category.`,
    ].join('\n');

    await ctx.replyWithDocument(new InputFile(res.buffer, res.filename), {
      caption,
      parse_mode: 'Markdown',
    });

    try {
      await ctx.api.deleteMessage(ctx.chat.id, statusMsg.message_id);
    } catch {
      // ignore
    }
  }

  async sendNotice(text) {
    if (!this.bot) return;
    const chatId = this.getAuthorizedChatId();
    if (!chatId) return;
    try {
      await this.bot.api.sendMessage(chatId, text, { parse_mode: 'Markdown' });
    } catch {
      // Fallback to plain text if markdown chars in server kick/error break parsing
      try {
        await this.bot.api.sendMessage(chatId, text);
      } catch (err) {
        console.error('[Telegram] Failed to send notice:', err.message);
      }
    }
  }

  async _flushChatQueue() {
    if (this.sending || !this.bot || this.chatQueue.length === 0) return;
    const chatId = this.getAuthorizedChatId();
    if (!chatId) {
      this.chatQueue.length = 0;
      return;
    }

    this.sending = true;
    const batch = this.chatQueue.splice(0, 40);
    const combined = batch.join('\n');
    const chunks = splitLongText(combined);

    let sentAll = true;
    try {
      for (const chunk of chunks) {
        await this.bot.api.sendMessage(chatId, chunk);
      }
    } catch (err) {
      sentAll = false;
      console.error('[Telegram] Failed to forward chat batch (will retry):', err.message);
    } finally {
      if (!sentAll) {
        this.chatQueue.unshift(...batch);
      }
      this.sending = false;
    }
  }
}

module.exports = { TelegramBridge, classifyImportantMessage };
