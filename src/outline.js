// Turning a traced outline into the fewest straight lines and arcs that explain it, then into
// drawings other programs open. A path is a closed list of [x, y, bulge]; bulge is the tangent of a
// quarter of the arc's angle to the next point (0 for a straight line), the way DXF has it.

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

/** Straight-line points along a shape, no further than `error` from its arcs. */
export function flatten(shape, error = 0.05) {
  if (shape.circle) {
    const [x, y, r] = shape.circle, k = Math.max(12, Math.ceil(Math.PI / Math.acos(Math.max(0, 1 - error / r))));
    return Array.from({ length: k }, (_, i) => [x + r * Math.cos(2 * Math.PI * i / k), y + r * Math.sin(2 * Math.PI * i / k)]);
  }
  return shape.path.flatMap(([x, y, bulge], i) => {
    if (Math.abs(bulge) < 1e-6) return [[x, y]];
    const [u, v] = shape.path[(i + 1) % shape.path.length], angle = 4 * Math.atan(bulge), chord = Math.hypot(u - x, v - y), r = chord / (2 * Math.sin(angle / 2));
    const h = r * Math.cos(angle / 2), cx = (x + u) / 2 - (v - y) / chord * h, cy = (y + v) / 2 + (u - x) / chord * h, a0 = Math.atan2(y - cy, x - cx);
    const k = Math.max(1, Math.ceil(Math.abs(angle) / (2 * Math.acos(Math.max(0, 1 - error / Math.abs(r))) || 1)));
    return Array.from({ length: k }, (_, q) => [cx + Math.abs(r) * Math.cos(a0 + angle * q / k), cy + Math.abs(r) * Math.sin(a0 + angle * q / k)]);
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
