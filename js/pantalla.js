// La pantalla abierta controla el reproductor. El servidor decide los turnos.
const S = {
  queue: [], player: null, playerReady: false, loadedSongId: null,
  lanUrl: null, settings: null, connected: false, resumeAt: 0,
  access: 'login', inFlight: new Set(), finishing: null, started: false,
  retryAfter: 0, apiFailed: false, errorId: null, skipAfter: 0,
  greetings: [], pendingGreetings: [], tickerKey: ''
};

const $ = (id) => document.getElementById(id);
const current = () => S.queue.find((s) => s.status === 'playing');
const waiting = () => S.queue.filter((s) => s.status === 'waiting');
const settingsKeys = ['accepting', 'rotation', 'maxPending', 'perTurn', 'maxMinutes', 'gapSeconds'];

document.addEventListener('DOMContentLoaded', () => {
  if (location.protocol === 'file:') {
    $('lockView').classList.remove('hidden');
    $('fileWarning').classList.remove('hidden');
    return;
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  localStorage.removeItem('kq_dj_pin');
  $('pinForm').addEventListener('submit', login);
  $('retryLogin').addEventListener('click', checkSession);
  $('tapOverlay').addEventListener('click', unlockSound);
  $('nextBtn').addEventListener('click', () => goNext('next', current()?.id || null));
  $('fullBtn').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => toast('No se pudo activar la pantalla completa.'));
  });
  $('qrForm').addEventListener('submit', (e) => {
    e.preventDefault();
    makeTableQr($('qrTableInput').value.trim());
  });
  $('qrDownload').addEventListener('click', downloadQr);
  $('qrPrint').addEventListener('click', () => window.print());
  $('openSettings').addEventListener('click', openSettings);
  $('closeSettings').addEventListener('click', () => $('settingsDialog').close());
  $('settingsForm').addEventListener('submit', saveSettings);
  $('rotation').addEventListener('change', toggleRounds);
  $('logoutBtn').addEventListener('click', async () => {
    try {
      await dj('logout');
      location.reload();
    } catch (err) { $('settingsError').textContent = err.message; }
  });
  checkSession();
});

async function checkSession() {
  $('loginError').textContent = '';
  $('retryLogin').classList.add('hidden');
  try {
    const res = await fetch('./api/info');
    if (!res.ok) throw new Error();
    const info = await res.json();
    S.lanUrl = info.lanUrl;
    S.settings = info.settings;
    S.access = info.access;
    if (info.username) return startKaraoke(info.username);
    $('lockView').classList.remove('hidden');
    const setup = S.access === 'setup';
    if (S.access === 'unconfigured') {
      $('loginHint').textContent = 'Primero crea la cuenta desde localhost en la PC del local. Si usas un servidor en internet, configura DJ_USER y DJ_PASSWORD.';
      $('retryLogin').classList.remove('hidden');
      return;
    }
    $('loginTitle').textContent = setup ? 'Crea la cuenta del local' : 'Cabina del DJ';
    $('loginHint').textContent = setup
      ? 'Elige un usuario y una contraseña de al menos 8 caracteres para administrar el karaoke.'
      : 'Inicia sesión para controlar el karaoke.';
    $('pinInput').minLength = setup ? 8 : 1;
    $('pinInput').autocomplete = setup ? 'new-password' : 'current-password';
    $('loginBtn').textContent = setup ? 'Crear cuenta y entrar' : 'Entrar';
    $('pinForm').classList.remove('hidden');
  } catch {
    $('lockView').classList.remove('hidden');
    $('loginError').textContent = 'Sin conexión con el servidor.';
    $('retryLogin').classList.remove('hidden');
  }
}

async function login(e) {
  e.preventDefault();
  $('loginBtn').disabled = true;
  try {
    const data = await dj(S.access, { username: $('userInput').value.trim(), password: $('pinInput').value });
    $('pinInput').value = '';
    startKaraoke(data.username);
  } catch (err) {
    $('loginError').textContent = err.message;
  } finally {
    $('loginBtn').disabled = false;
  }
}

function startKaraoke(username) {
  $('lockView').classList.add('hidden');
  $('mainView').classList.remove('hidden');
  $('signedUser').textContent = 'Sesión de ' + username;
  loadYouTubeApi();
  connectLive();
  setInterval(tick, 250);
}

async function dj(action, body = {}) {
  const res = await fetch('./api/dj/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && action !== 'login') location.reload();
  if (!res.ok) throw new Error(data.error || 'Error de conexión');
  return data;
}

function toggleRounds() {
  $('perTurn').disabled = !$('rotation').checked;
  $('perTurnRow').classList.toggle('disabled', !$('rotation').checked);
}

function openSettings() {
  for (const key of settingsKeys) {
    const field = $(key);
    if (field.type === 'checkbox') field.checked = S.settings[key];
    else field.value = S.settings[key];
  }
  toggleRounds();
  $('settingsError').textContent = '';
  $('settingsDialog').showModal();
}

async function saveSettings(e) {
  e.preventDefault();
  const body = {};
  for (const key of settingsKeys) {
    const field = $(key);
    body[key] = field.type === 'checkbox' ? field.checked : field.valueAsNumber;
  }
  if (!body.rotation) body.perTurn = S.settings.perTurn;
  $('saveSettings').disabled = true;
  try {
    S.settings = await dj('settings', body);
    $('settingsDialog').close();
    render();
    toast('Ajustes guardados');
  } catch (err) {
    $('settingsError').textContent = err.message;
  } finally { $('saveSettings').disabled = false; }
}

function connectLive() {
  const events = new EventSource('./api/events');
  events.addEventListener('room', (ev) => {
    const room = JSON.parse(ev.data);
    S.settings = room.settings;
    S.resumeAt = room.resumeAt ? Date.now() + room.resumeAt - room.now : 0;
    const before = S.pendingGreetings.length;
    S.greetings = room.greetings || [];
    S.pendingGreetings = room.pendingGreetings || [];
    if (S.pendingGreetings.length > before) toast('💬 Nuevo saludo por aprobar');
    renderGreetings();
  });
  events.onerror = () => { S.connected = false; render(); };
  events.onmessage = (ev) => {
    S.queue = JSON.parse(ev.data);
    S.connected = true;
    render();
    syncPlayer();
  };
}

function render() {
  const cur = current();
  const list = waiting();
  const { accepting, rotation, perTurn } = S.settings;
  $('boothStatus').textContent = !S.connected ? 'Reconectando…' : accepting ? 'Pedidos abiertos' : 'Pedidos en pausa';
  $('boothStatus').classList.toggle('online', S.connected && accepting);
  $('orderLabel').textContent = rotation ? 'Rondas de ' + perTurn + (perTurn === 1 ? ' canción' : ' canciones') : 'Por orden de pedido';
  $('nowSinger').textContent = cur ? who(cur) : list.length ? who(list[0]) : 'Escenario libre';
  $('nowTitle').textContent = cur?.title || list[0]?.title || 'Esperando canciones';
  const ded = (cur || list[0])?.dedication || '';
  $('nowDedication').textContent = ded ? '💌 ' + ded : '';
  $('nowDedication').classList.toggle('hidden', !ded);
  $('stageLabel').textContent = cur ? 'CANTANDO' : list.length ? 'SIGUE' : 'EN VIVO';
  $('waitCount').textContent = list.length;
  $('idleOverlay').classList.toggle('hidden', !!cur && S.playerReady);
  $('nextBtn').disabled = !S.connected || (!cur && !list.length);
  renderIdle();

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
          <strong>${esc(who(s) || 'Invitado')}</strong>
          <span>${esc(s.title)}</span>
          ${s.dedication ? `<em class="side-dedication">💌 ${esc(s.dedication)}</em>` : ''}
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

// ---------------- Saludos ----------------
const greetFrom = (g) => [g.from, g.table].filter(Boolean).join(' · ');

function renderGreetings() {
  // Cinta en la TV: solo se reinicia si cambian los saludos
  const key = S.greetings.map((g) => g.id).join(',');
  if (key !== S.tickerKey) {
    S.tickerKey = key;
    const text = $('tickerText');
    text.innerHTML = S.greetings
      .map((g) => `<span class="ticker-item"><b>${esc(greetFrom(g))}:</b> ${esc(g.text)}</span>`).join('');
    const chars = S.greetings.reduce((n, g) => n + g.text.length + greetFrom(g).length + 6, 0);
    text.style.animation = 'none';
    void text.offsetWidth; // reinicia la animación
    text.style.animation = '';
    text.style.animationDuration = Math.max(12, chars * 0.22) + 's';
    $('ticker').classList.toggle('hidden', !S.greetings.length);
  }

  // Panel del DJ
  const pending = S.pendingGreetings;
  $('greetPanel').classList.toggle('hidden', !pending.length && !S.greetings.length);
  $('greetPendingCount').textContent = pending.length;
  $('greetPendingList').innerHTML = pending.length ? pending.map((g) => `
    <article class="side-item greet-item">
      <div class="side-info">
        <strong>${esc(greetFrom(g))}</strong>
        <span>${esc(g.text)}</span>
      </div>
      <div class="side-actions">
        <button class="icon-mini ok" title="Aprobar y mostrar en la TV" data-greet="greeting-approve" data-id="${esc(g.id)}">✓</button>
        <button class="icon-mini danger" title="Rechazar" data-greet="greeting-delete" data-id="${esc(g.id)}">✕</button>
      </div>
    </article>`).join('') : '<p class="muted">No hay saludos por revisar.</p>';
  $('greetLiveWrap').classList.toggle('hidden', !S.greetings.length);
  $('greetLiveList').innerHTML = S.greetings.map((g) => `
    <article class="side-item greet-item">
      <div class="side-info">
        <strong>${esc(greetFrom(g))}</strong>
        <span>${esc(g.text)}</span>
      </div>
      <div class="side-actions">
        <button class="icon-mini danger" title="Quitar de la TV" data-greet="greeting-delete" data-id="${esc(g.id)}">✕</button>
      </div>
    </article>`).join('');
  $('greetPanel').querySelectorAll('[data-greet]').forEach((btn) =>
    btn.addEventListener('click', () => {
      btn.disabled = true;
      dj(btn.dataset.greet, { id: btn.dataset.id }).catch((err) => { btn.disabled = false; toast(err.message); });
    })
  );
}

function renderIdle() {
  const list = waiting();
  const seconds = Math.ceil((S.resumeAt - Date.now()) / 1000);
  if (S.apiFailed) {
    $('stageHeading').textContent = 'No se pudo conectar con YouTube';
    $('stageHint').textContent = 'Revisa internet y vuelve a cargar la pantalla.';
  } else if (!S.playerReady && (list.length || current())) {
    $('stageHeading').textContent = 'Conectando con YouTube…';
    $('stageHint').textContent = 'Tu cola está guardada.';
  } else if (list.length) {
    $('stageHeading').textContent = seconds > 0 ? 'Siguiente en ' + seconds + ' s' : 'Preparando…';
    $('stageHint').textContent = who(list[0]) + ' · ' + list[0].title;
  } else {
    $('stageHeading').textContent = S.settings.accepting ? 'Esperando canciones' : 'Pedidos en pausa';
    $('stageHint').textContent = S.settings.accepting ? 'Escanea el QR de la carta para pedir la tuya.' : 'El DJ avisará cuando se reanuden los pedidos.';
  }
}

// ---------------- Reproductor de YouTube ----------------
function loadYouTubeApi() {
  const failed = () => {
    if (!S.playerReady) { S.apiFailed = true; renderIdle(); }
  };
  setTimeout(failed, 20000);
  window.onYouTubeIframeAPIReady = () => {
    S.player = new YT.Player('player', {
      width: '100%', height: '100%',
      playerVars: { autoplay: 1, rel: 0, playsinline: 1, origin: location.origin },
      events: {
        onReady: () => {
          S.playerReady = true;
          S.apiFailed = false;
          render();
          syncPlayer();
        },
        onStateChange: (e) => {
          if (e.data === YT.PlayerState.PLAYING) {
            S.started = true;
            $('tapOverlay').classList.add('hidden');
          }
          if (e.data === YT.PlayerState.ENDED && S.started && S.loadedSongId && current()?.id === S.loadedSongId) {
            finishSong();
          }
        },
        onAutoplayBlocked: () => {
          if (current()) $('tapOverlay').classList.remove('hidden');
        },
        onError: () => {
          const id = S.loadedSongId;
          if (!id || S.errorId === id) return;
          S.errorId = id;
          $('tapOverlay').classList.add('hidden');
          $('errorOverlay').classList.remove('hidden');
          S.skipAfter = Date.now() + 4000;
        }
      }
    });
  };
  const tag = document.createElement('script');
  tag.src = 'https://www.youtube.com/iframe_api';
  tag.onerror = failed;
  document.head.appendChild(tag);
}

function syncPlayer() {
  if (!S.playerReady) return;
  const cur = current();
  const id = cur?.id || null;
  if (id !== S.loadedSongId) {
    S.loadedSongId = id;
    S.started = false;
    S.finishing = null;
    S.errorId = null;
    $('clock').textContent = '';
    $('errorOverlay').classList.add('hidden');
    $('tapOverlay').classList.add('hidden');
    if (!cur) S.player.stopVideo();
    else {
      S.player.loadVideoById(cur.videoId);
      setTimeout(() => {
        if (S.loadedSongId === id && !S.errorId && !S.finishing && [-1, 5, 2].includes(S.player.getPlayerState())) {
          $('tapOverlay').classList.remove('hidden');
        }
      }, 2500);
    }
  }
  tick();
}

function unlockSound() {
  $('tapOverlay').classList.add('hidden');
  S.player?.playVideo();
}

function duration(seconds) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

// Usar la posición del video para que una pausa o carga lenta no consuma minutos.
function tick() {
  if (!S.playerReady) return;
  const cur = current();
  if (!cur) {
    if (waiting().length) {
      renderIdle();
      if (S.resumeAt <= Date.now()) goNext('auto', null);
    }
    return;
  }
  if (S.finishing === cur.id) return goNext('finish', cur.id);
  if (S.errorId === cur.id) {
    if (Date.now() >= S.skipAfter) goNext('next', cur.id);
    return;
  }
  if (!S.started || S.loadedSongId !== cur.id || S.player.getPlayerState() !== YT.PlayerState.PLAYING) return;
  const elapsed = Math.max(0, S.player.getCurrentTime?.() || 0);
  const limit = S.settings.maxMinutes * 60;
  const clock = duration(elapsed) + (limit ? ' / ' + duration(limit) : '');
  if ($('clock').textContent !== clock) $('clock').textContent = clock;
  if (limit && elapsed >= limit) {
    S.player.pauseVideo();
    finishSong();
  }
}

function finishSong() {
  S.finishing = S.loadedSongId;
  goNext('finish', S.loadedSongId);
}

// Una petición por canción. Si se libera la cabina mientras llega un pedido,
// tick vuelve a comprobar la cola incluso sin otro evento del servidor.
async function goNext(action, fromId) {
  if (!S.connected || S.inFlight.has(fromId) || Date.now() < S.retryAfter) return;
  S.inFlight.add(fromId);
  try {
    await dj(action, { fromId });
  } catch (err) {
    S.retryAfter = Date.now() + 3000;
    toast(err.message);
  } finally {
    S.inFlight.delete(fromId);
  }
}

// ---------------- QR ----------------
function baseUrl() {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if (local && S.lanUrl) return S.lanUrl;
  return location.origin + '/';
}

// QR para imprimir en la carta. La mesa es opcional.
function makeTableQr(name) {
  if (typeof QRCode === 'undefined') return toast('Se necesita internet para generar el QR');
  const url = name ? `${baseUrl()}?mesa=${encodeURIComponent(name)}` : baseUrl();
  $('qrCanvas').innerHTML = '';
  new QRCode($('qrCanvas'), { text: url, width: 170, height: 170, colorDark: '#0F111A', colorLight: '#FFFFFF', correctLevel: QRCode.CorrectLevel.H });
  $('qrLabel').textContent = name || 'Pide tu canción';
  $('qrOut').classList.remove('hidden');
}

function downloadQr() {
  const canvas = document.querySelector('#qrCanvas canvas');
  const img = document.querySelector('#qrCanvas img');
  const dataUrl = canvas ? canvas.toDataURL('image/png') : img?.src;
  if (!dataUrl) return;
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = 'QR-karaoke-carta.png';
  a.click();
}

// ---------------- Utilidades ----------------
const who = (s) => [s.singer, s.table].filter(Boolean).join(' · ');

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
