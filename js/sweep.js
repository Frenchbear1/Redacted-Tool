// The second look. Once a document is read, every value that's hidden anywhere in it is searched for on
// all of its pages, so an ID that's labeled on page 5 is also hidden where it stands alone on page 1.
// Also applies the "Always hide" list. Decides w.hidden for every word in a file.
import { buildLines, isVocab, norm } from './classify.js?v=8';
import { hidden, inPoly } from './paint.js?v=8';

const strip = t => t.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '');
// In anything with digits, letters and digits that readers mix up count as the same (O/0, l/1, S/5, B/8).
const SWAP = { o: '0', i: '1', l: '1', s: '5', b: '8', z: '2' };
const key = t => { const k = strip(t); return /\d/.test(k) ? k.replace(/[oilsbz]/g, c => SWAP[c]) : k; };
const digits = t => (t.match(/\d/g) || []).length;
const MAX = 6; // longest run of words one value can be split into

// Runs of neighbouring words, worked out once per page
const runsOf = pg => { if (pg.runsFor !== pg.words) { pg.runsFor = pg.words; pg.runs = buildLines(pg.words).flatMap(l => l.runs); } return pg.runs; };

export const parseList = v => [...new Map(String(v || '').split(/[,;\n]+/).map(s => s.trim()).filter(s => strip(s)).map(s => [key(s), s])).keys()];

// Is this value specific enough to hunt for? "INV-20931" and "Kowalczyk" are; "12" and "Total" aren't.
function worth(text, w, keep) {
  const k = strip(text); if (keep.has(norm(text))) return false;
  if (digits(text) >= 2) return k.length >= (w.cat === 'ids' ? 3 : 4);
  if (k.length < 3 || isVocab(text, keep)) return false;
  return w.cat !== 'text' && w.cat !== 'labels' && w.cat !== 'addresses' ? true : !!(w.force === 'hide' || w.underCover) && /^\P{L}*\p{Lu}/u.test(text);
}

export function decide(f, cats, always, keep) {
  const before = new Map(), values = new Set(), forced = new Set(always);
  for (const pg of f.pages) {
    before.set(pg, pg.words.map(w => w.hidden));
    for (const w of pg.words) {
      w.echo = false; w.hidden = hidden(w, cats);
      w.underCover = pg.covers.length > 0 && w.force !== 'keep' && pg.covers.some(c => inPoly((w.b.x0 + w.b.x1) / 2, (w.b.y0 + w.b.y1) / 2, c));
    }
  }
  // 1. everything that's hidden or covered, word by word, plus values split over several words ("7730 448 2196")
  for (const pg of f.pages) for (const run of runsOf(pg)) {
    let part = [];
    const flush = () => { if (part.length > 1 && part.length <= MAX) { const t = part.map(w => w.text).join(''); if (digits(t) >= 4) values.add(key(t)); } part = []; };
    for (const w of run) {
      const on = (w.hidden && !w.unread) || w.underCover;
      if (on && worth(w.text, w, keep)) values.add(key(w.text));
      if (!on || (part.length && part[0].cat !== w.cat)) flush();
      if (on && /\d/.test(w.text) && ['ids', 'phones', 'numbers'].includes(w.cat)) part.push(w); else flush();
    }
    flush();
  }
  // 2. look for them, and for the always-hide list, on every page
  const long = [...values, ...forced].filter(k => k.length >= 5);
  let caught = 0;
  const hit = (w, always) => { if (w.force === 'keep' || w.hidden || (!always && keep.has(norm(w.text)))) return; w.hidden = true; w.echo = true; caught++; };
  for (const pg of f.pages) for (const run of runsOf(pg)) {
    const ks = run.map(w => key(w.text));
    for (let i = 0; i < run.length; i++) {
      let s = '';
      for (let n = i; n < run.length && n < i + MAX; n++) {
        s += strip(run[n].text); if (!s) break;
        const k = n === i ? ks[i] : key(s), list = forced.has(k);
        if (list || values.has(k)) for (let j = i; j <= n; j++) hit(run[j], list);
      }
      // stuck inside something longer: "ACCT40213077", "m.kowalczyk@mail.com"
      if (!run[i].hidden && ks[i].length > 5 && /[\d@/._-]/.test(run[i].text)) { const v = long.find(k => k !== ks[i] && ks[i].includes(k)); if (v) hit(run[i], forced.has(v)); }
    }
  }
  f.caught = caught;
  return f.pages.filter(pg => pg.words.some((w, i) => w.hidden !== before.get(pg)[i]));
}
