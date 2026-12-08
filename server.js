// 簡易ローカルサーバー:  node server.js  →  http://localhost:8080
// (index.html を直接ダブルクリックで開いても遊べます。これは任意です)
const http = require('http'), fs = require('fs'), path = require('path');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const port = +process.env.PORT || 8080;
http.createServer((req, res) => {
  const name = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
  const file = path.join(__dirname, path.basename(name));
  if (!TYPES[path.extname(file)]) { res.writeHead(404); res.end('not found'); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-store' });
    res.end(data);
  });
}).listen(port, () => console.log('分身将棋: http://localhost:' + port));
