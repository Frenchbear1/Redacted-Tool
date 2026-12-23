// Keeps scanning going when you switch tabs, minimise the window or look at something else.
// Browsers stop the animation clock in hidden tabs, and the PDF engine draws pages on that clock,
// so while the tab is hidden those callbacks run straight away instead.
const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window), waiting = new Map();
const ch = new MessageChannel(), due = []; let n = 1e9;
ch.port1.onmessage = () => { const id = due.shift(), w = waiting.get(id); if (w) { waiting.delete(id); w.fn(performance.now()); } };
const soon = id => { due.push(id); ch.port2.postMessage(0); };
window.requestAnimationFrame = fn => {
  const id = ++n; waiting.set(id, { fn });
  if (document.hidden) soon(id); else waiting.get(id).real = raf(t => { if (waiting.delete(id)) fn(t); });
  return id;
};
window.cancelAnimationFrame = id => { const w = waiting.get(id); if (w) { waiting.delete(id); if (w.real) caf(w.real); } };
document.addEventListener('visibilitychange', () => { if (document.hidden) for (const id of waiting.keys()) soon(id); else if (busy) stayAwake(); });

// While there's work: hold a lock (browsers don't freeze tabs that hold one), keep the screen on, show progress in the tab title.
let busy = false, release = null, screenLock = null; const title = document.title;
async function stayAwake() { try { screenLock = await navigator.wakeLock.request('screen'); if (!busy) screenLock.release(); } catch (e) { /* not available */ } }
export function working(done, total) {
  const on = done < total;
  document.title = on ? `(${done}/${total}) Scanning… · Scrub` : document.hidden && busy ? `✓ Done · ${title}` : title;
  if (on === busy) return; busy = on;
  if (on) { stayAwake(); if (navigator.locks) navigator.locks.request('scrub-scanning-' + Math.random(), () => new Promise(r => { if (busy) release = r; else r(); })).catch(() => {}); }
  else { if (release) release(); release = null; if (screenLock) screenLock.release().catch(() => {}); screenLock = null; }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !busy) document.title = title; });
// Don't lose a scan to an accidental close.
addEventListener('beforeunload', e => { if (busy) e.preventDefault(); });
