// The "Models" sheet: see what each model does, what this device can handle, download, switch, delete.
import { READERS, FINDERS, device, deviceText, fit, recommend, readerReady, readerFiles, deleteReader, finderReady, downloadFinder, cancelFinder, deleteFinder } from './models.js?v=8';

const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const size = mb => (mb >= 1000 ? (mb / 1000).toFixed(1) + ' GB' : Math.round(mb) + ' MB');
const box = $('#models');
let cx, dev, busy = new Map(), errs = new Map(), confirmDel = null;
export const customs = () => cx.get().custom || [];
export const allFinders = () => FINDERS.concat(customs());

export async function initModels(c) {
  cx = c; dev = await device();
  $('#mclose').onclick = close; $('#mback').onclick = close;
  $('#modelsBtn').onclick = open;
  addEventListener('keydown', e => { if (e.key === 'Escape' && !box.hidden) close(); });
  $('#mbody').addEventListener('click', act);
  $('#addForm').onsubmit = e => {
    e.preventDefault(); const inp = $('#addId'), id = inp.value.trim().replace(/^https:\/\/huggingface\.co\//, '').replace(/\/(tree|blob)\/.*$|\/$/g, '');
    if (!/^[\w.-]+\/[\w.-]+$/.test(id)) { $('#addMsg').textContent = 'Use the owner/model name, for example dslim/bert-base-NER.'; return; }
    if (allFinders().some(m => m.id === id)) { $('#addMsg').textContent = 'That one is already in the list.'; return; }
    $('#addMsg').textContent = ''; inp.value = '';
    cx.set({ custom: [...customs(), { id, name: id.split('/')[1], by: id.split('/')[0], mb: 0, ram: 1, power: 2, ctx: 'block', custom: true, note: 'Added by you.' }] });
    start('find', id);
  };
  await draw();
}
function open() { box.hidden = false; document.body.style.overflow = 'hidden'; draw(); $('#mclose').focus(); }
function close() { box.hidden = true; document.body.style.overflow = ''; confirmDel = null; $('#modelsBtn').focus(); }

const find = (kind, id) => (kind === 'read' ? READERS : allFinders()).find(m => m.id === id);

async function start(kind, id) {
  const m = find(kind, id), k = kind + id; if (!m || busy.has(k)) return;
  const ac = new AbortController(); busy.set(k, { p: 0, ac }); errs.delete(k); await draw();
  const upd = (p, txt) => { const b = busy.get(k); if (!b) return; b.p = p; b.txt = txt; const el = box.querySelector(`[data-k="${CSS.escape(k)}"]`); if (el) { el.querySelector('.aibar div').style.width = Math.max(2, p * 100) + '%'; el.querySelector('.mprog').textContent = txt; } };
  try {
    if (kind === 'read') await readerFiles(m, p => upd(p, `Downloading ${Math.round(p * 100)}%`), ac.signal);
    else { const r = await downloadFinder(m, (l, t) => upd(t ? l / t : 0, `Downloading ${Math.round(l / 1048576)} of ${Math.round(t / 1048576)} MB`)); if (m.custom) cx.set({ custom: customs().map(o => (o.id === id ? { ...o, dtype: r.dtype, mb: r.bytes / 1048576, ram: Math.max(1, Math.ceil(r.bytes / 1048576 / 120)), power: Math.max(1, Math.ceil(r.bytes / 1048576 / 70)) } : o)) }); }
    busy.delete(k); cx.toast(`${m.name} is downloaded`);
    // first model of its kind: switch it on right away
    if (kind === 'find' && !cx.get().finder) cx.use(kind, id);
  } catch (e) {
    busy.delete(k); if (!e.cancelled && e.name !== 'AbortError') errs.set(k, e.message);
    if (m.custom && !m.mb && !(await finderReady(m)) && !e.cancelled) { $('#addMsg').textContent = `${id}: ${e.message}`; cx.set({ custom: customs().filter(o => o.id !== id) }); }
  }
  draw();
}

async function act(e) {
  const b = e.target.closest('[data-do]'); if (!b) return;
  const { do: what, kind, id } = b.dataset, m = find(kind, id), k = kind + id;
  if (what !== 'del') confirmDel = null;
  if (what === 'get') return start(kind, id);
  if (what === 'use') { cx.use(kind, id); return draw(); }
  if (what === 'off') { cx.use('find', null); return draw(); }
  if (what === 'stop') { const j = busy.get(k); kind === 'read' ? j && j.ac.abort() : cancelFinder(m); return; }
  if (what === 'del') {
    if (confirmDel !== k) { confirmDel = k; return draw(); }
    confirmDel = null;
    if (kind === 'find') { if (cx.get().finder === id) cx.use('find', null); await deleteFinder(m); if (m.custom) cx.set({ custom: customs().filter(o => o.id !== id) }); } else await deleteReader(m);
    cx.toast(`${m.name} deleted`); draw();
  }
}

async function row(kind, m, rec) {
  const k = kind + m.id, st = cx.get(), active = st[kind === 'read' ? 'reader' : 'finder'] === m.id, ready = kind === 'read' ? await readerReady(m) : await finderReady(m);
  const [f, why] = fit(m, dev), j = busy.get(k), err = errs.get(k), sp = cx.speed(m.id), at = `data-kind="${kind}" data-id="${esc(m.id)}"`;
  const btn = (what, txt, cls = '') => `<button class="btn ${cls}" data-do="${what}" ${at}>${txt}</button>`;
  const acts = j ? btn('stop', 'Cancel') : [
    active ? (kind === 'find' ? btn('off', 'Turn off') : '') : ready ? btn('use', 'Use', 'pri') : f === 'no' ? '' : btn('get', 'Download', m.id === rec ? 'pri' : ''),
    ready && !active || (ready && kind === 'find') ? btn('del', confirmDel === k ? 'Tap again to delete' : 'Delete', 'quiet') : '',
  ].join('');
  return `<article class="model ${active ? 'active' : ''} ${f === 'no' && !ready ? 'off' : ''}" data-k="${esc(k)}">
    <div class="mtop"><b>${esc(m.name)}</b>${m.id === rec ? '<span class="tag rec">Best for this device</span>' : ''}${active ? `<span class="tag inuse">${cx.loading(kind) ? 'Starting…' : 'In use'}</span>` : ready ? '<span class="tag have">Downloaded</span>' : ''}</div>
    <p>${esc(m.note)}</p>
    <div class="mmeta"><span>${m.mb ? size(m.mb) : 'Size unknown'}</span><span class="fit ${f}">${esc(sp ? `About ${sp < 9.5 ? sp.toFixed(1) : Math.round(sp)} s per page here` : why)}</span><span>${esc(m.tech || m.by || '')}</span></div>
    ${j ? `<div class="aibar"><div style="width:${Math.max(2, j.p * 100)}%"></div></div><span class="mprog">${j.txt || 'Starting…'}</span>` : ''}
    ${err ? `<span class="merr">${esc(err)}</span>` : ''}
    <div class="macts">${acts}</div></article>`;
}

let drawing = 0;
export async function draw() {
  if (!dev) return;
  const me = ++drawing, r1 = recommend('read', dev), r2 = recommend('find', dev);
  const A = await Promise.all(READERS.map(m => row('read', m, r1))), B = await Promise.all(allFinders().map(m => row('find', m, r2)));
  let used = 0; try { used = (await navigator.storage.estimate()).usage || 0; } catch (e) { /* unknown */ }
  if (me !== drawing) return;
  $('#mdev').textContent = deviceText(dev) + (used > 1e6 ? ` · ${size(used / 1048576)} of models stored` : '');
  $('#mread').innerHTML = A.join(''); $('#mfind').innerHTML = B.join('');
  cx.drawn();
}
