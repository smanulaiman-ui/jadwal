#!/usr/bin/env node
/* Jadwal dev server: zero dependencies, plain Node (no build step).
 *   node scripts/serve.js            -> http://localhost:8000
 *   node scripts/serve.js 3000       -> another port
 * Also prints this PC's Wi-Fi address so a phone on the same network can open the app.
 * Files are sent with "no-cache" so edits show up on a normal reload. */
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');

const ROOT = path.resolve(__dirname, '..');
const PORT = +process.argv[2] || +process.env.PORT || 8000;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
};

http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { res.writeHead(400); return res.end(); }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache' });
    res.end(data);
  });
}).on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.log(`Port ${PORT} is already in use: Jadwal is probably already running at http://localhost:${PORT}`);
  else console.error(e);
  process.exit(1);
}).listen(PORT, '0.0.0.0', () => {
  console.log(`\n  Jadwal is running:\n`);
  console.log(`    App             http://localhost:${PORT}`);
  console.log(`    Phone emulator  http://localhost:${PORT}/emulator.html`);
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || [])
    if (a.family === 'IPv4' && !a.internal) console.log(`    Real phone      http://${a.address}:${PORT}   (same Wi-Fi; GPS/offline need https)`);
  console.log(`\n  Press Ctrl+C to stop.\n`);
});
