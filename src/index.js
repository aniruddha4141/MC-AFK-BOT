const { createConfig } = require('./config');
const { MinecraftAfkBot } = require('./minecraftBot');
const { TelegramBridge } = require('./telegramBridge');
const { startHealthServer } = require('./healthServer');

function main() {
  const config = createConfig();
  const mcBot = new MinecraftAfkBot(config);
  const telegram = new TelegramBridge({ config, mcBot });

  const server = startHealthServer({
    port: config.state.port,
    getStatus: () => mcBot.getStatus(),
  });

  telegram.start();

  if (config.state.mcHost && config.state.mcUsername) {
    mcBot.connect();
  } else {
    console.log('[Main] Waiting for MC_HOST and MC_USERNAME (set in env or send /connect <ip> [port] [username] in Telegram).');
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
