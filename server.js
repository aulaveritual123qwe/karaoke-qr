// Servidor de Karaoke QR. Ejecutar con npm start.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const scrypt = require('node:util').promisify(crypto.scrypt);
const { defaults, validateSettings, current, waiting, resumeAt, arrange, advance } = require('./turnos');
const { hasBadWords } = require('./filtro');

const PORT = Number(process.env.PORT ?? 8080);
const PASSWORD = process.env.DJ_PASSWORD || (process.env.DJ_PIN || '').trim();
const USER = (process.env.DJ_USER || '').trim() || 'admin';
const YT_KEY = process.env.YOUTUBE_API_KEY || '';
const IS_CLOUD = Boolean(process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || process.env.FLY_APP_NAME || process.env.NODE_ENV === 'production');
const MAX_QUEUE = 300;
const MAX_SSE_CLIENTS = 500;
const ROOT = __dirname;
const DATA_DIR = process.env.KARAOKE_DATA_DIR || path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'queue.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const ADMIN_FILE = path.join(DATA_DIR, 'admin.json');
const GREETINGS_FILE = path.join(DATA_DIR, 'greetings.json');
const GREETING_ON_TV_MS = 30 * 60000;   // un saludo aprobado se ve 30 min en la TV
const GREETING_PENDING_MS = 2 * 3600000; // sin revisar, se descarta a las 2 h
const MAX_PENDING_GREETINGS = 100;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

// Escribir primero en un archivo temporal evita dejar JSON a medias.
function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function saveJson(file, data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

let admin = PASSWORD ? null : readJson(ADMIN_FILE, null);
let settings = validateSettings(readJson(SETTINGS_FILE, defaults));
let queue = arrange(readJson(DATA_FILE, []), settings);
let greetings = readJson(GREETINGS_FILE, []);

// Quita saludos vencidos. Devuelve true si cambió algo.
function pruneGreetings(now = Date.now()) {
  const before = greetings.length;
  greetings = greetings.filter(g => g.status === 'approved'
    ? now - g.approvedAt < GREETING_ON_TV_MS
    : now - g.createdAt < GREETING_PENDING_MS);
  return greetings.length !== before;
}
pruneGreetings();

const publicGreeting = ({ id, from, table, text }) => ({ id, from, table, text });

function publicSong({ owner, streak, resumeAt, position, ...song }) {
  return song;
}

// La lista pública no incluye los identificadores de los navegadores.
// Cada conexión recibe únicamente los IDs de sus propios pedidos.
const clients = new Map();
function broadcast(audience = clients) {
  const ids = new Map();
  for (const s of queue) {
    if (!s.owner) continue;
    if (!ids.has(s.owner)) ids.set(s.owner, []);
    ids.get(s.owner).push(s.id);
  }
  const state = { settings, resumeAt: resumeAt(queue), now: Date.now() };
  const onTv = greetings.filter(g => g.status === 'approved')
    .sort((a, b) => a.approvedAt - b.approvedAt).slice(-10).map(publicGreeting);
  const pending = greetings.filter(g => g.status === 'pending').map(publicGreeting);
  const payload = 'data: ' + JSON.stringify(queue.map(publicSong)) + '\n\n';
  for (const [res, { guest, token }] of audience) {
    const info = {
      ...state, myIds: ids.get(guest) || [], greetings: onTv,
      myGreetings: greetings.filter(g => g.owner === guest).map(g => ({ id: g.id, text: g.text, status: g.status }))
    };
    // Solo la cabina con sesión ve los saludos por aprobar.
    if (isDjToken(token)) info.pendingGreetings = pending;
    res.write('event: room\ndata: ' + JSON.stringify(info) + '\n\n' + payload);
  }
}

function changed() {
  saveJson(DATA_FILE, queue);
  broadcast();
}

function greetingsChanged() {
  pruneGreetings();
  saveJson(GREETINGS_FILE, greetings);
  broadcast();
}

setInterval(() => {
  if (pruneGreetings()) greetingsChanged();
}, 60000).unref();

setInterval(() => {
  for (const res of clients.keys()) res.write(': ping\n\n');
}, 25000).unref();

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
  req.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    req.on('error', reject);
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 20000) req.destroy();
    });
    req.on('end', () => {
      try {
        const body = JSON.parse(data);
        resolve(body && typeof body === 'object' ? body : {});
      } catch { resolve({}); }
    });
  });
}

const clip = (v, n) => String(v ?? '').trim().slice(0, n);

function clientIp(req) {
  const fwd = IS_CLOUD && req.headers['x-forwarded-for'];
  return (fwd ? String(fwd).split(',').at(-1) : req.socket.remoteAddress || '').trim();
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
}, 60000).unref();

// ---------------- Sesiones ----------------
const sessions = new Map();
const randomId = () => crypto.randomBytes(32).toString('hex');
const tokenOf = (req, name) => (req.headers.cookie || '').split(/;\s*/)
  .find(pair => pair.startsWith(name + '='))?.slice(name.length + 1);

function setCookie(req, res, name, value, seconds) {
  const secure = req.socket.encrypted || (IS_CLOUD && req.headers['x-forwarded-proto'] === 'https');
  const cookie = name + '=' + value + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=' + seconds + (secure ? '; Secure' : '');
  res.setHeader('Set-Cookie', cookie);
}

function guestId(req, res) {
  let id = tokenOf(req, 'kq_guest');
  if (!/^[0-9a-f]{64}$/.test(id || '')) {
    id = randomId();
    setCookie(req, res, 'kq_guest', id, 30 * 86400);
  }
  return crypto.createHash('sha256').update(id).digest('hex');
}

function canSetup(req) {
  return !IS_CLOUD && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host);
}

function isDjToken(token) {
  const entry = token && sessions.get(token);
  return entry && entry.expires > Date.now() ? entry : null;
}

function session(req) {
  return isDjToken(tokenOf(req, 'kq_dj'));
}
setInterval(() => {
  for (const [key, entry] of sessions) if (entry.expires <= Date.now()) sessions.delete(key);
}, 60000).unref();

async function login(req, res, action, b) {
  const username = clip(b.username, 48);
  const password = typeof b.password === 'string' ? b.password : '';
  if (!username || !password || password.length > 128) return sendJson(res, 400, { error: 'Revisa el usuario y la contraseña.' });
  const ip = clientIp(req);
  if (rateLimited('login', ip, 10, 15 * 60000)) return sendJson(res, 429, { error: 'Demasiados intentos. Espera 15 minutos.' });
  if (action === 'setup') {
    if (PASSWORD || admin || !canSetup(req)) return sendJson(res, 403, { error: 'La creación de cuenta está desactivada.' });
    if (password.trim().length < 8) return sendJson(res, 400, { error: 'Usa al menos 8 caracteres.' });
    const salt = randomId();
    const hash = (await scrypt(password, salt, 64)).toString('hex');
    if (admin) return sendJson(res, 409, { error: 'Ya existe una cuenta.' });
    const account = { username, salt, hash };
    saveJson(ADMIN_FILE, account);
    admin = account;
  } else {
    const valid = PASSWORD ? username === USER && password === PASSWORD
      : admin && username === admin.username && crypto.timingSafeEqual(
        Buffer.from(admin.hash, 'hex'), await scrypt(password, admin.salt, 64));
    if (!valid) return sendJson(res, 401, { error: 'El usuario o la contraseña no coinciden.' });
  }
  buckets.delete('login|' + ip);
  const id = randomId();
  const ttl = 16 * 3600;
  sessions.delete(tokenOf(req, 'kq_dj'));
  sessions.set(id, { username, expires: Date.now() + ttl * 1000 });
  setCookie(req, res, 'kq_dj', id, ttl);
  return sendJson(res, 200, { username });
}

// ---------------- API ----------------
async function handleApi(req, res, url) {
  const route = url.pathname.slice(5);
  const method = req.method;
  if (method === 'POST') {
    const origin = req.headers.origin;
    if (origin && !['https://' + req.headers.host, 'http://' + req.headers.host].includes(origin)) {
      return sendJson(res, 403, { error: 'Origen no permitido.' });
    }
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
      return sendJson(res, 415, { error: 'Se requiere JSON.' });
    }
  }
  if (method === 'GET' && route === 'health') return sendJson(res, 200, { ok: true });
  if (method === 'GET' && route === 'queue') return sendJson(res, 200, queue.map(publicSong));
  if (method === 'GET' && route === 'info') {
    const ips = IS_CLOUD ? [] : getLanIps();
    return sendJson(res, 200, {
      lanUrl: ips.length ? 'http://' + ips[0] + ':' + server.address().port + '/' : null,
      username: session(req)?.username, settings,
      access: PASSWORD || admin ? 'login' : canSetup(req) ? 'setup' : 'unconfigured'
    });
  }
  if (method === 'GET' && route === 'events') {
    if (clients.size >= MAX_SSE_CLIENTS) return sendJson(res, 503, { error: 'Demasiadas conexiones' });
    const guest = guestId(req, res);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const client = { guest, token: tokenOf(req, 'kq_dj') };
    clients.set(res, client);
    broadcast([[res, client]]);
    res.on('close', () => clients.delete(res));
    return;
  }

  // Buscar en YouTube
  if (method === 'GET' && route === 'search') {
    const q = clip(url.searchParams.get('q'), 80);
    if (q.length < 2) return sendJson(res, 400, { error: 'Escribe al menos 2 letras' });
    if (rateLimited('search', guestId(req, res), 30, 60 * 1000)) {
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
  if (method === 'POST' && route === 'songs') {
    const guest = guestId(req, res);
    const b = await readBody(req);
    if (!settings.accepting) return sendJson(res, 409, { error: 'El local pausó los pedidos.' });
    const pending = waiting(queue);
    if (pending.length >= MAX_QUEUE) return sendJson(res, 503, { error: 'La cola está llena. Intenta más tarde.' });
    if (pending.filter(s => s.owner === guest).length >= settings.maxPending) {
      return sendJson(res, 409, { error: 'Alcanzaste tu límite. Podrás pedir cuando empiece tu siguiente canción.' });
    }
    if (rateLimited('song', guest, 25, 60000)) return sendJson(res, 429, { error: 'Espera un minuto antes de volver a pedir.' });
    const song = {
      id: crypto.randomUUID(), owner: guest,
      table: clip(b.table, 24), singer: clip(b.singer, 30),
      title: clip(b.title, 120), channel: clip(b.channel, 60),
      videoId: clip(b.videoId, 12), duration: clip(b.duration, 10),
      dedication: clip(b.dedication, 80),
      status: 'waiting', createdAt: Date.now()
    };
    if (!song.dedication) delete song.dedication;
    if (hasBadWords(song.singer) || hasBadWords(song.dedication)) {
      return sendJson(res, 400, { error: 'Tu nombre o dedicatoria tiene palabras no permitidas.' });
    }
    if (!/^[A-Za-z0-9_-]{11}$/.test(song.videoId)) return sendJson(res, 400, { error: 'Video no válido.' });
    if (!song.singer || !song.title) return sendJson(res, 400, { error: 'Falta el nombre o la canción.' });
    if (pending.some(s => s.owner === guest && s.videoId === song.videoId)) {
      return sendJson(res, 409, { error: 'Ya tienes esta canción en espera.' });
    }
    queue = arrange([...queue, song], settings);
    changed();
    return sendJson(res, 201, publicSong(song));
  }

  // Mandar saludo: queda esperando que el DJ lo apruebe
  if (method === 'POST' && route === 'greetings') {
    const guest = guestId(req, res);
    const b = await readBody(req);
    const g = {
      id: crypto.randomUUID(), owner: guest,
      from: clip(b.from, 30), table: clip(b.table, 24),
      text: clip(b.text, 80).replace(/\s+/g, ' '),
      status: 'pending', createdAt: Date.now()
    };
    if (!g.from) return sendJson(res, 400, { error: 'Escribe tu nombre.' });
    if (g.text.length < 3) return sendJson(res, 400, { error: 'Escribe tu saludo.' });
    if (hasBadWords(g.from) || hasBadWords(g.text)) return sendJson(res, 400, { error: 'Tu saludo tiene palabras no permitidas.' });
    pruneGreetings();
    const pending = greetings.filter(x => x.status === 'pending');
    if (pending.filter(x => x.owner === guest).length >= 2) {
      return sendJson(res, 409, { error: 'Ya tienes saludos esperando. Espera a que el DJ los revise.' });
    }
    if (pending.length >= MAX_PENDING_GREETINGS) return sendJson(res, 503, { error: 'Hay muchos saludos. Intenta en un rato.' });
    if (rateLimited('greeting', guest, 4, 5 * 60000)) return sendJson(res, 429, { error: 'Espera unos minutos antes de mandar otro saludo.' });
    greetings.push(g);
    greetingsChanged();
    return sendJson(res, 201, { id: g.id, text: g.text, status: g.status });
  }

  if (route.startsWith('dj/')) {
    if (method !== 'POST') return sendJson(res, 405, { error: 'Método no permitido.' });
    const action = route.slice(3);
    const b = await readBody(req);
    if (action === 'login' || action === 'setup') return login(req, res, action, b);
    if (!session(req)) return sendJson(res, 401, { error: 'Inicia sesión en la cabina.' });
    if (action === 'logout') {
      sessions.delete(tokenOf(req, 'kq_dj'));
      setCookie(req, res, 'kq_dj', '', 0);
      return sendJson(res, 200, { ok: true });
    }
    if (action === 'settings') {
      let next;
      try { next = validateSettings(b); }
      catch (err) { return sendJson(res, 400, { error: err.message }); }
      saveJson(SETTINGS_FILE, next);
      settings = next;
      queue = arrange(queue, settings);
      changed();
      return sendJson(res, 200, settings);
    }
    if (action === 'greeting-approve' || action === 'greeting-delete') {
      const g = greetings.find(x => x.id === b.id);
      if (!g) return sendJson(res, 404, { error: 'Ese saludo ya no está.' });
      if (action === 'greeting-delete') greetings = greetings.filter(x => x !== g);
      else if (g.status === 'pending') Object.assign(g, { status: 'approved', approvedAt: Date.now() });
      greetingsChanged();
      return sendJson(res, 200, { ok: true });
    }
    if (['next', 'finish', 'auto'].includes(action)) {
      const cur = current(queue);
      // Otra pantalla puede haber avanzado mientras viajaba este evento.
      if ((cur?.id ?? null) !== b.fromId || (action === 'finish' && !cur)
          || (action === 'auto' && (cur || resumeAt(queue) > Date.now()))) {
        return sendJson(res, 200, { skipped: true });
      }
      queue = advance(queue, settings, { finish: action === 'finish' });
    } else if (['play', 'up', 'delete'].includes(action)) {
      const pending = waiting(queue);
      const index = pending.findIndex(s => s.id === b.id);
      if (index < 0) return sendJson(res, 404, { error: 'La canción ya no está en espera.' });
      if (action === 'play') queue = advance(queue, settings, { target: pending[index] });
      if (action === 'delete') {
        queue = arrange(queue.filter(s => s.id !== b.id), settings);
        if (!waiting(queue).length) queue.forEach(s => delete s.resumeAt);
      }
      if (action === 'up' && index > 0) {
        const song = pending[index];
        if (pending[index - 1].position != null) pending[index - 1].position = index;
        song.position = index - 1;
        queue = arrange(queue, settings);
      }
    } else if (action === 'reset') {
      queue = [];
    } else {
      return sendJson(res, 404, { error: 'Acción no encontrada.' });
    }
    changed();
    return sendJson(res, 200, { ok: true });
  }
  return sendJson(res, 404, { error: 'Ruta no encontrada.' });
}

// ---------------- Archivos públicos ----------------
function serveStatic(req, res, url) {
  let rel = url.pathname;
  if (rel === '/') rel = '/index.html';
  if (rel === '/pantalla' || rel === '/dj') rel = '/pantalla.html';
  if (!/^\/(?:index\.html|pantalla\.html|manifest(?:-pantalla)?\.json|sw\.js|qr-carta\.png|css\/styles\.css|js\/(?:app|pantalla)\.js|icons\/[\w-]+\.(?:png|svg|ico))$/.test(rel)) {
    res.writeHead(404);
    return res.end('No encontrado');
  }
  if (rel === '/index.html') guestId(req, res);
  const filePath = path.join(ROOT, rel);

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
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch { return sendJson(res, 400, { error: 'Dirección no válida.' }); }
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch((err) => {
      console.error(err);
      sendJson(res, 500, { error: 'Error interno' });
    });
  } else {
    serveStatic(req, res, url);
  }
});

if (require.main === module) {
  server.listen(PORT, process.env.HOST || '0.0.0.0', () => {
    const port = server.address().port;
    console.log('\nKaraoke QR · http://localhost:' + port + '/pantalla');
    if (process.platform === 'win32' && process.argv.includes('--abrir') && !IS_CLOUD) {
      require('node:child_process').execFile('explorer.exe', ['http://localhost:' + port + '/pantalla']);
    }
    if (!IS_CLOUD) getLanIps().forEach(ip => console.log('Celulares (WiFi): http://' + ip + ':' + port + '/'));
    if (!admin && !PASSWORD) console.log(IS_CLOUD
      ? 'Configura DJ_USER y DJ_PASSWORD para habilitar la cabina.'
      : 'Crea la cuenta del encargado desde localhost en esta PC.');
  });
}
module.exports = server;
