// Finding the reference rectangle in a photo, and pulling a rough click onto the edge or corner it
// was aimed at. Images are { width, height, data } with RGBA bytes, as a canvas gives them.
import { calibrate, REFERENCES } from './camera.js';

/** Shrink by averaging, to three float planes: brightness and two colour differences. */
export function shrink(image, longest) {
  const { width: W, height: H, data } = image;
  const k = Math.max(1, Math.max(W, H) / longest), w = Math.round(W / k), h = Math.round(H / k);
  const planes = [0, 1, 2].map(() => new Float32Array(w * h));
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * H / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * H / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * W / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * W / w));
      let r = 0, g = 0, b = 0;
      for (let v = y0; v < y1; v++) for (let u = x0, i = 4 * (v * W + x0); u < x1; u++, i += 4) { r += data[i]; g += data[i + 1]; b += data[i + 2]; }
      const n = (y1 - y0) * (x1 - x0), i = y * w + x;
      const l = (0.299 * r + 0.587 * g + 0.114 * b) / n;
      planes[0][i] = l; planes[1][i] = (r / n - l) * 0.9; planes[2][i] = (b / n - l) * 0.7;
    }
  }
  return { width: w, height: h, scale: W / w, planes };
}

/** Gradient of whichever plane changes most at each pixel, after a light blur. */
function gradients({ width: w, height: h, planes }) {
  const n = w * h, mag = new Float32Array(n), gx = new Float32Array(n), gy = new Float32Array(n);
  const tmp = new Float32Array(n), soft = new Float32Array(n);
  for (const p of planes) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      tmp[i] = (p[x ? i - 1 : i] + 2 * p[i] + p[x < w - 1 ? i + 1 : i]) / 4;
    }
    for (let i = 0; i < n; i++) soft[i] = (tmp[i >= w ? i - w : i] + 2 * tmp[i] + tmp[i < n - w ? i + w : i]) / 4;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x, a = (soft[i + 1] - soft[i - 1]) / 2, b = (soft[i + w] - soft[i - w]) / 2, m = Math.hypot(a, b);
      if (m > mag[i]) { mag[i] = m; gx[i] = a; gy[i] = b; }
    }
  }
  return { mag, gx, gy };
}

/** Straight edges: grow regions of pixels whose gradients agree, then fit a line to each. */
function segments({ width: w, height: h }, { mag, gx, gy }) {
  const n = w * h, used = new Uint8Array(n), order = [];
  // The faintest edge worth following: a little above the photo's own grain.
  const sample = Array.from(mag).filter((_, i) => i % 7 === 0).sort((a, b) => a - b);
  const least = Math.max(1.2, 1.6 * sample[sample.length >> 1]);
  const fitLine = list => {
    let sw = 0, x = 0, y = 0, xx = 0, xy = 0, yy = 0, lo = Infinity, hi = -Infinity, off = 0;
    for (const i of list) { const m = mag[i]; sw += m; x += m * (i % w); y += m * Math.floor(i / w); }
    x /= sw; y /= sw;
    for (const i of list) { const m = mag[i], a = i % w - x, b = Math.floor(i / w) - y; xx += m * a * a; xy += m * a * b; yy += m * b * b; }
    const t = Math.atan2(2 * xy, xx - yy) / 2, dx = Math.cos(t), dy = Math.sin(t);
    for (const i of list) { const a = i % w - x, b = Math.floor(i / w) - y, s = a * dx + b * dy; lo = Math.min(lo, s); hi = Math.max(hi, s); off += mag[i] * (b * dx - a * dy) ** 2; }
    return { x, y, dx, dy, lo, hi, wide: Math.sqrt(off / sw), strength: sw / list.length };
  };
  for (let i = 0; i < n; i++) if (mag[i] > least) order.push(i);
  order.sort((a, b) => mag[b] - mag[a]);
  const around = [1, -1, w, -w, w + 1, w - 1, -w + 1, -w - 1], out = [], shortest = 0.02 * Math.max(w, h);
  for (const seed of order) {
    if (used[seed]) continue;
    // Angles are doubled, so an edge that swaps bright and dark halfway along still counts as one.
    const c2 = i => (gx[i] ** 2 - gy[i] ** 2) / (mag[i] ** 2), s2 = i => 2 * gx[i] * gy[i] / (mag[i] ** 2);
    // Stop at much fainter pixels, or wood grain running alongside gets swept in.
    const region = [seed], floor = Math.max(least, 0.3 * mag[seed]);
    used[seed] = 1;
    let C = c2(seed), S = s2(seed);
    for (let k = 0; k < region.length; k++) for (const o of around) {
      const j = region[k] + o;
      if (used[j] || !(mag[j] > floor)) continue;
      const c = c2(j), s = s2(j);
      if ((c * C + s * S) / Math.hypot(C, S) < 0.72) continue;
      used[j] = 1; region.push(j); C += c; S += s;
    }
    if (region.length < shortest) continue;
    let line = fitLine(region);
    if (line.wide > 1.6) {
      // Two edges ran together round a corner. Keep the one the seed is on, following it outwards.
      const near = r => region.filter(i => Math.hypot(i % w - seed % w, Math.floor(i / w) - Math.floor(seed / w)) < r);
      line = fitLine(near(8));
      let kept = region;
      for (let r = 16; r < 2 * Math.max(w, h); r *= 2) { const l = line; kept = near(r).filter(i => Math.abs((Math.floor(i / w) - l.y) * l.dx - (i % w - l.x) * l.dy) < 2); if (kept.length > 5) line = fitLine(kept); }
      const mine = new Set(kept);
      for (const i of region) if (!mine.has(i)) used[i] = 0;
      used[seed] = 1;
    }
    const { x: sx, y: sy, dx, dy, lo, hi, wide, strength } = line;
    if (hi - lo < shortest || wide > 1.6) continue;
    out.push({ a: [sx + lo * dx, sy + lo * dy], b: [sx + hi * dx, sy + hi * dy], length: hi - lo, strength: Math.min(25, strength) });
  }
  return joinUp(out.sort(byWeight).slice(0, 400));
}

/** Long and clear first: wood grain is long but faint, a card's side is short but clear. */
const byWeight = (p, q) => q.length * q.strength - p.length * p.strength;

/**
 * Join pieces of the same straight line that were broken by something lying across it. The pieces
 * are kept as well, in case the join was wrong: a card often lies along the grain of a table.
 */
function joinUp(list) {
  const out = [], pieces = [];
  for (const s of list) {
    let host = null;
    for (const t of out) {
      if (Math.min(s.strength, t.strength) < 0.35 * Math.max(s.strength, t.strength)) continue;
      const dx = (t.b[0] - t.a[0]) / t.length, dy = (t.b[1] - t.a[1]) / t.length;
      const at = p => [(p[0] - t.a[0]) * dx + (p[1] - t.a[1]) * dy, (p[1] - t.a[1]) * dx - (p[0] - t.a[0]) * dy];
      const [s0, d0] = at(s.a), [s1, d1] = at(s.b);
      // A short piece only gives a rough direction, so allow more drift the further it is carried.
      const slack = v => 1.8 + 1.5 * Math.max(0, -v, v - t.length) / t.length;
      if (Math.abs(d0) > slack(s0) || Math.abs(d1) > slack(s1)) continue;
      const gap = Math.max(Math.min(s0, s1) - t.length, -Math.max(s0, s1));
      if (gap > 0.9 * Math.min(t.length, 2.5 * s.length)) continue;
      if (!t.whole) { pieces.push({ ...t }); t.whole = true; }
      if (s.length > 0.25 * t.length) pieces.push(s);
      const ends = [[0, t.a], [t.length, t.b], [s0, s.a], [s1, s.b]].sort((p, q) => p[0] - q[0]);
      t.a = ends[0][1]; t.b = ends[3][1];
      t.length = Math.hypot(t.b[0] - t.a[0], t.b[1] - t.a[1]);
      host = t;
      break;
    }
    if (!host) out.push(s);
  }
  return [...out, ...pieces].sort(byWeight);
}

const meet = (a, b, c, d) => {
  const x1 = b[0] - a[0], y1 = b[1] - a[1], x2 = d[0] - c[0], y2 = d[1] - c[1], k = x1 * y2 - y1 * x2;
  if (Math.abs(k) < 1e-9) return null;
  const s = ((c[0] - a[0]) * y2 - (c[1] - a[1]) * x2) / k;
  return [a[0] + s * x1, a[1] + s * y1];
};

/** Clockwise chains of four edges that nearly meet end to end. */
function fourSided(list, w, h) {
  const sides = list.slice(0, 130).flatMap(s => [{ a: s.a, b: s.b, length: s.length }, { a: s.b, b: s.a, length: s.length }]);
  const next = sides.map((s, i) => sides.flatMap((t, j) => {
    if (i >> 1 === j >> 1) return [];
    const dx = (s.b[0] - s.a[0]) / s.length, dy = (s.b[1] - s.a[1]) / s.length;
    const ex = (t.b[0] - t.a[0]) / t.length, ey = (t.b[1] - t.a[1]) / t.length;
    if (dx * ey - dy * ex < 0.3) return [];
    const p = meet(s.a, s.b, t.a, t.b);
    if (!p) return [];
    const over = (p[0] - s.b[0]) * dx + (p[1] - s.b[1]) * dy, under = (t.a[0] - p[0]) * ex + (t.a[1] - p[1]) * ey;
    if (over < -0.3 * s.length || over > 0.8 * s.length + 4 || under < -0.3 * t.length || under > 0.8 * t.length + 4) return [];
    return [{ j, p, gap: (Math.abs(over) + Math.abs(under)) / (s.length + t.length) }];
  }).sort((p, q) => p.gap - q.gap).slice(0, 20));
  const found = [];
  sides.forEach((_, a) => {
    for (const ab of next[a]) if (ab.j > a) for (const bc of next[ab.j]) if (bc.j > a) for (const cd of next[bc.j]) if (cd.j > a) {
      const da = next[cd.j].find(e => e.j === a);
      if (!da) continue;
      const quad = [da.p, ab.p, bc.p, cd.p];
      if (quad.every((p, i) => {
        const q = quad[(i + 1) % 4], r = quad[(i + 2) % 4];
        return p[0] > -0.02 * w && p[1] > -0.02 * h && p[0] < 1.02 * w && p[1] < 1.02 * h && (q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]) > 0;
      })) found.push({ quad, gap: ab.gap + bc.gap + cd.gap + da.gap });
    }
  });
  return found.sort((p, q) => p.gap - q.gap).slice(0, 4000);
}

const area = q => q.reduce((s, p, i) => s + p[0] * q[(i + 1) % q.length][1] - p[1] * q[(i + 1) % q.length][0], 0) / 2;

/** How much of the outline has an edge under it, and how alike the strip just inside it is. */
function support(quad, { width: w, height: h, planes }, { mag, gx, gy }) {
  const strip = [0, 0, 0, 0, 0, 0], sides = [];
  let n = 0;
  for (let s = 0; s < 4; s++) {
    const p = quad[s], q = quad[(s + 1) % 4], len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const nx = -(q[1] - p[1]) / len, ny = (q[0] - p[0]) / len; // points inside
    const steps = Math.max(12, Math.min(80, Math.round(len / 3)));
    let hit = 0;
    for (let k = 0; k < steps; k++) {
      const t = 0.06 + 0.88 * (k + 0.5) / steps, x = p[0] + t * (q[0] - p[0]), y = p[1] + t * (q[1] - p[1]);
      let best = 0;
      for (let o = -2; o <= 2; o++) {
        const i = Math.round(y + o * ny) * w + Math.round(x + o * nx);
        if (mag[i] > 1.2) best = Math.max(best, Math.abs(gx[i] * nx + gy[i] * ny) / mag[i] > 0.85 ? Math.min(1, mag[i] / 3) : 0);
      }
      hit += best;
      const u = Math.round(x + 5 * nx), v = Math.round(y + 5 * ny);
      if (u >= 0 && v >= 0 && u < w && v < h) { n++; planes.forEach((pl, c) => { const z = pl[v * w + u]; strip[c] += z; strip[c + 3] += z * z; }); }
    }
    sides.push(hit / steps);
  }
  const spread = Math.sqrt([0, 1, 2].reduce((s, c) => s + Math.max(0, strip[c + 3] / n - (strip[c] / n) ** 2), 0));
  return { edges: Math.min(...sides) * 0.5 + sides.reduce((a, b) => a + b) / 8, spread, bright: strip[0] / n, tint: (Math.abs(strip[1]) + Math.abs(strip[2])) / Math.max(1, strip[0]) };
}

/**
 * Look for a bank card or a sheet of paper.
 * @param refs what to look for: [{ key, w, h, sd }]
 * @returns up to five guesses, best first: { corners: [[u, v, sd] x4], ref: a key, score }
 */
export function findReference(image, { focal35 = 0, refs = ['card', 'a4', 'letter'].map(key => ({ key, ...REFERENCES[key] })) } = {}) {
  const small = shrink(image, 900), g = gradients(small), { width: w, height: h, scale } = small;
  const size = { width: image.width, height: image.height };
  const ranked = fourSided(segments(small, g), w, h).map(f => {
    const share = area(f.quad) / (w * h);
    if (share < 0.0015 || share > 0.9) return null;
    const s = support(f.quad, small, g);
    return { ...f, ...s, share, score: s.edges - 0.15 * f.gap - Math.min(0.12, s.spread / 300) + 0.06 * Math.log(share / 0.0015) };
  }).filter(f => f && f.edges > 0.45).sort((a, b) => b.score - a.score);
  const same = (a, b, d) => a.quad.every((p, i) => [0, 1, 2, 3].some(k => Math.hypot(p[0] - b.quad[(i + k) % 4][0], p[1] - b.quad[(i + k) % 4][1]) < d));
  const distinct = [];
  for (const f of ranked) if (!distinct.some(d => same(f, d, 5))) { distinct.push(f); if (distinct.length === 24) break; }
  return distinct.map(f => {
    const rough = f.quad.map(([x, y]) => [(x + 0.5) * scale - 0.5, (y + 0.5) * scale - 0.5, 1.2 * scale]);
    const corners = sharpen(image, rough) || rough;
    const fit = bestReference(corners.map(([u, v, sd]) => [u, v, Math.max(sd, 0.6)]), size, { focal35, refs });
    // Paper is bright and close to white, even by lamplight. Cards come in every colour.
    const drab = fit.ref === 'card' ? 0 : (f.bright < 110 ? 0.15 : 0) + Math.min(0.3, Math.max(0, 2 * (f.tint - 0.22)));
    return { corners: corners.map((_, i) => corners[(i + fit.turn) % 4]), ref: fit.ref, score: f.score - drab - (corners === rough ? 0.2 : 0) - 0.12 * Math.min(6, Math.max(0, fit.misfit - 1)) };
  }).sort((a, b) => b.score - a.score).filter((f, i) => !i || f.score > 0.4).slice(0, 5);
}

/** Which reference, and which way round, explains these four corners best. */
export function bestReference(corners, size, { focal35 = 0, refs }) {
  let best = { misfit: Infinity, turn: 0, ref: refs[0].key };
  for (const ref of refs) for (const turn of [0, 1]) {
    const turned = corners.map((_, i) => corners[(i + turn) % 4]);
    const fit = calibrate(turned, ref, size, { focal35, quick: true });
    if (fit && fit.misfit < best.misfit) best = { misfit: fit.misfit, turn, ref: ref.key };
  }
  return best;
}

const luma = ({ data }, i) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];

/** A colour channel, blended between pixels. */
export function colourAt({ width: w, height: h, data }, x, y, c) {
  x = Math.min(w - 1.001, Math.max(0, x)); y = Math.min(h - 1.001, Math.max(0, y));
  const x0 = x | 0, y0 = y | 0, a = x - x0, b = y - y0, i = 4 * (y0 * w + x0) + c, j = i + 4 * w;
  return (data[i] * (1 - a) + data[i + 4] * a) * (1 - b) + (data[j] * (1 - a) + data[j + 4] * a) * b;
}

/**
 * Fit each side of the reference at full resolution and intersect them. Working from the sides
 * means rounded card corners and dog-eared paper do not matter.
 */
export function sharpen(image, corners) {
  const lines = [];
  for (let s = 0; s < 4; s++) {
    const p = corners[s], q = corners[(s + 1) % 4], len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const dx = (q[0] - p[0]) / len, dy = (q[1] - p[1]) / len, nx = -dy, ny = dx;
    const reach = Math.max(4, Math.min(3 * p[2], 0.08 * len)), found = [];
    const steps = Math.max(16, Math.min(160, Math.round(len / 3)));
    for (let k = 0; k < steps; k++) {
      const t = 0.1 + 0.8 * (k + 0.5) / steps, x = p[0] + t * (q[0] - p[0]), y = p[1] + t * (q[1] - p[1]);
      // Average along the edge a little, then find where the change across it is centred.
      const n = Math.ceil(reach) * 2, profile = [];
      for (let i = 0; i <= n; i++) {
        const o = i - n / 2, c = [0, 0, 0];
        for (const a of [-1, 0, 1]) for (let m = 0; m < 3; m++) c[m] += colourAt(image, x + o * nx + a * dx, y + o * ny + a * dy, m) / 3;
        profile.push(c);
      }
      let peak = 0, at = -1;
      const step = profile.slice(1).map((c, i) => Math.hypot(c[0] - profile[i][0], c[1] - profile[i][1], c[2] - profile[i][2]));
      step.forEach((v, i) => { const z = v * (1 - 0.3 * Math.abs(i + 0.5 - n / 2) / (n / 2)); if (z > peak) { peak = z; at = i; } });
      if (at < 0 || step[at] < 3) continue;
      let sw = 0, so = 0;
      for (let i = Math.max(0, at - 2); i <= Math.min(step.length - 1, at + 2); i++) { const v = Math.max(0, step[i] - 0.25 * step[at]); sw += v; so += v * (i + 0.5 - n / 2); }
      found.push([t * len, so / sw]);
    }
    if (found.length < 8) return null;
    // A straight line through the crossings, ignoring those that caught something else.
    let a = 0, b = 0, cov, noise = 1;
    const mid = len / 2;
    let weights = found.map(() => 1);
    const middle = found.map(f => f[1]).sort((x, y) => x - y)[found.length >> 1];
    weights = found.map(f => +(Math.abs(f[1] - middle) < reach / 2 + 1));
    for (let round = 0; round < 12; round++) {
      let s0 = 0, s1 = 0, s2 = 0, y0 = 0, y1 = 0;
      found.forEach(([x, y], i) => { const z = weights[i], u = x - mid; s0 += z; s1 += z * u; s2 += z * u * u; y0 += z * y; y1 += z * u * y; });
      const det = s0 * s2 - s1 * s1;
      if (!(det > 0)) return null;
      a = (s2 * y0 - s1 * y1) / det; b = (s0 * y1 - s1 * y0) / det;
      const miss = found.map(([x, y]) => Math.abs(y - a - b * (x - mid)));
      noise = Math.max(0.08, 1.4826 * [...miss].sort((x, y) => x - y)[miss.length >> 1]);
      weights = miss.map(m => m < 1.5 * noise ? 1 : m < 5 * noise ? 1.5 * noise / m : 0);
      // Neighbouring crossings share blur and paper curl, so count about one in four as independent.
      cov = 4 * noise * noise * s2 / det;
    }
    lines.push({
      a: [p[0] + (a - b * mid) * nx, p[1] + (a - b * mid) * ny],
      b: [q[0] + (a + b * mid) * nx, q[1] + (a + b * mid) * ny],
      sd: 2 * Math.sqrt(cov),
    });
  }
  const out = [];
  for (let i = 0; i < 4; i++) {
    const l = lines[(i + 3) % 4], m = lines[i], p = meet(l.a, l.b, m.a, m.b);
    if (!p || Math.hypot(p[0] - corners[i][0], p[1] - corners[i][1]) > 4 * corners[i][2] + 6) return null;
    // Never surer than this: lenses bend straight sides a little and no sheet lies perfectly flat.
    out.push([...p, Math.hypot(0.3, l.sd, m.sd)]);
  }
  return out;
}

/**
 * Pull a click onto the corner or edge near it.
 * @param reach how far to look, in photo pixels
 * @returns [u, v, sd] on a corner, [u, v, sd, angle] on an edge, where sd holds only in the direction
 *          of `angle`, square to the edge, or null when there is nothing there to hold on to
 */
export function snap(image, u, v, reach) {
  const rough = pull(image, u, v, reach);
  if (!rough || reach < 6) return rough;
  // Several edges in view can average out to a spot on none of them. Look again more closely: if
  // that lands elsewhere, there is no one place meant here.
  const fine = pull(image, rough[0], rough[1], reach / 2), moved = fine ? Math.hypot(fine[0] - rough[0], fine[1] - rough[1]) : Infinity;
  return moved < 1.5 ? [fine[0], fine[1], Math.max(fine[2], moved), ...fine.slice(3)] : null;
}

function pull(image, u, v, reach) {
  const { width: w, height: h } = image, r = Math.max(3, reach);
  let x = u, y = v, square = [], sd = 0;
  const step = Math.max(1, r / 12);
  for (let round = 0; round < 8; round++) {
    let xx = 0, xy = 0, yy = 0, bx = 0, by = 0;
    for (let j = -r; j <= r; j += step) for (let i = -r; i <= r; i += step) {
      const d2 = (i * i + j * j) / (r * r);
      if (d2 > 1) continue;
      const px = x + i, py = y + j;
      if (px < 1 || py < 1 || px > w - 2 || py > h - 2) continue;
      let gx = 0, gy = 0;
      for (let c = 0; c < 3; c++) {
        const a = colourAt(image, px + step, py, c) - colourAt(image, px - step, py, c), b = colourAt(image, px, py + step, c) - colourAt(image, px, py - step, c);
        if (a * a + b * b > gx * gx + gy * gy) { gx = a; gy = b; }
      }
      // Faint changes are grain; near ones matter more than far ones.
      const m = gx * gx + gy * gy, z = Math.max(0, 1 - 120 / m) * (1 - d2) ** 2;
      if (m < 120) continue;
      xx += z * gx * gx; xy += z * gx * gy; yy += z * gy * gy;
      bx += z * (gx * gx * i + gx * gy * j); by += z * (gx * gy * i + gy * gy * j);
    }
    const mean = (xx + yy) / 2, gap = Math.hypot((xx - yy) / 2, xy), big = mean + gap, little = mean - gap;
    if (big < 400) return null;
    let mx, my;
    if (little > 0.12 * big) { // gradients in two directions: a corner
      const det = xx * yy - xy * xy;
      mx = (yy * bx - xy * by) / det; my = (xx * by - xy * bx) / det; square = [];
    } else { // one direction: move square onto the edge, and not along it
      const t = Math.atan2(2 * xy, xx - yy) / 2, ex = Math.cos(t), ey = Math.sin(t), s = (ex * bx + ey * by) / big;
      mx = s * ex; my = s * ey; square = [t];
    }
    x += mx; y += my;
    if (Math.hypot(x - u, y - v) > 0.7 * r) return null;
    if (Math.hypot(mx, my) < 0.02) break;
  }
  sd = square.length ? 0.7 : 0.5;
  return [x, y, Math.max(sd, 0.06 * r), ...square];
}
