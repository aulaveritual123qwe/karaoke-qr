/* =========================================================
   KARAOKE STAR QR — Lógica Principal de la PWA
   =========================================================
   Fácil de personalizar y mejorar:
   - Cambia DJ_PIN para el acceso de cabina.
   - Agrega canciones en POPULAR_CATALOG.
   - Conecta Firebase / Supabase en saveQueue() y loadQueue()
     para sincronizar en tiempo real entre múltiples celulares.
   ========================================================= */

const DJ_PIN = '1234';
const STORAGE_KEYS = {
  QUEUE: 'karaoke_qr_queue_v1',
  TABLE: 'karaoke_qr_table_v1',
  SINGER: 'karaoke_qr_singer_v1',
  MY_IDS: 'karaoke_qr_my_ids_v1'
};

const POPULAR_CATALOG = [
  { title: 'De Música Ligera', artist: 'Soda Stereo', genre: 'Rock' },
  { title: 'Lamento Boliviano', artist: 'Enanitos Verdes', genre: 'Rock' },
  { title: 'La Incondicional', artist: 'Luis Miguel', genre: 'Balada' },
  { title: 'Vivir Mi Vida', artist: 'Marc Anthony', genre: 'Salsa' },
  { title: 'Amor Prohibido', artist: 'Selena', genre: 'Cumbia' },
  { title: 'Bohemian Rhapsody', artist: 'Queen', genre: 'Clásicos' },
  { title: 'Persiana Americana', artist: 'Soda Stereo', genre: 'Rock' },
  { title: 'El Triste', artist: 'José José', genre: 'Balada' },
  { title: 'Oye Como Va', artist: 'Santana', genre: 'Salsa' },
  { title: 'Rosas', artist: 'La Oreja de Van Gogh', genre: 'Pop' },
  { title: 'Como la Flor', artist: 'Selena', genre: 'Cumbia' },
  { title: 'Livin’ on a Prayer', artist: 'Bon Jovi', genre: 'Clásicos' }
];

// Estado global
let state = {
  currentView: 'scan',
  table: localStorage.getItem(STORAGE_KEYS.TABLE) || '',
  queue: [],
  myIds: JSON.parse(localStorage.getItem(STORAGE_KEYS.MY_IDS) || '[]'),
  filter: 'all',
  djUnlocked: false,
  html5QrCode: null,
  isScanning: false,
  deferredPrompt: null,
  online: false,   // true cuando corre con server.js (sincroniza todos los celulares)
  djPin: '',
  lanUrl: null     // URL de la red WiFi para que los QR funcionen en los celulares
};

// Canal de sincronización en tiempo real entre pestañas del mismo navegador
const syncChannel = typeof BroadcastChannel !== 'undefined'
  ? new BroadcastChannel('karaoke_qr_sync')
  : null;

// ---------------------------------------------------------
// Inicialización
// ---------------------------------------------------------
document.addEventListener('DOMContentLoaded', async () => {
  registerServiceWorker();
  setupInstallPrompt();
  await connectServer();
  if (!state.online) loadQueue();
  checkUrlParams();
  bindEvents();
  renderCatalog();
  updateTableUI();
  renderAll();

  // Restaurar nombre de cantante guardado
  const savedSinger = localStorage.getItem(STORAGE_KEYS.SINGER);
  if (savedSinger) {
    document.getElementById('singerName').value = savedSinger;
  }
});

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('Service Worker no registrado (requiere HTTPS o localhost):', err);
    });
  }
}

function setupInstallPrompt() {
  const installBtn = document.getElementById('installBtn');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredPrompt = e;
    installBtn.classList.remove('hidden');
  });

  installBtn.addEventListener('click', async () => {
    if (!state.deferredPrompt) return;
    state.deferredPrompt.prompt();
    const { outcome } = await state.deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      showToast('¡Aplicación instalada con éxito!');
      installBtn.classList.add('hidden');
    }
    state.deferredPrompt = null;
  });
}

// Detecta ?mesa=Mesa%2004 al escanear un QR directamente desde la cámara del teléfono
function checkUrlParams() {
  const params = new URLSearchParams(window.location.search);
  const mesaParam = params.get('mesa') || params.get('table') || params.get('sala');
  if (mesaParam) {
    setActiveTable(mesaParam.trim(), true);
    switchView('request');
  }
}

// ---------------------------------------------------------
// Servidor local (server.js): sincroniza la cola entre todos
// los dispositivos de la misma red WiFi en tiempo real.
// Si no hay servidor, la app funciona sola con localStorage.
// ---------------------------------------------------------
async function connectServer() {
  try {
    const res = await fetch('./api/queue', { cache: 'no-store' });
    if (!res.ok) throw new Error('sin api');
    state.queue = await res.json();
    state.online = true;
  } catch {
    state.online = false;
    return;
  }

  fetch('./api/info', { cache: 'no-store' })
    .then((r) => r.json())
    .then((info) => { state.lanUrl = info.lanUrl; })
    .catch(() => {});

  const events = new EventSource('./api/events');
  events.onmessage = (ev) => {
    try {
      state.queue = JSON.parse(ev.data);
      renderAll();
    } catch {}
  };
}

async function api(path, body, { dj = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (dj) headers['x-dj-pin'] = state.djPin;
  const res = await fetch('./api/' + path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body || {})
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Error de conexión');
  return data;
}

// Ejecuta una acción en el servidor o, sin servidor, localmente
async function runAction(serverCall, localFn) {
  if (state.online) {
    try {
      return await serverCall();
    } catch (err) {
      showToast(err.message || 'Sin conexión con la cabina');
      throw err;
    }
  }
  const result = localFn();
  saveQueue();
  renderAll();
  return result;
}

// ---------------------------------------------------------
// Persistencia local (modo sin servidor)
// ---------------------------------------------------------
function loadQueue() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.QUEUE);
    if (raw) {
      state.queue = JSON.parse(raw);
    } else {
      // Datos iniciales de ejemplo para que la cola cobre vida al abrirla
      state.queue = [
        {
          id: 'demo-1',
          table: 'Mesa 02',
          singer: 'Valeria M.',
          title: 'Rosas',
          artist: 'La Oreja de Van Gogh',
          genre: 'Pop',
          key: 'Original',
          note: '¡Para toda la mesa 2!',
          status: 'playing',
          claps: 5,
          createdAt: Date.now() - 180000
        },
        {
          id: 'demo-2',
          table: 'Mesa 07',
          singer: 'Diego & Mate',
          title: 'De Música Ligera',
          artist: 'Soda Stereo',
          genre: 'Rock',
          key: 'Original',
          note: '',
          status: 'waiting',
          claps: 3,
          createdAt: Date.now() - 90000
        }
      ];
      saveQueue(false);
    }
  } catch {
    state.queue = [];
  }
}

function saveQueue(broadcast = true) {
  if (state.online) return;
  localStorage.setItem(STORAGE_KEYS.QUEUE, JSON.stringify(state.queue));
  if (broadcast && syncChannel) {
    syncChannel.postMessage({ type: 'QUEUE_UPDATED', queue: state.queue });
  }
}

if (syncChannel) {
  syncChannel.onmessage = (event) => {
    if (!state.online && event.data?.type === 'QUEUE_UPDATED') {
      state.queue = event.data.queue;
      renderAll();
    }
  };
}

window.addEventListener('storage', (e) => {
  if (!state.online && e.key === STORAGE_KEYS.QUEUE) {
    loadQueue();
    renderAll();
  }
});

// ---------------------------------------------------------
// Eventos UI
// ---------------------------------------------------------
function bindEvents() {
  // Navegación inferior
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  // Botones con data-goto
  document.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.goto));
  });

  // Pill de mesa en el header
  document.getElementById('tableBadgeBtn').addEventListener('click', () => {
    switchView('scan');
  });

  // Escáner QR
  document.getElementById('startScanBtn').addEventListener('click', startQrScanner);
  document.getElementById('stopScanBtn').addEventListener('click', stopQrScanner);
  document.getElementById('demoScanBtn').addEventListener('click', () => {
    setActiveTable('Mesa 05', true);
    switchView('request');
  });

  // Ingreso manual de mesa
  document.getElementById('manualTableForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('manualTableInput');
    const val = input.value.trim();
    if (!val) return showToast('Ingresa el nombre o número de tu mesa');
    setActiveTable(val, true);
    input.value = '';
    switchView('request');
  });

  // Formulario de solicitud de canción
  document.getElementById('songRequestForm').addEventListener('submit', handleSongSubmit);

  // Buscador del catálogo
  document.getElementById('catalogSearch').addEventListener('input', (e) => {
    renderCatalog(e.target.value);
  });

  // Filtros de la cola
  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.filter = btn.dataset.filter;
      renderQueue();
    });
  });

  // Cabina DJ PIN
  document.getElementById('djPinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = document.getElementById('djPinInput').value.trim();
    let ok = false;
    if (state.online) {
      state.djPin = pin;
      try { await api('dj/login', {}, { dj: true }); ok = true; } catch { ok = false; }
    } else {
      ok = pin === DJ_PIN;
    }
    if (ok) {
      state.djUnlocked = true;
      document.getElementById('djPinInput').value = '';
      document.getElementById('djLockCard').classList.add('hidden');
      document.getElementById('djPanel').classList.remove('hidden');
      renderDjQueue();
      showToast('Cabina DJ desbloqueada');
    } else {
      showToast('PIN incorrecto');
    }
  });

  document.getElementById('djLockBtn').addEventListener('click', () => {
    state.djUnlocked = false;
    document.getElementById('djPanel').classList.add('hidden');
    document.getElementById('djLockCard').classList.remove('hidden');
  });

  document.getElementById('clearDoneBtn').addEventListener('click', async () => {
    try {
      await runAction(
        () => api('dj/clear-done', {}, { dj: true }),
        () => { state.queue = state.queue.filter((item) => item.status !== 'done'); }
      );
      showToast('Canciones completadas eliminadas');
    } catch {}
  });

  document.getElementById('exportCsvBtn').addEventListener('click', exportQueueCsv);

  // Generador de QR
  document.getElementById('qrGenForm').addEventListener('submit', handleQrGenerate);
  document.getElementById('downloadQrBtn').addEventListener('click', downloadGeneratedQr);
  document.getElementById('printQrBtn').addEventListener('click', () => window.print());
}

function switchView(viewName) {
  if (state.isScanning && viewName !== 'scan') {
    stopQrScanner();
  }
  state.currentView = viewName;

  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.getElementById(`view-${viewName}`).classList.add('active');

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  updateTableUI();
  if (viewName === 'queue') renderQueue();
  if (viewName === 'dj' && state.djUnlocked) renderDjQueue();
}

// ---------------------------------------------------------
// Escáner QR Real (html5-qrcode)
// ---------------------------------------------------------
async function startQrScanner() {
  if (typeof Html5Qrcode === 'undefined') {
    showToast('Librería QR cargando o sin conexión. Usa el ingreso manual.');
    return;
  }

  const placeholder = document.getElementById('scannerPlaceholder');
  const startBtn = document.getElementById('startScanBtn');
  const stopBtn = document.getElementById('stopScanBtn');

  try {
    if (!state.html5QrCode) {
      state.html5QrCode = new Html5Qrcode('qr-reader');
    }
    placeholder.classList.add('hidden');
    startBtn.classList.add('hidden');
    stopBtn.classList.remove('hidden');

    await state.html5QrCode.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 220, height: 220 } },
      (decodedText) => {
        onQrScanned(decodedText);
      },
      () => {} // ignorar frames sin QR
    );
    state.isScanning = true;
  } catch (err) {
    console.error(err);
    placeholder.classList.remove('hidden');
    startBtn.classList.remove('hidden');
    stopBtn.classList.add('hidden');
    showToast('No se pudo abrir la cámara. Verifica permisos HTTPS o usa ingreso manual.');
  }
}

async function stopQrScanner() {
  const placeholder = document.getElementById('scannerPlaceholder');
  const startBtn = document.getElementById('startScanBtn');
  const stopBtn = document.getElementById('stopScanBtn');

  if (state.html5QrCode && state.isScanning) {
    try {
      await state.html5QrCode.stop();
    } catch {}
    state.isScanning = false;
  }
  placeholder.classList.remove('hidden');
  startBtn.classList.remove('hidden');
  stopBtn.classList.add('hidden');
}

function onQrScanned(rawText) {
  stopQrScanner();
  let tableName = rawText.trim();

  // Si el QR contiene una URL con ?mesa=... extraer el parámetro
  try {
    const url = new URL(rawText);
    const param = url.searchParams.get('mesa') || url.searchParams.get('table') || url.searchParams.get('sala');
    if (param) tableName = param;
  } catch {
    // No es URL, usar texto directo (ej. "MESA-04")
  }

  if (navigator.vibrate) navigator.vibrate(80);
  setActiveTable(tableName.slice(0, 24), true);
  switchView('request');
}

function setActiveTable(tableName, notify = false) {
  state.table = tableName;
  localStorage.setItem(STORAGE_KEYS.TABLE, tableName);
  updateTableUI();
  if (notify) showToast(`Conectado a ${tableName} 🎤`);
}

function updateTableUI() {
  const pill = document.getElementById('tableBadgeBtn');
  const label = document.getElementById('tableBadgeLabel');
  const alertBanner = document.getElementById('noTableAlert');

  if (state.table) {
    pill.classList.remove('disconnected');
    pill.classList.add('connected');
    label.textContent = state.table;
    alertBanner.classList.add('hidden');
  } else {
    pill.classList.add('disconnected');
    pill.classList.remove('connected');
    label.textContent = 'Sin mesa';
    alertBanner.classList.remove('hidden');
  }
}

// ---------------------------------------------------------
// Solicitar Canción & Catálogo
// ---------------------------------------------------------
async function handleSongSubmit(e) {
  e.preventDefault();

  const singer = document.getElementById('singerName').value.trim();
  const title = document.getElementById('songTitle').value.trim();
  const artist = document.getElementById('songArtist').value.trim();
  const genre = document.getElementById('songGenre').value;
  const key = document.getElementById('songKey').value;
  const note = document.getElementById('songNote').value.trim();

  if (!singer || !title || !artist) {
    return showToast('Completa tu nombre, canción y artista');
  }

  const tableLabel = state.table || 'Mesa General';
  localStorage.setItem(STORAGE_KEYS.SINGER, singer);

  const songData = {
    table: tableLabel,
    singer,
    title,
    artist,
    genre,
    key,
    note
  };

  const submitBtn = e.target.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  let newSong;
  try {
    newSong = await runAction(
      () => api('songs', songData),
      () => {
        const song = {
          id: 'song-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          ...songData,
          status: 'waiting',
          claps: 1,
          createdAt: Date.now()
        };
        state.queue.push(song);
        return song;
      }
    );
  } catch {
    return;
  } finally {
    submitBtn.disabled = false;
  }

  state.myIds.push(newSong.id);
  localStorage.setItem(STORAGE_KEYS.MY_IDS, JSON.stringify(state.myIds));
  renderAll();

  document.getElementById('songTitle').value = '';
  document.getElementById('songArtist').value = '';
  document.getElementById('songNote').value = '';

  showToast(`¡"${title}" agregada a la cola! 🎶`);
  switchView('queue');
}

function renderCatalog(query = '') {
  const container = document.getElementById('catalogList');
  const q = query.trim().toLowerCase();
  const filtered = POPULAR_CATALOG.filter(
    (item) =>
      item.title.toLowerCase().includes(q) ||
      item.artist.toLowerCase().includes(q) ||
      item.genre.toLowerCase().includes(q)
  );

  if (!filtered.length) {
    container.innerHTML = '<p class="muted">No se encontraron sugerencias. ¡Escribe cualquier canción arriba!</p>';
    return;
  }

  container.innerHTML = filtered
    .map(
      (item, idx) => `
      <button type="button" class="catalog-item" data-cat-idx="${idx}">
        <strong>${escapeHtml(item.title)}</strong>
        <span>${escapeHtml(item.artist)} · ${escapeHtml(item.genre)}</span>
      </button>
    `
    )
    .join('');

  container.querySelectorAll('.catalog-item').forEach((btn, i) => {
    btn.addEventListener('click', () => {
      const picked = filtered[i];
      document.getElementById('songTitle').value = picked.title;
      document.getElementById('songArtist').value = picked.artist;
      document.getElementById('songGenre').value = picked.genre;
      document.getElementById('singerName').focus();
      showToast(`Seleccionada: ${picked.title}`);
    });
  });
}

// ---------------------------------------------------------
// Renderizar Cola en Vivo y Cabina DJ
// ---------------------------------------------------------
function renderAll() {
  renderNowPlaying();
  renderQueue();
  updateNavBadge();
  if (state.djUnlocked) renderDjQueue();
}

function updateNavBadge() {
  const waitingCount = state.queue.filter((s) => s.status === 'waiting').length;
  const badge = document.getElementById('navQueueBadge');
  badge.textContent = waitingCount;
  badge.classList.toggle('hidden', waitingCount === 0);
}

function renderNowPlaying() {
  const playing = state.queue.find((s) => s.status === 'playing');
  const tableEl = document.getElementById('nowPlayingTable');
  const titleEl = document.getElementById('nowPlayingTitle');
  const artistEl = document.getElementById('nowPlayingArtist');
  const singerEl = document.getElementById('nowPlayingSinger');

  if (!playing) {
    tableEl.textContent = 'Libre';
    titleEl.textContent = 'Escenario disponible';
    artistEl.textContent = 'Envía tu canción para ser el próximo en cantar';
    singerEl.textContent = '';
    return;
  }

  tableEl.textContent = playing.table;
  titleEl.textContent = playing.title;
  artistEl.textContent = `${playing.artist} · ${playing.genre}`;
  singerEl.textContent = `🎤 Canta: ${playing.singer}${playing.key !== 'Original' ? ` (${playing.key})` : ''}`;
}

function renderQueue() {
  const listEl = document.getElementById('queueList');
  const statsEl = document.getElementById('queueStats');

  const waiting = state.queue.filter((s) => s.status === 'waiting');
  const visible = state.filter === 'mine'
    ? waiting.filter((s) => state.myIds.includes(s.id))
    : waiting;

  statsEl.textContent = `${waiting.length} ${waiting.length === 1 ? 'canción' : 'canciones'} en espera`;

  if (!visible.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <p>${state.filter === 'mine' ? 'Todavía no has enviado pedidos.' : 'No hay canciones en espera. ¡Anímate a pedir una!'}</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = visible
    .map((song, idx) => {
      const waitMin = (idx + 1) * 4;
      return `
        <article class="queue-card">
          <div class="queue-pos">#${idx + 1}</div>
          <div class="queue-info">
            <h4>${escapeHtml(song.title)}</h4>
            <div class="queue-artist">${escapeHtml(song.artist)} · <strong>${escapeHtml(song.singer)}</strong></div>
            <div class="queue-meta">
              <span class="meta-tag accent">${escapeHtml(song.table)}</span>
              <span class="meta-tag">${escapeHtml(song.genre)}</span>
              ${song.key !== 'Original' ? `<span class="meta-tag">${escapeHtml(song.key)}</span>` : ''}
              <span class="meta-tag">~${waitMin} min</span>
            </div>
            ${song.note ? `<p class="queue-note">“${escapeHtml(song.note)}”</p>` : ''}
          </div>
          <button class="clap-btn" data-clap="${song.id}" title="Apoyar esta canción">
            <span>👏</span>
            <span>${song.claps || 0}</span>
          </button>
        </article>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-clap]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.clap;
      runAction(
        () => api(`songs/${encodeURIComponent(id)}/clap`),
        () => {
          const song = state.queue.find((s) => s.id === id);
          if (song) song.claps = (song.claps || 0) + 1;
        }
      ).catch(() => {});
    });
  });
}

function renderDjQueue() {
  const container = document.getElementById('djQueueList');
  const activeSongs = state.queue.filter((s) => s.status !== 'done');

  if (!activeSongs.length) {
    container.innerHTML = '<div class="empty-state"><p>No hay solicitudes pendientes en cabina.</p></div>';
    return;
  }

  container.innerHTML = activeSongs
    .map((song) => {
      const isPlaying = song.status === 'playing';
      return `
        <article class="queue-card">
          <div class="queue-pos">${isPlaying ? '▶' : '♪'}</div>
          <div class="queue-info">
            <h4>${escapeHtml(song.title)}</h4>
            <div class="queue-artist">${escapeHtml(song.artist)} — <strong>${escapeHtml(song.singer)}</strong></div>
            <div class="queue-meta">
              <span class="meta-tag accent">${escapeHtml(song.table)}</span>
              <span class="meta-tag">${escapeHtml(song.key)}</span>
              <span class="meta-tag">${isPlaying ? 'En escenario' : 'En espera'}</span>
            </div>
            ${song.note ? `<p class="queue-note">“${escapeHtml(song.note)}”</p>` : ''}
            <div class="dj-item-actions">
              ${
                !isPlaying
                  ? `<button class="btn btn-primary btn-sm" data-dj-play="${song.id}">Al Escenario</button>`
                  : `<button class="btn btn-success btn-sm" data-dj-done="${song.id}">✓ Completada</button>`
              }
              <button class="btn btn-ghost btn-sm" data-dj-del="${song.id}">Eliminar</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  container.querySelectorAll('[data-dj-play]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.djPlay;
      const target = state.queue.find((s) => s.id === id);
      try {
        await runAction(
          () => api(`dj/play/${encodeURIComponent(id)}`, {}, { dj: true }),
          () => {
            state.queue.forEach((s) => { if (s.status === 'playing') s.status = 'done'; });
            if (target) target.status = 'playing';
          }
        );
        if (target) showToast(`¡${target.singer} sube al escenario!`);
      } catch {}
    });
  });

  container.querySelectorAll('[data-dj-done]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.djDone;
      try {
        await runAction(
          () => api(`dj/done/${encodeURIComponent(id)}`, {}, { dj: true }),
          () => {
            const target = state.queue.find((s) => s.id === id);
            if (target) target.status = 'done';
          }
        );
        showToast('Canción marcada como completada');
      } catch {}
    });
  });

  container.querySelectorAll('[data-dj-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.djDel;
      try {
        await runAction(
          () => api(`dj/delete/${encodeURIComponent(id)}`, {}, { dj: true }),
          () => { state.queue = state.queue.filter((s) => s.id !== id); }
        );
        showToast('Pedido eliminado');
      } catch {}
    });
  });
}

// ---------------------------------------------------------
// Generador de QR para Mesas & Export CSV
// ---------------------------------------------------------
function handleQrGenerate(e) {
  e.preventDefault();
  if (typeof QRCode === 'undefined') {
    return showToast('Se requiere conexión a internet para generar el QR.');
  }
  const tableName = document.getElementById('qrGenTableInput').value.trim();
  if (!tableName) return;

  // Si la cabina se abrió en "localhost", usar la IP del WiFi para que
  // los celulares puedan abrir el enlace del QR.
  const isLocalHost = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  const baseUrl = isLocalHost && state.lanUrl
    ? state.lanUrl
    : window.location.origin + window.location.pathname;
  const fullUrl = `${baseUrl}?mesa=${encodeURIComponent(tableName)}`;

  const canvasWrap = document.getElementById('qrCodeCanvas');
  canvasWrap.innerHTML = '';
  new QRCode(canvasWrap, {
    text: fullUrl,
    width: 170,
    height: 170,
    colorDark: '#0F111A',
    colorLight: '#FFFFFF',
    correctLevel: QRCode.CorrectLevel.H
  });

  document.getElementById('qrPrintLabel').textContent = tableName;
  document.getElementById('qrGenOutput').classList.remove('hidden');
  showToast(`QR generado para ${tableName}`);
}

function downloadGeneratedQr() {
  const canvas = document.querySelector('#qrCodeCanvas canvas');
  const img = document.querySelector('#qrCodeCanvas img');
  const tableName = document.getElementById('qrPrintLabel').textContent || 'mesa';
  const dataUrl = canvas ? canvas.toDataURL('image/png') : img?.src;
  if (!dataUrl) return;

  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = `QR-${tableName.replace(/\s+/g, '-').toLowerCase()}.png`;
  a.click();
}

function exportQueueCsv() {
  const headers = ['Mesa', 'Cantante', 'Cancion', 'Artista', 'Genero', 'Tono', 'Nota', 'Estado'];
  const rows = state.queue.map((s) =>
    [s.table, s.singer, s.title, s.artist, s.genre, s.key, s.note, s.status]
      .map((v) => `"${String(v || '').replace(/"/g, '""')}"`)
      .join(',')
  );
  const csv = [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `karaoke-pedidos-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------
// Utilidades
// ---------------------------------------------------------
let toastTimer;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
