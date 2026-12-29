/* =========================================================
   KARAOKE QR — Pantalla del DJ / TV
   Reproduce los videos de YouTube en el orden de pedido
   y pasa sola a la siguiente canción al terminar.
   ========================================================= */

const S = {
  pin: '',
  queue: [],
  player: null,
  playerReady: false,
  loadedSongId: null,
  advancing: false,
  lanUrl: null
};

const PIN_KEY = 'kq_dj_pin';
const $ = (id) => document.getElementById(id);

document.addEventListener('DOMContentLoaded', () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});

  // Abierta como archivo suelto (doble clic): no puede funcionar sin el servidor
  if (location.protocol === 'file:') {
    $('lockView').classList.remove('hidden');
    $('fileWarning').classList.remove('hidden');
    $('pinForm').classList.add('hidden');
    return;
  }

  $('pinForm').addEventListener('submit', login);
  $('tapOverlay').addEventListener('click', unlockSound);
  $('nextBtn').addEventListener('click', () => {
    const cur = current();
    goNext(cur ? cur.id : null);
  });
  $('fullBtn').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  });
  $('qrForm').addEventListener('submit', (e) => {
    e.preventDefault();
    makeTableQr($('qrTableInput').value.trim());
  });
  $('qrDownload').addEventListener('click', downloadQr);
  $('qrPrint').addEventListener('click', () => window.print());

  fetch('./api/info').then((r) => r.json()).then((i) => { S.lanUrl = i.lanUrl; }).catch(() => {});

  // Entra directo. Solo pide PIN si el servidor tiene uno configurado (DJ_PIN).
  S.pin = localStorage.getItem(PIN_KEY) || '';
  dj('login')
    .then(startKaraoke)
    .catch(() => {
      localStorage.removeItem(PIN_KEY);
      S.pin = '';
      $('lockView').classList.remove('hidden');
    });
});

// ---------------- Login ----------------
async function login(e) {
  e.preventDefault();
  S.pin = $('pinInput').value.trim();
  try {
    await dj('login');
  } catch (err) {
    return toast(err.message);
  }
  $('pinInput').value = '';
  localStorage.setItem(PIN_KEY, S.pin);
  $('lockView').classList.add('hidden');
  startKaraoke();
}

function startKaraoke() {
  $('lockView').classList.add('hidden');
  $('mainView').classList.remove('hidden');
  loadYouTubeApi();
  connectLive();
  renderIdleQr();
}

async function dj(action, body = {}) {
  const res = await fetch('./api/dj/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-dj-pin': S.pin },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Error de conexión');
  return data;
}

// ---------------- Cola en vivo ----------------
function connectLive() {
  const events = new EventSource('./api/events');
  events.onmessage = (ev) => {
    try {
      S.queue = JSON.parse(ev.data);
    } catch {
      return;
    }
    render();
    syncPlayer();
  };
}

const current = () => S.queue.find((s) => s.status === 'playing');
const waiting = () => S.queue.filter((s) => s.status === 'waiting');

function render() {
  const cur = current();
  const list = waiting();

  $('nowSinger').textContent = cur ? `🎤 ${cur.singer} · ${cur.table}` : '—';
  $('nowTitle').textContent = cur ? cur.title : list.length ? 'Preparando…' : 'Esperando canciones';
  $('waitCount').textContent = list.length;
  $('idleOverlay').classList.toggle('hidden', !!cur);
  $('nextBtn').disabled = !cur && !list.length;

  if (!list.length) {
    $('nextList').innerHTML = '<div class="empty-state"><p>No hay canciones en espera.</p></div>';
    return;
  }
  $('nextList').innerHTML = list
    .map(
      (s, i) => `
      <article class="side-item">
        <div class="queue-pos">${i + 1}</div>
        <div class="side-info">
          <strong>${esc(s.singer)} <span class="muted">· ${esc(s.table)}</span></strong>
          <span>${esc(s.title)}</span>
        </div>
        <div class="side-actions">
          <button class="icon-mini" title="Reproducir ahora" data-act="play" data-id="${esc(s.id)}">▶</button>
          ${i > 0 ? `<button class="icon-mini" title="Subir" data-act="up" data-id="${esc(s.id)}">▲</button>` : ''}
          <button class="icon-mini danger" title="Quitar" data-act="delete" data-id="${esc(s.id)}">✕</button>
        </div>
      </article>`
    )
    .join('');

  $('nextList').querySelectorAll('[data-act]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const act = btn.dataset.act;
      if (act === 'delete' && !confirm('¿Quitar esta canción de la cola?')) return;
      dj(act, { id: btn.dataset.id }).catch((err) => toast(err.message));
    })
  );
}

// ---------------- Reproductor de YouTube ----------------
function loadYouTubeApi() {
  window.onYouTubeIframeAPIReady = () => {
    S.player = new YT.Player('player', {
      width: '100%',
      height: '100%',
      playerVars: { autoplay: 1, rel: 0, modestbranding: 1, playsinline: 1 },
      events: {
        onReady: () => {
          S.playerReady = true;
          syncPlayer();
        },
        onStateChange: (e) => {
          if (e.data === YT.PlayerState.PLAYING) $('tapOverlay').classList.add('hidden');
          if (e.data === YT.PlayerState.ENDED) {
            const cur = current();
            goNext(cur ? cur.id : null);
          }
        },
        onError: () => {
          // 2, 5, 100, 101, 150: video no disponible o no permite insertarse
          const cur = current();
          $('errorOverlay').classList.remove('hidden');
          setTimeout(() => {
            $('errorOverlay').classList.add('hidden');
            if (current() && current().id === cur?.id) goNext(cur.id);
          }, 4000);
        }
      }
    });
  };
  const tag = document.createElement('script');
  tag.src = 'https://www.youtube.com/iframe_api';
  document.head.appendChild(tag);
}

function syncPlayer() {
  if (!S.playerReady) return;
  const cur = current();

  if (!cur) {
    S.loadedSongId = null;
    try { S.player.stopVideo(); } catch {}
    // Si hay canciones esperando y no suena nada, empezar la primera
    if (waiting().length) goNext(null);
    return;
  }
  if (cur.id !== S.loadedSongId) {
    S.loadedSongId = cur.id;
    $('errorOverlay').classList.add('hidden');
    S.player.loadVideoById(cur.videoId);
    const id = cur.id;
    setTimeout(() => {
      // El navegador bloqueó el sonido automático: pedir un toque
      const st = S.player.getPlayerState();
      if (S.loadedSongId === id && (st === -1 || st === 5 || st === 2)) $('tapOverlay').classList.remove('hidden');
    }, 2500);
  }
}

function unlockSound() {
  $('tapOverlay').classList.add('hidden');
  try { S.player.playVideo(); } catch {}
}

async function goNext(fromId) {
  if (S.advancing) return;
  S.advancing = true;
  try {
    await dj('next', { fromId });
  } catch (err) {
    toast(err.message);
  } finally {
    setTimeout(() => { S.advancing = false; }, 800);
  }
}

// ---------------- QR ----------------
function baseUrl() {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if (local && S.lanUrl) return S.lanUrl;
  return location.origin + '/';
}

function renderIdleQr() {
  const show = () => {
    if (typeof QRCode === 'undefined') return;
    $('idleQr').innerHTML = '';
    new QRCode($('idleQr'), { text: baseUrl(), width: 220, height: 220, colorDark: '#0F111A', colorLight: '#FFFFFF' });
    $('idleUrl').textContent = baseUrl().replace(/^https?:\/\//, '').replace(/\/$/, '');
  };
  // esperar un momento a /api/info para usar la IP del WiFi en local
  setTimeout(show, 600);
}

function makeTableQr(name) {
  if (!name) return;
  if (typeof QRCode === 'undefined') return toast('Se necesita internet para generar el QR');
  const url = `${baseUrl()}?mesa=${encodeURIComponent(name)}`;
  $('qrCanvas').innerHTML = '';
  new QRCode($('qrCanvas'), { text: url, width: 170, height: 170, colorDark: '#0F111A', colorLight: '#FFFFFF', correctLevel: QRCode.CorrectLevel.H });
  $('qrLabel').textContent = name;
  $('qrOut').classList.remove('hidden');
}

function downloadQr() {
  const canvas = document.querySelector('#qrCanvas canvas');
  const img = document.querySelector('#qrCanvas img');
  const dataUrl = canvas ? canvas.toDataURL('image/png') : img?.src;
  if (!dataUrl) return;
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = `QR-${$('qrLabel').textContent.replace(/\s+/g, '-').toLowerCase()}.png`;
  a.click();
}

// ---------------- Utilidades ----------------
let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
