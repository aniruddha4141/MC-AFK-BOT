const http = require('http');

function startHealthServer({ port, getStatus }) {
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    if (urlPath === '/' || urlPath === '/health' || urlPath === '/status') {
      const status = getStatus();
      const body = JSON.stringify(
        {
          ok: true,
          service: 'minecraft-afk-telegram-bot',
          timestamp: new Date().toISOString(),
          bot: status,
        },
        null,
        2
      );
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(body);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`[Health] HTTP server listening on port ${port}`);
  });

  return server;
}

module.exports = { startHealthServer };
