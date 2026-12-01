'use strict';
// Rehearsal-only static server: serves the built front end and proxies /api and /uploads to the backend,
// so the browser sees a single origin (no CORS) exactly like a same-site deployment.
// Usage: node web-server.cjs <browser-dir> <port> <backend-origin>
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const [dir, port, backend] = process.argv.slice(2);
const root = path.resolve(dir), target = new URL(backend);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.txt': 'text/plain', '.xml': 'application/xml', '.woff2': 'font/woff2' };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://local');
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) {
    const upstream = http.request({ hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers: req.headers },
      (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('backend unavailable'); });
    return req.pipe(upstream);
  }
  let file = path.join(root, decodeURIComponent(url.pathname));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(Number(port), '127.0.0.1', () => console.log(`rehearsal web on http://localhost:${port} -> ${backend}`));
