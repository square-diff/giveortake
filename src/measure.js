// What can be measured, and how to say it.
import { calibrate, withDoubt } from './camera.js';
import { ringArea } from './trace.js';

const apart = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const path = pts => pts.slice(1).reduce((s, p, i) => s + apart(pts[i], p), 0);

function acrossCircle([a, b, c]) {
  const d = 2 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  return apart(a, b) * apart(b, c) * apart(c, a) * 2 / Math.abs(d);
}

const turn = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
/** Whether the line from a to b crosses the one from c to d. */
export const crosses = (a, b, c, d) => turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;
/** Whether any two sides of a closed ring cross. */
export const crossed = r => r.some((a, i) => r.some((c, j) => j > i + 1 && crosses(a, r[i + 1], c, r[(j + 1) % r.length])));

/** The corners of a rubber band stretched round some points. */
export function hull(points) {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]), out = [];
  for (const list of [pts, [...pts].reverse()]) {
    const from = out.length;
    for (const p of list) {
      while (out.length - from > 1 && (out.at(-1)[0] - out.at(-2)[0]) * (p[1] - out.at(-2)[1]) - (out.at(-1)[1] - out.at(-2)[1]) * (p[0] - out.at(-2)[0]) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
  }
  return out;
}

/** Length and width of the tightest rectangle round some points, and the angle its long side lies at. */
export function tightBox(points) {
  const band = hull(points);
  let best = null;
  band.forEach((p, i) => {
    const q = band[(i + 1) % band.length], l = apart(p, q) || 1, dx = (q[0] - p[0]) / l, dy = (q[1] - p[1]) / l;
    const a = band.map(h => h[0] * dx + h[1] * dy), b = band.map(h => h[1] * dx - h[0] * dy), w = Math.max(...a) - Math.min(...a), h = Math.max(...b) - Math.min(...b);
    if (!best || w + h < best[0] + best[1]) best = w < h ? [h, w, Math.atan2(dx, -dy)] : [w, h, Math.atan2(dy, dx)];
  });
  return best;
}

/**
 * Each kind: how many photo points it takes, what comes out (power of length, or 'deg'), and the
 * sum itself, given surface points. `one` says a single known length can be set for it.
 */
export const KINDS = {
  length: { least: 2, most: 2, gives: [['length', 1]], one: true, of: p => [path(p)] },
  area: { least: 3, most: 200, gives: [['area', 2], ['edge', 1]], of: p => [crossed(p) ? NaN : Math.abs(ringArea(p)), path([...p, p[0]])] },
  circle: { least: 3, most: 3, gives: [['across', 1]], one: true, of: p => [acrossCircle(p)] },
  angle: { least: 3, most: 3, gives: [['angle', 'deg']], of: ([a, b, c]) => [Math.abs(Math.atan2((a[0] - b[0]) * (c[1] - b[1]) - (a[1] - b[1]) * (c[0] - b[0]), (a[0] - b[0]) * (c[0] - b[0]) + (a[1] - b[1]) * (c[1] - b[1]))) * 180 / Math.PI] },
  height: { least: 2, most: 2, gives: [['height', 1]], one: true, stands: true, of: () => [] },
  box: { least: 4, most: 4, gives: [['long', 1], ['wide', 1], ['high', 1], ['volume', 3]], stands: true, of: ([a, b, c]) => [apart(a, b), apart(b, c)].sort((p, q) => q - p) },
};

/** The numbers for one item seen through `view`, in mm, or null if they cannot be worked out. */
function numbers(view, item, points) {
  const kind = KINDS[item.kind], up = item.up || 0, foot = kind.stands ? points.slice(0, -1) : points;
  const flat = foot.map(p => view.toSurface(p[0], p[1], up));
  if (!flat.every(Boolean)) return null;
  const out = kind.of(flat);
  if (kind.stands) {
    const top = points.at(-1), base = flat[flat.length >> 1], h = view.heightAt(...base, top[0], top[1]);
    if (h === null || h <= up) return null; // the top has to be above the foot
    out.push(h - up);
    if (item.kind === 'box') out.push(out[0] * out[1] * out[2]);
  }
  return out.every(Number.isFinite) ? out : null;
}

// Curled paper, uneven tables and phones that quietly reshape their photos are not in the sums, so
// nothing is claimed to be known better than this share of itself (one standard deviation).
const FLOOR = 0.002;

/** @returns { values, sds, from } in mm (or degrees), or null */
export function measure(camera, item) {
  const m = plainMeasure(camera, item);
  if (!m || item.kind === 'angle') return m;
  const outline = item.kind === 'outline', powers = outline ? [1, 1, 2] : KINDS[item.kind].gives.map(g => g[1]);
  // Seen from an angle, the near side of a thick thing shows below its top edge, and it is easy to
  // take the bottom edge for the top one there. The share is what bench/trace.mjs finds for thick things.
  const spots = outline ? item.rings[0] : item.points, look = camera.view.ray(...[0, 1].map(k => spots.reduce((s, p) => s + p[k], 0) / spots.length));
  // Until it is said how thick a traced thing is, anything up to about 3 mm is allowed for.
  const unsaid = outline && !item.up && !item.told, up = unsaid ? 3 : item.up || 0, nearer = unsaid ? 0.5 * up / Math.abs(camera.view.eye[2]) : 0;
  // A side or shadow only a few pixels wide cannot be told from the thing itself, however it is seen.
  const smear = outline ? 0.5 * Math.min(0.75 * up, 4 * item.grain) : 0;
  const side = outline || item.kind === 'circle' ? Math.hypot(smear, (outline ? 0.45 : 0.3) * up * Math.min(5, Math.hypot(look[0], look[1]) / Math.abs(look[2]))) : 0;
  m.from.side = side * side;
  m.sds = m.sds.map((s, k) => Math.hypot(s, (FLOOR + nearer) * powers[k] * m.values[k], powers[k] === 1 ? side : side * (m.values[0] + m.values[1])));
  return m;
}

function plainMeasure(camera, item) {
  if (item.kind !== 'outline') return withDoubt(camera, item.points, (view, points) => numbers(view, item, points));
  // An outline has hundreds of points that err together, so its edge is given one shared doubt.
  const thin = item.rings.map(r => r.filter((_, i) => i % Math.ceil(r.length / 90) === 0));
  const result = withDoubt(camera, [], view => {
    const rings = thin.map(r => r.map(p => view.toSurface(p[0], p[1], item.up || 0)));
    return rings.flat().every(Boolean) ? [...tightBox(rings[0]).slice(0, 2), Math.abs(ringArea(rings[0])) - rings.slice(1).reduce((s, r) => s + Math.abs(ringArea(r)), 0)] : null;
  });
  if (!result) return null;
  const full = surfaceRings(camera, item), edge = 0.5 * item.grain;
  if (!full.flat().every(Boolean)) return null;
  const round = full.reduce((s, r) => s + path([...r, r[0]]), 0);
  result.values = [...tightBox(full[0]).slice(0, 2), Math.abs(ringArea(full[0])) - full.slice(1).reduce((s, r) => s + Math.abs(ringArea(r)), 0)];
  const own = [1.5 * edge, 1.5 * edge, round * edge];
  result.from.points += own[0] ** 2;
  result.sds = result.sds.map((s, k) => Math.hypot(s, own[k]));
  return result;
}

export const surfaceRings = ({ view }, item) => item.rings.map(r => r.map(p => view.toSurface(p[0], p[1], item.up || 0)));

/** Calibrate from the reference and from any items whose true length has been given; `odd` lists those that do not fit it. */
export function calibrateWith(corners, ref, size, focal35, items) {
  const plain = calibrate(corners, ref, size, { focal35 }), odd = [];
  const given = items.filter(i => i.known > 0 && KINDS[i.kind]?.one);
  if (!plain || !given.length) return plain;
  const known = given.flatMap(i => {
    const m = measure(plain, i);
    if (!m) return [];
    // What it was clicked with, and what a tape measure can be trusted to.
    const sd = Math.hypot(Math.sqrt(m.from.points), 0.5, 0.001 * i.known);
    // A length far outside what the reference allows is a slip in one or the other. Bending the
    // camera to suit it would spoil every other size.
    const far = Math.abs(m.values[0] - i.known) / Math.hypot(m.sds[0], sd);
    if (far > 2.5) { odd.push(i.id); return []; }
    return [{ id: i.id, far, value: i.known, sd, measure: view => numbers(view, i, i.points) }];
  }).sort((a, b) => a.far - b.far);
  // If the corners fit until these are added, it is these that are wrong, the furthest out first.
  while (known.length) {
    const all = calibrate(corners, ref, size, { focal35, known });
    if (all && (all.misfit < 1.5 || all.misfit < 1.2 * plain.misfit)) return { ...all, odd };
    odd.push(known.pop().id);
  }
  return { ...plain, odd };
}

export const UNITS = {
  mm: { mm: 1, name: 'mm' }, cm: { mm: 10, name: 'cm' }, m: { mm: 1000, name: 'm' },
  in: { mm: 25.4, name: 'in' }, ft: { mm: 304.8, name: 'ft' },
};

/** "24.3 ± 0.4 cm". The part after ± covers 95% of cases and sets how many digits are shown. */
export function say(value, sd, power, unit) {
  const angle = power === 'deg', k = angle ? 1 : UNITS[unit].mm ** power, v = value / k, d = 2 * sd / k;
  const places = d > 0 && Number.isFinite(d) ? Math.min(6, Math.max(0, (d / 10 ** Math.floor(Math.log10(d)) < 1.95 ? 1 : 0) - Math.floor(Math.log10(d)))) : 1;
  // Round to tens or hundreds too when the doubt is that large.
  const big = d >= 20 ? 10 ** Math.floor(Math.log10(d / 1.95)) : 1, f = q => (Math.round(q / big) * big).toLocaleString('en', { minimumFractionDigits: big > 1 ? 0 : places, maximumFractionDigits: big > 1 ? 0 : places });
  const g = q => big > 1 ? f(q) : q.toLocaleString('en', { minimumFractionDigits: places, maximumFractionDigits: places });
  return { value: g(v), doubt: g(d), unit: angle ? '°' : UNITS[unit].name + ['', '', '²', '³'][power], text: `${g(v)} ± ${g(d)}${angle ? '°' : ' ' + UNITS[unit].name + ['', '', '²', '³'][power]}` };
}

/** What would do most to shrink the ±, in a sentence, or '' if it is already small. */
export function advice(result, item) {
  const { values: [v], sds: [sd], from } = result, all = from.points + from.size + from.camera + from.side;
  if (item.kind === 'outline' && !item.up && !item.told) return 'Say how thick it is, or 0 if it is only printed or drawn. Until then the ± allows for up to about 3 mm.';
  if (!(all > 0) || (item.kind !== 'angle' && 2 * sd < 0.008 * v)) return '';
  const [cause] = Object.entries(from).sort((a, b) => b[1] - a[1])[0];
  if (cause === 'points') return item.kind === 'outline' ? 'Most of the ± is the edge itself. A closer photo would sharpen it.' : 'Most of the ± is where the ends were put. Zoom in and place them again.';
  if (cause === 'size') return 'Most of the ± is the reference itself, which can vary a little. Measure yours with a ruler and type in its real size.';
  if (cause === 'side') return 'Most of the ± is its side and shadow, which can pass for part of it. A closer photo from straight above, in soft light, would do better.';
  return 'Most of the ± is distance from the reference. Put it closer to this, use a bigger one, or tell the page one length you already know.';
}
