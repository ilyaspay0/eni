'use strict';
/* Serveur local (pour essais, ngrok ou hébergement classique). Lancer : npm start */
const http = require('http'), fs = require('fs'), path = require('path');
const { handle } = require('./lib/core');
const PUB = path.join(__dirname, 'public'), PORT = process.env.PORT || 3000;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };
http.createServer((req, res) => {
  if (req.url.startsWith('/api/')) return handle(req, res);
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  const f = path.join(PUB, path.normalize(p));
  if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end('Introuvable'); }
  res.setHeader('Content-Type', MIME[path.extname(f)] || 'application/octet-stream'); res.setHeader('Cache-Control', 'no-cache'); fs.createReadStream(f).pipe(res);
}).listen(PORT, () => console.log('e-ENSMR : http://localhost:' + PORT));
