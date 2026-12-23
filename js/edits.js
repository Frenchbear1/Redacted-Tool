// Applies review edits, mirrors them to matching pages, and undoes both together.
import { compare, carry, distinctive } from './match.js?v=8';
import { norm } from './classify.js?v=8';

export const sync = { on: true };
let coverId = 0;

// Compare a freshly read page with every page already here.
export function linkPage(pg, others) {
  pg.links = new Map();
  for (const o of others) {
    if (o === pg || !o.links) continue;
    try { const ab = compare(pg, o), ba = ab && compare(o, pg); if (ab && ba) { const kind = ab.kind === 'copy' && ba.kind === 'copy' ? 'copy' : 'form'; pg.links.set(o, { ...ab, kind }); o.links.set(pg, { ...ba, kind }); } } catch (e) { console.warn('Match check failed', e); }
  }
}
export function unlinkPage(pg) { if (pg.links) for (const o of pg.links.keys()) o.links.delete(pg); }

export const partners = pg => (!sync.on || pg.file.solo || !pg.links ? [] : [...pg.links].filter(([o]) => !o.file.solo));
// Other files matching any page of f → Map(file → 'copy' | 'form')
export function matches(f) {
  const m = new Map();
  for (const pg of f.pages) if (pg.links) for (const [o, l] of pg.links) if (o.file !== f) m.set(o.file, m.get(o.file) === 'copy' || l.kind === 'copy' ? 'copy' : 'form');
  return m;
}

function put(pg, ch, log) {
  if (!ch.force.length && !ch.add.length && !ch.drop.length) return false;
  const e = { pg, force: ch.force.map(([w]) => [w, w.force]), add: ch.add, drop: ch.drop };
  ch.force.forEach(([w, f]) => { w.force = f; });
  pg.covers = pg.covers.filter(c => !ch.drop.includes(c)).concat(ch.add);
  log.push(e); return true;
}

// edit: { hide, show, cover, uncover }. Returns { pages: Set of changed pages, repeats }
export function commit(pg, edit) {
  for (const c of edit.cover || []) c.id = c.id || 'c' + (++coverId);
  const log = [], force = new Map();
  (edit.show || []).forEach(w => force.set(w, 'keep')); (edit.hide || []).forEach(w => force.set(w, 'hide'));
  let repeats = 0; // the same number elsewhere in this file gets hidden too
  const nums = new Set((edit.hide || []).filter(w => distinctive(w.text)).map(w => norm(w.text)));
  const rep = p => p.words.filter(w => !w.hidden && !force.has(w) && nums.has(norm(w.text)));
  if (nums.size) for (const p of pg.file.pages) { const r = rep(p); repeats += r.length; if (p === pg) r.forEach(w => force.set(w, 'hide')); else put(p, { force: r.map(w => [w, 'hide']), add: [], drop: [] }, log); }
  put(pg, { force: [...force], add: edit.cover || [], drop: edit.uncover || [] }, log);
  for (const [o, link] of partners(pg)) put(o, carry(pg, o, link, edit), log);
  if (log.length) { pg.hist = pg.hist || []; pg.hist.push(log); if (pg.hist.length > 60) pg.hist.shift(); }
  return { pages: new Set(log.map(e => e.pg)), repeats };
}

export function undo(pg) {
  const log = pg.hist && pg.hist.pop(); if (!log) return new Set();
  for (const e of log.slice().reverse()) {
    for (const [w, f] of e.force) w.force = f;
    e.pg.covers = e.pg.covers.filter(c => !e.add.includes(c)).concat(e.drop);
  }
  return new Set(log.map(e => e.pg));
}

// A new page joins: bring over edits already made on its matches (true copies first).
export function adopt(pg) {
  const src = partners(pg).filter(([o]) => o.covers.length || o.words.some(w => w.force)).sort((a, b) => (a[1].kind === 'copy' ? 0 : 1) - (b[1].kind === 'copy' ? 0 : 1))[0];
  if (!src) return null;
  const [o] = src, link = o.links.get(pg);
  const done = put(pg, carry(o, pg, link, { hide: o.words.filter(w => w.force === 'hide'), show: o.words.filter(w => w.force === 'keep'), cover: o.covers }), []);
  if (link.kind === 'copy' && o.file.cats && !pg.file.cats) pg.file.cats = new Set(o.file.cats);
  return done ? o.file : null;
}
