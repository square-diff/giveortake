// Turning a traced outline into the fewest straight lines and arcs that explain it, then into
// drawings other programs open. A path is a closed list of [x, y, bulge]; bulge is the tangent of a
// quarter of the arc's angle to the next point (0 for a straight line), the way DXF has it.
import { contour, evenly, ringArea } from './trace.js';

/** Running sums that give the best line or circle through any stretch of points in one step. */
function sums(points) {
  const n = points.length, mx = points.reduce((s, p) => s + p[0], 0) / n, my = points.reduce((s, p) => s + p[1], 0) / n;
  const size = Math.max(...points.map(p => Math.hypot(p[0] - mx, p[1] - my))) || 1;
  const rows = [new Float64Array(9)];
  for (let i = 0; i < 2 * n; i++) {
    const x = (points[i % n][0] - mx) / size, y = (points[i % n][1] - my) / size, z = x * x + y * y, add = [1, x, y, x * x, x * y, y * y, x * z, y * z, z * z];
    rows.push(rows[i].map((v, k) => v + add[k]));
  }
  const span = (i, j) => { const a = rows[i], b = rows[j + 1]; return b.map((v, k) => v - a[k]); };
  return {
    line(i, j) {
      const [n, sx, sy, sxx, sxy, syy] = span(i, j), a = sxx - sx * sx / n, b = sxy - sx * sy / n, c = syy - sy * sy / n;
      const t = Math.atan2(2 * b, a - c) / 2;
      return { miss: Math.max(0, (a + c) / 2 - Math.hypot((a - c) / 2, b)) * size * size, x: mx + sx / n * size, y: my + sy / n * size, dx: Math.cos(t), dy: Math.sin(t) };
    },
    circle(i, j) {
      const [n, sx, sy, sxx, sxy, syy, sxz, syz, szz] = span(i, j), sz = sxx + syy;
      const a = sxx - sx * sx / n, b = sxy - sx * sy / n, c = syy - sy * sy / n, p = sxz - sx * sz / n, q = syz - sy * sz / n, det = a * c - b * b;
      if (!(det > 1e-14 * n * n)) return null;
      const u = (p * c - q * b) / det, v = (a * q - b * p) / det, w = (sz - u * sx - v * sy) / n, r2 = w + (u * u + v * v) / 4;
      if (!(r2 > 0)) return null;
      const miss = (szz - sz * sz / n - u * p - v * q) / (4 * r2);
      return { miss: Math.max(0, miss) * size * size, x: mx + u / 2 * size, y: my + v / 2 * size, r: Math.sqrt(r2) * size };
    },
  };
}

/** Where two pieces, each a line or a circle, cross nearest to p. */
function crossing(A, B, p, reach) {
  const out = [];
  if (!A.r && !B.r) {
    const k = A.dx * B.dy - A.dy * B.dx;
    if (Math.abs(k) > 0.03) { const s = ((B.x - A.x) * B.dy - (B.y - A.y) * B.dx) / k; out.push([A.x + s * A.dx, A.y + s * A.dy]); }
  } else if (A.r && B.r) {
    const dx = B.x - A.x, dy = B.y - A.y, d = Math.hypot(dx, dy), s = (d * d + A.r * A.r - B.r * B.r) / (2 * d), h2 = A.r * A.r - s * s;
    if (d > 1e-9 && h2 >= 0) for (const h of [Math.sqrt(h2), -Math.sqrt(h2)]) out.push([A.x + (s * dx - h * dy) / d, A.y + (s * dy + h * dx) / d]);
  } else {
    const [L, C] = A.r ? [B, A] : [A, B], t = (C.x - L.x) * L.dx + (C.y - L.y) * L.dy, x = L.x + t * L.dx, y = L.y + t * L.dy, h2 = C.r * C.r - (x - C.x) ** 2 - (y - C.y) ** 2;
    if (h2 >= 0) for (const h of [Math.sqrt(h2), -Math.sqrt(h2)]) out.push([x + h * L.dx, y + h * L.dy]);
  }
  const best = out.sort((a, b) => Math.hypot(a[0] - p[0], a[1] - p[1]) - Math.hypot(b[0] - p[0], b[1] - p[1]))[0];
  return best && Math.hypot(best[0] - p[0], best[1] - p[1]) < reach ? best : null;
}

const onto = (S, [x, y]) => {
  if (S.r) { const d = Math.hypot(x - S.x, y - S.y) || 1; return [S.x + (x - S.x) * S.r / d, S.y + (y - S.y) * S.r / d]; }
  const t = (x - S.x) * S.dx + (y - S.y) * S.dy;
  return [S.x + t * S.dx, S.y + t * S.dy];
};

/**
 * Lines and arcs through a closed ring of evenly spaced points.
 * @param noise how far a point typically sits from the true edge, in the ring's units
 * @returns { circle: [x, y, r] } or { path }
 */
export function simplify(ring, noise) {
  const n = ring.length, fit = sums(ring), whole = fit.circle(0, n - 1);
  if (whole && Math.sqrt(whole.miss / n) < 1.6 * noise && ring.every(p => Math.abs(Math.hypot(p[0] - whole.x, p[1] - whole.y) - whole.r) < 5 * noise)) return { circle: [whole.x, whole.y, whole.r] };
  // Start at the sharpest bend, so that no piece has to run through the start.
  const k = Math.max(2, Math.round(n / 40)), bend = ring.map((p, i) => { const a = ring[(i + n - k) % n], b = ring[(i + k) % n]; return (p[0] - a[0]) * (b[0] - p[0]) + (p[1] - a[1]) * (b[1] - p[1]); });
  const start = bend.indexOf(Math.min(...bend)), v = noise * noise;
  // Neighbouring points err together, so a new piece has to earn more than independent noise would ask.
  const LINE = 14, ARC = 22, best = new Float64Array(n + 1).fill(Infinity), from = new Int32Array(n + 1), what = new Array(n + 1);
  best[0] = 0;
  for (let j = 1; j <= n; j++) for (let i = Math.max(0, j - n + 1); i < j; i++) {
    if (best[i] + LINE >= best[j]) continue;
    const line = fit.line(start + i, start + j), a = best[i] + LINE + line.miss / v;
    if (a < best[j]) { best[j] = a; from[j] = i; what[j] = line; }
    if (j - i < 5 || best[i] + ARC >= best[j]) continue;
    const arc = fit.circle(start + i, start + j);
    if (!arc) continue;
    const b = best[i] + ARC + arc.miss / v;
    if (b < best[j]) { best[j] = b; from[j] = i; what[j] = arc; }
  }
  let parts = [];
  const span = p => (p.j - p.i + n) % n || n;
  for (let j = n; j > 0; j = from[j]) parts.unshift({ i: from[j], j, s: what[j] });
  // Blur rounds sharp corners into tiny pieces. Drop one if its neighbours meet close by without it.
  for (let q = 0; q < parts.length && parts.length > 3; q++) {
    const p = parts[q], a = parts[(q + parts.length - 1) % parts.length], b = parts[(q + 1) % parts.length];
    if (span(p) > 5 || span(a) <= span(p) || span(b) <= span(p)) continue;
    const mid = (p.i + (span(p) >> 1)) % n;
    if (!crossing(a.s, b.s, ring[(start + mid) % n], 7 * noise)) continue;
    a.j = mid; b.i = mid; parts.splice(q--, 1);
  }
  // Fit again without the points next to each end, which the blur has pulled inwards.
  for (const p of parts) {
    const len = span(p), trim = Math.min(3, Math.floor(len / 6)), i = (start + p.i) % n + trim, j = i + len - 2 * trim;
    if (j - i < 2) continue;
    p.s = (p.s.r ? fit.circle(i, j) : fit.line(i, j)) || p.s;
  }
  const corner = parts.map((p, q) => {
    const a = parts[(q + parts.length - 1) % parts.length], at = ring[(start + p.i) % n];
    if (a === p) return onto(p.s, at);
    const x = crossing(a.s, p.s, at, 8 * noise);
    if (x) return x;
    const u = onto(a.s, at), w = onto(p.s, at);
    return [(u[0] + w[0]) / 2, (u[1] + w[1]) / 2];
  });
  return { path: parts.map((p, q) => {
    const a = corner[q], b = corner[(q + 1) % parts.length];
    if (!p.s.r) return [...a, 0];
    const len = span(p), mid = onto(p.s, ring[(start + p.i + (len >> 1)) % n]);
    const cx = b[0] - a[0], cy = b[1] - a[1], chord = Math.hypot(cx, cy) || 1e-9;
    // How far the arc's middle stands off the chord gives the bulge directly.
    const off = (cx * (mid[1] - a[1]) - cy * (mid[0] - a[0])) / chord;
    return [...a, -2 * off / chord];
  }) };
}

/** The circle that the arc from [x, y, bulge] to [u, v] runs along: middle, radius, where it starts and how far round it goes. */
function arcOf([x, y, bulge], [u, v]) {
  const angle = 4 * Math.atan(bulge), chord = Math.hypot(u - x, v - y), r = chord / (2 * Math.sin(angle / 2)), h = r * Math.cos(angle / 2);
  const cx = (x + u) / 2 - (v - y) / chord * h, cy = (y + v) / 2 + (u - x) / chord * h;
  return { cx, cy, r: Math.abs(r), from: Math.atan2(y - cy, x - cx), angle };
}

/** Straight-line points along a shape, no further than `error` from its arcs. */
export function flatten(shape, error = 0.05) {
  if (shape.circle) {
    const [x, y, r] = shape.circle, k = Math.max(12, Math.ceil(Math.PI / Math.acos(Math.max(0, 1 - error / r))));
    return Array.from({ length: k }, (_, i) => [x + r * Math.cos(2 * Math.PI * i / k), y + r * Math.sin(2 * Math.PI * i / k)]);
  }
  return shape.path.flatMap((p, i) => {
    if (Math.abs(p[2]) < 1e-6) return [[p[0], p[1]]];
    const { cx, cy, r, from, angle } = arcOf(p, shape.path[(i + 1) % shape.path.length]);
    const k = Math.max(1, Math.ceil(Math.abs(angle) / (2 * Math.acos(Math.max(0, 1 - error / r)) || 1)));
    return Array.from({ length: k }, (_, q) => [cx + r * Math.cos(from + angle * q / k), cy + r * Math.sin(from + angle * q / k)]);
  });
}

/** One closed line moved sideways by `by`, away from its inside (way 1) or into it (way -1). Null if parts of it would vanish or meet. */
function beside(shape, way, by) {
  if (shape.circle) { const [x, y, r] = shape.circle; return r + way * by > 0.01 * by ? { circle: [x, y, r + way * by] } : null; }
  const { path } = shape, n = path.length, s = way * Math.sign(ringArea(flatten(shape)));
  const pieces = path.map((p, i) => {
    const q = path[(i + 1) % n];
    if (Math.abs(p[2]) < 1e-6) { const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, d = [(q[0] - p[0]) / l, (q[1] - p[1]) / l]; return { p, q, x: p[0] + s * by * d[1], y: p[1] - s * by * d[0], dx: d[0], dy: d[1], t0: d, t1: d }; }
    const { cx, cy, r, from, angle } = arcOf(p, q), w = Math.sign(angle), along = a => [-w * Math.sin(a), w * Math.cos(a)];
    return { p, q, x: cx, y: cy, r: r + s * w * by, angle, t0: along(from), t1: along(from + angle) };
  });
  if (pieces.some(a => a.r <= 0.01 * by)) return null;
  const joints = pieces.map((b, i) => { // where the piece before ends and this one starts
    const a = pieces[(i + n - 1) % n], bend = Math.atan2(a.t1[0] * b.t0[1] - a.t1[1] * b.t0[0], a.t1[0] * b.t0[0] + a.t1[1] * b.t0[1]), put = t => [b.p[0] + s * by * t[1], b.p[1] - s * by * t[0]];
    if (bend * s > 0 || Math.abs(bend) < 0.03) return { end: put(a.t1), start: put(b.t0), bend }; // a corner is gone round at the same distance
    const x = crossing(a, b, b.p, 30 * by);
    return x && { end: x, start: x, bend: 0 };
  });
  if (!joints.every(Boolean)) return null;
  const out = [];
  for (const [i, a] of pieces.entries()) {
    const { start } = joints[i], { end, bend } = joints[(i + 1) % n];
    let bulge = 0;
    if (a.r) {
      const w = Math.sign(a.angle), turn = (w * (Math.atan2(end[1] - a.y, end[0] - a.x) - Math.atan2(start[1] - a.y, start[0] - a.x)) + 4 * Math.PI) % (2 * Math.PI);
      if (turn > Math.abs(a.angle) + 0.1) return null;
      bulge = w * Math.tan(turn / 4);
    } else if ((end[0] - start[0]) * a.dx + (end[1] - start[1]) * a.dy <= 0) return null;
    out.push([...start, bulge]);
    if (Math.hypot(joints[(i + 1) % n].start[0] - end[0], joints[(i + 1) % n].start[1] - end[1]) > 1e-3 * by) out.push([...end, Math.tan(bend / 4)]);
  }
  return { path: out };
}

/** The nearest place to p on any of some sides [x, y, x, y], and how far it is. */
function nearest(sides, [x, y]) {
  let best = [0, 0, Infinity];
  for (const [a, b, c, d] of sides) {
    const ux = c - a, uy = d - b, t = Math.max(0, Math.min(1, ((x - a) * ux + (y - b) * uy) / (ux * ux + uy * uy || 1))), e = Math.hypot(a + t * ux - x, b + t * uy - y);
    if (e < best[2]) best = [a + t * ux, b + t * uy, e];
  }
  return best;
}
const sidesOf = rings => rings.flatMap(r => r.map((p, i) => [...p, ...r[(i + 1) % r.length]]));

/** An outline, its outside first, moved outwards by `by` all round, holes shrinking: room for a thing to drop into its cut-out. */
export function grow(shapes, by) {
  const rings = shapes.map(s => flatten(s, 0.01 * by)), sides = sidesOf(rings), exact = shapes.map((s, k) => beside(s, k ? -1 : 1, by));
  // Right only if every part of it is the asked distance away, which fails where a gap has closed.
  const right = s => { const list = sidesOf([flatten(s, 0.01 * by)]), step = Math.max(by, list.reduce((l, [a, b, c, d]) => l + Math.hypot(c - a, d - b), 0) / 3000); return list.every(([a, b, c, d]) => { const n = Math.ceil(Math.hypot(c - a, d - b) / step); for (let k = 0; k < n; k++) if (Math.abs(nearest(sides, [a + (c - a) * k / n, b + (d - b) * k / n])[2] / by - 1) > 0.04) return false; return true; }); };
  return exact.every(s => s && right(s)) ? exact : blend(rings, sides, by);
}
/** The same where gaps close or holes fill up, by drawing the line at that distance on a grid. */
function blend(rings, sides, by) {
  const xs = rings[0].map(p => p[0]), ys = rings[0].map(p => p[1]), x0 = Math.min(...xs) - by, y0 = Math.min(...ys) - by, wide = Math.max(...xs) + by - x0, tall = Math.max(...ys) + by - y0;
  const cell = Math.max(wide, tall) / 240, w = Math.ceil(wide / cell) + 5, h = Math.ceil(tall / cell) + 5, height = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = x0 + (i - 2) * cell, y = y0 + (j - 2) * cell;
    let on = false;
    for (const [a, b, c, d] of sides) if (b > y !== d > y && x < (c - a) * (y - b) / (d - b) + a) on = !on;
    height[j * w + i] = nearest(sides, [x, y])[2] * (on ? 1 : -1) + by;
  }
  const v = (x, y) => x < 0 || y < 0 || x >= w || y >= h ? -1 : height[y * w + x];
  // The grid says which lines there are. Each point is then put at exactly the right distance, a few
  // times over so that one between two walls settles where it is clear of both.
  const settle = p => {
    for (let k = 0; k < 6; k++) {
      const [qx, qy, near] = nearest(sides, p);
      if (near < 1e-6 * cell || Math.abs(near - by) < 1e-4 * by) break;
      p = [qx + (p[0] - qx) * by / near, qy + (p[1] - qy) * by / near];
    }
    return p;
  };
  const between = (p, q, deep) => {
    const m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], s = settle(m);
    return deep && Math.hypot(s[0] - m[0], s[1] - m[1]) > 0.01 * by ? [...between(p, s, deep - 1), s, ...between(s, q, deep - 1)] : [];
  };
  return contour(v, w, h).map(loop => {
    const ring = loop.map(([x, y]) => settle([x0 + (x - 2) * cell, y0 + (y - 2) * cell])), fine = ring.flatMap((p, i) => [p, ...between(p, ring[(i + 1) % ring.length], 6)]);
    const long = fine.reduce((s, p, i) => s + Math.hypot(p[0] - fine[(i + 1) % fine.length][0], p[1] - fine[(i + 1) % fine.length][1]), 0);
    return simplify(evenly(fine, Math.round(Math.max(60, Math.min(1000, 3 * long / by)))), 0.05 * by);
  });
}

const bounds = shapes => {
  const all = shapes.flatMap(s => flatten(s)), xs = all.map(p => p[0]), ys = all.map(p => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
const n3 = v => String(+v.toFixed(3));

/** An SVG in real millimetres. */
export function toSvg(shapes) {
  const [x0, y0, x1, y1] = bounds(shapes), pad = 2, w = x1 - x0 + 2 * pad, h = y1 - y0 + 2 * pad, X = v => n3(v - x0 + pad), Y = v => n3(v - y0 + pad);
  const d = shapes.map(s => {
    if (s.circle) { const [x, y, r] = s.circle, R = n3(r); return `M${X(x - r)} ${Y(y)}A${R} ${R} 0 1 0 ${X(x + r)} ${Y(y)}A${R} ${R} 0 1 0 ${X(x - r)} ${Y(y)}Z`; }
    return s.path.map(([x, y, bulge], i) => {
      const [u, v] = s.path[(i + 1) % s.path.length], a = 4 * Math.atan(bulge), r = Math.hypot(u - x, v - y) / (2 * Math.abs(Math.sin(a / 2)));
      return (i ? '' : `M${X(x)} ${Y(y)}`) + (Math.abs(bulge) < 1e-6 ? `L${X(u)} ${Y(v)}` : `A${n3(r)} ${n3(r)} 0 ${+(Math.abs(a) > Math.PI)} ${+(bulge > 0)} ${X(u)} ${Y(v)}`);
    }).join('') + 'Z';
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${n3(w)}mm" height="${n3(h)}mm" viewBox="0 0 ${n3(w)} ${n3(h)}"><path d="${d}" fill="none" stroke="#000" stroke-width="0.2" fill-rule="evenodd"/></svg>\n`;
}

/** A DXF (R12, millimetres) that CAD and laser-cutter software opens. DXF has y going up. */
export function toDxf(shapes) {
  const [x0, , , y1] = bounds(shapes), out = [0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$INSUNITS', 70, 4, 9, '$MEASUREMENT', 70, 1, 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES'];
  for (const s of shapes) {
    if (s.circle) { out.push(0, 'CIRCLE', 8, 'OUTLINE', 10, n3(s.circle[0] - x0), 20, n3(y1 - s.circle[1]), 30, 0, 40, n3(s.circle[2])); continue; }
    out.push(0, 'POLYLINE', 8, 'OUTLINE', 66, 1, 10, 0, 20, 0, 30, 0, 70, 1);
    // Turning the picture the right way up also turns every arc the other way.
    for (const [x, y, bulge] of s.path) out.push(0, 'VERTEX', 8, 'OUTLINE', 10, n3(x - x0), 20, n3(y1 - y), 30, 0, 42, String(+(-bulge).toFixed(6)));
    out.push(0, 'SEQEND');
  }
  out.push(0, 'ENDSEC', 0, 'EOF');
  return out.join('\n') + '\n';
}

/**
 * A PDF that prints at true size, over as many sheets as it takes. Trim each sheet to its frame and
 * butt them together: the lines run on a little past the frame, so a slip of the scissors does not show.
 * @param paper [width, height] in mm; it is turned on its side if that saves sheets
 */
export function toPdf(shapes, paper, inches = false, most = 60) {
  const M = 12, over = 5, k = 72 / 25.4, [x0, y0, x1, y1] = bounds(shapes), wide = x1 - x0 + 4, tall = y1 - y0 + 4;
  const fit = ([W, H]) => ({ W, H, w: W - 2 * M, h: H - 2 * M, across: Math.ceil(wide / (W - 2 * M)), down: Math.ceil(tall / (H - 2 * M)) });
  const [{ W, H, w, h, across, down }] = [fit(paper), fit([...paper].reverse())].sort((a, b) => a.across * a.down - b.across * b.down), sheets = across * down;
  if (!(sheets <= most)) throw new Error(`That would take ${sheets} sheets of paper. Save an SVG for a print shop instead.`);
  const left = x0 - 2 - (across * w - wide) / 2, top = y0 - 2 - (down * h - tall) / 2; // the drawing sits in the middle of the sheets
  const bow = ({ cx, cy, r, from, angle }) => {
    const n = Math.ceil(Math.abs(angle) / (Math.PI / 2) - 1e-9), t = angle / n, q = 4 / 3 * Math.tan(t / 4) * r;
    return Array.from({ length: n }, (_, i) => { const a = from + i * t, b = a + t; return [cx + r * Math.cos(a) - q * Math.sin(a), cy + r * Math.sin(a) + q * Math.cos(a), cx + r * Math.cos(b) + q * Math.sin(b), cy + r * Math.sin(b) - q * Math.cos(b), cx + r * Math.cos(b), cy + r * Math.sin(b)].map(n3).join(' ') + ' c'; }).join('\n');
  };
  const drawing = shapes.map(s => {
    if (s.circle) { const [cx, cy, r] = s.circle; return `${n3(cx + r)} ${n3(cy)} m\n${bow({ cx, cy, r, from: 0, angle: 2 * Math.PI })}\nh`; }
    return `${n3(s.path[0][0])} ${n3(s.path[0][1])} m\n` + s.path.map((p, i) => { const q = s.path[(i + 1) % s.path.length]; return Math.abs(p[2]) < 1e-6 ? `${n3(q[0])} ${n3(q[1])} l` : bow(arcOf(p, q)); }).join('\n') + '\nh';
  }).join('\n') + '\nS';
  const out = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'], pages = [];
  for (let j = 0; j < down; j++) for (let i = 0; i < across; i++) {
    const n = j * across + i + 1, rule = inches ? 50.8 : 50;
    // Millimetres from the top left of the paper from here on; words are turned back the right way up.
    const word = (x, y, text) => `BT /F1 2.6 Tf 1 0 0 -1 ${n3(x)} ${n3(y)} Tm (${text}) Tj ET`;
    const body = [`${n3(k)} 0 0 ${n3(-k)} 0 ${n3(H * k)} cm`,
      'q', `${M - over} ${M - over} ${n3(w + 2 * over)} ${n3(h + 2 * over)} re W n`, `1 0 0 1 ${n3(M - left - i * w)} ${n3(M - top - j * h)} cm`, '0.35 w 1 j 1 J', drawing, 'Q',
      sheets > 1 ? `0.6 G 0.15 w [2 2] 0 d ${M} ${M} ${n3(w)} ${n3(h)} re S [] 0 d 0 G` : '',
      `0.3 w ${M} ${n3(H - 6)} m ${n3(M + rule)} ${n3(H - 6)} l S ${M} ${n3(H - 7)} m ${M} ${n3(H - 5)} l S ${n3(M + rule)} ${n3(H - 7)} m ${n3(M + rule)} ${n3(H - 5)} l S`,
      word(M + rule + 3, H - 5.2, `This line is ${inches ? '2 inches' : '50 mm'} long when printed at 100%, not "fit to page".${sheets > 1 ? ` Sheet ${n} of ${sheets}: row ${j + 1}, column ${i + 1}.` : ''}`)].join('\n');
    pages.push(`${out.length + 1} 0 R`);
    out.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n3(W * k)} ${n3(H * k)}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${out.length + 2} 0 R >>`, `<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
  }
  out[1] = `<< /Type /Pages /Kids [${pages.join(' ')}] /Count ${sheets} >>`;
  let file = '%PDF-1.4\n';
  const starts = out.map((o, i) => { const at = file.length; file += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; }), xref = file.length;
  file += `xref\n0 ${out.length + 1}\n0000000000 65535 f \n${starts.map(v => `${String(v).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${out.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { file, sheets };
}

/** Cut a polygon with holes into triangles, by clipping ears. Rings must not cross. */
export function triangles(rings) {
  const area = r => r.reduce((s, p, i) => s + p[0] * r[(i + 1) % r.length][1] - p[1] * r[(i + 1) % r.length][0], 0);
  const turn = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const outer = area(rings[0]) > 0 ? [...rings[0]] : [...rings[0]].reverse();
  let ring = outer;
  // Join each hole to the outside by a slit, starting with the hole that reaches furthest right.
  const holes = rings.slice(1).map(r => area(r) < 0 ? [...r] : [...r].reverse()).sort((a, b) => Math.max(...b.map(p => p[0])) - Math.max(...a.map(p => p[0])));
  const crosses = (a, b, c, d) => a !== c && a !== d && b !== c && b !== d && turn(a, b, c) > 0 !== turn(a, b, d) > 0 && turn(c, d, a) > 0 !== turn(c, d, b) > 0;
  holes.forEach((hole, k) => {
    const m = hole.reduce((b, p, i) => p[0] > hole[b][0] ? i : b, 0), p = hole[m], rest = holes.slice(k);
    const walls = [ring, ...rest].flatMap(r => r.map((q, i) => [q, r[(i + 1) % r.length]]));
    const order = ring.map((q, i) => [i, Math.hypot(q[0] - p[0], q[1] - p[1])]).sort((a, b) => a[1] - b[1]);
    const inCone = i => { const a = ring[(i + ring.length - 1) % ring.length], b = ring[i], c = ring[(i + 1) % ring.length]; return turn(a, b, c) > 0 ? turn(a, b, p) > 0 && turn(b, c, p) > 0 : turn(a, b, p) > 0 || turn(b, c, p) > 0; };
    const [i] = order.find(([i]) => inCone(i) && !walls.some(([a, b]) => crosses(p, ring[i], a, b))) || order[0];
    ring = [...ring.slice(0, i + 1), ...hole.slice(m), ...hole.slice(0, m + 1), ...ring.slice(i)];
  });
  const out = [];
  let i = 0, stuck = 0;
  while (ring.length > 3) {
    const n = ring.length, a = ring[(i + n - 1) % n], b = ring[i % n], c = ring[(i + 1) % n];
    const ear = turn(a, b, c) > 1e-12 && !ring.some(p => p !== a && p !== b && p !== c && !(p[0] === a[0] && p[1] === a[1]) && !(p[0] === c[0] && p[1] === c[1]) && !(p[0] === b[0] && p[1] === b[1]) && turn(a, b, p) >= 0 && turn(b, c, p) >= 0 && turn(c, a, p) >= 0);
    if (ear || stuck > n) { if (turn(a, b, c) > 0) out.push([a, b, c]); ring.splice(i % n, 1); stuck = 0; i = i % n; } else { i++; stuck++; }
    if (i >= ring.length) i = 0;
  }
  if (turn(...ring) > 0) out.push(ring);
  return out;
}

/** A solid of the outline, `height` mm tall, for 3-D printing (binary STL). */
export function toStl(shapes, height) {
  const [x0, , , y1] = bounds(shapes), rings = shapes.map(s => flatten(s).map(([x, y]) => [x - x0, y1 - y]));
  const faces = triangles(rings).flatMap(([a, b, c]) => [[[...a, height], [...b, height], [...c, height]], [[...a, 0], [...c, 0], [...b, 0]]]);
  const area = r => r.reduce((s, p, i) => s + p[0] * r[(i + 1) % r.length][1] - p[1] * r[(i + 1) % r.length][0], 0);
  rings.forEach((r, k) => {
    const ring = area(r) > 0 === !k ? r : [...r].reverse();
    ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]; faces.push([[...a, 0], [...b, 0], [...b, height]], [[...a, 0], [...b, height], [...a, height]]); });
  });
  const v = new DataView(new ArrayBuffer(84 + 50 * faces.length));
  v.setUint32(80, faces.length, true);
  faces.forEach(([a, b, c], i) => {
    const u = b.map((q, k) => q - a[k]), w = c.map((q, k) => q - a[k]), m = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...m) || 1;
    [...m.map(q => q / l), ...a, ...b, ...c].forEach((q, k) => v.setFloat32(84 + 50 * i + 4 * k, q, true));
  });
  return new Uint8Array(v.buffer);
}
