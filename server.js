/* =========================================================
   KARAOKE QR — Servidor (sin dependencias)
   =========================================================
   - Sirve la app del celular (/) y la pantalla del DJ/TV (/pantalla)
   - Busca canciones en YouTube (sin clave; opcional YOUTUBE_API_KEY)
   - Sincroniza la cola en vivo entre todos los dispositivos

   Uso:    node server.js
   PIN:    set DJ_PIN=5678 && node server.js   (por defecto 1234)
   Puerto: set PORT=3000 && node server.js    (por defecto 8080)
   ========================================================= */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT) || 8080;
const DJ_PIN = String(process.env.DJ_PIN || '1234');
const YT_KEY = process.env.YOUTUBE_API_KEY || '';
const IS_CLOUD = Boolean(process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || process.env.FLY_APP_NAME || process.env.NODE_ENV === 'production');
const MAX_QUEUE = 300;
const MAX_SSE_CLIENTS = 500;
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
  '.ico': 'image/x-icon'
};

// ---------------- Cola persistente ----------------
// Canción: { id, table, singer, videoId, title, channel, duration, status, createdAt }
// status: waiting | playing | done
let queue = [];
try {
  queue = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  if (!Array.isArray(queue) || queue.some((s) => !s.videoId)) queue = [];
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
setInterval(() => {
  for (const res of clients) res.write(': ping\n\n');
}, 25000);

// ---------------- Búsqueda en YouTube ----------------
const searchCache = new Map(); // q -> { at, results }

async function searchYouTube(query) {
  const q = /karaoke/i.test(query) ? query : `${query} karaoke`;
  const key = q.toLowerCase();
  const cached = searchCache.get(key);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.results;

  const results = YT_KEY ? await searchWithApi(q) : await searchWithPage(q);
  searchCache.set(key, { at: Date.now(), results });
  if (searchCache.size > 500) searchCache.delete(searchCache.keys().next().value);
  return results;
}

// Sin clave: lee la página de resultados de YouTube
async function searchWithPage(q) {
  const url = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q) + '&sp=EgIQAQ%253D%253D&hl=es';
  const r = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
      'Accept-Language': 'es-ES,es;q=0.9',
      Cookie: 'CONSENT=YES+1; SOCS=CAI'
    },
    signal: AbortSignal.timeout(8000)
  });
  if (!r.ok) throw new Error('YouTube respondió ' + r.status);
  const html = await r.text();
  const m = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
  if (!m) throw new Error('No se pudo leer YouTube');
  const data = JSON.parse(m[1]);
  const out = [];
  (function walk(o) {
    if (!o || typeof o !== 'object' || out.length >= 15) return;
    if (o.videoRenderer) {
      const v = o.videoRenderer;
      if (v.videoId && v.lengthText) {
        out.push({
          videoId: v.videoId,
          title: v.title?.runs?.map((x) => x.text).join('') || '',
          channel: v.ownerText?.runs?.[0]?.text || '',
          duration: v.lengthText?.simpleText || ''
        });
      }
      return;
    }
    for (const k in o) walk(o[k]);
  })(data);
  return out;
}

// Con clave oficial (opcional): YOUTUBE_API_KEY
async function searchWithApi(q) {
  const url = 'https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=15&q=' +
    encodeURIComponent(q) + '&key=' + encodeURIComponent(YT_KEY);
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('YouTube API respondió ' + r.status);
  const data = await r.json();
  return (data.items || []).map((it) => ({
    videoId: it.id.videoId,
    title: decodeEntities(it.snippet.title),
    channel: decodeEntities(it.snippet.channelTitle),
    duration: ''
  }));
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

// ---------------- Utilidades ----------------
function getLanIps() {
  const ips = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) ips.push(ni.address);
    }
  }
  const score = (ip) => (ip.startsWith('192.168.') ? 3 : ip.startsWith('10.') ? 2 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 1 : 0);
  return ips.sort((a, b) => score(b) - score(a));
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

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  return (fwd ? String(fwd).split(',')[0] : req.socket.remoteAddress || '').trim();
}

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

// Pasa a la siguiente canción en espera (orden de pedido)
function playNext() {
  queue.forEach((s) => { if (s.status === 'playing') s.status = 'done'; });
  const next = queue.find((s) => s.status === 'waiting');
  if (next) next.status = 'playing';
  // Guardar solo las últimas 50 cantadas
  const done = queue.filter((s) => s.status === 'done');
  if (done.length > 50) {
    const drop = new Set(done.slice(0, done.length - 50).map((s) => s.id));
    queue = queue.filter((s) => !drop.has(s.id));
  }
  return next || null;
}

// ---------------- API ----------------
async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const method = req.method;

  if (method === 'GET' && parts[1] === 'health') return sendJson(res, 200, { ok: true });
  if (method === 'GET' && parts[1] === 'queue') return sendJson(res, 200, queue);

  if (method === 'GET' && parts[1] === 'info') {
    const ips = IS_CLOUD ? [] : getLanIps();
    return sendJson(res, 200, { lanUrl: ips.length ? `http://${ips[0]}:${PORT}/` : null });
  }

  if (method === 'GET' && parts[1] === 'events') {
    if (clients.size >= MAX_SSE_CLIENTS) return sendJson(res, 503, { error: 'Demasiadas conexiones' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify(queue)}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  // Buscar en YouTube
  if (method === 'GET' && parts[1] === 'search') {
    const q = clip(url.searchParams.get('q'), 80);
    if (q.length < 2) return sendJson(res, 400, { error: 'Escribe al menos 2 letras' });
    if (rateLimited('search', clientIp(req), 30, 60 * 1000)) {
      return sendJson(res, 429, { error: 'Muchas búsquedas seguidas, espera un momento' });
    }
    try {
      return sendJson(res, 200, await searchYouTube(q));
    } catch (err) {
      console.error('Búsqueda falló:', err.message);
      return sendJson(res, 502, { error: 'No se pudo buscar en YouTube. Intenta de nuevo.' });
    }
  }

  // Pedir canción
  if (method === 'POST' && parts[1] === 'songs' && parts.length === 2) {
    if (rateLimited('song', clientIp(req), 5, 60 * 1000)) {
      return sendJson(res, 429, { error: 'Demasiados pedidos seguidos. Espera un minuto 🙂' });
    }
    if (queue.filter((s) => s.status === 'waiting').length >= MAX_QUEUE) {
      return sendJson(res, 503, { error: 'La cola está llena. Intenta más tarde.' });
    }
    const b = await readBody(req);
    const videoId = clip(b.videoId, 11);
    const song = {
      id: 'song-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      table: clip(b.table, 24) || 'Sin mesa',
      singer: clip(b.singer, 30),
      videoId,
      title: clip(b.title, 120),
      channel: clip(b.channel, 60),
      duration: clip(b.duration, 10),
      status: 'waiting',
      createdAt: Date.now()
    };
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return sendJson(res, 400, { error: 'Video no válido' });
    if (!song.singer) return sendJson(res, 400, { error: 'Escribe tu nombre' });
    if (!song.title) return sendJson(res, 400, { error: 'Falta la canción' });
    queue.push(song);
    changed();
    return sendJson(res, 201, song);
  }

  // ---- Pantalla del DJ (requiere PIN) ----
  if (parts[1] === 'dj') {
    if (method !== 'POST') return sendJson(res, 405, { error: 'Método no permitido' });
    if (!isDj(req)) return sendJson(res, 401, { error: 'PIN incorrecto' });
    const action = parts[2];
    const b = await readBody(req);

    if (action === 'login') return sendJson(res, 200, { ok: true });

    if (action === 'next') {
      // fromId evita saltar dos canciones si hay dos pantallas abiertas
      const current = queue.find((s) => s.status === 'playing');
      // fromId: null = "solo si no suena nada"; id = "solo si sigue sonando esa"
      if ('fromId' in b && (current ? current.id : null) !== (b.fromId || null)) {
        return sendJson(res, 200, current || {});
      }
      const next = playNext();
      changed();
      return sendJson(res, 200, next || {});
    }

    const target = queue.find((s) => s.id === b.id);
    if (action === 'play') {
      if (!target) return sendJson(res, 404, { error: 'No existe' });
      queue.forEach((s) => { if (s.status === 'playing') s.status = 'done'; });
      target.status = 'playing';
      changed();
      return sendJson(res, 200, target);
    }
    if (action === 'delete') {
      queue = queue.filter((s) => s.id !== b.id);
      changed();
      return sendJson(res, 200, { ok: true });
    }
    if (action === 'up') {
      const waiting = queue.filter((s) => s.status === 'waiting');
      const i = target ? waiting.indexOf(target) : -1;
      if (i > 0) {
        const a = queue.indexOf(waiting[i - 1]);
        const c = queue.indexOf(target);
        [queue[a], queue[c]] = [queue[c], queue[a]];
        changed();
      }
      return sendJson(res, 200, { ok: true });
    }
    if (action === 'reset') {
      queue = [];
      changed();
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { error: 'Acción no encontrada' });
  }

  return sendJson(res, 404, { error: 'Ruta no encontrada' });
}

// ---------------- Archivos estáticos ----------------
const HIDDEN = ['package.json', 'render.yaml', 'readme.md', 'iniciar-karaoke.bat'];
function serveStatic(req, res, url) {
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { rel = '/'; }
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel === '/pantalla' || rel === '/dj') rel = '/pantalla.html';
  const filePath = path.normalize(path.join(ROOT, rel));
  const base = path.basename(filePath).toLowerCase();

  if (!filePath.startsWith(ROOT) || filePath.startsWith(DATA_DIR) || filePath === __filename ||
      HIDDEN.includes(base) || filePath.slice(ROOT.length).split(path.sep).some((p) => p.startsWith('.'))) {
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
  console.log('\n🎤  KARAOKE QR funcionando\n');
  console.log(`   Pantalla DJ / TV:  http://localhost:${PORT}/pantalla`);
  if (!IS_CLOUD) getLanIps().forEach((ip) => console.log(`   Celulares (WiFi):  http://${ip}:${PORT}/`));
  if (IS_CLOUD) {
    console.log(process.env.DJ_PIN ? '   PIN del DJ: configurado ✔' : '   ⚠ ATENCIÓN: define la variable DJ_PIN, se está usando 1234');
  } else {
    console.log(`\n   PIN del DJ:  ${DJ_PIN}`);
  }
  console.log('   Presiona Ctrl+C para detener.\n');
});
