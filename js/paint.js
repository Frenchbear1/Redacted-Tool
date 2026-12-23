// Draws the scrubbed version of a page.
function lum(c) { return c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114; }

function pixels(pg) {
  if (!pg.px) pg.px = pg.orig.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, pg.orig.width, pg.orig.height).data;
  return pg.px;
}

// Background = median colour of a ring around the box; ink = the pixel inside that differs most.
export function sampleColors(pg, bb) {
  const W = pg.orig.width, H = pg.orig.height, d = pixels(pg);
  const x0 = Math.max(0, Math.floor(bb.x0) - 3), y0 = Math.max(0, Math.floor(bb.y0) - 3);
  const x1 = Math.min(W - 1, Math.ceil(bb.x1) + 3), y1 = Math.min(H - 1, Math.ceil(bb.y1) + 3);
  const ring = [], at = (x, y) => { const i = (y * W + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
  const sx = Math.max(1, Math.round((x1 - x0) / 40)), sy = Math.max(1, Math.round((y1 - y0) / 10));
  for (let x = x0; x <= x1; x += sx) { ring.push(at(x, y0), at(x, y1)); }
  for (let y = y0; y <= y1; y += sy) { ring.push(at(x0, y), at(x1, y)); }
  ring.sort((a, b) => lum(a) - lum(b));
  const bg = ring[Math.floor(ring.length / 2)], bl = lum(bg);
  let best = null, bd = -1;
  const ix = Math.max(1, Math.round((x1 - x0) / 30)), iy = Math.max(1, Math.round((y1 - y0) / 12));
  for (let y = y0 + 3; y < y1 - 3; y += iy) for (let x = x0 + 3; x < x1 - 3; x += ix) {
    const c = at(x, y), dd = Math.abs(lum(c) - bl);
    if (dd > bd) { bd = dd; best = c; }
  }
  const ink = bd > 50 ? best : (bl > 128 ? [20, 20, 20] : [240, 240, 240]);
  return { bg: `rgb(${bg})`, ink: `rgb(${ink})` };
}

function paintWord(x, pg, w) {
  const g = w.g, pad = Math.max(2, g.cap * 0.1), { bg, ink } = sampleColors(pg, w.b);
  x.save(); x.translate(g.x, g.y); x.rotate(g.a);
  x.fillStyle = bg; x.fillRect(-pad, -g.up - pad, g.w + pad * 2, g.up + g.down + pad * 2);
  x.fillStyle = ink; x.font = `${Math.max(6, g.cap / 0.716)}px Arial, Helvetica, sans-serif`; x.textBaseline = 'alphabetic';
  x.scale(g.w / (x.measureText(w.rep).width || 1), 1); x.fillText(w.rep, 0, 0); x.restore();
}

export function inPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function polyBox(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
}

function paintCover(x, pg, pts) {
  const bb = polyBox(pts), { bg, ink } = sampleColors(pg, bb);
  x.save(); x.beginPath(); pts.forEach(([px, py], i) => i ? x.lineTo(px, py) : x.moveTo(px, py)); x.closePath();
  x.fillStyle = bg; x.fill(); x.clip();
  const h = Math.max(12, Math.min(60, (bb.y1 - bb.y0) / 4));
  x.strokeStyle = ink; x.globalAlpha = 0.3; x.lineWidth = Math.max(1.5, h / 10);
  for (let k = bb.x0 - (bb.y1 - bb.y0); k < bb.x1; k += h) { x.beginPath(); x.moveTo(k, bb.y1); x.lineTo(k + (bb.y1 - bb.y0), bb.y0); x.stroke(); }
  x.restore();
}

// cats = Set of category ids that get scrubbed. A word hidden or shown by hand always wins.
export function hidden(w, cats) { return w.force ? w.force === 'hide' : cats.has(w.cat); }

// Paints a page from the decisions in w.hidden (see sweep.js).
export function render(pg) {
  if (!pg.out) { pg.out = document.createElement('canvas'); pg.out.width = pg.orig.width; pg.out.height = pg.orig.height; }
  const x = pg.out.getContext('2d'); x.drawImage(pg.orig, 0, 0);
  for (const w of pg.words) if (w.hidden) paintWord(x, pg, w);
  for (const c of pg.covers) paintCover(x, pg, c);
  pg.px = null; // a full copy of the page; don't keep it around
}
