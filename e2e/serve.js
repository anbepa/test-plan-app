// Sirve la app compilada (dist) y reenvía /api a la API local (dist-api/server/index.js).
// Solo para pruebas E2E en local o en el agente de Copilot. No se usa en Vercel.
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.E2E_PORT || 4300);
const API_PORT = Number(process.env.E2E_API_PORT || 3000);
// Opcional: reenviar /api a un backend ya desplegado (p. ej. un preview) en vez de la API local.
const UPSTREAM = process.env.E2E_API_UPSTREAM ? new URL(process.env.E2E_API_UPSTREAM) : null;
const ROOT = path.resolve(__dirname, '..', 'dist', 'test-plan-app', 'browser');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain',
};

function proxyApi(req, res) {
  const target = UPSTREAM
    ? { lib: https, host: UPSTREAM.hostname, port: UPSTREAM.port || 443 }
    : { lib: http, host: '127.0.0.1', port: API_PORT };
  const headers = UPSTREAM ? { ...req.headers, host: UPSTREAM.hostname } : req.headers;
  const upstream = target.lib.request(
    { host: target.host, port: target.port, path: req.url, method: req.method, headers },
    (up) => {
      res.writeHead(up.statusCode || 502, up.headers);
      up.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'API local no disponible' }));
  });
  req.pipe(upstream);
}

function serveStatic(req, res) {
  const clean = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = path.join(ROOT, clean);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(ROOT, 'index.html');
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

http
  .createServer((req, res) => (req.url.startsWith('/api/') ? proxyApi(req, res) : serveStatic(req, res)))
  .listen(PORT, () => console.log(`E2E: app en http://localhost:${PORT} (API → ${UPSTREAM ? UPSTREAM.origin : ':' + API_PORT})`));
