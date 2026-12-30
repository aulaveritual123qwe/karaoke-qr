'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { defaults, validateSettings, arrange, advance, current, waiting, resumeAt } = require('./turnos');

function requests(names) {
  return [...names].map((owner, i) => ({ owner, id: i + 1, createdAt: i, status: 'waiting' }));
}

const order = queue => waiting(queue).map(song => song.id);

test('Alterna por navegador, respeta turnos dobles y vuelve al orden cronológico', () => {
  const q = arrange(requests('AAABBC'), defaults);
  assert.deepEqual(order(q), [1, 4, 6, 2, 5, 3]);
  assert.deepEqual(order(arrange(q, { ...defaults, perTurn: 2 })), [1, 2, 4, 5, 6, 3]);
  assert.deepEqual(order(arrange(q, { ...defaults, rotation: false })), [1, 2, 3, 4, 5, 6]);
});

test('Incorpora al recién llegado aunque ya esté sonando la primera de tres', () => {
  const q = requests('AAAB');
  const b = q.pop();
  let live = advance(q, defaults);
  live = arrange([...live, b], defaults);
  assert.deepEqual(order(live), [4, 2, 3]);
  live = advance(live, defaults, { finish: true, now: 123 });
  assert.equal(current(live), undefined);
  assert.equal(resumeAt(live), 10123);
  live = advance(live, defaults);
  assert.equal(current(live).id, 4);
  assert.equal(resumeAt(live), 0);
});

test('La pausa no cambia el orden ni reinicia el cupo de una ronda doble', () => {
  const settings = { ...defaults, perTurn: 2 };
  let q = arrange(requests('AAAABBC'), settings);
  const played = [];
  while (waiting(q).length) {
    q = advance(q, settings);
    played.push(current(q).id);
    q = advance(q, settings, { finish: true });
  }
  assert.deepEqual(played, [1, 2, 5, 6, 7, 3, 4]);
});

test('Sin pausa, termina la última canción y arranca otro pedido inmediato', () => {
  const settings = { ...defaults, gapSeconds: 0 };
  let q = advance(requests('A'), settings);
  q = advance(q, settings, { finish: true });
  assert.equal(current(q), undefined);
  assert.equal(resumeAt(q), 0);
  q.push(requests('AB')[1]);
  assert.equal(current(advance(q, settings)).owner, 'B');
});

test('Valida ajustes, incluido el modo de canciones completas', () => {
  assert.equal(validateSettings({ ...defaults, maxMinutes: 0 }).maxMinutes, 0);
  for (const values of [{ maxMinutes: -1 }, { perTurn: 0 }, { maxPending: 2.3 }, { gapSeconds: 121 }, { accepting: 'false' }]) {
    assert.throws(() => validateSettings({ ...defaults, ...values }));
  }
});

// Cada prueba HTTP usa una carpeta temporal, sin leer los datos del local.
async function fixture(t, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-test-'));
  const vars = { KARAOKE_DATA_DIR: dir, DJ_PIN: '', DJ_USER: '', DJ_PASSWORD: '',
    RENDER: '', NODE_ENV: 'test', RAILWAY_ENVIRONMENT: '', FLY_APP_NAME: '', ...env };
  let server;
  async function stop() {
    if (!server?.listening) return;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  async function restart() {
    await stop();
    const original = process.env;
    try {
      process.env = { ...original, ...vars };
      delete require.cache[require.resolve('./server')];
      server = require('./server');
    } finally { process.env = original; }
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  }
  t.after(async () => {
    await stop();
    for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file));
    fs.rmdirSync(dir);
  });
  await restart();
  async function api(route, body, cookie = '') {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  }
  return { api, restart, port: () => server.address().port };
}

const song = i => ({ singer: 'Alex', title: 'Prueba ' + i, videoId: 'prueba0000' + i });
const credentials = { username: 'local', password: 'cuenta-de-prueba' };

test('Alta local, ajustes protegidos, persistencia y cierre de sesión', async t => {
  const { api, restart } = await fixture(t);
  assert.equal((await api('info')).data.access, 'setup');
  assert.equal((await api('dj/settings', defaults)).status, 401);
  const { cookie } = await api('dj/setup', credentials);
  assert.ok(cookie);
  assert.equal((await api('dj/setup', credentials)).status, 403);
  assert.equal((await api('dj/settings', {}, cookie)).status, 400);
  const config = { ...defaults, accepting: false, maxMinutes: 4 };
  assert.equal((await api('dj/settings', config, cookie)).status, 200);
  assert.equal((await api('songs', song(1))).status, 409);
  await restart();
  assert.deepEqual((await api('info')).data.settings, config);
  assert.equal((await api('dj/next', { fromId: null }, cookie)).status, 401);
  const login = await api('dj/login', credentials);
  assert.ok(login.cookie);
  assert.equal((await api('dj/logout', {}, login.cookie)).status, 200);
  assert.equal((await api('dj/settings', defaults, login.cookie)).status, 401);
});

test('Dos clientes con igual nombre e IP tienen cupos propios y se recuperan al reiniciar', async t => {
  const { api, restart } = await fixture(t, { DJ_PIN: '4798' });
  const pin = { username: 'admin', password: '4798' };
  const a = await api('songs', song(1));
  assert.equal(a.status, 201);
  assert.equal((await api('songs', song(1), a.cookie)).status, 409);
  const attempts = await Promise.all([2, 3].map(i => api('songs', song(i), a.cookie)));
  assert.deepEqual(attempts.map(r => r.status).sort(), [201, 409]);
  assert.equal((await api('songs', { ...song(4), singer: 'Otra' }, a.cookie)).status, 409);
  const b = await api('songs', song(5));
  assert.equal(b.status, 201);
  assert.notEqual(a.cookie, b.cookie);
  await restart();
  const q = (await api('queue')).data;
  assert.equal(q[1].id, b.data.id);
  assert.ok(q.every(s => !('owner' in s)));
  const dj = (await api('dj/login', pin)).cookie;
  await api('dj/auto', { fromId: null }, dj);
  assert.equal((await api('songs', song(6), a.cookie)).status, 201);
  await api('dj/next', { fromId: a.data.id }, dj);
  await api('dj/next', { fromId: a.data.id }, dj);
  assert.equal(current((await api('queue')).data).id, b.data.id);
});

test('El encargado puede subir, reproducir y quitar canciones', async t => {
  const { api } = await fixture(t, { DJ_PASSWORD: credentials.password, DJ_USER: credentials.username });
  const dj = (await api('dj/login', credentials)).cookie;
  const a = (await api('songs', song(1))).data;
  const b = (await api('songs', song(2))).data;
  const c = (await api('songs', song(3))).data;
  await api('dj/up', { id: c.id }, dj);
  assert.deepEqual(order((await api('queue')).data), [a.id, c.id, b.id]);
  await api('dj/play', { id: b.id }, dj);
  await api('dj/delete', { id: a.id }, dj);
  const q = (await api('queue')).data;
  assert.equal(current(q).id, b.id);
  assert.deepEqual(order(q), [c.id]);
});

test('Una instalación pública sin credenciales no admite crear cuentas ni controlar la cabina', async t => {
  const { api } = await fixture(t, { NODE_ENV: 'production' });
  assert.equal((await api('info')).data.access, 'unconfigured');
  assert.equal((await api('dj/setup', credentials)).status, 403);
  assert.equal((await api('dj/reset', {})).status, 401);
});

// El reloj y la API del reproductor se simulan sin cargar videos externos.
function booth() {
  const vm = require('node:vm');
  const calls = [];
  const elements = new Map();
  const ctx = vm.createContext({
    document: {
      addEventListener() {},
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, { classList: { add() {}, remove() {} } });
        return elements.get(id);
      }
    },
    YT: { PlayerState: { PLAYING: 1 } },
    setTimeout() {},
    record(action, body) { calls.push({ action, body }); }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'js/pantalla.js'), 'utf8'), ctx);
  const controls = vm.runInContext(`
    dj = async (action, body) => record(action, body);
    S.playerReady = S.connected = true;
    S.settings = { maxMinutes: 1 };
    S.player = {
      seconds: 0, paused: false,
      getCurrentTime() { return this.seconds; },
      getPlayerState() { return this.paused ? 2 : 1; },
      stopVideo() {}, loadVideoById() {},
      pauseVideo() { this.paused = true; }
    };
    ({ S, syncPlayer, tick, finishSong })
  `, ctx);
  return { ...controls, calls };
}

test('Cabina: no corta un video pausado y al llegar al límite pide un solo avance', () => {
  const { S, syncPlayer, tick, calls } = booth();
  S.queue = [{ id: 'a', status: 'playing' }];
  syncPlayer();
  S.started = true;
  S.player.seconds = 59;
  tick();
  S.player.paused = true;
  S.player.seconds = 60;
  tick();
  assert.equal(calls.length, 0);
  S.player.paused = false;
  tick();
  tick();
  assert.ok(S.player.paused);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, 'finish');
  assert.equal(calls[0].body.fromId, 'a');
});

test('Cabina: el pedido nuevo arranca aunque todavía se esté confirmando el final anterior', () => {
  const { S, syncPlayer, finishSong, calls } = booth();
  S.queue = [{ id: 'a', status: 'playing' }];
  syncPlayer();
  finishSong();
  S.queue = [];
  syncPlayer();
  S.queue = [{ id: 'b', status: 'waiting' }];
  syncPlayer();
  assert.deepEqual(calls.map(c => c.action), ['finish', 'auto']);
  assert.equal(calls[1].body.fromId, null);
});

test('Filtro de groserías', () => {
  const { hasBadWords } = require('./filtro');
  for (const bad of ['eres un pendejo', 'p.u.t.a', 'PUTAAA', 'm1erda', 'coño']) assert.ok(hasBadWords(bad), bad);
  for (const ok of ['Para Luis, ¡feliz cumple! 🎉', 'Saludos a la mesa 4', 'computadora', 'disputa', 'Hércules']) {
    assert.ok(!hasBadWords(ok), ok);
  }
});

test('Dedicatoria con la canción', async t => {
  const { api } = await fixture(t);
  const ok = await api('songs', { ...song(1), dedication: '  Para Luis, feliz cumple  ' });
  assert.equal(ok.status, 201);
  assert.equal((await api('queue')).data[0].dedication, 'Para Luis, feliz cumple');
  assert.equal((await api('songs', { ...song(2), dedication: 'para el pendejo' })).status, 400);
  const plain = await api('songs', song(3));
  assert.ok(!('dedication' in plain.data));
});

// Lee el primer evento "room" que recibe una conexión
async function room(port, cookie = '') {
  const res = await fetch('http://127.0.0.1:' + port + '/api/events', { headers: { cookie } });
  const reader = res.body.getReader();
  let text = '';
  while (!text.includes('\n\n')) text += new TextDecoder().decode((await reader.read()).value);
  reader.cancel();
  return JSON.parse(text.split('\n').find(l => l.startsWith('data: ')).slice(6));
}

test('Saludos: esperan al DJ, solo la cabina los ve y luego salen en la TV', async t => {
  const { api, port } = await fixture(t, { DJ_PASSWORD: credentials.password, DJ_USER: credentials.username });
  assert.equal((await api('greetings', { from: '', text: 'Hola' })).status, 400);
  assert.equal((await api('greetings', { from: 'Ana', text: 'eres un pendejo' })).status, 400);
  const sent = await api('greetings', { from: 'Ana', table: 'Mesa 4', text: '¡Saludos a todos!' });
  assert.equal(sent.status, 201);
  assert.equal(sent.data.status, 'pending');
  await api('greetings', { from: 'Ana', text: 'Otro saludo' }, sent.cookie);
  assert.equal((await api('greetings', { from: 'Ana', text: 'Tercero' }, sent.cookie)).status, 409);

  const guest = await room(port(), sent.cookie);
  assert.equal(guest.pendingGreetings, undefined);
  assert.deepEqual(guest.greetings, []);
  assert.equal(guest.myGreetings.length, 2);

  assert.equal((await api('dj/greeting-approve', { id: sent.data.id })).status, 401);
  const dj = (await api('dj/login', credentials)).cookie;
  const booth = await room(port(), dj);
  assert.equal(booth.pendingGreetings.length, 2);
  assert.ok(booth.pendingGreetings.every(g => !('owner' in g)));

  assert.equal((await api('dj/greeting-approve', { id: sent.data.id }, dj)).status, 200);
  const other = booth.pendingGreetings.find(g => g.id !== sent.data.id);
  assert.equal((await api('dj/greeting-delete', { id: other.id }, dj)).status, 200);
  const tv = await room(port());
  assert.deepEqual(tv.greetings, [{ id: sent.data.id, from: 'Ana', table: 'Mesa 4', text: '¡Saludos a todos!' }]);
  const mine = await room(port(), sent.cookie);
  assert.deepEqual(mine.myGreetings.map(g => g.status), ['approved']);
});
