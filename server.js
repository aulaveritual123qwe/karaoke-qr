/* =========================================================
   KARAOKE STAR QR — Servidor local (sin dependencias)
   =========================================================
   Sirve la app y sincroniza la cola entre TODOS los
   celulares conectados al mismo WiFi y la PC del DJ.

   Uso:   node server.js
   PIN:   set DJ_PIN=5678 && node server.js   (por defecto 1234)
   Puerto: set PORT=3000 && node server.js    (por defecto 8080)
   ========================================================= */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT) || 8080;
const DJ_PIN = String(process.env.DJ_PIN || '1234');
const IS_CLOUD = Boolean(process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || process.env.FLY_APP_NAME || process.env.NODE_ENV === 'production');
const MAX_QUEUE = 300;        // canciones máximas activas en la cola
const MAX_SSE_CLIENTS = 500;  // celulares conectados a la vez
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'queue.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json'
};

// ---------------- Estado persistente ----------------
let queue = [];
try {
  queue = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  if (!Array.isArray(queue)) queue = [];
} catch {
  queue = [];
}

let saveTimer;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFile(DATA_FILE, JSON.stringify(queue, null, 2), (err) => {
      if (err) console.error('No se pudo guardar la cola:', err.message);
    });
  }, 200);
}

// ---------------- Tiempo real (Server-Sent Events) ----------------
const clients = new Set();
function broadcast() {
  const payload = `data: ${JSON.stringify(queue)}\n\n`;
  for (const res of clients) res.write(payload);
}
function changed() {
  persist();
  broadcast();
}
// Mantener vivas las conexiones (proxies / celulares)
setInterval(() => {
  for (const res of clients) res.write(': ping\n\n');
}, 25000);

// ---------------- Utilidades ----------------
function getLanIps() {
  const ips = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) ips.push(ni.address);
    }
  }
  // Priorizar redes domésticas típicas (192.168.x.x / 10.x.x.x)
  return ips.sort((a, b) => score(b) - score(a));
  function score(ip) {
    if (ip.startsWith('192.168.')) return 3;
    if (ip.startsWith('10.')) return 2;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 1;
    return 0;
  }
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 20000) req.destroy();
    });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); }
    });
  });
}

const clip = (v, n) => String(v ?? '').trim().slice(0, n);

// IP real del cliente (detrás del proxy de Render/Railway)
function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  return (fwd ? String(fwd).split(',')[0] : req.socket.remoteAddress || '').trim();
}

// Límite simple por IP: máx. `limit` acciones cada `windowMs`
const buckets = new Map();
function rateLimited(kind, ip, limit, windowMs) {
  const key = kind + '|' + ip;
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || now > b.reset) {
    buckets.set(key, { count: 1, reset: now + windowMs });
    return false;
  }
  b.count++;
  return b.count > limit;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k);
}, 60000);

// PIN: tras 8 intentos fallidos en 15 min, esa IP queda bloqueada un rato
const pinFails = new Map();
function isDj(req) {
  const ip = clientIp(req);
  const f = pinFails.get(ip);
  if (f && f.count >= 8 && Date.now() < f.until) return false;
  if (req.headers['x-dj-pin'] === DJ_PIN) {
    pinFails.delete(ip);
    return true;
  }
  const entry = f && Date.now() < f.until ? f : { count: 0, until: 0 };
  entry.count++;
  entry.until = Date.now() + 15 * 60 * 1000;
  pinFails.set(ip, entry);
  return false;
}

// ---------------- API ----------------
async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const method = req.method;

  if (method === 'GET' && parts[1] === 'queue') return sendJson(res, 200, queue);
  if (method === 'GET' && parts[1] === 'health') return sendJson(res, 200, { ok: true });

  if (method === 'GET' && parts[1] === 'info') {
    const ips = IS_CLOUD ? [] : getLanIps();
    return sendJson(res, 200, {
      lanUrl: ips.length ? `http://${ips[0]}:${PORT}/` : null,
      lanIps: ips,
      port: PORT
    });
  }

  if (method === 'GET' && parts[1] === 'events') {
    if (clients.size >= MAX_SSE_CLIENTS) return sendJson(res, 503, { error: 'Demasiadas conexiones' });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive'
    });
    res.write(`data: ${JSON.stringify(queue)}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  // Nuevo pedido de canción
  if (method === 'POST' && parts[1] === 'songs' && parts.length === 2) {
    if (rateLimited('song', clientIp(req), 6, 60 * 1000)) {
      return sendJson(res, 429, { error: 'Demasiados pedidos seguidos. Espera un minuto 🙂' });
    }
    if (queue.filter((s) => s.status !== 'done').length >= MAX_QUEUE) {
      return sendJson(res, 503, { error: 'La cola está llena. Intenta más tarde.' });
    }
    const b = await readBody(req);
    const song = {
      id: 'song-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      table: clip(b.table, 24) || 'Mesa General',
      singer: clip(b.singer, 40),
      title: clip(b.title, 70),
      artist: clip(b.artist, 60),
      genre: clip(b.genre, 20) || 'Otro',
      key: clip(b.key, 20) || 'Original',
      note: clip(b.note, 90),
      status: 'waiting',
      claps: 1,
      createdAt: Date.now()
    };
    if (!song.singer || !song.title || !song.artist) {
      return sendJson(res, 400, { error: 'Faltan nombre, canción o artista' });
    }
    queue.push(song);
    changed();
    return sendJson(res, 201, song);
  }

  // Aplausos
  if (method === 'POST' && parts[1] === 'songs' && parts[3] === 'clap') {
    if (rateLimited('clap', clientIp(req), 30, 60 * 1000)) {
      return sendJson(res, 429, { error: 'Muchos aplausos 😄 espera un momento' });
    }
    const song = queue.find((s) => s.id === parts[2]);
    if (!song) return sendJson(res, 404, { error: 'No existe' });
    song.claps = (song.claps || 0) + 1;
    changed();
    return sendJson(res, 200, song);
  }

  // ---- Acciones del DJ (requieren PIN) ----
  if (parts[1] === 'dj') {
    if (method === 'POST' && parts[2] === 'login') {
      return isDj(req) ? sendJson(res, 200, { ok: true }) : sendJson(res, 401, { error: 'PIN incorrecto' });
    }
    if (!isDj(req)) return sendJson(res, 401, { error: 'PIN incorrecto o demasiados intentos' });

    const action = parts[2];
    const id = parts[3];
    if (method === 'POST' && action === 'play') {
      const target = queue.find((s) => s.id === id);
      if (!target) return sendJson(res, 404, { error: 'No existe' });
      queue.forEach((s) => { if (s.status === 'playing') s.status = 'done'; });
      target.status = 'playing';
      changed();
      return sendJson(res, 200, target);
    }
    if (method === 'POST' && action === 'done') {
      const target = queue.find((s) => s.id === id);
      if (target) target.status = 'done';
      changed();
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'POST' && action === 'delete') {
      queue = queue.filter((s) => s.id !== id);
      changed();
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'POST' && action === 'clear-done') {
      queue = queue.filter((s) => s.status !== 'done');
      changed();
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'POST' && action === 'reset') {
      queue = [];
      changed();
      return sendJson(res, 200, { ok: true });
    }
  }

  return sendJson(res, 404, { error: 'Ruta no encontrada' });
}

// ---------------- Archivos estáticos ----------------
function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(ROOT, rel));

  // Evitar salir de la carpeta y no exponer datos ni el servidor
  const base = path.basename(filePath).toLowerCase();
  const hidden = ['package.json', 'render.yaml', 'readme.md', 'iniciar-karaoke.bat'].includes(base) || base.startsWith('.');
  if (!filePath.startsWith(ROOT) || filePath.startsWith(DATA_DIR) || filePath === __filename || hidden) {
    res.writeHead(403);
    return res.end('Prohibido');
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('No encontrado');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch((err) => {
      console.error(err);
      sendJson(res, 500, { error: 'Error interno' });
    });
  } else {
    serveStatic(req, res, url);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  const ips = getLanIps();
  console.log('\n🎤  KARAOKE QR funcionando\n');
  console.log(`   En esta PC:        http://localhost:${PORT}/`);
  if (!IS_CLOUD) ips.forEach((ip) => console.log(`   Celulares (WiFi):  http://${ip}:${PORT}/`));
  if (IS_CLOUD) {
    console.log(process.env.DJ_PIN ? '   PIN de Cabina DJ: configurado ✔' : '   ⚠ ATENCIÓN: define la variable DJ_PIN, se está usando 1234');
  } else {
    console.log(`\n   PIN de Cabina DJ:  ${DJ_PIN}`);
  }
  console.log('   Presiona Ctrl+C para detener.\n');
});
