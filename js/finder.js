// Main-thread side of the detail-finding AI (see finder-worker.js).
import { sealedWorker } from './spawn.js?v=7';
let w = null, seq = 0, waits = new Map();
export const finder = { id: null, ready: false };

const ask = msg => new Promise((res, rej) => { const id = ++seq; waits.set(id, { res, rej }); w.postMessage({ ...msg, id }); });
export function unload() { if (w) w.terminate(); w = null; waits.forEach(p => p.rej(new Error('Model switched off'))); waits.clear(); finder.id = null; finder.ready = false; }

export async function loadFinder(m, gpu) {
  if (finder.id === m.id && finder.ready) return;
  unload(); finder.id = m.id;
  const me = w = sealedWorker(new URL('./finder-worker.js?v=7', import.meta.url).href);
  me.onmessage = ({ data }) => { const p = waits.get(data.id); if (!p) return; waits.delete(data.id); data.err ? p.rej(new Error(data.err)) : p.res(data.r); };
  me.onerror = e => { waits.forEach(p => p.rej(new Error(e.message || 'The model stopped working.'))); waits.clear(); if (w === me) unload(); };
  await ask({ op: 'load', model: m.id, dtype: m.dtype, ctx: m.ctx || 'block', device: gpu && (m.gpu || m.wantGpu) ? 'webgpu' : 'wasm' });
  if (w === me) finder.ready = true;
}
// lines: [[word, ...], ...] → same shape, each {e: 'names'|'ids'|…, s: score} or null
export const findIn = lines => ask({ op: 'run', lines });
