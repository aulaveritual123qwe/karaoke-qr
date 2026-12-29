'use strict';

const defaults = Object.freeze({
  accepting: true, rotation: true, maxPending: 2, perTurn: 1, maxMinutes: 5, gapSeconds: 10
});

function validateSettings(input) {
  const result = {};
  for (const key of ['accepting', 'rotation']) {
    if (typeof input?.[key] !== 'boolean') throw new Error('Revisa las opciones del local.');
    result[key] = input[key];
  }
  for (const [key, min, max] of [
    ['maxPending', 1, 20], ['perTurn', 1, 10], ['maxMinutes', 0, 60], ['gapSeconds', 0, 120]
  ]) {
    const value = input[key];
    if (!Number.isInteger(value) || value < min || value > max) throw new Error('Revisa los límites de las canciones.');
    result[key] = value;
  }
  return result;
}

// Los pedidos anteriores a esta versión no tenían identificador de navegador.
const owner = song => song.owner || 'anterior:' + song.singer + ':' + song.table;
const current = queue => queue.find(s => s.status === 'playing');
const waiting = queue => queue.filter(s => s.status === 'waiting');
const previous = queue => queue.filter(s => s.status === 'done').at(-1);
const resumeAt = queue => current(queue) ? 0 : previous(queue)?.resumeAt || 0;

// Se conserva la fila resultante entre turnos. Quien está cantando va al
// final de la primera ronda al completar su cupo de canciones consecutivas.
function arrange(queue, settings) {
  const done = queue.filter(s => s.status === 'done');
  const playing = current(queue);
  const last = playing || (resumeAt(queue) ? done.at(-1) : null);
  const pending = waiting(queue);
  const result = [];
  if (settings.rotation) {
    const groups = new Map();
    for (const song of pending) {
      const key = owner(song);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(song);
    }
    if (last && groups.has(owner(last))) {
      const group = groups.get(owner(last));
      groups.delete(owner(last));
      result.push(...group.splice(0, Math.max(0, settings.perTurn - (last.streak || 1))));
      if (group.length) groups.set(owner(last), group);
    }
    while (groups.size) {
      for (const [key, group] of groups) {
        result.push(...group.splice(0, settings.perTurn));
        if (!group.length) groups.delete(key);
      }
    }
  } else {
    result.push(...pending.sort((a, b) => a.createdAt - b.createdAt));
  }
  // El DJ puede adelantar una canción concreta por encima de las rondas.
  const ordered = result.filter(s => s.position == null);
  for (const song of pending.filter(s => s.position != null).sort((a, b) => a.position - b.position)) {
    ordered.splice(song.position, 0, song);
  }
  return done.concat(playing || [], ordered);
}

function advance(queue, settings, { finish = false, target, now = Date.now() } = {}) {
  const playing = current(queue);
  const last = playing || (resumeAt(queue) ? previous(queue) : null);
  const next = target || waiting(queue)[0];
  if (playing) playing.status = 'done';
  if (last) delete last.resumeAt;
  if (finish && playing && next && settings.gapSeconds) {
    playing.resumeAt = now + settings.gapSeconds * 1000;
  } else if (next) {
    next.status = 'playing';
    next.streak = last && owner(last) === owner(next) ? (last.streak || 1) + 1 : 1;
    delete next.position;
    for (const song of waiting(queue)) {
      if (song.position != null) song.position = Math.max(0, song.position - 1);
    }
  }
  const done = queue.filter(s => s.status === 'done' && s !== playing);
  if (playing) done.push(playing);
  return arrange(done.slice(-50).concat(current(queue) || [], waiting(queue)), settings);
}

module.exports = { defaults, validateSettings, current, waiting, resumeAt, arrange, advance };
