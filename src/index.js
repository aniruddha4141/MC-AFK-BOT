const { createConfig } = require('./config');
const { MinecraftAfkBot } = require('./minecraftBot');
const { TelegramBridge } = require('./telegramBridge');
const { startHealthServer } = require('./healthServer');
const { OtpAuthManager } = require('./authManager');

function main() {
  const config = createConfig();
  const auth = new OtpAuthManager();
  const mcBot = new MinecraftAfkBot(config);
  const telegram = new TelegramBridge({ config, mcBot, auth });

  const server = startHealthServer({
    port: config.state.port,
    getStatus: () => mcBot.getStatus(),
    auth,
    mcBot,
    config,
  });

  telegram.start();

  if (config.state.autoJoinOnStart && config.state.mcHost && config.state.mcUsername) {
    mcBot.connect();
  } else {
    console.log('[Main] Standby mode — bot will not auto-join. Send /connect in Telegram (or click Reconnect on the Web Settings Dashboard) to join.');
  }

  const shutdown = (signal) => {
    console.log(`[Main] Received ${signal}, shutting down...`);
    mcBot.disconnect();
    telegram.stop();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  process.on('unhandledRejection', (reason) => {
    console.error('[Main] Unhandled rejection:', reason && reason.message ? reason.message : reason);
  });
}

main();
