const { Bot, InputFile } = require('grammy');
const { parseHostPort } = require('./config');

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

class TelegramBridge {
  constructor({ config, mcBot }) {
    this.config = config;
    this.mcBot = mcBot;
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
        `Chat Forwarding: ${s.chatForwarding ? 'ON' : 'OFF'}`,
      ];
      if (s.connected) {
        lines.push(`Health: ${s.health ?? '?'} | Food: ${s.food ?? '?'} | Players: ${s.playerCount}`);
        if (s.position) {
          lines.push(`Position: \`${s.position.x}, ${s.position.y}, ${s.position.z}\``);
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
        await ctx.reply('🔇 Server chat forwarding turned *OFF*.', { parse_mode: 'Markdown' });
      } else {
        await ctx.reply(
          `Chat forwarding is currently *${this.config.state.chatForwarding ? 'ON' : 'OFF'}*.\nUse \`/chat on\` or \`/chat off\`.`,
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
      if (!this.config.state.chatForwarding) return;
      if (!this.getAuthorizedChatId()) return;
      this.chatQueue.push(line);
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

module.exports = { TelegramBridge };
