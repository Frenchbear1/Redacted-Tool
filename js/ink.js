// Turns a recognised line (characters + rough x positions) into words with exact boxes,
// by snapping every word edge to the blank gaps between the actual ink on the page.
// Shared by the OCR workers and the PDF text reader.

// px: RGBA of a horizontal line crop, W x H. chars: [{c, x, p}] left to right, x = centre in crop pixels.
// strict: also return ink that no character accounts for, as words marked unread.
// Returns { words: [{ text, x0, x1, y0, y1, p, ink }], base } in crop pixels.
export function wordsFromLine(px, W, H, chars, strict = true) {
  const L = new Uint8Array(W * H), hist = new Uint32Array(256);
  for (let i = 0, j = 0; i < L.length; i++, j += 4) { const v = (px[j] * 77 + px[j + 1] * 150 + px[j + 2] * 29) >> 8; L[i] = v; hist[v]++; }
  let bg = 0, n = 0; while (bg < 255 && (n += hist[bg]) < L.length / 2) bg++;
  // contrast = how far the strongest 2% of pixels are from the background
  const dh = new Uint32Array(256); for (let v = 0; v < 256; v++) dh[Math.abs(v - bg)] += hist[v];
  let mx = 255; n = 0; while (mx > 0 && (n += dh[mx]) < L.length * 0.02) mx--;
  const thr = Math.max(18, mx * 0.38);

  const isInk = i => (L[i] > bg ? L[i] - bg : bg - L[i]) > thr;
  const rowN = new Uint32Array(H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (isInk(y * W + x)) rowN[y]++;
  // rows that are inked nearly edge to edge are rules / table borders, not letters
  const skip = rowN.map(c => (c > W * 0.8 ? 1 : 0));
  const m = Math.round(H * 0.08), col = new Uint16Array(W);
  for (let y = m; y < H - m; y++) if (!skip[y]) for (let x = 0; x < W; x++) if (isInk(y * W + x)) col[x]++;

  // widest blank stretch between a and b
  const gap = (a, b) => {
    a = Math.max(0, Math.round(a)); b = Math.min(W - 1, Math.round(b));
    let best = [0, 0], s = -1;
    for (let x = a; x <= b + 1; x++) {
      if (x <= b && !col[x]) { if (s < 0) s = x; } else if (s >= 0) { if (x - s > best[1] - best[0]) best = [s, x]; s = -1; }
    }
    return best;
  };

  const words = []; let cur = null;
  const close = x1 => { if (cur) { cur.x1 = x1; words.push(cur); cur = null; } };
  let prev = null, spaced = false;
  for (const ch of chars) {
    if (/\s/.test(ch.c)) { spaced = true; continue; }
    if (!prev) { // walk left from the first character to where its ink starts
      let x = Math.min(W - 1, Math.max(0, Math.round(ch.x))), blank = 0, edge = x;
      for (; x >= 0 && blank < H * 0.3; x--) { if (col[x]) { edge = x; blank = 0; } else blank++; }
      cur = { text: '', x0: edge, p: 0 };
    } else {
      const g = gap(prev.x, ch.x), wide = g[1] - g[0];
      // a very wide gap is a word break even if the model didn't write a space
      if (spaced || wide > H * 0.32) {
        const mid = (prev.x + ch.x) / 2, ok = wide >= 2;
        close(ok ? g[0] : mid); cur = { text: '', x0: ok ? g[1] : mid, p: 0 };
      }
    }
    cur.text += ch.c; cur.p += ch.p; prev = ch; spaced = false;
  }
  if (cur) {
    let x = Math.max(0, Math.min(W - 1, Math.round(prev.x))), blank = 0, edge = x;
    for (; x < W && blank < H * 0.3; x++) { if (col[x]) { edge = x + 1; blank = 0; } else blank++; }
    close(edge);
  }

  // Fail safe: ink on this line that no word accounts for is text the reader skipped. Hand it over as an
  // unread word so it gets scrubbed too, instead of staying visible between two placeholders.
  if (strict) {
    const own = new Uint8Array(W); for (const w of words) own.fill(1, Math.max(0, Math.floor(w.x0) - 1), Math.min(W, Math.ceil(w.x1) + 1));
    for (let x = 0; x < W; x++) {
      if (own[x] || !col[x]) continue;
      let e = x, z = 0, most = 0; for (let k = x; k < W && !own[k] && z < H * 0.25; k++) { if (col[k]) { e = k + 1; z = 0; most = Math.max(most, col[k]); } else z++; }
      if (e - x > H * 0.12 && most > H * 0.12) words.push({ text: 'x'.repeat(Math.max(1, Math.round((e - x) / (H * 0.35)))), x0: x, x1: e, p: 0, unread: true });
      x = Math.max(x, e);
    }
    words.sort((a, b) => a.x0 - b.x0);
  }

  // text baseline: the row in the lower half where ink drops off the most
  let base = Math.round(H * 0.75), drop = -1;
  for (let y = Math.round(H * 0.5); y < H - 2; y++) { const d = (skip[y] ? 0 : rowN[y]) - (skip[y + 2] ? 0 : rowN[y + 2]); if (d > drop) { drop = d; base = y + 1; } }

  for (const w of words) {
    if (!w.unread) w.p /= [...w.text].length || 1;
    const a = Math.max(0, Math.floor(w.x0)), b = Math.min(W, Math.ceil(w.x1));
    let y0 = H, y1 = 0, ink = 0;
    for (let y = 1; y < H - 1; y++) {
      if (skip[y]) continue;
      let c = 0; for (let x = a; x < b; x++) if (isInk(y * W + x)) c++;
      if (c) { ink += c; if (y < y0) y0 = y; if (y + 1 > y1) y1 = y + 1; }
    }
    w.ink = ink; w.y0 = ink ? y0 : H * 0.15; w.y1 = ink ? y1 : H * 0.85;
    if (w.x1 - w.x0 < 2) w.x1 = w.x0 + 2;
  }
  return { words: words.flatMap(splitLabel), base };
}

// "Name:Jane" → "Name:" + "Jane", so the label stays readable and the value gets scrubbed.
function splitLabel(w) {
  const m = /^(\p{L}[\p{L}.#/-]*:)([^/\s:].*)$/u.exec(w.text) || /^(\p{L}{2,})(#\d.*)$/u.exec(w.text); // also "INVOICE#48213"
  if (!m || /^(https?|mailto|ftp|tel):$/i.test(m[1])) return [w];
  const at = w.x0 + (w.x1 - w.x0) * (m[1].length / w.text.length);
  return [{ ...w, text: m[1], x1: at }, { ...w, text: m[2], x0: at }];
}
