/* =========================================================
   KARAOKE QR — App del celular
   1) Escanea el QR de la mesa  (abre ?mesa=Mesa 4)
   2) Busca la canción en YouTube
   3) Pulsa "Pedir" y consulta tu turno
   ========================================================= */

const KEYS = { SINGER: 'kq_singer' };

const state = {
  table: '',
  settings: null,
  connected: false,
  mineOnly: false,
  queue: [],
  myIds: [],
  myGreetings: [],
  view: 'search',
  results: []
};

const $ = (id) => document.getElementById(id);

document.addEventListener('DOMContentLoaded', () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});

  // Mesa desde el QR: ?mesa=Mesa%204
  const params = new URLSearchParams(location.search);
  const mesa = (params.get('mesa') || params.get('table') || '').trim();
  if (mesa) setTable(mesa);

  // El nombre se recuerda en el celular: solo se escribe la primera vez
  // Un solo nombre para pedir y para saludar
  const savedName = localStorage.getItem(KEYS.SINGER) || '';
  for (const id of ['singerName', 'greetName']) {
    $(id).value = savedName;
    $(id).addEventListener('input', (e) => {
      const v = e.target.value;
      localStorage.setItem(KEYS.SINGER, v.trim());
      for (const other of ['singerName', 'greetName']) if (other !== id) $(other).value = v;
    });
  }

  $('greetText').addEventListener('input', () => {
    $('greetCount').textContent = $('greetText').value.length + ' / 80';
  });
  $('greetForm').addEventListener('submit', sendGreeting);

  $('tableForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('tableInput').value.trim();
    if (!v) return;
    setTable(v);
    showToast(`Conectado a ${v} 🎤`);
    switchView('search');
  });
  $('tableBadgeBtn').addEventListener('click', () => switchView('table'));

  $('allFilter').addEventListener('click', () => filterQueue(false));
  $('myFilter').addEventListener('click', () => filterQueue(true));
  $('openMine').addEventListener('click', () => { filterQueue(true); switchView('queue'); });

  $('searchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    doSearch($('searchInput').value.trim());
  });

  document.querySelectorAll('.nav-item').forEach((btn) =>
    btn.addEventListener('click', () => switchView(btn.dataset.view))
  );

  updateTableUI();
  switchView('search'); // el QR de la carta entra directo a pedir
  connectLive();
});

// ---------------- Mesa ----------------
function setTable(name) {
  state.table = name.slice(0, 24);
  const url = new URL(location.href);
  url.searchParams.set('mesa', state.table);
  history.replaceState(null, '', url);
  updateTableUI();
}

function updateTableUI() {
  const pill = $('tableBadgeBtn');
  pill.classList.toggle('hidden', !state.table); // la mesa es opcional
  pill.classList.toggle('connected', !!state.table);
  pill.classList.toggle('disconnected', !state.table);
  $('tableBadgeLabel').textContent = state.table || 'Sin mesa';
}

function switchView(view) {
  state.view = view;
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  $('view-' + view).classList.add('active');
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  if (view === 'queue') renderQueue();
  window.scrollTo(0, 0);
}

// ---------------- Cola en vivo ----------------
function connectLive() {
  const events = new EventSource('./api/events');
  events.addEventListener('room', (ev) => {
    const { settings, myIds, myGreetings } = JSON.parse(ev.data);
    state.settings = settings;
    state.myIds = myIds;
    state.myGreetings = myGreetings || [];
    renderGreetings();
  });
  events.onmessage = (ev) => {
    state.queue = JSON.parse(ev.data);
    state.connected = true;
    $('connectionError').classList.add('hidden');
    renderQueue();
  };
  events.onerror = () => {
    state.connected = false;
    $('connectionError').classList.remove('hidden');
    updateAvailability();
  };
}

function filterQueue(mine) {
  state.mineOnly = mine;
  $('allFilter').classList.toggle('active', !mine);
  $('myFilter').classList.toggle('active', mine);
  $('allFilter').setAttribute('aria-pressed', String(!mine));
  $('myFilter').setAttribute('aria-pressed', String(mine));
  renderQueue();
}

const isMine = (s) => state.myIds.includes(s.id);
const ownPending = () => state.queue.filter(s => s.status === 'waiting' && isMine(s));

function updateAvailability() {
  const rules = state.settings;
  const mine = ownPending();
  const available = $('availability');
  const closed = !state.connected || !rules?.accepting;
  const full = rules && mine.length >= rules.maxPending;
  if (rules) {
    const turn = rules.rotation ? rules.perTurn + (rules.perTurn === 1 ? ' canción por turno' : ' canciones por turno') : 'Por orden de pedido';
    $('ruleHint').textContent = turn + (rules.maxMinutes ? ' · Hasta ' + rules.maxMinutes + ' min por canción' : ' · Canciones completas');
  }
  available.textContent = !state.connected ? 'Conectando…' : closed ? 'Pedidos en pausa'
    : full ? 'Cupo lleno hasta tu próximo turno' : mine.length + ' de ' + rules.maxPending + ' en espera';
  available.classList.toggle('limited', closed || !!full);
  document.querySelectorAll('[data-pick]').forEach(btn => {
    const video = state.results[btn.dataset.pick];
    const ordered = mine.some(s => s.videoId === video.videoId);
    btn.disabled = closed || full || ordered || !!btn.dataset.sending;
    btn.textContent = ordered ? 'Pedida' : btn.dataset.sending ? 'Enviando…' : closed ? 'En pausa' : full ? 'Sin cupo' : 'Pedir';
    btn.classList.toggle('ordered', ordered);
  });
}

function renderQueue() {
  const playing = state.queue.find((s) => s.status === 'playing');
  const waiting = state.queue.filter((s) => s.status === 'waiting');

  updateAvailability();
  $('liveLabel').textContent = playing ? (isMine(playing) ? 'ES TU TURNO' : 'CANTANDO AHORA') : 'EN VIVO';
  $('nowPlayingTable').textContent = playing && playing.table ? playing.table : 'Karaoke';
  $('nowPlayingTitle').textContent = playing ? playing.title : 'Escenario libre';
  $('nowPlayingSinger').textContent = playing ? who(playing) : waiting.length ? 'Sigue ' + who(waiting[0]) : 'Busca una canción para empezar.';

  const visible = state.mineOnly ? ownPending() : waiting;
  $('queueTitle').textContent = state.mineOnly ? 'Mis pedidos' : 'Siguen';
  $('queueStats').textContent = visible.length + ' en espera';

  // Badge: tu próximo turno
  const myPos = waiting.findIndex((s) => state.myIds.includes(s.id));
  const badge = $('navQueueBadge');
  if (myPos >= 0) {
    badge.textContent = '#' + (myPos + 1);
    badge.classList.remove('hidden');
  } else if (waiting.length) {
    badge.textContent = waiting.length;
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }

  const list = $('queueList');
  if (!visible.length) {
    list.innerHTML = '<div class="empty-state"><p>' + (state.mineOnly ? 'No tienes pedidos en espera.' : 'No hay canciones en espera.') + '</p></div>';
    return;
  }
  list.innerHTML = visible
    .map((s) => {
      const i = waiting.indexOf(s);
      const mine = state.myIds.includes(s.id);
      return `
        <article class="queue-card ${mine ? 'mine' : ''}">
          <div class="queue-pos">#${i + 1}</div>
          <img class="thumb-sm" src="https://i.ytimg.com/vi/${encodeURIComponent(s.videoId)}/default.jpg" alt="" loading="lazy" />
          <div class="queue-info">
            <h4>${escapeHtml(s.title)}</h4>
            <div class="queue-artist"><strong>${escapeHtml(who(s) || 'Invitado')}</strong></div>
            ${s.dedication ? `<div class="queue-dedication">💌 ${escapeHtml(s.dedication)}</div>` : ''}
            ${mine ? '<span class="meta-tag accent">Tu pedido</span>' : ''}
          </div>
        </article>`;
    })
    .join('');
}

// ---------------- Buscar en YouTube ----------------
async function doSearch(q) {
  const box = $('results');
  if (q.length < 2) return showToast('Escribe el nombre de la canción');
  $('searchInput').blur();
  box.innerHTML = '<div class="empty-state"><p>Buscando…</p></div>';
  try {
    const res = await fetch('./api/search?q=' + encodeURIComponent(q));
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    state.results = data;
    renderResults();
  } catch (err) {
    box.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message || 'No se pudo buscar. Revisa tu conexión.')}</p></div>`;
  }
}

function renderResults() {
  const box = $('results');
  if (!state.results.length) {
    box.innerHTML = '<div class="empty-state"><p>No encontramos nada. Prueba con otro nombre.</p></div>';
    return;
  }
  box.innerHTML = state.results
    .map(
      (v, i) => `
      <article class="result-item">
        <div class="thumb-wrap">
          <img src="https://i.ytimg.com/vi/${encodeURIComponent(v.videoId)}/mqdefault.jpg" alt="" loading="lazy" />
          ${v.duration ? `<span class="duration">${escapeHtml(v.duration)}</span>` : ''}
        </div>
        <div class="result-info">
          <h4>${escapeHtml(v.title)}</h4>
          <p>${escapeHtml(v.channel)}</p>
        </div>
        <button class="btn btn-primary btn-sm" data-pick="${i}">Pedir</button>
      </article>`
    )
    .join('');

  box.querySelectorAll('[data-pick]').forEach((btn) =>
    btn.addEventListener('click', () => requestSong(state.results[btn.dataset.pick], btn))
  );
  updateAvailability();
}

// ---------------- Pedir ----------------
async function requestSong(video, btn) {
  const singer = $('singerName').value.trim();
  if (!singer) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    $('singerName').focus();
    $('singerName').classList.add('shake');
    setTimeout(() => $('singerName').classList.remove('shake'), 500);
    return showToast('Primero escribe tu nombre');
  }
  btn.dataset.sending = 'true';
  updateAvailability();
  try {
    const res = await fetch('./api/songs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...video, singer, table: state.table || '', dedication: $('dedication').value.trim() })
    });
    const song = await res.json();
    if (!res.ok) throw new Error(song.error);

    if (!state.myIds.includes(song.id)) state.myIds.push(song.id);
    $('dedication').value = '';
    renderQueue();
    if (navigator.vibrate) navigator.vibrate(60);
    showToast('Pedido enviado. Mira tu turno en la cola.');
  } catch (err) {
    showToast(err.message || 'No se pudo pedir. Intenta de nuevo.');
  } finally {
    delete btn.dataset.sending;
    updateAvailability();
  }
}

// ---------------- Saludos ----------------
async function sendGreeting(e) {
  e.preventDefault();
  const from = $('greetName').value.trim();
  const text = $('greetText').value.trim();
  if (!from) { $('greetName').focus(); return showToast('Primero escribe tu nombre'); }
  if (text.length < 3) { $('greetText').focus(); return showToast('Escribe tu saludo'); }
  $('greetSend').disabled = true;
  try {
    const res = await fetch('./api/greetings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, text, table: state.table || '' })
    });
    const g = await res.json();
    if (!res.ok) throw new Error(g.error);
    if (!state.myGreetings.some(x => x.id === g.id)) state.myGreetings.push(g);
    $('greetText').value = '';
    $('greetCount').textContent = '0 / 80';
    renderGreetings();
    if (navigator.vibrate) navigator.vibrate(60);
    showToast('¡Enviado! Saldrá en la TV cuando el DJ lo apruebe.');
  } catch (err) {
    showToast(err.message || 'No se pudo enviar. Intenta de nuevo.');
  } finally {
    $('greetSend').disabled = false;
  }
}

function renderGreetings() {
  const list = $('myGreetings');
  if (!state.myGreetings.length) {
    list.innerHTML = '<div class="empty-state"><p>Todavía no mandaste saludos.</p></div>';
    return;
  }
  list.innerHTML = state.myGreetings.slice().reverse().map((g) => `
    <article class="queue-card greet-card">
      <div class="queue-info">
        <h4>${escapeHtml(g.text)}</h4>
        <span class="meta-tag ${g.status === 'approved' ? 'accent' : ''}">${g.status === 'approved' ? '✓ En la TV' : '⏳ Esperando al DJ'}</span>
      </div>
    </article>`).join('');
}

// ---------------- Utilidades ----------------
// La mesa es opcional.
const who = (s) => [s.singer, s.table].filter(Boolean).join(' · ');

let toastTimer;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
