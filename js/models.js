// The model list, what this device can handle, and downloading / deleting models.
// Text readers come from this site. Detail finders come from Hugging Face through a separate
// sealed frame (downloads.html), because this page is not allowed to contact any other server.

const OCR = new URL('../vendor/ocr/', import.meta.url).href;
const MB = 1048576;

// side: how large a page is when looking for lines. sure: below this confidence a line is read again by the stronger model.
export const READERS = [
  { id: 'quick', name: 'Quick', tech: 'PP-OCRv6 tiny', mb: 2, ram: 1, note: 'Fastest. Great on clean scans and screenshots.', find: 'tiny-find', read: 'tiny-read', chars: 'tiny-chars', side: 1440, power: 1 },
  { id: 'smart', name: 'Smart', tech: 'PP-OCRv6 tiny + small', mb: 8, ram: 2, note: 'Reads fast, then double-checks every line it isn’t sure about with a stronger model.', find: 'tiny-find', read: 'tiny-read', chars: 'tiny-chars', again: 'small-read', againChars: 'small-chars', sure: 0.95, side: 1600, power: 2 },
  { id: 'careful', name: 'Careful', tech: 'PP-OCRv6 small', mb: 11, ram: 3, note: 'The stronger model reads every line. Good for tilted or blurry phone photos.', find: 'small-find', read: 'small-read', chars: 'small-chars', side: 1920, power: 4 },
  { id: 'max', name: 'Maximum', tech: 'PP-OCRv6 small + medium', mb: 42, ram: 6, heavy: true, note: 'Careful, plus the largest model for anything unclear. Slowest.', find: 'small-find', read: 'small-read', chars: 'small-chars', again: 'medium-read', againChars: 'small-chars', sure: 0.97, side: 2240, power: 6 },
];

export const FINDERS = [
  { id: 'nationaldesignstudio/rampart', name: 'Rampart', mb: 15, ram: 1, dtype: 'q4', ctx: 'block', power: 1, by: 'National Design Studio · CC BY 4.0', note: 'Tiny and quick. Names, addresses, phone numbers and ID numbers.' },
  { id: 'Xenova/bert-base-NER', name: 'BERT NER', mb: 105, ram: 2, dtype: 'q8', ctx: 'line', power: 2, by: 'dslim · MIT', note: 'Names, companies and places. The model Scrub used before.' },
  { id: 'bardsai/eu-pii-anonimization-multilang', name: 'EU PII', mb: 282, ram: 4, dtype: 'q8', ctx: 'block', power: 4, by: 'bards.ai · Apache 2.0', note: '35 kinds of private details in 24 languages, from account numbers to birth dates and document IDs.' },
  { id: 'openai/privacy-filter', name: 'Privacy Filter', mb: 800, ram: 12, gpu: true, dtype: 'q4f16', ctx: 'page', power: 6, by: 'OpenAI · Apache 2.0', note: 'The largest one. Understands whole pages, so it catches details from context. Needs a graphics chip.' },
];

// ---------- this device ----------
let devP = null;
export function device() {
  return devP || (devP = (async () => {
    const touch = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
    const d = { cores: navigator.hardwareConcurrency || 4, ram: navigator.deviceMemory || (touch ? 4 : 8), touch, gpu: false, f16: false, free: 0 };
    d.ramFloor = !!navigator.deviceMemory && navigator.deviceMemory >= 8; // browsers often stop counting at 8 GB
    try { const a = navigator.gpu && await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); if (a) { d.gpu = !a.isFallbackAdapter && !(a.info && a.info.isFallbackAdapter); d.f16 = a.features.has('shader-f16'); d.gpuBuf = a.limits.maxStorageBufferBindingSize; } } catch (e) { /* no WebGPU */ }
    try { const s = await navigator.storage.estimate(); d.free = Math.max(0, (s.quota || 0) - (s.usage || 0)); } catch (e) { /* unknown */ }
    return d;
  })());
}
export const deviceText = d => [`${d.cores} processor threads`, `${d.ramFloor ? d.ram + ' GB or more' : 'about ' + d.ram + ' GB'} memory`, d.gpu ? 'graphics chip ready' : 'no usable graphics chip'].join(' · ');

// 'best' | 'ok' | 'slow' | 'no', with a reason people can act on
export function fit(m, d) {
  const ram = d.ramFloor ? Math.max(d.ram, 16) : d.ram;
  if (m.gpu && !d.gpu) return ['no', 'Needs a graphics chip this browser can use'];
  if (m.dtype === 'q4f16' && !d.f16) return ['no', 'Your graphics chip doesn’t support this format'];
  if (d.free && m.mb * MB > d.free) return ['no', 'Not enough storage'];
  if (m.ram > ram) return ['no', `Needs about ${m.ram} GB of memory`];
  if (m.gpu) return ['slow', 'Should run, but it’s a heavy one'];
  const speed = d.cores * (d.touch ? 0.5 : 1);
  if (m.power * 2 > speed) return ['slow', 'Will run, but slowly'];
  return ['ok', m.power * 4 <= speed ? 'Runs fast here' : 'Runs well here'];
}
export function recommend(kind, d) {
  if (kind === 'read') return d.touch || d.cores < 4 ? (d.cores >= 6 ? 'smart' : 'quick') : 'smart';
  return !d.touch && d.cores >= 8 && fit(FINDERS[2], d)[0] === 'ok' ? FINDERS[2].id : fit(FINDERS[1], d)[0] === 'ok' && !d.touch ? FINDERS[1].id : FINDERS[0].id;
}

// ---------- text readers (same site) ----------
const RC = 'scrub-readers-v1';
const filesOf = r => [r.find + '.onnx', r.read + '.onnx', r.chars + '.json', ...(r.again ? [r.again + '.onnx', r.againChars + '.json'] : [])];
const openCache = async n => { try { return 'caches' in window ? await caches.open(n) : null; } catch (e) { return null; } };

export async function readerReady(r) {
  const c = await openCache(RC); if (!c) return false;
  for (const f of new Set(filesOf(r))) if (!(await c.match(OCR + f))) return false;
  return true;
}
async function grab(c, f, onBytes, signal) {
  const hit = c && await c.match(OCR + f); if (hit) return hit.arrayBuffer();
  const res = await fetch(OCR + f, { signal }); if (!res.ok) throw new Error('Couldn’t get the text reader. Check your connection.');
  const parts = []; let n = 0; const rd = res.body.getReader();
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; onBytes && onBytes(value.length); }
  const buf = await new Blob(parts).arrayBuffer();
  if (c) try { await c.put(OCR + f, new Response(buf.slice(0), { headers: { 'content-length': String(n) } })); } catch (e) { /* storage full: keep going from memory */ }
  return buf;
}
export async function readerFiles(r, onProgress, signal) {
  const c = await openCache(RC), total = r.mb * MB; let got = 0;
  const one = f => grab(c, f, n => { got += n; onProgress && onProgress(Math.min(1, got / total)); }, signal);
  const json = async f => JSON.parse(new TextDecoder().decode(await one(f)));
  const [detBuf, recBuf, chars, rec2Buf, chars2] = await Promise.all([one(r.find + '.onnx'), one(r.read + '.onnx'), json(r.chars + '.json'), r.again && one(r.again + '.onnx'), r.again && json(r.againChars + '.json')]);
  return { detBuf, recBuf, chars, rec2Buf, chars2, sureAt: r.sure };
}
export async function deleteReader(r) {
  const c = await openCache(RC); if (!c) return;
  const keep = new Set(); for (const o of READERS) if (o.id !== r.id && await readerReady(o)) filesOf(o).forEach(f => keep.add(f));
  for (const f of filesOf(r)) if (!keep.has(f)) await c.delete(OCR + f);
}

// ---------- detail finders (Hugging Face, through the sealed frame) ----------
const HF = 'https://huggingface.co/', TC = 'transformers-cache';
let frameP = null; const waits = new Map();
function frame() {
  return frameP || (frameP = new Promise((res, rej) => {
    const f = document.createElement('iframe'); f.hidden = true; f.title = 'Model downloads'; f.src = 'downloads.html?v=7';
    const t = setTimeout(() => { f.remove(); frameP = null; rej(new Error('The downloader didn’t start.')); }, 20000);
    addEventListener('message', e => {
      if (e.source !== f.contentWindow || e.origin !== location.origin) return;
      const d = e.data || {}, w = waits.get(d.id);
      if (d.type === 'up') { clearTimeout(t); res(f.contentWindow); } else if (!w) { /* cancelled */ } else if (d.type === 'progress') w.onP(d.loaded, d.total);
      else { waits.delete(d.id); d.type === 'done' ? w.res(d) : w.rej(Object.assign(new Error(d.message), { cancelled: d.cancelled })); }
    });
    document.body.appendChild(f);
  }));
}
// Only the model's name is ever sent to the frame.
export async function downloadFinder(m, onP) {
  const w = await frame();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  return new Promise((res, rej) => { waits.set(m.id, { res, rej, onP }); w.postMessage({ type: 'get', id: m.id, dtype: m.dtype || null }, location.origin); });
}
export async function cancelFinder(m) { (await frame()).postMessage({ type: 'cancel', id: m.id }, location.origin); }
const prefix = m => `${HF}${m.id}/resolve/`;
export async function finderReady(m) {
  const c = await openCache(TC); if (!c) return false;
  const urls = (await c.keys()).map(r => r.url).filter(u => u.startsWith(prefix(m)));
  return urls.some(u => /\.onnx$/.test(u)) && urls.some(u => /tokenizer\.json$/.test(u)) && urls.some(u => /config\.json$/.test(u)) && (!m.gpu || urls.some(u => /\.onnx_data/.test(u)));
}
export async function deleteFinder(m) {
  const c = await openCache(TC); if (!c) return;
  for (const r of await c.keys()) if (r.url.startsWith(prefix(m))) await c.delete(r);
}
