import { wordsFromLine } from './ink.js?v=7';
import { sealedWorker } from './spawn.js?v=7';
// Runs PP-OCR on a pool of workers so several lines (and pages) are read at the same time.
const TAU = Math.PI * 2;
const ptr = matchMedia('(pointer: coarse)').matches;

// Hosts hand out one job at a time to whichever worker is free.
let pool = [], queue = [], seq = 0, readyP = null, current = null;

export function poolSize(heavy) {
  const c = navigator.hardwareConcurrency || 4, mem = navigator.deviceMemory || (ptr ? 4 : 8);
  const n = Math.min(Math.max(1, Math.floor(c * 0.6)), ptr ? 2 : 8, Math.max(1, Math.floor(mem)));
  return heavy ? Math.min(n, mem >= 8 ? 3 : 1) : n;
}

function spawn() {
  const w = sealedWorker(new URL('./ocr-worker.js?v=7', import.meta.url).href);
  const h = { w, busy: null };
  w.onmessage = ({ data }) => { const j = h.busy; h.busy = null; pump(); if (j) data.err ? j.rej(new Error(data.err)) : j.res(data.r); };
  w.onerror = e => { e.preventDefault && e.preventDefault(); const j = h.busy; h.busy = null; pool = pool.filter(x => x !== h); if (j) j.rej(new Error(e.message || 'The reader stopped working.')); if (!pool.length) { readyP = null; queue.splice(0).forEach(q => q.rej(new Error('The reader stopped working.'))); } };
  return h;
}
function send(h, j) { h.busy = j; h.w.postMessage({ ...j.msg, id: ++seq }, j.tr || []); }
function pump() { for (const h of pool) { if (!queue.length) return; if (!h.busy) send(h, queue.shift()); } }
const job = (msg, tr) => new Promise((res, rej) => { queue.push({ msg, tr, res, rej }); pump(); });

// files: () => Promise<{detBuf, recBuf, chars}>
export function useModel(id, heavy, files) {
  if (current === id && readyP) return readyP;
  stop(); current = id;
  const mine = readyP = (async () => {
    const f = await files();
    if (current !== id) throw new Error('Switched reader');
    const hs = Array.from({ length: poolSize(heavy) }, spawn);
    const boot = h => new Promise((res, rej) => send(h, { msg: { op: 'load', ...f }, res, rej })).then(() => { if (current === id) { pool.push(h); pump(); } else h.w.terminate(); });
    // ready as soon as the first worker is up; the rest join when they finish loading
    const boots = hs.map(boot);
    boots.forEach(b => b.catch(() => {}));
    await Promise.any(boots).catch(e => { throw e.errors ? e.errors[0] : e; });
  })();
  mine.catch(() => { if (readyP === mine) { readyP = null; current = null; } });
  return mine;
}
export function stop() { pool.forEach(h => h.w.terminate()); queue.splice(0).forEach(q => q.rej(new Error('Switched reader'))); pool = []; readyP = null; current = null; }

function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d', { willReadFrequently: true })]; }

// Straightens one line of the page into a 48px-high strip. r = {cx, cy, w, h, a} in page pixels.
export function strip(src, r) {
  const H = 48, s = H / r.h, W = Math.max(8, Math.min(4000, Math.round(r.w * s)));
  const [, x] = canvas(W, H);
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); x.imageSmoothingQuality = 'high';
  x.translate(W / 2, H / 2); x.scale(W / r.w, s); x.rotate(-r.a); x.translate(-r.cx, -r.cy);
  // draw only the part of the page this line covers
  const e = Math.hypot(r.w, r.h) / 2, c = Math.abs(Math.cos(r.a)), n = Math.abs(Math.sin(r.a));
  const hw = Math.min(e, (r.w * c + r.h * n) / 2) + 2, hh = Math.min(e, (r.w * n + r.h * c) / 2) + 2;
  const x0 = Math.max(0, Math.floor(r.cx - hw)), y0 = Math.max(0, Math.floor(r.cy - hh)), x1 = Math.min(src.width, Math.ceil(r.cx + hw)), y1 = Math.min(src.height, Math.ceil(r.cy + hh));
  if (x1 > x0 && y1 > y0) x.drawImage(src, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
  return { px: x.getImageData(0, 0, W, H).data, W, H };
}
export const readStrip = (src, r, words) => { const s = strip(src, r); return job({ op: 'rec', words, ...s }, [s.px.buffer]); };

// The same line found by two bands: keep the fuller one.
function unique(rs) {
  const box = r => { const c = Math.abs(Math.cos(r.a)), s = Math.abs(Math.sin(r.a)), w = (r.w * c + r.h * s) / 2, h = (r.w * s + r.h * c) / 2; return [r.cx - w, r.cy - h, r.cx + w, r.cy + h]; };
  const out = [];
  for (const r of rs.slice().sort((a, b) => b.w * b.h - a.w * a.h)) {
    const p = box(r), c = Math.cos(r.a), n = Math.sin(r.a);
    if (!out.some(o => { const q = box(o), w = Math.min(p[2], q[2]) - Math.max(p[0], q[0]), dx = r.cx - o.cx, dy = r.cy - o.cy; return w > 0.6 * (p[2] - p[0]) && Math.abs(dy * c - dx * n) < Math.min(r.h, o.h) * 0.5; })) out.push(r);
  }
  return out;
}

export async function findLines(src, side) {
  const s = Math.min(1, side / Math.max(src.width, src.height));
  const W = Math.max(32, Math.round(src.width * s / 32) * 32), H = Math.max(32, Math.round(src.height * s / 32) * 32);
  const [, x] = canvas(W, H); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, W, H);
  const det = async (y, h) => { const px = x.getImageData(0, y, W, h).data; return (await job({ op: 'det', px, W, H: h }, [px.buffer])).map(r => ({ ...r, cy: r.cy + y })); };
  // Several workers each take a horizontal band. Bands overlap, and a line belongs to the band its middle is in.
  // If a line is cut by a band's edge (steep tilt, sideways text), look at the whole page in one go instead.
  const n = Math.min(pool.length, 4, Math.floor(H / 256)), lap = 96; let rs = null;
  if (n > 1) {
    const core = Math.ceil(H / n / 32) * 32;
    const parts = await Promise.all(Array.from({ length: n }, async (_, i) => {
      const a = i * core, b = Math.min(H, a + core), y0 = Math.max(0, a - lap), y1 = Math.min(H, b + lap); if (b <= a) return [];
      const got = (await det(y0, y1 - y0)).filter(r => r.cy >= a - 16 && r.cy < b + 16); // both neighbours may claim a line on the border
      return got.some(r => { const e = (r.w * Math.abs(Math.sin(r.a)) + r.h * Math.cos(r.a)) / 2; return (y0 > 0 && r.cy - e < y0 + 3) || (y1 < H && r.cy + e > y1 - 3); }) ? null : got;
    }));
    if (parts.every(Boolean)) rs = unique(parts.flat());
  }
  if (!rs) rs = await det(0, H);
  const sx = src.width / W, sy = src.height / H;
  return rs.map(r => ({ cx: r.cx * sx, cy: r.cy * sy, w: r.w * sx, h: r.h * sy, a: r.a, s: r.s }));
}

const turn = (r, q) => (q % 2 ? { ...r, w: r.h, h: r.w, a: r.a + q * Math.PI / 2 } : { ...r, a: r.a + q * Math.PI / 2 });

// Which way up is the page? 0-3 quarter turns, decided by reading a few long lines each way.
async function orientation(src, rs) {
  if (!rs.length) return 0;
  const area = r => r.w * r.h, tall = r => r.h > r.w * 1.5, wide = r => r.w > r.h * 1.5;
  const t = rs.filter(tall).reduce((n, r) => n + area(r), 0), w = rs.filter(wide).reduce((n, r) => n + area(r), 0);
  const side = t > w * 1.5, pick = rs.filter(side ? tall : wide).sort((a, b) => area(b) - area(a)).slice(0, 4);
  if (!pick.length) return 0;
  const score = async q => { const o = await Promise.all(pick.map(r => readStrip(src, turn(r, q)))); return o.reduce((n, l) => n + l.p * Math.min(12, l.text.length), 0) / pick.length; };
  const [a, b] = side ? [1, 3] : [0, 2], sa = await score(a);
  if (!side && sa > 8) return 0;
  return (await score(b)) > sa * 1.15 ? b : a;
}

const med = l => { const s = l.slice().sort((a, b) => a - b); return s[s.length >> 1] || 0; };

// Reads a page canvas. skip(r) lets the caller ignore lines it already knows (PDF text).
export async function readPage(src, side, progress, skip) {
  let rs = await findLines(src, side); progress(0.25);
  if (skip) rs = rs.filter(r => !skip(r));
  const q = await orientation(src, rs);
  let done = 0;
  const lines = await Promise.all(rs.map(async r => {
    let box = turn(r, q), out;
    if (box.h > box.w * 1.8) { // a sideways note on an upright page: try both directions
      const [x, y] = [turn(box, 1), turn(box, 3)], [ox, oy, oz] = await Promise.all([x, y, box].map(b => readStrip(src, b, true)));
      [box, out] = [[x, ox], [y, oy], [box, oz]].sort((m, n) => n[1].p * Math.min(4, n[1].text.length) - m[1].p * Math.min(4, m[1].text.length))[0];
    } else out = await readStrip(src, box, true);
    progress(0.25 + 0.75 * (++done / rs.length));
    return { box, out };
  }));
  const good = lines.filter(l => l.out.p > 0.25 && l.out.words && l.out.words.length);
  // barely legible lines are kept, but never trusted enough to leave visible as a label
  for (const l of good) if (l.out.p < 0.6) l.out.words.forEach(w => { w.unread = true; });
  // Fail safe: print sitting between two pieces of the same line that the line finder stepped over
  const extra = await Promise.all(gapsBetween(good.map(l => l.box)).map(async box => {
    const st = strip(src, box), left = wordsFromLine(st.px, st.W, st.H, []); if (!left.words.length) return null;
    const o = await readStrip(src, box, true);
    return { box, out: o.p > 0.6 && o.words.length ? o : { ...left, W: st.W, p: 0, text: '' } };
  }));
  good.push(...extra.filter(Boolean));
  const angle = med(good.filter(l => l.out.text.length > 5).map(l => l.box.a));
  return { again: lines.filter(l => l.out.again).length, lines: lines.length, words: tidy(good.flatMap(l => toPage(l.box, l.out))), angle };
}

// Neighbouring pieces of one line → the stretch between them. The longer piece sets the direction,
// because the angle of a two-letter piece is mostly noise.
function gapsBetween(bs) {
  const out = [], seen = new Set();
  bs.forEach((p, i) => {
    const c = Math.cos(p.a), s = Math.sin(p.a);
    for (const side of [1, -1]) {
      let best = -1, bd = 1e9, bv = 0;
      bs.forEach((q, j) => {
        if (i === j || (q.w > q.h * 4 && Math.abs(wrapAngle(q.a - p.a)) > 0.12)) return;
        const x = q.cx - p.cx, y = q.cy - p.cy, u = (x * c + y * s) * side, v = y * c - x * s, d = u - (p.w + q.w) / 2;
        if (u > 0 && Math.abs(v) < Math.max(p.h, q.h) * 0.5 && d > -p.h && d < bd) { bd = d; best = j; bv = v; }
      });
      if (best < 0 || bd < p.h * 0.2 || bd > p.h * 7 || (bs[best].w > p.w && bs[best].w > bs[best].h * 4)) continue;
      const k = i < best ? i + ':' + best : best + ':' + i; if (seen.has(k)) continue; seen.add(k);
      const u = side * (p.w / 2 + bd / 2), v = bv / 2;
      out.push({ cx: p.cx + u * c - v * s, cy: p.cy + u * s + v * c, w: bd, h: p.h, a: p.a });
    }
  });
  return out;
}
// Unread leftovers that sit on top of a word that was read are just stray ink from that word.
function tidy(ws) {
  const hit = (a, b) => { const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0); return w > 0 && h > 0 && w * h > 0.4 * (a.x1 - a.x0) * (a.y1 - a.y0); };
  const read = ws.filter(w => !w.unread); return ws.filter(w => !w.unread || !read.some(r => hit(w.b, r.b)));
}

// Crop coordinates → page coordinates.
export function toPage(box, out) {
  const s = box.h / 48, c = Math.cos(box.a), n = Math.sin(box.a), W = out.W, sx = box.w / W;
  const at = (x, y) => { const u = (x - W / 2) * sx, v = (y - 24) * s; return [box.cx + u * c - v * n, box.cy + u * n + v * c]; };
  // capital-letter height of the line: tallest word that has a capital, digit or tall letter
  const tall = out.words.filter(w => /[\p{Lu}\dbdfhklt]/u.test(w.text)), h = (tall.length ? tall : out.words).map(w => Math.min(out.base, 46) - w.y0).sort((a, b) => a - b);
  const cap = out.cap || Math.max(8, h[h.length >> 1] * (tall.length ? 1 : 1.35));
  return out.words.map(w => {
    const base = Math.min(w.y1, Math.max(out.base, w.y0 + (w.y1 - w.y0) * 0.5)), q = [at(w.x0, w.y0), at(w.x1, w.y0), at(w.x1, w.y1), at(w.x0, w.y1)], o = at(w.x0, base);
    return {
      text: w.text, conf: w.p, unread: w.unread,
      g: { x: o[0], y: o[1], a: box.a, w: (w.x1 - w.x0) * sx, up: (base - w.y0) * s, down: Math.max(0, w.y1 - base) * s, cap: cap * s },
      b: { x0: Math.min(...q.map(p => p[0])), y0: Math.min(...q.map(p => p[1])), x1: Math.max(...q.map(p => p[0])), y1: Math.max(...q.map(p => p[1])) },
    };
  });
}

export const wrapAngle = a => { a %= TAU; return a > Math.PI ? a - TAU : a < -Math.PI ? a + TAU : a; };
