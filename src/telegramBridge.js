const { Bot, InputFile } = require('grammy');
const { Vec3 } = require('vec3');
const { parseHostPort } = require('./config');
const {
  parseDuration,
  parseTimeOfDay,
  getMsUntilTimeOfDay,
  isValidTimeZone,
  formatDuration,
  formatClockTime,
} = require('./timerUtils');
const { normalizeBounds, formatClaimReport } = require('./claimGuard');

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
      onStart: (botInfo) => {
        console.log(`[Telegram] Connected as @${botInfo.username}`);
        const target = this.getAuthorizedChatId();
        if (target) {
          this.sendNotice(`🤖 Minecraft AFK Bot is online!\nUse /status or /help to control it.`);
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

    bot.command('start', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      await ctx.reply(
        [
          '🎮 *Minecraft AFK Bot Bridge*',
          '',
          'Send any plain text message to chat in Minecraft as your bot username.',
          'Send `/cmd <command>` to run any server command.',
          '',
          'Use /help for all commands and /status to check connection state.',
        ].join('\n'),
        { parse_mode: 'Markdown' }
      );
    });

    bot.command('help', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      await ctx.reply(
        [
          '📋 *Available Commands*',
          '',
          '/status - Show bot & server status',
          '/connect `<ip> [port] [username]` - Join or switch server',
          '/setuser `<username>` - Change Minecraft username',
          '/setpass `<password>` - Save `/login` password (delete msg after!)',
          '/login `[password]` - Send `/login` to server',
          '/afk - Send `/afk` command to server',
          '/cmd `<command>` - Run a Minecraft command (e.g. `/cmd home`)',
          '/screenshot - Send a POV screenshot of what the bot sees (alias: /screenshop)',
          '/timer - Set auto disconnect/reconnect timer (e.g. `/timer 3h 30m`)',
          '/autoeat `[on|off|1-19]` - Auto-eat food from inventory & set threshold',
          '/eat - Eat safe food from inventory right now',
          '/armor `[auto on|off]` - Equip best armor from inventory & view slots',
          '/build - Survival `.litematic` builder (`start`, `materials`, `status`, `pause`, `resume`, `stop`, `cleanup`)',
          '/otp - Get a 6-digit OTP to log in to the Web Builder Studio (alias: /web)',
          '/claim `<x1> <z1> <x2> <z2>` | `check` | `clear` - Set land claim bounds',
          '/bypassclaim `on|off` - Allow building on free/unclaimed land',
          '/defense `on|off` - Toggle self-defense against mobs & players who hit the bot',
          '/players - List online players',
          '/chat `on|off` - Toggle server chat forwarding',
          '/reconnect - Reconnect immediately',
          '/disconnect - Disconnect and pause auto-reconnect',
          '',
          '💬 *Tip:* Any normal message without `/` is sent straight to Minecraft chat.',
        ].join('\n'),
        { parse_mode: 'Markdown' }
      );
    });

    bot.command('status', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const s = this.mcBot.getStatus();
      const lines = [
        `📊 *Bot Status:* \`${s.state.toUpperCase()}\``,
        `Server: \`${s.server || 'Not set'}\``,
        `Username: \`${s.username || 'Not set'}\``,
        `Version: \`${s.version}\``,
        `Uptime: \`${s.uptime || '-'}\``,
        `Login Password: ${s.passwordConfigured ? '✅ Set' : '❌ Not set'}`,
        `Sent /login: ${s.loginSent ? '✅' : '—'} | Sent /afk: ${s.afkSent ? '✅' : '—'}`,
        `Auto-AFK: ${s.autoAfk ? 'ON' : 'OFF'} | Auto-Reconnect: ${s.autoReconnect ? 'ON' : 'OFF'}`,
        `Auto-Eat: ${s.autoEat ? `ON (≤${s.autoEatThreshold})` : 'OFF'} | Auto-Armor: ${s.autoArmor ? 'ON' : 'OFF'}`,
        `Auto-Defense: ${s.autoDefense ? 'ON' : 'OFF'} | Chat Forwarding: ${s.chatForwarding ? 'ON' : 'OFF'}`,
      ];
      if (s.connected) {
        lines.push(`Health: ${s.health ?? '?'} | Food: ${s.food ?? '?'} | Players: ${s.playerCount}`);
        if (s.position) {
          lines.push(`Position: \`${s.position.x}, ${s.position.y}, ${s.position.z}\``);
        }
      }
      if (s.timer) {
        if (s.timer.nextDisconnectIn) {
          lines.push(`⏱ Next Disconnect: \`${s.timer.nextDisconnectIn}\` (${s.timer.nextDisconnectAt})`);
        } else if (s.timer.disconnectAfter) {
          lines.push(`⏱ Disconnect Rule: after \`${s.timer.disconnectAfter}\` (${s.timer.loop ? 'loop' : 'once'})`);
        }
        if (s.timer.nextReconnectIn) {
          lines.push(`🔁 Next Reconnect: \`${s.timer.nextReconnectIn}\` (${s.timer.nextReconnectAt})`);
        } else if (s.timer.reconnectAfter) {
          lines.push(`🔁 Reconnect Rule: after \`${s.timer.reconnectAfter}\``);
        } else if (s.timer.reconnectAt) {
          lines.push(`🔁 Reconnect Rule: at \`${s.timer.reconnectAt}\` (${s.timer.timezone})`);
        }
      }
      if (s.lastDisconnectReason) {
        lines.push(`Last Disconnect: ${s.lastDisconnectReason}`);
      }
      if (s.lastError) {
        lines.push(`Last Error: ${s.lastError}`);
      }
      await ctx.reply(lines.join('\n'), { parse_mode: 'Markdown' });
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

    bot.command('build', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const args = (ctx.match || '').trim().split(/\s+/).filter(Boolean);
      const sub = (args[0] || 'status').toLowerCase();
      const builder = this.mcBot.builder;

      if (sub === 'materials' || sub === 'mats') {
        await ctx.reply(builder.getMaterialsText(30), { parse_mode: 'Markdown' });
        return;
      }

      if (sub === 'start') {
        let origin = null;
        if (args.length >= 4 && args.slice(1, 4).every((n) => /^-?\d+$/.test(n))) {
          origin = new Vec3(
            Number.parseInt(args[1], 10),
            Number.parseInt(args[2], 10),
            Number.parseInt(args[3], 10)
          );
        }
        const res = await builder.start(origin);
        if (!res.ok) {
          await ctx.reply(`⚠️ ${res.error}`, { parse_mode: 'Markdown' });
        }
        return;
      }

      if (sub === 'pause') {
        const res = builder.pause();
        if (!res.ok) await ctx.reply(`⚠️ ${res.error}`);
        return;
      }

      if (sub === 'resume') {
        const res = await builder.resume();
        if (!res.ok) await ctx.reply(`⚠️ ${res.error}`);
        return;
      }

      if (sub === 'stop' || sub === 'cancel') {
        const res = builder.stop();
        if (!res.ok) await ctx.reply(`⚠️ ${res.error}`);
        return;
      }

      if (sub === 'cleanup' || sub === 'scaffolds') {
        const res = await builder.cleanupScaffolds();
        if (!res.ok) {
          await ctx.reply(`⚠️ ${res.error}`);
        } else {
          await ctx.reply(`🧹 Removed **${res.removed}** temporary scaffold(s) (remaining: ${res.remaining}).`, {
            parse_mode: 'Markdown',
          });
        }
        return;
      }

      // Default: /build or /build status
      const st = builder.getStatus();
      if (!st.loaded) {
        await ctx.reply(
          [
            '🏗 *No `.litematic` loaded yet.*',
            '',
            'Send any `.litematic` file directly to this Telegram chat to load it and see the required materials list.',
            '',
            '*Commands:* `/build start [x y z]`, `/build materials`, `/build status`, `/build pause`, `/build resume`, `/build stop`, `/build cleanup`',
          ].join('\n'),
          { parse_mode: 'Markdown' }
        );
        return;
      }
      const lines = [
        `🏗 *Build Status:* \`${st.state.toUpperCase()}\` (phase: \`${st.phase}\`)`,
        `Schematic: \`${st.name}\``,
        `Size: \`${st.size.x}×${st.size.y}×${st.size.z}\``,
        `Progress: **${st.progressPct}%** (${st.processed}/${st.totalBlocks})`,
        `Placed: **${st.placedCount}** | Skipped: **${st.skippedCount}** | Scaffolds: **${st.activeScaffolds}**`,
      ];
      if (st.origin) {
        lines.push(`Origin: \`${st.origin.x}, ${st.origin.y}, ${st.origin.z}\``);
      }
      if (st.elapsed) {
        lines.push(`Elapsed: \`${st.elapsed}\``);
      }
      lines.push('', 'Commands: `/build start [x y z]`, `/build materials`, `/build pause`, `/build resume`, `/build stop`, `/build cleanup`');
      await ctx.reply(lines.join('\n'), { parse_mode: 'Markdown' });
    });

    bot.command(['otp', 'web', 'loginweb'], async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      if (!this.auth) {
        await ctx.reply('⚠️ Web OTP manager is not enabled.');
        return;
      }
      const { code, expiresInSec } = this.auth.generateOtp();
      await ctx.reply(
        [
          `🔐 *Web Studio Login OTP:* \`${code}\``,
          `Expires in **${Math.round(expiresInSec / 60)} minutes** (single use).`,
          'Enter this code on your bot website URL to open the 2D/3D Builder Studio.',
        ].join('\n'),
        { parse_mode: 'Markdown' }
      );
    });

    bot.command('claim', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const args = (ctx.match || '').trim().split(/\s+/).filter(Boolean);
      const sub = (args[0] || '').toLowerCase();

      if (sub === 'clear' || sub === 'off') {
        this.config.update({ claimBounds: null });
        await ctx.reply('✅ Land claim bounds cleared (chat deny detection still active).');
        return;
      }

      if (sub === 'check') {
        const check = this.mcBot.builder.checkClaim();
        await ctx.reply(formatClaimReport(check), { parse_mode: 'Markdown' });
        return;
      }

      if (args.length === 4 && args.every((n) => /^-?\d+$/.test(n))) {
        const bounds = normalizeBounds({
          x1: Number.parseInt(args[0], 10),
          z1: Number.parseInt(args[1], 10),
          x2: Number.parseInt(args[2], 10),
          z2: Number.parseInt(args[3], 10),
        });
        this.config.update({ claimBounds: bounds });
        const check = this.mcBot.builder.checkClaim();
        const extra = this.mcBot.builder.schematic && this.mcBot.builder.origin
          ? `\n\n${formatClaimReport(check)}`
          : '';
        await ctx.reply(
          `✅ Land claim bounds saved: \`${bounds.minX}, ${bounds.minZ}\` → \`${bounds.maxX}, ${bounds.maxZ}\`${extra}`,
          { parse_mode: 'Markdown' }
        );
        return;
      }

      const cur = this.config.state.claimBounds;
      const status = cur
        ? `Current claim: \`${cur.minX}, ${cur.minZ}\` → \`${cur.maxX}, ${cur.maxZ}\``
        : 'No land claim bounds set yet.';
      await ctx.reply(
        [
          `🛡 *Land Claim Guard*`,
          status,
          '',
          'Usage:',
          '`/claim <x1> <z1> <x2> <z2>` — set claimed rectangle',
          '`/claim check` — check if loaded build fits inside claim',
          '`/claim clear` — remove bounds',
        ].join('\n'),
        { parse_mode: 'Markdown' }
      );
    });

    bot.command('bypassclaim', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const arg = (ctx.match || '').trim().toLowerCase();
      if (arg === 'on') {
        this.config.update({ bypassClaim: true });
        await ctx.reply(
          '⚠️ Claim bypass turned *ON* — bot can now build on free/unclaimed land (and outside configured claim bounds). Server claim-deny protection messages still pause safely if you hit another player\'s claim.',
          { parse_mode: 'Markdown' }
        );
      } else if (arg === 'off') {
        this.config.update({ bypassClaim: false });
        await ctx.reply('🛡 Claim bypass turned *OFF* — strict land claim bounds check restored.', {
          parse_mode: 'Markdown',
        });
      } else {
        await ctx.reply(
          `Claim bypass is currently *${this.config.state.bypassClaim ? 'ON' : 'OFF'}*.\nUse \`/bypassclaim on\` to build on free/unclaimed land, or \`/bypassclaim off\` to enforce claim bounds.`,
          { parse_mode: 'Markdown' }
        );
      }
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

    bot.on('message:document', async (ctx) => {
      if (!this._checkAuth(ctx)) return;
      const doc = ctx.message.document;
      if (!doc || !doc.file_name) return;

      const lower = doc.file_name.toLowerCase();
      if (!lower.endsWith('.litematic')) {
        return;
      }

      if (doc.file_size && doc.file_size > 15 * 1024 * 1024) {
        await ctx.reply('⚠️ `.litematic` file is too large (max 15 MB).', { parse_mode: 'Markdown' });
        return;
      }

      try {
        await ctx.reply(`📥 Downloading & parsing \`${doc.file_name}\`...`, { parse_mode: 'Markdown' });
        const fileInfo = await ctx.api.getFile(doc.file_id);
        const token = this.config.state.telegramToken;
        const url = `https://api.telegram.org/file/bot${token}/${fileInfo.file_path}`;
        const resp = await fetch(url);
        if (!resp.ok) {
          throw new Error(`Telegram download failed (HTTP ${resp.status})`);
        }
        const arrayBuf = await resp.arrayBuffer();
        const buffer = Buffer.from(arrayBuf);

        const parsed = await this.mcBot.builder.loadBuffer(buffer, doc.file_name);
        const summary = [
          `✅ *Loaded:* \`${parsed.name}\``,
          this.mcBot.builder.getMaterialsText(25),
          '',
          'Put materials (plus `scaffolding`, `dirt`, or `cobblestone` for tall builds) in nearby chests, then send `/build start` (or `/build start <x> <y> <z>`).',
        ];
        if (parsed.totalBlocks > 25000) {
          summary.push('⚠️ _Large build (>25k blocks) — consider running on a host with >512 MB RAM if needed._');
        }
        await ctx.reply(summary.join('\n'), { parse_mode: 'Markdown' });
      } catch (err) {
        console.error('[Telegram] Failed to load .litematic:', err.message);
        await ctx.reply(`❌ Failed to load \`.litematic\`: ${err.message}`, { parse_mode: 'Markdown' });
      }
    });

    bot.on('message:text', async (ctx) => {
      const text = (ctx.message.text || '').trim();
      if (!text || text.startsWith('/')) return;
      if (!this._checkAuth(ctx)) return;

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
