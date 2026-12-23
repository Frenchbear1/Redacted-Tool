// Opens photos and PDFs, and turns each page into a list of words with exact positions.
/* global pdfjsLib */
import { sealedWorker } from './spawn.js?v=6';
import { readPage, readStrip, findLines, strip, toPage, wrapAngle } from './engine.js?v=6';
import { wordsFromLine } from './ink.js?v=6';
if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerPort = sealedWorker(new URL('../vendor/pdf.worker.min.js', import.meta.url).href, false);

// Digits → #, letters → a (A if uppercase), everything else kept.
export function scramble(t) {
  let o = '';
  for (const ch of t) {
    if (/\p{Nd}/u.test(ch)) o += '#';
    else if (/\p{L}/u.test(ch)) o += ch !== ch.toLowerCase() ? 'A' : 'a';
    else o += ch;
  }
  return o;
}

function blank(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
  return [c, x];
}

// → { count, page(n) → {orig, ptW, ptH, layer}, close() }
export async function openFile(file, kind) {
  if (kind !== 'pdf') {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => {
        const i = new Image(); i.onload = () => res(i);
        i.onerror = () => rej(new Error('This image format can’t be opened here. Try a JPG or PNG.'));
        i.src = url;
      });
      const s = Math.min(1, 3200 / Math.max(img.naturalWidth, img.naturalHeight));
      const [c, x] = blank(Math.round(img.naturalWidth * s), Math.round(img.naturalHeight * s));
      x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, c.width, c.height);
      return { count: 1, page: async () => ({ orig: c }), close() {} };
    } finally { URL.revokeObjectURL(url); }
  }
  if (!window.pdfjsLib) throw new Error('PDF reader failed to load.');
  // isEvalSupported off: a booby-trapped PDF font must never be able to run code here
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, enableXfa: false }).promise;
  return {
    count: pdf.numPages,
    async page(n) {
      const p = await pdf.getPage(n), v1 = p.getViewport({ scale: 1 });
      const v = p.getViewport({ scale: Math.min(3, 2500 / v1.width, 3600 / v1.height) });
      const [c, x] = blank(Math.round(v.width), Math.round(v.height));
      await p.render({ canvasContext: x, viewport: v }).promise;
      let layer = null; try { layer = await textLayer(p, v, c); } catch (e) { console.warn('No usable PDF text', e && e.message); }
      p.cleanup();
      return { orig: c, ptW: v1.width, ptH: v1.height, layer };
    },
    close() { pdf.cleanup(); pdf.loadingTask && pdf.loadingTask.destroy && pdf.loadingTask.destroy(); },
  };
}

// ---------- text that's already inside the PDF ----------
// Exact and instant, but only trusted when it's real: scans with a hidden text layer go through the reader instead.
async function pictureShare(p, v) {
  const { fnArray: F, argsArray: A } = await p.getOperatorList(), O = pdfjsLib.OPS, mul = pdfjsLib.Util.transform;
  let m = [1, 0, 0, 1, 0, 0], area = 0; const st = [];
  F.forEach((f, i) => {
    if (f === O.save) st.push(m); else if (f === O.restore) m = st.pop() || m;
    else if (f === O.transform) m = mul(m, A[i]);
    else if (f === O.paintFormXObjectBegin) { st.push(m); if (A[i][0]) m = mul(m, A[i][0]); } else if (f === O.paintFormXObjectEnd) m = st.pop() || m;
    else if ([O.paintImageXObject, O.paintInlineImageXObject, O.paintImageMaskXObject, O.paintJpegXObject].includes(f)) area += Math.abs(m[0] * m[3] - m[1] * m[2]);
  });
  return area / ((v.width / v.scale) * (v.height / v.scale));
}

let meas = null;
async function textLayer(p, v, src) {
  const tc = await p.getTextContent(), all = tc.items.map(i => i.str || '').join('');
  if (all.trim().length < 12 || (all.match(/[\uE000-\uF8FF\uFFFD\u0000-\u0008]/g) || []).length > all.length * 0.03) return null;
  if (await pictureShare(p, v) > 0.5) return null;
  meas = meas || document.createElement('canvas').getContext('2d');
  const runs = []; let run = null;
  for (const it of tc.items) {
    const st = tc.styles[it.fontName] || {}; if (!it.str || st.vertical) continue;
    const t = pdfjsLib.Util.transform(v.transform, it.transform), a = Math.atan2(t[1], t[0]), fs = Math.hypot(t[2], t[3]), w = it.width * v.scale;
    if (fs < 2 || !(w > 0)) continue;
    const c = Math.cos(a), s = Math.sin(a), u = t[4] * c + t[5] * s, n = t[5] * c - t[4] * s;
    const gap = run && u - run.u1, same = run && Math.abs(wrapAngle(a - run.a)) < 0.02 && Math.abs(n - run.n) < fs * 0.2 && gap > -fs * 0.3 && gap < fs * 0.6 && Math.abs(fs - run.fs) < fs * 0.35;
    if (!it.str.trim()) { if (same) run.chars.push({ c: ' ', x: u, p: 1 }); continue; } // spaces can be as wide as a column gap
    if (!same) { run = { a, n, fs, u0: u, u1: u, chars: [] }; runs.push(run); } else if (gap > fs * 0.12) run.chars.push({ c: ' ', x: u, p: 1 });
    meas.font = `40px ${/serif/.test(st.fontFamily) && !/sans/.test(st.fontFamily) ? 'Times New Roman, serif' : /mono/.test(st.fontFamily) ? 'monospace' : 'Arial, sans-serif'}`;
    const cs = [...it.str], total = meas.measureText(it.str).width || 1; let pos = 0;
    for (const ch of cs) { const cw = meas.measureText(ch).width; run.chars.push({ c: ch, x: u + (pos + cw / 2) / total * w, p: 1 }); pos += cw; }
    run.u1 = u + w; run.fs = Math.max(run.fs, fs);
  }
  const words = [];
  for (const r of runs) {
    const pad = r.fs * 0.15, up = r.fs * 1.0, down = r.fs * 0.35, c = Math.cos(r.a), s = Math.sin(r.a);
    const um = (r.u0 + r.u1) / 2, nm = r.n + (down - up) / 2, box = { cx: um * c - nm * s, cy: um * s + nm * c, w: r.u1 - r.u0 + pad * 2, h: up + down, a: r.a };
    const { px, W, H } = strip(src, box), k = W / box.w;
    const out = wordsFromLine(px, W, H, r.chars.map(q => ({ ...q, x: (q.x - r.u0 + pad) * k })), false);
    out.words = out.words.filter(w => w.ink > 3); // invisible text isn't on the page
    if (out.words.length) words.push(...toPage(box, { ...out, W, base: H * up / (up + down), cap: r.fs * 0.716 * H / box.h }));
  }
  return words.length ? words : null;
}

export function overlap(a, b) {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
}

// How much of a found line is already explained by the PDF's own text
function covered(r, words) {
  const c = Math.cos(r.a), s = Math.sin(r.a); let lo = 1e9, hi = -1e9; const inside = [];
  for (const w of words) {
    const x = (w.b.x0 + w.b.x1) / 2 - r.cx, y = (w.b.y0 + w.b.y1) / 2 - r.cy, u = x * c + y * s, v = y * c - x * s;
    if (Math.abs(v) < r.h / 2 && Math.abs(u) < r.w / 2) { inside.push(w); lo = Math.min(lo, u - w.g.w / 2); hi = Math.max(hi, u + w.g.w / 2); }
  }
  return { share: inside.length ? (hi - lo) / r.w : 0, text: inside.sort((a, b) => a.b.x0 - b.b.x0).map(w => w.text).join('') };
}
function alike(a, b) { // share of letter pairs in common
  const f = t => { t = t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); const m = new Map(); for (let i = 0; i < t.length - 1; i++) { const k = t.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return [m, Math.max(1, t.length - 1)]; };
  const [x, n] = f(a), [y, k] = f(b); let hit = 0; for (const [p, c] of x) hit += Math.min(c, y.get(p) || 0); return 2 * hit / (n + k);
}

export async function scanPage(pg, side, progress) {
  if (pg.layer) {
    // Spot-check the PDF's text against what's actually printed; some PDFs carry scrambled text.
    const ls = (await findLines(pg.orig, 1280)).filter(r => r.w > r.h * 3 && covered(r, pg.layer).share > 0.75).sort((a, b) => b.w - a.w).slice(0, 4);
    const sc = await Promise.all(ls.map(async r => alike((await readStrip(pg.orig, r)).text, covered(r, pg.layer).text)));
    if (sc.length && sc.reduce((a, b) => a + b, 0) / sc.length < 0.6) pg.layer = null;
  }
  const L = pg.layer;
  const r = await readPage(pg.orig, L ? 1280 : side, progress, L && (b => covered(b, L).share > 0.8));
  pg.words = L ? L.concat(r.words.filter(w => !L.some(o => overlap(o.b, w.b) > 0.25))) : r.words;
  pg.source = L ? 'pdf' : 'read'; pg.layer = null;
  pg.angle = L ? med(L.map(w => w.g.a)) : r.angle;
  // u: the word's box on the straightened page, with line-height from the text size. Used for finding lines, columns and matches.
  const c = Math.cos(pg.angle), s = Math.sin(pg.angle);
  for (const w of pg.words) {
    w.rep = scramble(w.text);
    const x = w.g.x * c + w.g.y * s, y = w.g.y * c - w.g.x * s;
    w.u = { x0: x, x1: x + w.g.w, y0: y - w.g.cap, y1: y + w.g.cap * 0.1 };
  }
}
const med = l => { const s = l.slice().sort((a, b) => a - b); return s[s.length >> 1] || 0; };
