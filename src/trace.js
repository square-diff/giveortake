// Finding the outline of a thing on the surface, given a box round it.
import { cut } from './cut.js';
import { colourAt } from './detect.js';

/** Colour with brightness turned down, so a soft shadow looks less like part of the thing. */
const tone = (r, g, b) => { const l = 0.299 * r + 0.587 * g + 0.114 * b; return [0.7 * l, (r - l) * 1.3, (b - l) * 1.1]; };

/** A handful of 3-D bell curves describing the colours in a set of pixels. */
function mixture(px, set, K = 5) {
  if (set.length < 40) K = 1;
  // Spread the starting centres out: each is the pixel furthest from those already picked.
  const pick = [set[set.length >> 1]], stride = Math.max(1, set.length >> 11);
  const d2 = (i, c) => (px[3 * i] - c[0]) ** 2 + (px[3 * i + 1] - c[1]) ** 2 + (px[3 * i + 2] - c[2]) ** 2;
  let centres = [[px[3 * pick[0]], px[3 * pick[0] + 1], px[3 * pick[0] + 2]]];
  while (centres.length < K) {
    let far = -1, who = set[0];
    for (let k = 0; k < set.length; k += stride) { const d = Math.min(...centres.map(c => d2(set[k], c))); if (d > far) { far = d; who = set[k]; } }
    centres.push([px[3 * who], px[3 * who + 1], px[3 * who + 2]]);
  }
  let parts;
  for (let round = 0; round < 6; round++) {
    const sums = centres.map(() => new Float64Array(10));
    for (const i of set) {
      let b = 0, bd = Infinity;
      centres.forEach((c, k) => { const d = d2(i, c); if (d < bd) { bd = d; b = k; } });
      const s = sums[b], x = px[3 * i], y = px[3 * i + 1], z = px[3 * i + 2];
      s[0]++; s[1] += x; s[2] += y; s[3] += z; s[4] += x * x; s[5] += x * y; s[6] += x * z; s[7] += y * y; s[8] += y * z; s[9] += z * z;
    }
    parts = sums.filter(s => s[0] > 3);
    centres = parts.map(s => [s[1] / s[0], s[2] / s[0], s[3] / s[0]]);
  }
  return parts.map(s => {
    const n = s[0], [mx, my, mz] = [s[1] / n, s[2] / n, s[3] / n], soft = 9; // never narrower than the photo's grain
    const a = s[4] / n - mx * mx + soft, b = s[5] / n - mx * my, c = s[6] / n - mx * mz, d = s[7] / n - my * my + soft, e = s[8] / n - my * mz, f = s[9] / n - mz * mz + soft;
    const A = d * f - e * e, B = c * e - b * f, C = b * e - c * d, det = a * A + b * B + c * C;
    return { mx, my, mz, k: n / set.length / Math.sqrt(det), q: [A / det, B / det, C / det, (a * f - c * c) / det, (b * c - a * e) / det, (a * d - b * b) / det] };
  });
}

const surprise = (parts, x, y, z) => {
  let p = 0;
  for (const { mx, my, mz, k, q } of parts) {
    const a = x - mx, b = y - my, c = z - mz;
    p += k * Math.exp(-0.5 * (q[0] * a * a + 2 * q[1] * a * b + 2 * q[2] * a * c + q[3] * b * b + 2 * q[4] * b * c + q[5] * c * c));
  }
  return -Math.log(p + 1e-12);
};

/** Closed loops around the marked pixels, in grid coordinates, sub-pixel along a softened mask. */
export function loops(mask, w, h) {
  const at = (x, y) => x < 0 || y < 0 || x >= w || y >= h ? 0 : mask[y * w + x];
  const W = w + 2, soft = new Float32Array(W * (h + 2));
  for (let y = -1; y <= h; y++) for (let x = -1; x <= w; x++) {
    let s = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) s += at(x + i, y + j) * (2 - Math.abs(i)) * (2 - Math.abs(j));
    // The outermost ring must be empty or a loop could run off the edge and never close.
    soft[(y + 1) * W + x + 1] = x < 0 || y < 0 || x >= w || y >= h ? 0 : s / 16;
  }
  const v = (x, y) => soft[(y + 1) * W + x + 1] - 0.5001;
  const next = new Map();
  for (let y = -1; y < h; y++) for (let x = -1; x < w; x++) {
    const c = [v(x, y), v(x + 1, y), v(x + 1, y + 1), v(x, y + 1)], code = c.reduce((s, q, i) => s | (q > 0) << i, 0);
    if (!code || code === 15) continue;
    const cross = [[x, y, 0], [x + 1, y, 1], [x, y + 1, 0], [x, y, 1]]; // top, right, bottom, left sides
    // Marked pixels stay on the left here, and on the right once the loop is reversed below. Where two loops touch, the average decides which way they join.
    const joined = c[0] + c[1] + c[2] + c[3] > 0;
    const pairs = { 1: [[3, 0]], 2: [[0, 1]], 3: [[3, 1]], 4: [[1, 2]], 5: joined ? [[1, 0], [3, 2]] : [[3, 0], [1, 2]], 6: [[0, 2]], 7: [[3, 2]], 8: [[2, 3]], 9: [[2, 0]], 10: joined ? [[0, 3], [2, 1]] : [[0, 1], [2, 3]], 11: [[2, 1]], 12: [[1, 3]], 13: [[1, 0]], 14: [[0, 3]] }[code];
    for (const [a, b] of pairs) next.set(cross[a].join(), cross[b]);
  }
  const point = ([x, y, d]) => { const a = v(x, y), b = d ? v(x, y + 1) : v(x + 1, y), t = a / (a - b); return d ? [x, y + t] : [x + t, y]; };
  const out = [];
  while (next.size) {
    const loop = [];
    let key = next.keys().next().value;
    while (next.has(key)) { const q = next.get(key); next.delete(key); loop.push(point(q)); key = q.join(); }
    if (loop.length > 8) out.push(loop.reverse());
  }
  return out;
}

export const ringArea = r => r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p[0] * q[1] - p[1] * q[0]; }, 0) / 2;

/** The same loop with `n` evenly spaced points. */
export function evenly(loop, n) {
  const len = [0];
  loop.forEach((p, i) => { const q = loop[(i + 1) % loop.length]; len.push(len[i] + Math.hypot(q[0] - p[0], q[1] - p[1])); });
  const out = [];
  for (let k = 0, i = 0; k < n; k++) {
    const s = k * len.at(-1) / n;
    while (len[i + 1] < s) i++;
    const t = (s - len[i]) / (len[i + 1] - len[i] || 1), p = loop[i], q = loop[(i + 1) % loop.length];
    out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
  }
  return out;
}

/**
 * Slide each point of a loop square to the edge to where the colour changes most, all points
 * together so neighbours stay in line (dynamic programming, run round the loop twice to close it).
 */
function settle(loop, colour, reach) {
  const n = loop.length, M = 10, step = reach / M, wide = 2 * M + 1;
  const normals = loop.map((_, i) => { const a = loop[(i + n - 2) % n], b = loop[(i + 2) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [-(b[1] - a[1]) / l, (b[0] - a[0]) / l]; });
  const change = loop.map(([x, y], i) => {
    const [nx, ny] = normals[i], line = Array.from({ length: wide + 2 }, (_, k) => colour(x + (k - M - 1) * step * nx, y + (k - M - 1) * step * ny));
    return Array.from({ length: wide }, (_, k) => Math.hypot(...[0, 1, 2].map(c => line[k + 2][c] - line[k][c])));
  });
  const strong = change.flat().sort((a, b) => a - b)[Math.floor(change.length * wide * 0.95)] || 1;
  const cost = change.map(row => row.map((v, k) => -Math.min(1.5, v / strong) + 0.12 * ((k - M) / M) ** 2));
  let best = new Float64Array(wide);
  const back = [];
  for (let k = 0; k < 2 * n; k++) {
    const now = new Float64Array(wide), from = new Int8Array(wide);
    for (let a = 0; a < wide; a++) {
      let m = Infinity;
      for (let b = Math.max(0, a - 3); b <= Math.min(wide - 1, a + 3); b++) { const c = best[b] + 0.07 * (a - b) ** 2; if (c < m) { m = c; from[a] = b; } }
      now[a] = m + cost[k % n][a];
    }
    best = now; back.push(from);
  }
  let a = best.indexOf(Math.min(...best));
  const where = new Array(n);
  for (let k = 2 * n - 1; k >= n / 2; k--) { where[k % n] = a; a = back[k][a]; }
  return loop.map(([x, y], i) => {
    const k = where[i], c = change[i], l = c[k - 1] ?? 0, r = c[k + 1] ?? 0, bow = l - 2 * c[k] + r;
    const o = (k - M + (bow < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (l - r) / bow)) : 0)) * step;
    return [x + o * normals[i][0], y + o * normals[i][1]];
  });
}

/**
 * @param image the photo
 * @param view  from calibrate
 * @param box   [x0, y0, x1, y1] on the surface, in mm; the thing must be inside it
 * @param up    how thick the thing is, in mm: its outline is taken at its top face
 * @param marks [[x, y, 1 or 0]] places the person says are (1) or are not (0) part of it
 * @returns { rings: photo points, outside first; grain: mm per photo pixel there } or null
 */
export function trace(image, view, box, { up = 0, marks = [] } = {}) {
  const bw = box[2] - box[0], bh = box[3] - box[1], edge = 0.1 * Math.max(bw, bh);
  const x0 = box[0] - edge, y0 = box[1] - edge, wide = bw + 2 * edge, tall = bh + 2 * edge;
  const mid = [box[0] + bw / 2, box[1] + bh / 2], a = view.toPhoto(...mid, up), b = view.toPhoto(mid[0] + 1, mid[1], up), c = view.toPhoto(mid[0], mid[1] + 1, up);
  if (!a || !b || !c) return null;
  const grain = 1 / Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - a[0], c[1] - a[1]));
  const cell = Math.max(Math.max(wide, tall) / 340, grain), w = Math.round(wide / cell), h = Math.round(tall / cell), n = w * h;
  if (w < 12 || h < 12) return null;
  const px = new Float32Array(3 * n);
  const seen = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = view.toPhoto(x0 + (x + 0.5) * cell, y0 + (y + 0.5) * cell, up), i = y * w + x;
    if (!p || p[0] < 0 || p[1] < 0 || p[0] > image.width - 1 || p[1] > image.height - 1) continue;
    seen[i] = 1;
    // Average over the cell, so grain does not drown the difference.
    const r = Math.max(0, Math.round(cell / grain / 2)), s = [0, 0, 0];
    for (let j = -r; j <= r; j++) for (let k = -r; k <= r; k++) for (let m = 0; m < 3; m++) s[m] += colourAt(image, p[0] + k, p[1] + j, m);
    const q = (2 * r + 1) ** 2;
    px.set(tone(s[0] / q, s[1] / q, s[2] / q), 3 * i);
  }
  const fixed = new Int8Array(n), frame = edge / cell;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!seen[y * w + x] || x < frame || y < frame || x >= w - frame || y >= h - frame) fixed[y * w + x] = -1;
  for (const [mx, my, keep] of marks) {
    const cx = (mx - x0) / cell, cy = (my - y0) / cell, r = 3.5;
    for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) if (x >= 0 && y >= 0 && x < w && y < h && Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) fixed[y * w + x] = keep ? 1 : -1;
  }
  let sum = 0, count = 0;
  const gap = (i, j) => (px[3 * i] - px[3 * j]) ** 2 + (px[3 * i + 1] - px[3 * j + 1]) ** 2 + (px[3 * i + 2] - px[3 * j + 2]) ** 2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w - 1; x++) { sum += gap(y * w + x, y * w + x + 1); count++; }
  const beta = 1 / (2 * sum / count + 1e-6), HOLD = 40;
  let mask = Uint8Array.from(fixed, f => +(f >= 0));
  for (let round = 0; round < 6; round++) {
    const on = [], out = [];
    for (let i = 0; i < n; i++) if (seen[i]) (mask[i] ? on : out).push(i);
    if (on.length < 20 || out.length < 20) return null;
    const A = mixture(px, on), B = mixture(px, out), pull = new Float32Array(n);
    for (let i = 0; i < n; i++) pull[i] = fixed[i] ? fixed[i] * 1e6 : surprise(B, px[3 * i], px[3 * i + 1], px[3 * i + 2]) - surprise(A, px[3 * i], px[3 * i + 1], px[3 * i + 2]);
    const now = cut(w, h, pull, (i, dx, dy) => HOLD * Math.exp(-beta * gap(i, i + dx + dy * w)) / Math.hypot(dx, dy));
    let moved = 0;
    for (let i = 0; i < n; i++) moved += now[i] !== mask[i];
    mask = now;
    if (moved < n * 0.0005) break;
  }
  const all = loops(mask, w, h).map(l => ({ l, a: ringArea(l) }));
  const main = all.reduce((m, r) => r.a > (m?.a ?? 0) ? r : m, null);
  if (!main || main.a < 30) return null;
  const within = ([x, y]) => main.l.reduce((s, p, i) => { const q = main.l[(i + 1) % main.l.length]; return p[1] > y !== q[1] > y && x < (q[0] - p[0]) * (y - p[1]) / (q[1] - p[1]) + p[0] ? !s : s; }, false);
  const keep = [main, ...all.filter(r => r.a < -Math.max(20, 0.0008 * main.a) && within(r.l[0]))];
  const colour = (x, y) => { const p = view.toPhoto(x, y, up); return p ? [0, 1, 2].map(m => colourAt(image, p[0], p[1], m)) : [0, 0, 0]; };
  const rings = keep.map(({ l }) => {
    let ring = l.map(([x, y]) => [x0 + (x + 0.5) * cell, y0 + (y + 0.5) * cell]);
    const round = ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length]; return s + Math.hypot(q[0] - p[0], q[1] - p[1]); }, 0);
    const points = Math.max(40, Math.min(480, Math.round(round / Math.max(grain * 1.5, 1e-6))));
    ring = settle(evenly(ring, points), colour, 2.2 * Math.max(cell, grain));
    ring = settle(evenly(ring, points), colour, 1.6 * grain);
    return ring.map(([x, y]) => view.toPhoto(x, y, up));
  });
  return rings.every(r => r.every(Boolean)) ? { rings, grain } : null;
}
