/* =========================================================
   KARAOKE QR — App del celular
   1) Escanea el QR de la mesa  (abre ?mesa=Mesa 4)
   2) Busca la canción en YouTube
   3) Pulsa "Pedir" → entra a la cola en orden de pedido
   ========================================================= */

const KEYS = { TABLE: 'kq_table', SINGER: 'kq_singer', MY_IDS: 'kq_my_ids' };

const state = {
  table: localStorage.getItem(KEYS.TABLE) || '',
  queue: [],
  myIds: JSON.parse(localStorage.getItem(KEYS.MY_IDS) || '[]'),
  view: 'search',
  results: []
};

const $ = (id) => document.getElementById(id);

document.addEventListener('DOMContentLoaded', () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});

  // Mesa desde el QR: ?mesa=Mesa%204
  const params = new URLSearchParams(location.search);
  const mesa = (params.get('mesa') || params.get('table') || '').trim();
  if (mesa) {
    setTable(mesa);
    history.replaceState(null, '', location.pathname); // limpia la URL
  }


  // El nombre se recuerda en el celular: solo se escribe la primera vez
  $('singerName').value = localStorage.getItem(KEYS.SINGER) || '';
  $('singerName').addEventListener('input', (e) => localStorage.setItem(KEYS.SINGER, e.target.value.trim()));

  $('tableForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('tableInput').value.trim();
    if (!v) return;
    setTable(v);
    showToast(`Conectado a ${v} 🎤`);
    switchView('search');
  });
  $('tableBadgeBtn').addEventListener('click', () => switchView('table'));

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
  localStorage.setItem(KEYS.TABLE, state.table);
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
  events.onmessage = (ev) => {
    try {
      state.queue = JSON.parse(ev.data);
      renderQueue();
    } catch {}
  };
}

function renderQueue() {
  const playing = state.queue.find((s) => s.status === 'playing');
  const waiting = state.queue.filter((s) => s.status === 'waiting');

  $('nowPlayingTable').textContent = playing && playing.table ? playing.table : 'En vivo';
  $('nowPlayingTitle').textContent = playing ? playing.title : 'Escenario libre';
  $('nowPlayingSinger').textContent = playing ? `🎤 ${who(playing) || '¡A cantar!'}` : '¡Pide una canción y sube a cantar!';

  $('queueStats').textContent = `${waiting.length} ${waiting.length === 1 ? 'canción' : 'canciones'} en espera`;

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
  if (!waiting.length) {
    list.innerHTML = '<div class="empty-state"><p>No hay canciones en espera. ¡Anímate a pedir una!</p></div>';
    return;
  }
  list.innerHTML = waiting
    .map((s, i) => {
      const mine = state.myIds.includes(s.id);
      return `
        <article class="queue-card ${mine ? 'mine' : ''}">
          <div class="queue-pos">#${i + 1}</div>
          <img class="thumb-sm" src="https://i.ytimg.com/vi/${encodeURIComponent(s.videoId)}/default.jpg" alt="" loading="lazy" />
          <div class="queue-info">
            <h4>${escapeHtml(s.title)}</h4>
            <div class="queue-artist"><strong>🎤 ${escapeHtml(who(s) || 'Invitado')}</strong></div>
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
}

// ---------------- Pedir ----------------
async function requestSong(video, btn) {
  const singer = $('singerName').value.trim();
  if (!singer) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    $('singerName').focus();
    $('singerName').classList.add('shake');
    setTimeout(() => $('singerName').classList.remove('shake'), 500);
    return showToast('Primero escribe tu nombre 🙂');
  }
  btn.disabled = true;
  try {
    const res = await fetch('./api/songs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...video, singer, table: state.table || '' })
    });
    const song = await res.json();
    if (!res.ok) throw new Error(song.error);

    state.myIds.push(song.id);
    state.myIds = state.myIds.slice(-30);
    localStorage.setItem(KEYS.MY_IDS, JSON.stringify(state.myIds));
    btn.textContent = '✓ Pedida';
    if (navigator.vibrate) navigator.vibrate(60);
    showToast('¡Canción pedida! 🎶 Mira tu turno en "Cola"');
  } catch (err) {
    btn.disabled = false;
    showToast(err.message || 'No se pudo pedir. Intenta de nuevo.');
  }
}

// ---------------- Utilidades ----------------
// "Nombre · Mesa" si existen (ahora son opcionales)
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
