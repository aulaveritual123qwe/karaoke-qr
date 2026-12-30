'use strict';

// Filtro sencillo de groserías para dedicatorias y saludos.
// No es perfecto: por eso los saludos además pasan por el DJ.
const WORDS = new Set([
  'puta', 'putas', 'puto', 'putos', 'putita', 'mierda', 'mierdas', 'verga', 'vergas', 'pinga', 'pingas',
  'cono', 'cojudo', 'cojuda', 'cabron', 'cabrona', 'cabrones', 'pendejo', 'pendeja', 'pendejos',
  'culo', 'culos', 'culero', 'culera', 'maricon', 'maricones', 'marica', 'chucha', 'joder', 'jodete',
  'gilipollas', 'malparido', 'malparida', 'hijueputa', 'hdp', 'ctm', 'csm', 'ptm', 'conchatumadre',
  'conchetumare', 'mamaguevo', 'mamahuevo', 'zorra', 'zorras', 'perra', 'perras', 'huevon', 'weon',
  'imbecil', 'idiota', 'estupido', 'estupida', 'tarado', 'tarada', 'pajero', 'pajera', 'mongol'
]);
const STEMS = ['hijueput', 'hijodeput', 'conchatu', 'conchetu', 'malparid', 'pendej', 'maricon', 'cabron', 'culer', 'mierd', 'vergaz', 'putit', 'putaz'];

function normalize(text) {
  return String(text || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/4|@/g, 'a').replace(/5|\$/g, 's');
}

// "putaaa" -> "puta", pero "perra" se queda igual
const squeeze = (w) => w.replace(/(.)\1{2,}/g, '$1').replace(/([^rl])\1/g, '$1');

function hasBadWords(text) {
  // Une letras sueltas: "p.u.t.a" -> "puta"
  const clean = normalize(text).replace(/\b([a-z])[^a-z]+(?=[a-z]\b)/g, '$1');
  const words = clean.split(/[^a-z]+/).filter(Boolean).flatMap(w => [w, squeeze(w)]);
  if (words.some(w => WORDS.has(w) || STEMS.some(s => w.startsWith(s)))) return true;
  // También "p u t a" o "p.u.t.a"
  const joined = squeeze(clean.replace(/[^a-z]+/g, ''));
  return STEMS.some(s => joined.includes(s));
}

module.exports = { hasBadWords };
