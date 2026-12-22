// Finding more things like one that has been traced: all the washers, all the leaves.
import { colourAt } from './detect.js';
import { tone, mixture, surprise, ringArea } from './trace.js';
import { hull, tightBox } from './measure.js';

const inside = (ring, x, y) => ring.reduce((on, a, i) => { const b = ring[(i + 1) % ring.length]; return a[1] > y !== b[1] > y && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0] ? !on : on; }, false);

/**
 * @param rings the traced thing, as photo points, and `up`, its thickness
 * @param taken outlines already made, as photo points, outside ring only
 * @param reference the reference's four corners, as photo points
 * @returns { spots: [{ box, mine, others }], clumps } boxes on the surface to hand to `trace`, and
 *          how many piles were too tangled to tell apart
 */
export function alike(image, view, { rings, up = 0 }, taken, reference) {
  const mm = ring => ring.map(p => view.toSurface(p[0], p[1], up)).filter(Boolean);
  const own = mm(rings[0]), [long, wide] = tightBox(own);
  // Its area without its holes, and how much of a rubber band round it that fills.
  const size = Math.abs(ringArea(own)) - rings.slice(1).reduce((s, r) => s + Math.abs(ringArea(mm(r))), 0), solid = size / Math.abs(ringArea(hull(own)));
  const xs = own.map(p => p[0]), ys = own.map(p => p[1]), mid = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  const p = view.toPhoto(...mid, up), q = view.toPhoto(mid[0] + 1, mid[1], up), r = view.toPhoto(mid[0], mid[1] + 1, up);
  const grain = 1 / Math.sqrt(Math.abs((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]))), cell = Math.max(grain, wide / 24);
  // The part of the surface that the photo shows, up to 700 cells each way from the thing itself.
  const rim = [], reach = 700 * cell;
  for (let k = 0; k < 24; k++) for (const [x, y] of [[k / 24, 0], [1, k / 24], [1 - k / 24, 1], [0, 1 - k / 24]]) rim.push(view.toSurface(x * (image.width - 1), y * (image.height - 1), up) || [Infinity, Infinity]);
  const ends = c => { const all = rim.map(v => v[c]), open = all.includes(Infinity); return [Math.max(mid[c] - reach, open ? -Infinity : Math.min(...all)), Math.min(mid[c] + reach, open ? Infinity : Math.max(...all))]; };
  const [x0, x1] = ends(0), [y0, y1] = ends(1), w = Math.ceil((x1 - x0) / cell), h = Math.ceil((y1 - y0) / cell), n = w * h;
  const px = new Float32Array(3 * n), seen = new Uint8Array(n);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const s = view.toPhoto(x0 + (x + 0.5) * cell, y0 + (y + 0.5) * cell, up);
    if (!s || s[0] < 0 || s[1] < 0 || s[0] > image.width - 1 || s[1] > image.height - 1) continue;
    seen[i] = 1; px.set(tone(colourAt(image, ...s, 0), colourAt(image, ...s, 1), colourAt(image, ...s, 2)), 3 * i);
  }
  /** Calls `each` for the cells inside some rings. */
  const fill = (list, each) => {
    const u = list[0].map(s => (s[0] - x0) / cell - 0.5), v = list[0].map(s => (s[1] - y0) / cell - 0.5), scaled = list.map(ring => ring.map(s => [(s[0] - x0) / cell - 0.5, (s[1] - y0) / cell - 0.5]));
    for (let y = Math.max(0, Math.floor(Math.min(...v))); y <= Math.min(h - 1, Math.max(...v)); y++) for (let x = Math.max(0, Math.floor(Math.min(...u))); x <= Math.min(w - 1, Math.max(...u)); x++) if (scaled.reduce((on, ring) => on !== inside(ring, x, y), false)) each(y * w + x);
  };
  const thing = [], ground = [], mine = new Uint8Array(n), whole = rings.map(mm);
  fill(whole, i => { mine[i] = 1; if (seen[i]) thing.push(i); });
  const pad = 0.35 * long, bx = c => Math.floor((c - x0) / cell), by = c => Math.floor((c - y0) / cell);
  for (let y = Math.max(0, by(Math.min(...ys) - pad)); y <= Math.min(h - 1, by(Math.max(...ys) + pad)); y++) for (let x = Math.max(0, bx(Math.min(...xs) - pad)); x <= Math.min(w - 1, bx(Math.max(...xs) + pad)); x++) { const i = y * w + x; if (seen[i] && !mine[i]) ground.push(i); }
  if (thing.length < 30 || ground.length < 30) return { spots: [], clumps: 0 };
  const A = mixture(px, thing, 5, 100), B = mixture(px, ground), odd = i => surprise(A, px[3 * i], px[3 * i + 1], px[3 * i + 2]);
  const usual = thing.map(odd).sort((a, b) => a - b)[Math.floor(thing.length * 0.97)] + 4;
  const lean = new Float32Array(n);
  for (let i = 0; i < n; i++) if (seen[i]) { const a = odd(i); lean[i] = a > usual ? -4 : Math.max(-4, Math.min(4, surprise(B, px[3 * i], px[3 * i + 1], px[3 * i + 2]) - a)); } else lean[i] = -4;
  for (const ring of [...taken, rings[0]]) { const s = mm(ring); if (s.length > 2) fill([s], i => { lean[i] = -4; }); }
  // A cell counts if it and those round it do on the whole.
  const on = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { let s = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) s += lean[(y + b) * w + x + a]; on[y * w + x] = +(s > 0); }

  // The tallest a thing stands from its own edge, in cells, to tell one from two that touch.
  const depthOf = cells => {
    const [a, b, c, d] = cells.reduce(([a, b, c, d], i) => [Math.min(a, i % w), Math.min(b, i / w | 0), Math.max(c, i % w), Math.max(d, i / w | 0)], [w, h, 0, 0]), W = c - a + 3, H = d - b + 3, far = new Float32Array(W * H);
    for (const i of cells) far[((i / w | 0) - b + 1) * W + i % w - a + 1] = 1e6;
    for (let i = W; i < W * H; i++) if (far[i]) far[i] = Math.min(far[i], far[i - 1] + 1, far[i - W] + 1, far[i - W - 1] + Math.SQRT2, far[i - W + 1] + Math.SQRT2);
    for (let i = W * (H - 1) - 1; i >= 0; i--) if (far[i]) far[i] = Math.min(far[i], far[i + 1] + 1, far[i + W] + 1, far[i + W + 1] + Math.SQRT2, far[i + W - 1] + Math.SQRT2);
    return { far, W, H, at: i => [i % W + a - 1, (i / W | 0) + b - 1] };
  };
  // Holes would look like edges, so they are filled first, but not the gaps between things that touch, which are smaller.
  const hole = 0.5 * Math.max(0, ...whole.slice(1).map(r => Math.abs(ringArea(r)))) / cell / cell;
  const plugged = cells => {
    if (!hole) return cells;
    const own = new Set(cells), met = new Set(), out = [...cells], xs = cells.reduce(([a, b], i) => [Math.min(a, i % w), Math.max(b, i % w)], [w, 0]), top = cells.reduce((a, i) => Math.min(a, i / w | 0), h), end = cells.reduce((a, i) => Math.max(a, i / w | 0), 0);
    for (const start of cells) {
      const from = start + 1;
      if (own.has(from) || met.has(from)) continue;
      const gap = [from]; met.add(from);
      let shut = true;
      for (let k = 0; k < gap.length; k++) { const i = gap[k], x = i % w, y = i / w | 0; if (x <= xs[0] || x >= xs[1] || y <= top || y >= end) { shut = false; continue; } for (const j of [i - 1, i + 1, i - w, i + w]) if (!own.has(j) && !met.has(j)) { met.add(j); gap.push(j); } }
      if (shut && gap.length > hole) out.push(...gap);
    }
    return out;
  };
  const filled = [];
  fill([own], i => filled.push(i));
  const deep = Math.max(...depthOf(filled).far), place = ([x, y]) => [x0 + (x + 0.5) * cell, y0 + (y + 0.5) * cell];
  const ref = mm(reference), refSize = Math.abs(ringArea(ref)), spots = [];
  let clumps = 0;
  for (let first = 0; first < n; first++) {
    if (on[first] !== 1) continue;
    const cells = [first]; on[first] = 2;
    let edge = false;
    for (let k = 0; k < cells.length; k++) {
      const i = cells[k];
      for (const j of [i - 1, i + 1, i - w, i + w]) { if (on[j] === 1) { on[j] = 2; cells.push(j); } if (!seen[j]) edge = true; }
    }
    const area = cells.length * cell * cell;
    if (edge || area < 0.25 * size || cells.length > 40 * filled.length) continue;
    const rim = cells.filter(i => on[i - 1] !== 2 || on[i + 1] !== 2 || on[i - w] !== 2 || on[i + w] !== 2).map(i => place([i % w, i / w | 0])), band = hull(rim), around = Math.abs(ringArea(band));
    if (around > 0.6 * refSize && around < 1.6 * refSize && band.filter(s => inside(ref, ...s)).length > band.length / 2) continue; // it is the card itself
    const box = [Math.min(...band.map(s => s[0])), Math.min(...band.map(s => s[1])), Math.max(...band.map(s => s[0])), Math.max(...band.map(s => s[1]))];
    // Several touching: the places furthest from any edge are their middles, if it narrows between
    // them. Only sound for rounded things.
    if (area > 1.3 * size && long < 1.7 * wide && Math.abs(ringArea(own)) > 0.93 * Math.abs(ringArea(hull(own)))) {
      const { far, W, at } = depthOf(plugged(cells)), tops = [];
      for (const i of [...far.keys()].filter(i => far[i] > 0.7 * deep).sort((a, b) => far[b] - far[a])) {
        const x = i % W, y = i / W | 0;
        if (tops.every(([u, v]) => Math.hypot(u - x, v - y) > 1.1 * deep && far[(v + y >> 1) * W + (u + x >> 1)] < 0.8 * far[i])) tops.push([x, y]);
      }
      if (tops.length > 1 && tops.length <= 40 && Math.abs(area / tops.length / size - 1) < 0.5) {
        const middles = tops.map(([x, y]) => place(at(y * W + x))), half = 0.62 * long;
        middles.forEach((m, k) => spots.push({ box: [m[0] - half, m[1] - half, m[0] + half, m[1] + half], mine: m, others: middles.filter((_, j) => j !== k) }));
        continue;
      }
    }
    // One thing is as full as the first was, and no more than a few times bigger.
    if (area < 4 * size && area / around > (area > 1.5 * size ? 0.94 : 0.86) * solid) spots.push({ box }); else if (area > 1.3 * size) clumps++;
  }
  return { spots, clumps };
}
