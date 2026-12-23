// One OCR worker: finds text lines (det) and reads them (rec) with PP-OCR models on ONNX Runtime.
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { wordsFromLine } from './ink.js?v=8';

ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
ort.env.wasm.numThreads = 1; // speed comes from running several of these workers side by side
ort.env.logLevel = 'error';
const OPTS = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableMemPattern: false, logSeverityLevel: 3 };

let detBytes = null, det = null, rec = null, dict = [];
let rec2 = null, dict2 = [], sure = 0; // optional stronger reader for lines the first one is unsure about

async function load({ detBuf, recBuf, chars, rec2Buf, chars2, sureAt }) {
  detBytes = detBuf;
  dict = chars; // index 0 = blank
  rec = await ort.InferenceSession.create(new Uint8Array(recBuf), OPTS);
  if (rec2Buf) { rec2 = await ort.InferenceSession.create(new Uint8Array(rec2Buf), OPTS); dict2 = chars2; sure = sureAt; }
}

// ---------- finding lines ----------
async function detect({ px, W, H }) {
  if (!det) { det = await ort.InferenceSession.create(new Uint8Array(detBytes), OPTS); detBytes = null; }
  const n = W * H, d = new Float32Array(n * 3);
  for (let i = 0, j = 0; i < n; i++, j += 4) { // BGR, ImageNet normalisation
    d[i] = (px[j + 2] / 255 - 0.485) / 0.229; d[i + n] = (px[j + 1] / 255 - 0.456) / 0.224; d[i + 2 * n] = (px[j] / 255 - 0.406) / 0.225;
  }
  const out = await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', d, [1, 3, H, W]) });
  return boxes(out[det.outputNames[0]].data, W, H);
}

function boxes(map, W, H) {
  const seen = new Uint8Array(W * H), stack = new Int32Array(W * H), out = [];
  for (let s = 0; s < map.length; s++) {
    if (seen[s] || map[s] <= 0.25) continue;
    let sp = 0, cnt = 0, sum = 0; stack[sp++] = s; seen[s] = 1;
    const rows = new Map();
    while (sp) {
      const i = stack[--sp], x = i % W, y = (i / W) | 0; cnt++; sum += map[i];
      const r = rows.get(y); if (!r) rows.set(y, [x, x]); else { if (x < r[0]) r[0] = x; if (x > r[1]) r[1] = x; }
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const k = ny * W + nx; if (!seen[k] && map[k] > 0.25) { seen[k] = 1; stack[sp++] = k; }
      }
    }
    if (cnt < 6 || sum / cnt < 0.45) continue;
    const pts = []; for (const [y, [a, b]] of rows) pts.push([a, y], [b + 1, y], [a, y + 1], [b + 1, y + 1]);
    const r = minRect(hull(pts));
    if (Math.min(r.w, r.h) < 2) continue;
    // the model outlines the core of each line; grow it back to full letter height
    const grow = (r.w * r.h * 1.6) / (2 * (r.w + r.h));
    r.w += grow * 2; r.h += grow * 2; r.s = sum / cnt; out.push(r);
  }
  return out;
}

function hull(p) {
  p.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = q => { const h = []; for (const x of q) { while (h.length > 1 && cr(h[h.length - 2], h[h.length - 1], x) <= 0) h.pop(); h.push(x); } h.pop(); return h; };
  return half(p).concat(half(p.reverse()));
}

// Smallest rotated rectangle. a = angle of its reading direction, within ±45° (or ±90° when it's clearly vertical).
function minRect(h) {
  let best = null;
  for (let i = 0; i < h.length; i++) {
    const [ax, ay] = h[i], [bx, by] = h[(i + 1) % h.length]; let a = Math.atan2(by - ay, bx - ax);
    const c = Math.cos(a), s = Math.sin(a); let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (const [x, y] of h) { const u = x * c + y * s, v = y * c - x * s; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
    const w = u1 - u0, hh = v1 - v0;
    if (!best || w * hh < best.w * best.h) best = { w, h: hh, a, cx: ((u0 + u1) * c - (v0 + v1) * s) / 2, cy: ((u0 + u1) * s + (v0 + v1) * c) / 2 };
  }
  while (best.a > Math.PI / 4) { best.a -= Math.PI / 2; [best.w, best.h] = [best.h, best.w]; }
  while (best.a <= -Math.PI / 4) { best.a += Math.PI / 2; [best.w, best.h] = [best.h, best.w]; }
  return best;
}

// ---------- reading one line ----------
const FIX = { '，': ',', '。': '.', '：': ':', '；': ';', '（': '(', '）': ')', '！': '!', '？': '?', '’': "'", '‘': "'", '“': '"', '”': '"', '—': '-', '–': '-', '−': '-', '＄': '$', '　': ' ' };

async function read(m) {
  const r = await decode(rec, dict, m);
  if (rec2 && m.words && r.low < sure) await recheck(m, r);
  return m.words ? { W: m.W, p: r.p, text: r.text, again: r.again, ...wordsFromLine(m.px, m.W, m.H, r.chars) } : { p: r.p, text: r.text };
}

// Reads only the unsure words again with the stronger model, and keeps the better answer.
async function recheck(m, r) {
  const words = []; let w = null;
  for (const c of r.chars) { if (!c.c.trim()) { w = null; continue; } if (!w) words.push(w = []); w.push(c); }
  const low = l => l.some(c => c.p < sure), spans = [];
  words.forEach((l, i) => {
    if (!low(l)) return;
    const prev = words[i - 1], next = words[i + 1], x0 = prev ? (prev[prev.length - 1].x + l[0].x) / 2 : 0, x1 = next ? (l[l.length - 1].x + next[0].x) / 2 : m.W, s = spans[spans.length - 1];
    if (s && x0 - s.x1 < m.H) s.x1 = x1; else spans.push({ x0, x1 });
  });
  if (!spans.length) return;
  const whole = spans.reduce((n, s) => n + s.x1 - s.x0, 0) > m.W * 0.7, avg = l => { const t = l.filter(c => c.c.trim()); return t.length ? t.reduce((n, c) => n + c.p, 0) / t.length : 0; };
  for (const s of whole ? [{ x0: 0, x1: m.W }] : spans) {
    const x0 = Math.max(0, Math.floor(s.x0)), W = Math.min(m.W, Math.ceil(s.x1)) - x0; if (W < 8) continue;
    const px = new Uint8ClampedArray(W * m.H * 4); for (let y = 0; y < m.H; y++) px.set(m.px.subarray((y * m.W + x0) * 4, (y * m.W + x0 + W) * 4), y * W * 4);
    const b = await decode(rec2, dict2, { px, W, H: m.H }), old = r.chars.filter(c => c.x >= x0 && c.x < x0 + W);
    if (!b.text || b.p < avg(old) - 0.08) continue;
    const fresh = b.chars.map(c => ({ ...c, x: c.x + x0 }));
    while (fresh.length && !fresh[0].c.trim()) fresh.shift(); while (fresh.length && !fresh[fresh.length - 1].c.trim()) fresh.pop();
    const before = r.chars.filter(c => c.x < x0), after = r.chars.filter(c => c.x >= x0 + W), sp = x => ({ c: ' ', x, p: 1 });
    r.chars = [...before, ...(before.length && before[before.length - 1].c.trim() ? [sp(x0)] : []), ...fresh, ...(after.length && after[0].c.trim() ? [sp(x0 + W)] : []), ...after];
    r.again = true;
  }
  if (r.again) { r.text = r.chars.map(c => c.c).join('').trim(); r.p = avg(r.chars); }
}

async function decode(net, dict, { px, W, H }) {
  const TW = Math.max(48, Math.ceil(W / 16) * 16), n = TW * H, d = new Float32Array(n * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const j = (y * W + x) * 4, i = y * TW + x;
    d[i] = px[j + 2] / 127.5 - 1; d[i + n] = px[j + 1] / 127.5 - 1; d[i + 2 * n] = px[j] / 127.5 - 1;
  }
  const o = (await net.run({ [net.inputNames[0]]: new ort.Tensor('float32', d, [1, 3, H, TW]) }))[net.outputNames[0]];
  const [, T, C] = o.dims, P = o.data, step = TW / T, chars = [];
  let last = 0, sum = 0, cnt = 0, low = 1;
  for (let t = 0; t < T; t++) {
    let b = 0, bp = P[t * C]; for (let c = 1; c < C; c++) { const v = P[t * C + c]; if (v > bp) { bp = v; b = c; } }
    if (b && b === last) { const k = chars[chars.length - 1]; k.e = t; if (bp > k.p) k.p = bp; } // same letter, wider
    else if (b) { const c = dict[b] || ''; chars.push({ c: FIX[c] || c, s: t, e: t, p: bp }); }
    last = b;
  }
  for (const c of chars) { c.x = ((c.s + c.e) / 2 + 0.5) * step; if (c.c.trim()) { sum += c.p; cnt++; if (c.p < low) low = c.p; } }
  const p = cnt ? sum / cnt : 0, text = chars.map(c => c.c).join('').trim();
  return { p, low: cnt ? low : 0, text, chars };
}

self.onmessage = async ({ data }) => {
  try {
    const r = data.op === 'load' ? await load(data) : data.op === 'det' ? await detect(data) : await read(data);
    postMessage({ id: data.id, r });
  } catch (e) { postMessage({ id: data.id, err: String((e && e.message) || e) }); }
};
