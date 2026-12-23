// Runs inside downloads.html. Fetches model files from Hugging Face into the browser's cache.
const HF = 'https://huggingface.co/', TC = 'transformers-cache', running = new Map();
const ID = /^[\w.-]+\/[\w.-]+$/;
const SUFFIX = { fp32: '', q8: '_quantized', int8: '_int8', uint8: '_uint8', q4: '_q4', q4f16: '_q4f16', fp16: '_fp16' };
const say = m => parent.postMessage(m, location.origin);

async function get({ id, dtype }) {
  if (!ID.test(id)) throw new Error('That doesn’t look like a model name. Use owner/model.');
  const ac = new AbortController(); running.set(id, ac);
  const res = await fetch(`${HF}api/models/${id}/tree/main?recursive=true`, { signal: ac.signal });
  if (res.status === 401 || res.status === 404) throw new Error('No public model with that name on Hugging Face.');
  if (!res.ok) throw new Error('Hugging Face didn’t answer. Try again in a minute.');
  const files = (await res.json()).filter(f => f.type === 'file'), has = p => files.some(f => f.path === p);
  // our own models name their format; for added ones take the smallest safe one available
  const pick = (dtype ? [dtype] : []).concat(['q8', 'int8', 'uint8', 'q4', 'fp32']).find(d => has(`onnx/model${SUFFIX[d]}.onnx`));
  if (!pick || !has('tokenizer.json') || !has('config.json')) throw new Error('That model has no browser version (it needs onnx/ files and a tokenizer.json).');
  const onnx = `onnx/model${SUFFIX[pick]}.onnx`;
  const want = files.filter(f => ['config.json', 'tokenizer.json', 'tokenizer_config.json', onnx].includes(f.path) || f.path.startsWith(onnx + '_data'));
  const total = want.reduce((n, f) => n + (f.size || 0), 0), cache = await caches.open(TC); let loaded = 0, last = 0;
  const tick = force => { const t = Date.now(); if (force || t - last > 120) { last = t; say({ type: 'progress', id, loaded, total }); } };
  // weights last, so a model only counts as downloaded when everything else is there
  for (const f of want.sort((a, b) => a.size - b.size)) {
    const url = `${HF}${id}/resolve/main/${f.path}`;
    if (await cache.match(url)) { loaded += f.size; tick(true); continue; }
    const r = await fetch(url, { signal: ac.signal }); if (!r.ok) throw new Error(`Download failed (${r.status}).`);
    let n = 0; const count = new TransformStream({ transform(c, ctl) { n += c.length; loaded += c.length; tick(); ctl.enqueue(c); } });
    await cache.put(url, new Response(r.body.pipeThrough(count), { headers: { 'content-length': String(f.size), 'content-type': r.headers.get('content-type') || 'application/octet-stream' } }));
    if (f.size && n !== f.size) { await cache.delete(url); throw new Error('The download was cut off. Try again.'); }
  }
  return { dtype: pick, bytes: total };
}

addEventListener('message', async e => {
  if (e.source !== parent || e.origin !== location.origin) return;
  const d = e.data || {};
  if (d.type === 'cancel') { const r = running.get(d.id); if (r) r.abort(); return; }
  if (d.type !== 'get' || running.has(d.id)) return;
  try { say({ type: 'done', id: d.id, ...(await get(d)) }); }
  catch (err) { const c = err && err.name === 'AbortError'; say({ type: 'error', id: d.id, cancelled: c, message: c ? 'Cancelled' : err instanceof TypeError ? 'Couldn’t reach Hugging Face. Check your connection.' : err && err.name === 'QuotaExceededError' ? 'Not enough storage for this model.' : String(err && err.message || err) }); }
  finally { running.delete(d.id); }
});
say({ type: 'up' });
