// Finds pages that are copies of each other (or the same form filled in differently),
// works out how one lines up with the other, and carries edits across.
import { norm } from './classify.js?v=8';
import { polyBox } from './paint.js?v=8';

const mid = w => [(w.u.x0 + w.u.x1) / 2, (w.u.y0 + w.u.y1) / 2];
const med = l => { const s = l.slice().sort((a, b) => a - b); return s[s.length >> 1] || 0; };
const key = t => norm(t).replace(/[^\p{L}\p{N}]/gu, '');

function sig(pg) {
  if (pg.sig) return pg.sig;
  const by = new Map(); for (const w of pg.words) { const k = key(w.text); if (k.length > 1) { const l = by.get(k); l ? l.push(w) : by.set(k, [w]); } }
  return (pg.sig = { by, cap: med(pg.words.map(w => w.u.y1 - w.u.y0)) || 20, span: Math.hypot(pg.orig.width, pg.orig.height) });
}

// Affine fit [a b c; d e f] by least squares over [[x,y],[X,Y]] pairs
function solve(ps) {
  let n = 0, mx = 0, my = 0, mX = 0, mY = 0; for (const [p, q] of ps) { n++; mx += p[0]; my += p[1]; mX += q[0]; mY += q[1]; }
  mx /= n; my /= n; mX /= n; mY /= n; let xx = 0, xy = 0, yy = 0, xX = 0, yX = 0, xY = 0, yY = 0;
  for (const [p, q] of ps) { const x = p[0] - mx, y = p[1] - my, X = q[0] - mX, Y = q[1] - mY; xx += x * x; xy += x * y; yy += y * y; xX += x * X; yX += y * X; xY += x * Y; yY += y * Y; }
  const D = xx * yy - xy * xy; if (Math.abs(D) < 1e-3 * (xx + yy) ** 2 * 1e-3) return null;
  const a = (xX * yy - yX * xy) / D, b = (yX * xx - xX * xy) / D, d = (xY * yy - yY * xy) / D, e = (yY * xx - xY * xy) / D;
  return [a, b, mX - a * mx - b * my, d, e, mY - d * mx - e * my];
}
const go = (T, [x, y]) => [T[0] * x + T[1] * y + T[2], T[3] * x + T[4] * y + T[5]];
const sane = T => { const det = T[0] * T[4] - T[1] * T[3], r = T[0] / T[4]; return det > 0.04 && det < 25 && r > 0.6 && r < 1.7 && Math.abs(T[1]) < 0.35 * T[4] && Math.abs(T[3]) < 0.35 * T[0]; };

// → null, or { kind: 'copy' | 'form', to(pt) } mapping page A onto page B
export function compare(A, B) {
  const a = sig(A), b = sig(B); if (a.by.size < 4 || b.by.size < 4) return null;
  let shared = 0; const ps = [];
  for (const [k, l] of a.by) { const m = b.by.get(k); if (!m) continue; shared++; if (l.length === 1 && m.length === 1) ps.push([mid(l[0]), mid(m[0])]); }
  if (shared < Math.min(a.by.size, b.by.size) * 0.25 || ps.length < 5) return null;
  // agree on one alignment despite words that moved
  const tol = Math.max(b.cap * 1.3, b.span * 0.012); let best = null, bn = 0, seed = 7;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const inl = T => ps.filter(([p, q]) => { const r = go(T, p); return Math.hypot(r[0] - q[0], r[1] - q[1]) < tol; });
  for (let i = 0; i < 120; i++) {
    const T = solve([ps[rnd(ps.length)], ps[rnd(ps.length)], ps[rnd(ps.length)]]); if (!T || !sane(T)) continue;
    const n = inl(T).length; if (n > bn) { bn = n; best = T; if (n === ps.length) break; }
  }
  if (!best || bn < 5) return null;
  const T = solve(inl(best)) || best, anchors = inl(T); if (anchors.length < 5 || anchors.length < ps.length * 0.5 || !sane(T)) return null;
  // photos bend: correct each spot by how far off the nearest matching words are
  const to = p => {
    const q = go(T, p), near = anchors.map(([s, d]) => [Math.hypot(s[0] - p[0], s[1] - p[1]), s, d]).sort((x, y) => x[0] - y[0]).slice(0, 4);
    let sw = 0, dx = 0, dy = 0; for (const [dist, s, d] of near) { const w = 1 / (dist + a.cap), r = go(T, s); sw += w; dx += (d[0] - r[0]) * w; dy += (d[1] - r[1]) * w; }
    return [q[0] + dx / sw, q[1] + dy / sw];
  };
  let same = 0, nums = 0, numSame = 0;
  for (const w of A.words) { const m = partner(w, B, to, b.cap), ok = m && key(m.text) === key(w.text); if (ok) same++; if (/\d/.test(w.text)) { nums++; if (ok) numSame++; } }
  const share = same / Math.max(A.words.length, B.words.length);
  if (share > 0.88 && numSame >= nums * 0.92) return { kind: 'copy', to, share };
  // same form: the printed parts line up even though the values differ
  let lab = 0, labHit = 0;
  for (const w of A.words) if (w.cat === 'labels') { lab++; const m = partner(w, B, to, b.cap); if (m && key(m.text) === key(w.text)) labHit++; }
  return lab >= 5 && labHit >= lab * 0.6 && share > 0.25 ? { kind: 'form', to, share } : null;
}

const image = (w, to) => { const [x0, y0] = to([w.u.x0, w.u.y1]), [x1, y1] = to([w.u.x1, w.u.y0]); return { x0: Math.min(x0, x1), x1: Math.max(x0, x1), y0: Math.min(y0, y1), y1: Math.max(y0, y1) }; };
// The word on page B sitting where w sits on page A
function partner(w, B, to, cap) {
  const r = image(w, to), cy = (r.y0 + r.y1) / 2, k = key(w.text); let best = null, bs = 1e9;
  for (const o of B.words) {
    const oy = (o.u.y0 + o.u.y1) / 2; if (Math.abs(oy - cy) > cap * 0.75) continue;
    const d = Math.min(Math.abs(o.u.x0 - r.x0), Math.abs(o.u.x1 - r.x1), Math.abs((o.u.x0 + o.u.x1 - r.x0 - r.x1) / 2));
    if (d > cap * 1.4) continue;
    const s = d + Math.abs(oy - cy) - (key(o.text) === k ? cap * 1.5 : 0); if (s < bs) { bs = s; best = o; }
  }
  return best;
}

const spin = ([x, y], a) => { const c = Math.cos(a), s = Math.sin(a); return [x * c - y * s, x * s + y * c]; };
const hasInk = (pg, b) => {
  const x0 = Math.max(0, Math.floor(b.x0)), y0 = Math.max(0, Math.floor(b.y0)), w = Math.min(pg.orig.width - x0, Math.ceil(b.x1 - b.x0)), h = Math.min(pg.orig.height - y0, Math.ceil(b.y1 - b.y0));
  if (w < 3 || h < 3) return false;
  const d = pg.orig.getContext('2d').getImageData(x0, y0, w, h).data, L = []; for (let i = 0; i < d.length; i += 4) L.push(d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11);
  const m = med(L); return L.filter(v => Math.abs(v - m) > 45).length > L.length * 0.03;
};

// A typed-in number worth hiding everywhere it shows up
export const distinctive = t => { const k = key(t); return k.length >= 4 && /\d.*\d.*\d/.test(k); };

// What an edit on page A means on page B. edit = { hide: [word], show: [word], cover: [polygon], uncover: [polygon] }
// → { force: [[word, 'hide'|'keep']], add: [polygon], drop: [polygon] }
export function carry(A, B, link, edit) {
  const cap = sig(B).cap, force = new Map(), add = [], drop = [];
  for (const w of edit.show || []) { // never reveal a different value than the one that was okayed
    const m = partner(w, B, link.to, cap); if (m && key(m.text) === key(w.text) && m.text.length === w.text.length) force.set(m, 'keep');
  }
  for (const w of edit.hide || []) {
    const r = image(w, link.to), m = partner(w, B, link.to, cap), hit = new Set(m ? [m] : []);
    for (const o of B.words) {
      const x = Math.min(o.u.x1, r.x1) - Math.max(o.u.x0, r.x0), cy = (o.u.y0 + o.u.y1) / 2;
      if (x > (o.u.x1 - o.u.x0) * 0.5 && cy > r.y0 - cap * 0.4 && cy < r.y1 + cap * 0.4) hit.add(o);
      else if (distinctive(w.text) && key(o.text) === key(w.text)) hit.add(o);
    }
    hit.forEach(o => force.set(o, 'hide'));
    if (!hit.size) { // nothing was read there, but if something is printed, cover it
      const e = cap * 0.2, q = [[r.x0 - e, r.y0 - e], [r.x1 + e, r.y0 - e], [r.x1 + e, r.y1 + e], [r.x0 - e, r.y1 + e]].map(p => spin(p, B.angle));
      if (hasInk(B, polyBox(q))) add.push(q);
    }
  }
  for (const c of edit.cover || []) { const q = c.map(p => spin(link.to(spin(p, -A.angle)), B.angle).map(Math.round)); q.id = c.id; if (!B.covers.some(o => o.id === c.id)) add.push(q); }
  for (const c of edit.uncover || []) if (link.kind === 'copy') B.covers.filter(o => o.id && o.id === c.id).forEach(o => drop.push(o));
  return { force: [...force].filter(([w, f]) => w.force !== f), add, drop };
}
