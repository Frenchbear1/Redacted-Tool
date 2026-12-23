import { working } from './background.js?v=8'; // first, so everything after it uses the patched clock
import { CATS, PRESETS, classify, nerLines, nerText } from './classify.js?v=8';
import { READERS, device, recommend, readerFiles, finderReady } from './models.js?v=8';
import { initModels, draw as drawModels, allFinders } from './model-ui.js?v=8';
import { useModel, poolSize } from './engine.js?v=8';
import { finder, loadFinder, unload, findIn } from './finder.js?v=8';
import { openFile, scanPage, scramble } from './ocr.js?v=8';
import { sync, linkPage, unlinkPage, adopt, matches } from './edits.js?v=8';
import { render } from './paint.js?v=8';
import { decide, parseList } from './sweep.js?v=8';
import { invalidate, saveFiles } from './exporter.js?v=8';
import { initViewer, openViewer, refreshViewer } from './viewer.js?v=8';

const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CHECK = '<svg viewBox="0 0 16 16"><path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const LS = 'scrub.settings.v2';
const state = { cats: new Set(PRESETS.smart), files: [], extra: new Set(), always: [], reader: null, finder: null, custom: [], speed: {} };
try {
  const s = JSON.parse(localStorage.getItem(LS) || 'null');
  if (s) {
    state.cats = new Set(s.cats); $('#keepWords').value = s.keep || ''; $('#hideWords').value = s.hide || ''; $('#hideSave').checked = !!s.hide;
    state.reader = READERS.some(r => r.id === s.reader) ? s.reader : null; state.custom = s.custom || []; state.speed = s.speed || {}; sync.on = s.sync !== false;
    state.finder = s.finder || (s.ai ? 'Xenova/bert-base-NER' : null);
  }
} catch (e) { /* storage blocked */ }
// Only settings are ever saved (and the always-hide list, only if you tick the box). Files, text and edits live in this tab's memory and vanish when it closes.
const persist = () => { try { localStorage.setItem(LS, JSON.stringify({ cats: [...state.cats], keep: $('#keepWords').value, hide: $('#hideSave').checked ? $('#hideWords').value : '', reader: state.reader, finder: state.finder, custom: state.custom, speed: state.speed, sync: sync.on })); } catch (e) { /* ignore */ } };
const extraFrom = v => new Set(v.toLowerCase().split(/[,\n]+/).flatMap(s => s.trim().split(/\s+/)).filter(Boolean));
state.extra = extraFrom($('#keepWords').value); state.always = parseList($('#hideWords').value);
$('#syncOn').checked = sync.on;

const catsOf = f => f.cats || state.cats;

// ---------- toast ----------
let toastT;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2200);
}

// ---------- category chips ----------
function counts(files) {
  const c = {};
  for (const f of files) if (f.status === 'done') for (const pg of f.pages) for (const w of pg.words) c[w.cat] = (c[w.cat] || 0) + 1;
  return c;
}
let lastCounts = {};
function drawChips() {
  const box = $('#cats'), n = counts(state.files), any = state.files.some(f => f.status === 'done');
  if (!box.children.length) {
    box.innerHTML = CATS.map(c => `<label class="chip"><input type="checkbox" value="${c.id}"><span class="box">${CHECK}</span>${c.label}<span class="n"></span></label>`).join('');
  }
  [...box.children].forEach(el => {
    const id = el.querySelector('input').value, on = state.cats.has(id), cnt = n[id] || 0;
    el.classList.toggle('on', on); el.querySelector('input').checked = on;
    el.classList.toggle('zero', any && !cnt);
    const ns = el.querySelector('.n'); ns.hidden = !any;
    if (ns.textContent !== String(cnt)) { ns.textContent = cnt; if (lastCounts[id] !== undefined) { ns.classList.remove('bump'); void ns.offsetWidth; ns.classList.add('bump'); } }
  });
  lastCounts = n;
  const key = [...state.cats].sort().join();
  document.querySelectorAll('[data-preset]').forEach(b => b.classList.toggle('on', [...PRESETS[b.dataset.preset]].sort().join() === key));
}
$('#cats').addEventListener('change', e => {
  const id = e.target.value; e.target.checked ? state.cats.add(id) : state.cats.delete(id);
  persist(); drawChips(); rerenderAll();
});
document.querySelectorAll('[data-preset]').forEach(b => b.onclick = () => {
  state.cats = new Set(PRESETS[b.dataset.preset]); persist(); drawChips(); rerenderAll();
  toast(b.textContent + (b.dataset.preset === 'everything' ? ': every word' : ''));
});

// ---------- files ----------
function kindOf(file) {
  if (/pdf$/i.test(file.type) || /\.pdf$/i.test(file.name)) return 'pdf';
  if (/^image\//.test(file.type) || /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif)$/i.test(file.name)) return 'img';
  return null;
}

function card(f) {
  const el = document.createElement('article'); el.className = 'card busy';
  el.innerHTML = `
    <div class="thumbwrap" title="Review"><canvas></canvas></div>
    <div class="card-main">
      <div class="card-top"><span class="fname">${esc(f.name)}</span><span class="state"><svg class="ring" viewBox="0 0 26 26"><circle class="t" cx="13" cy="13" r="11"/><circle class="p" cx="13" cy="13" r="11"/></svg></span>
        <button class="icon-btn rm" aria-label="Remove ${esc(f.name)}"><svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7 7 17" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button></div>
      <div class="status">Waiting in line…</div>
      <button class="match" hidden></button>
      <div class="found"></div>
      <div class="actions" hidden><button class="btn rv">Review &amp; edit</button><button class="btn pri sv">Save</button></div>
    </div>`;
  el.querySelector('.rm').onclick = () => remove(f);
  el.querySelector('.rv').onclick = () => openViewer(f);
  el.querySelector('.thumbwrap').onclick = () => f.status === 'done' && openViewer(f);
  el.querySelector('.sv').onclick = async () => { const m = await saveFiles([f]); toast(m === 'READY' ? 'Ready. Tap Save again to share.' : m); };
  el.querySelector('.match').onclick = () => { f.solo = !f.solo; refreshMatches(); toast(f.solo ? 'Edits here stay in this file' : 'Edits sync with its matches'); };
  f.el = el; return el;
}

function progress(f, label, p) {
  f.el.querySelector('.status').textContent = label;
  const r = f.el.querySelector('.ring .p'); if (r) r.style.strokeDashoffset = 69.1 * (1 - Math.max(0.03, Math.min(1, p)));
}

function thumb(f) {
  const t = f.el.querySelector('.thumbwrap canvas'), src = f.pages[0] && (f.pages[0].out || f.pages[0].orig); if (!src) return;
  const s = 220 / Math.max(src.width, src.height);
  t.width = Math.round(src.width * s); t.height = Math.round(src.height * s);
  const x = t.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, t.width, t.height);
}

function summary(f) {
  const n = {}, cats = catsOf(f); let hid = 0;
  for (const pg of f.pages) for (const w of pg.words) { n[w.cat] = (n[w.cat] || 0) + 1; if (w.hidden) hid++; }
  const covers = f.pages.reduce((a, p) => a + p.covers.length, 0);
  f.el.querySelector('.status').textContent = `${hid} scrubbed${covers ? ` · ${covers} covered` : ''}${f.caught ? ` · ${f.caught} caught on second look` : ''} · ${f.pages.length} page${f.pages.length === 1 ? '' : 's'}${f.cats ? ' · custom' : ''}`;
  f.el.querySelector('.found').innerHTML = CATS.filter(c => c.id !== 'labels' && n[c.id]).map((c, i) =>
    `<span class="${cats.has(c.id) ? 'on' : ''}" style="animation-delay:${i * 40}ms">${n[c.id]} ${c.label.toLowerCase()}</span>`).join('');
}

function renderFile(f) {
  decide(f, catsOf(f), state.always, state.extra);
  for (const pg of f.pages) render(pg);
  thumb(f); summary(f); invalidate(f);
  refreshViewer(f);
}
function repaint(pages) {
  // an edit can also change other pages of the same file, because hidden values are hunted down everywhere
  const fs = new Set([...pages].map(p => p.file));
  for (const f of fs) for (const pg of new Set([...decide(f, catsOf(f), state.always, state.extra), ...f.pages.filter(p => pages.has(p))])) render(pg);
  fs.forEach(f => { thumb(f); summary(f); invalidate(f); });
}
function refreshMatches() {
  for (const f of state.files) {
    const b = f.el.querySelector('.match'), m = f.status === 'done' ? matches(f) : new Map(); b.hidden = !m.size; if (!m.size) continue;
    const copies = [...m].filter(([, k]) => k === 'copy').map(([o]) => o), l = copies.length ? copies : [...m.keys()];
    const what = copies.length ? 'Copy of' : 'Same form as', off = f.solo || !sync.on;
    b.classList.toggle('off', off); b.setAttribute('aria-pressed', String(!off));
    b.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2" width="8.5" height="8.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="5.5" y="5.5" width="8.5" height="8.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg><span>${what} ${l.length === 1 ? esc(l[0].name) : l.length + ' files'} · ${off ? 'not synced' : 'edits sync'}</span>`;
  }
}
let raf = 0;
function rerenderAll() { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => state.files.filter(f => f.status === 'done' && !f.cats).forEach(renderFile)); }

function addFiles(list) {
  const arr = [...list]; if (!arr.length) return;
  startReader();
  for (const file of arr) {
    const f = { id: Math.random().toString(36).slice(2), file, name: file.name, kind: kindOf(file), pages: [], status: 'wait', cats: null };
    state.files.push(f); $('#list').prepend(card(f));
    if (!f.kind) { fail(f, 'Not supported. Save it as a PDF or screenshot it, then add that.'); continue; }
    f.promise = gate(fileSlots, () => processFile(f));
  }
  toast(`Added ${arr.length} file${arr.length === 1 ? '' : 's'}`);
  updateDock();
  $('.files').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
}

// Two files and two pages at a time keeps every reader worker busy without filling up memory.
const fileSlots = { n: 0, q: [], max: 2 }, pageSlots = { n: 0, q: [], max: 2 };
async function gate(g, fn) {
  if (g.n >= g.max) await new Promise(r => g.q.push(r)); else g.n++;
  try { return await fn(); } finally { const nx = g.q.shift(); nx ? nx() : g.n--; }
}

function fail(f, msg) {
  f.status = 'err'; f.pages.forEach(unlinkPage); f.el.classList.remove('busy');
  const st = f.el.querySelector('.status'); st.textContent = msg; st.classList.add('err');
  f.el.querySelector('.state').innerHTML = '';
}

async function fingerprint(file) {
  const h = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const copyWord = w => ({ ...w, b: { ...w.b }, u: { ...w.u }, force: undefined });

async function processFile(f) {
  if (!state.files.includes(f)) return;
  f.status = 'busy'; updateDock();
  let doc = null;
  try {
    progress(f, 'Opening…', 0.02);
    f.hash = f.kind + await fingerprint(f.file);
    // The very same file again: reuse the finished scan instead of reading it twice.
    const twin = state.files.find(o => o !== f && o.hash === f.hash && (o.status === 'done' || o.status === 'busy') && !o.waitsOn);
    if (twin && twin.status === 'busy') { f.waitsOn = true; progress(f, 'Same file as another one, waiting for it…', 0.05); await twin.promise; }
    if (twin && twin.status === 'done') f.pages = twin.pages.map(p => ({ orig: p.orig, ptW: p.ptW, ptH: p.ptH, angle: p.angle, words: p.words.map(copyWord), covers: [], ranBy: p.ranBy, source: p.source, file: f }));
    else {
      const rd = await startReader(p => progress(f, `Getting the text reader ready, ${Math.round(p * 100)}%…`, 0.03));
      doc = await openFile(f.file, f.kind);
      const N = doc.count, done = new Array(N).fill(0), pages = new Array(N);
      const show = (i, label, p) => { done[i] = p; progress(f, `${label}${N > 1 ? ` · page ${i + 1} of ${N}` : ''}…`, done.reduce((a, b) => a + b, 0) / N); };
      await Promise.all(Array.from({ length: N }, (_, i) => gate(pageSlots, async () => {
        if (!state.files.includes(f) || f.dead) return;
        try {
          show(i, 'Opening', 0.02);
          const pg = await doc.page(i + 1); pg.covers = []; pg.file = f; pages[i] = pg;
          if (i === 0) { f.pages = [pg]; thumb(f); }
          const t = performance.now();
          await scanPage(pg, rd.side, p => show(i, 'Reading', p * 0.9));
          if (pg.source === 'read') clock(rd.id, (performance.now() - t) / 1000);
          if (finder.ready) { show(i, 'Finding details', 0.92); await findOn(pg); }
          show(i, 'Reading', 1);
        } catch (e) { f.dead = true; throw e; }
      })));
      if (!state.files.includes(f)) return;
      f.pages = pages;
    }
    let from = null;
    for (const pg of f.pages) {
      classify(pg.words, state.extra, useAi());
      linkPage(pg, state.files.filter(o => o === f || o.status === 'done').flatMap(o => o.pages));
    }
    for (const pg of f.pages) from = adopt(pg) || from;
    f.status = 'done'; f.el.classList.remove('busy');
    f.el.querySelector('.state').innerHTML = `<span class="done-tick">${CHECK}</span>`;
    f.el.querySelector('.actions').hidden = false;
    renderFile(f); refreshMatches();
    if (from && from !== f) toast(`Copied your edits from ${from.name}`);
  } catch (e) {
    if (state.files.includes(f)) { console.error(e); fail(f, 'Couldn’t read this file: ' + (e && e.message ? e.message : e)); }
  } finally { if (doc) doc.close(); }
  updateDock(); drawChips();
}

function remove(f) {
  state.files.splice(state.files.indexOf(f), 1);
  f.pages.forEach(pg => pg && unlinkPage(pg));
  f.el.classList.add('out'); setTimeout(() => { f.el.remove(); f.pages = []; f.exp = f.expP = f.file = null; clearTimeout(f.expT); }, 300);
  updateDock(); drawChips(); refreshMatches();
}

function updateDock() {
  const fs = state.files, ready = fs.filter(f => f.status === 'done'), busy = fs.filter(f => f.status === 'busy' || f.status === 'wait').length;
  working(fs.length - busy, fs.length);
  $('#dock').hidden = !fs.length; $('#empty').hidden = !!fs.length;
  $('#all').disabled = !ready.length; $('#zip').disabled = ready.length < 2; $('#clear').disabled = !!busy;
  $('#all').textContent = ready.length > 1 ? `Save all ${ready.length}` : 'Save';
  $('#dmsg').textContent = busy ? `Scanning… ${ready.length} of ${fs.length} done` : `${ready.length} file${ready.length === 1 ? '' : 's'} ready`;
}

$('#all').onclick = async () => { const m = await saveFiles(state.files.filter(f => f.status === 'done')); toast(m === 'READY' ? 'Ready. Tap Save again to share.' : m); };
$('#zip').onclick = async () => { toast('Packing zip…'); const m = await saveFiles(state.files.filter(f => f.status === 'done'), { zip: true }); toast(m === 'READY' ? 'Ready. Tap .zip again to share.' : m); };
$('#clear').onclick = () => { [...state.files].forEach(remove); toast('Cleared'); };

// ---------- inputs ----------
$('#pick').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
const drop = $('#drop');
['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(t => drop.addEventListener(t, () => drop.classList.remove('over')));
drop.addEventListener('drop', e => { e.preventDefault(); addFiles(e.dataTransfer.files); });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer && e.dataTransfer.files.length && !drop.contains(e.target)) addFiles(e.dataTransfer.files); });
addEventListener('paste', e => { const fs = [...(e.clipboardData && e.clipboardData.files || [])]; if (fs.length) addFiles(fs); });

$('#syncOn').onchange = e => { setSync(e.target.checked); toast(sync.on ? 'Edits go to matching files too' : 'Every file is edited on its own'); };
function setSync(v) { sync.on = v; $('#syncOn').checked = v; persist(); refreshMatches(); }
let kwT;
const listChanged = () => {
  clearTimeout(kwT);
  kwT = setTimeout(() => {
    state.extra = extraFrom($('#keepWords').value); state.always = parseList($('#hideWords').value); persist();
    reclassifyAll();
  }, 450);
};
$('#keepWords').oninput = listChanged; $('#hideWords').oninput = listChanged;
$('#hideSave').onchange = () => { persist(); toast($('#hideSave').checked ? 'List saved in this browser' : 'List is forgotten when you close the tab'); };

// ---------- text reader ----------
let readerBusy = false;
async function startReader(onP) {
  const id = state.reader || recommend('read', await device()), r = READERS.find(m => m.id === id);
  if (!state.reader) { state.reader = id; persist(); }
  pageSlots.max = poolSize(r.heavy) >= 4 ? 3 : poolSize(r.heavy) >= 2 ? 2 : 1;
  readerBusy = true;
  try { await useModel(id, r.heavy, () => readerFiles(r, p => { onP && onP(p); modelLine(`Getting ${r.name} ready, ${Math.round(p * 100)}%`); })); }
  finally { readerBusy = false; modelLine(); }
  return r;
}
// Remember how long a page really takes here, so the model list can show it.
function clock(id, s) { const o = state.speed[id]; state.speed[id] = o ? o * 0.7 + s * 0.3 : s; persist(); }

// ---------- detail finder ----------
const useAi = () => finder.ready;
function reclassifyAll() {
  for (const f of state.files) if (f.status === 'done') { f.pages.forEach(pg => classify(pg.words, state.extra, useAi())); renderFile(f); }
  drawChips();
}
async function findOn(pg) {
  if (pg.ranBy === finder.id) return;
  const id = finder.id, runs = nerLines(pg.words); if (!runs.length) return;
  const labels = await findIn(runs.map(r => r.map(w => nerText(w.text))));
  runs.forEach((r, i) => r.forEach((w, k) => { w.ner = labels[i] && labels[i][k]; }));
  pg.ranBy = id;
}
async function startFinder() {
  const m = allFinders().find(o => o.id === state.finder);
  if (!m) { unload(); modelLine(); return; }
  if (!(await finderReady(m))) { state.finder = null; persist(); unload(); modelLine(); return; }
  modelLine(`Starting ${m.name}…`);
  try {
    await loadFinder(m, (await device()).gpu);
    modelLine();
    for (const f of state.files) if (f.status === 'done') for (const pg of f.pages) await findOn(pg);
    reclassifyAll();
  } catch (e) {
    if (state.finder !== m.id) return; // switched to another one meanwhile
    console.error(e); unload(); state.finder = null; persist(); toast(`${m.name} couldn’t run on this device. Try a smaller model.`); modelLine();
  }
  drawModels();
}
function modelLine(note) {
  const r = READERS.find(m => m.id === state.reader), m = allFinders().find(o => o.id === state.finder);
  $('#aiSub').textContent = note || `Reading text with ${r ? r.name : 'Smart'}. ${m ? `Finding names and details with ${m.name}.` : 'Add a detail finder to catch names, companies and places that have no label.'}`;
  $('#ai').classList.toggle('loading', !!note);
}

initModels({
  get: () => state, set: o => { Object.assign(state, o); persist(); }, toast, speed: id => state.speed[id], drawn: () => {},
  loading: kind => (kind === 'read' ? readerBusy : !!state.finder && !finder.ready),
  use(kind, id) {
    if (kind === 'read') { state.reader = id; persist(); if (!state.files.some(f => f.status === 'busy' || f.status === 'wait')) startReader().catch(e => toast(e.message)); toast('New files will use this reader'); }
    else { state.finder = id; persist(); if (!id) { unload(); reclassifyAll(); modelLine(); } else { unload(); startFinder(); } }
    modelLine();
  },
}).then(() => { modelLine(); startFinder().then(drawModels); });

initViewer({
  catsOf, toast, repaint, setSync, refreshAll: refreshMatches,
  catsChanged(f) { // a file's own filter also goes to its true copies
    const same = sync.on && !f.solo ? [...matches(f)].filter(([o, k]) => k === 'copy' && !o.solo && o.pages.length === f.pages.length).map(([o]) => o) : [];
    for (const o of [f, ...same]) { if (o !== f) o.cats = f.cats && new Set(f.cats); renderFile(o); }
  },
  save: async f => { const m = await saveFiles([f]); toast(m === 'READY' ? 'Ready. Tap Save again to share.' : m); },
  closed: f => { if (state.files.includes(f)) { thumb(f); summary(f); } drawChips(); refreshMatches(); },
});

// ---------- hero demo: values scramble as the scan line passes ----------
(function demo() {
  const vs = [...document.querySelectorAll('.doc .v')], line = $('.scanline');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const reset = () => vs.forEach(v => { v.textContent = v.dataset.t; v.classList.remove('done'); });
  const cycle = () => {
    reset();
    const doc = $('.doc'), H = doc.offsetHeight || 1;
    vs.forEach(v => {
      const y = v.getBoundingClientRect().top - doc.getBoundingClientRect().top + 10;
      setTimeout(() => {
        let n = 0; const t = setInterval(() => { v.textContent = scramble(v.dataset.t); if (++n > 4) { clearInterval(t); v.classList.add('done'); } }, 55);
      }, 4800 * 0.55 * ((y + 50) / (H + 50)));
    });
  };
  if (reduce) { vs.forEach(v => { v.textContent = scramble(v.dataset.t); v.classList.add('done'); }); return; }
  reset(); cycle(); line.addEventListener('animationiteration', cycle);
})();

drawChips(); updateDock();
