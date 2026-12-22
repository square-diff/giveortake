// Draws made-up photos whose true sizes are known, with the faults of real ones: slant, grain,
// blur, uneven light, shadows, clutter, lens bend and JPEG blocks.
import { view } from '../src/camera.js';

export function random(seed) {
  let s = seed >>> 0 || 1;
  const next = () => { s = s + 0x6d2b79f5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  next.between = (a, b) => a + (b - a) * next();
  next.normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  next.pick = list => list[Math.floor(next() * list.length)];
  return next;
}

/** A camera looking at surface point `at` from `far` mm away, leaning over as a person does, and turned (degrees). */
export function lookAt({ at = [0, 0], far = 600, tilt = 25, turn = 0, roll = 0, focal, bend = 0, size }) {
  const q = Math.PI / 180, ct = Math.cos(tilt * q), st = -Math.sin(tilt * q), cz = Math.cos(turn * q), sz = Math.sin(turn * q), cr = Math.cos(roll * q), sr = Math.sin(roll * q);
  const mul = (A, B) => [0, 1, 2].map(i => [0, 1, 2].map(j => A[i][0] * B[0][j] + A[i][1] * B[1][j] + A[i][2] * B[2][j]));
  const R = mul([[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]], mul([[1, 0, 0], [0, ct, -st], [0, st, ct]], [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]]));
  const a = Math.acos(Math.min(1, Math.max(-1, (R[0][0] + R[1][1] + R[2][2] - 1) / 2))), k = a < 1e-9 ? 0.5 : a / (2 * Math.sin(a));
  const t = R.map((r, i) => (i === 2 ? far : 0) - r[0] * at[0] - r[1] * at[1]);
  return view([(R[2][1] - R[1][2]) * k, (R[0][2] - R[2][0]) * k, (R[1][0] - R[0][1]) * k, ...t, Math.log(focal), bend, size.width / 2, size.height / 2, 1, 1], size);
}

/** Smooth random bumps between 0 and 1. */
function bumps(seed) {
  const hash = (x, y) => { let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + seed | 0; n = Math.imul(n ^ n >>> 13, 1274126177); return ((n ^ n >>> 16) >>> 0) / 4294967296; };
  return (x, y) => {
    const i = Math.floor(x), j = Math.floor(y), a = x - i, b = y - j, s = a * a * (3 - 2 * a), t = b * b * (3 - 2 * b);
    return (hash(i, j) * (1 - s) + hash(i + 1, j) * s) * (1 - t) + (hash(i, j + 1) * (1 - s) + hash(i + 1, j + 1) * s) * t;
  };
}

export const SURFACES = {
  wood: n => (x, y) => {
    const plank = Math.floor((y + 40) / 125), seam = Math.min((y + 40) / 125 - plank, 1 - (y + 40) / 125 + plank) * 125 < 0.6, u = x + 900 * plank;
    const g = n(u / 90, y / 7) * 0.42 + n(u / 30, y / 1.6) * 0.28 + n(u / 9, y / 0.5) * 0.3, k = (seam ? 0.45 : 0.68 + 0.07 * n(plank, 9)) + 0.42 * g; return [166 * k, 118 * k, 76 * k];
  },
  dark: n => (x, y) => { const k = 0.8 + 0.4 * n(x / 3, y / 3); return [52 * k, 54 * k, 60 * k]; },
  stone: n => (x, y) => { const k = 0.8 + 0.25 * n(x / 40, y / 40) + 0.15 * n(x / 2, y / 2); return [150 * k, 148 * k, 142 * k]; },
  cloth: n => (x, y) => { const k = 0.85 + 0.15 * Math.sin(x * 1.7) * Math.sin(y * 1.7) + 0.15 * n(x / 12, y / 12); return [70 * k, 98 * k, 128 * k]; },
  pale: n => (x, y) => { const k = 0.94 + 0.08 * n(x / 60, y / 60) + 0.02 * n(x, y); return [205 * k, 198 * k, 186 * k]; },
  tiles: n => (x, y) => { const e = Math.min(Math.abs(x / 100 - Math.round(x / 100)), Math.abs(y / 100 - Math.round(y / 100))) < 0.015, k = (e ? 0.6 : 0.95) + 0.08 * n(x / 9, y / 9); return [176 * k, 170 * k, 160 * k]; },
};

const inside = (poly, x, y) => {
  let on = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (poly[i][1] > y !== poly[j][1] > y && x < (poly[j][0] - poly[i][0]) * (y - poly[i][1]) / (poly[j][1] - poly[i][1]) + poly[i][0]) on = !on;
  return on;
};

/**
 * @param scene {
 *   camera, surface: a key of SURFACES, seed,
 *   sheets: [{ x, y, angle, w, h, round, colour, print }] flat rectangles; the first is on top
 *   things: [{ rings: [outline, hole...], up, colour, side }] solid shapes standing `up` mm high
 *   light: [x, y] shadow offset per mm of height, grain, blur, jpeg (0 to 100), over: samples per side
 * }
 */
export function render({ camera, surface = 'wood', seed = 1, sheets = [], things = [], light = [0.5, 0.35], grain = 2.5, blur = 0.7, jpeg = 88, over = 2, uneven = 0.25 }) {
  const { width: w, height: h } = camera.size, n = bumps(seed), under = SURFACES[surface](n), rnd = random(seed + 99);
  const flat = sheets.map(s => ({ ...s, c: Math.cos(s.angle || 0), s: Math.sin(s.angle || 0) }));
  const solid = things.map(t => {
    const xs = t.rings[0].map(p => p[0]), ys = t.rings[0].map(p => p[1]);
    return { ...t, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  });
  const within = (t, x, y) => x >= t.x0 && x <= t.x1 && y >= t.y0 && y <= t.y1 && inside(t.rings[0], x, y) && !t.rings.slice(1).some(r => inside(r, x, y));
  const ground = (x, y) => {
    let colour = null;
    for (const s of flat) {
      const dx = x - s.x, dy = y - s.y, a = dx * s.c + dy * s.s, b = -dx * s.s + dy * s.c;
      if (a < 0 || b < 0 || a > s.w || b > s.h) continue;
      const r = s.round || 0, ex = Math.max(r - a, a - s.w + r, 0), ey = Math.max(r - b, b - s.h + r, 0);
      if (r && ex * ex + ey * ey > r * r) continue;
      colour = s.colour.map(c => c * (0.97 + 0.04 * n(a / 25, b / 25)));
      if (s.print === 'text' && a > 0.12 * s.w && a < 0.88 * s.w && b > 0.1 * s.h && b < 0.8 * s.h && b % 8 < 2.4 && n(a / 2.2, Math.floor(b / 8) * 7) > 0.35 && a < s.w * (0.55 + 0.33 * n(Math.floor(b / 8), 3))) colour = [60, 60, 66];
      if (s.print === 'card') {
        if (b > 0.16 * s.h && b < 0.36 * s.h) colour = colour.map(c => c * 0.55);
        if (a > 0.1 * s.w && a < 0.24 * s.w && b > 0.45 * s.h && b < 0.66 * s.h) colour = [212, 178, 92];
        if (b > 0.76 * s.h && b < 0.84 * s.h && a > 0.1 * s.w && a < 0.7 * s.w && a % 5 < 3) colour = [235, 235, 235];
      }
      break;
    }
    colour ||= under(x, y);
    let shade = 1;
    for (const t of solid) {
      const steps = Math.min(12, Math.max(2, Math.ceil(t.up / 4)));
      let hit = 0;
      for (let k = 1; k <= steps; k++) { const z = t.up * k / steps; if (within(t, x - light[0] * z, y - light[1] * z)) { hit = 1; break; } }
      if (hit) shade = 0.55;
    }
    return colour.map(c => c * shade);
  };
  const buf = [0, 1, 2].map(() => new Float32Array(w * h)), eye = camera.eye;
  for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
    const sum = [0, 0, 0];
    for (let q = 0; q < over * over; q++) {
      const u = px + (q % over + 0.5) / over - 0.5, v = py + (Math.floor(q / over) + 0.5) / over - 0.5, d = camera.ray(u, v);
      let colour = null, near = Infinity;
      for (const t of solid) {
        // Walk the line of sight down through the solid, top first.
        const steps = Math.max(1, Math.ceil(t.up / 0.8));
        for (let k = 0; k <= steps; k++) {
          const z = t.up * (1 - k / steps), s = (-z - eye[2]) / d[2];
          if (s <= 0 || s >= near) continue;
          if (within(t, eye[0] + s * d[0], eye[1] + s * d[1])) { near = s; const g = 0.94 + 0.08 * n((eye[0] + s * d[0]) / 5, (eye[1] + s * d[1]) / 5); colour = (k ? t.side || t.colour.map(c => c * 0.6) : t.colour).map(c => c * g); break; }
        }
      }
      if (!colour) { const s = -eye[2] / d[2]; colour = s > 0 ? ground(eye[0] + s * d[0], eye[1] + s * d[1]) : [170, 185, 200]; }
      for (let c = 0; c < 3; c++) sum[c] += colour[c];
    }
    const lit = 1 - uneven * ((px / w - 0.35) ** 2 + (py / h - 0.4) ** 2) * 1.6;
    for (let c = 0; c < 3; c++) buf[c][py * w + px] = sum[c] / (over * over) * lit;
  }
  const data = new Uint8ClampedArray(4 * w * h).fill(255);
  buf.forEach((plane, c) => {
    const soft = blur ? gaussian(plane, w, h, blur) : plane;
    for (let i = 0; i < w * h; i++) soft[i] += grain * rnd.normal() * (0.6 + soft[i] / 320);
    const done = jpeg ? blocks(soft, w, h, jpeg) : soft;
    for (let i = 0; i < w * h; i++) data[4 * i + c] = done[i];
  });
  return { width: w, height: h, data };
}

function gaussian(src, w, h, sd) {
  const r = Math.ceil(3 * sd), k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sd * sd))), s = k.reduce((a, b) => a + b);
  const pass = (from, dx, dy) => { const out = new Float32Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = 0; for (let i = -r; i <= r; i++) v += k[i + r] * from[Math.min(h - 1, Math.max(0, y + i * dy)) * w + Math.min(w - 1, Math.max(0, x + i * dx))]; out[y * w + x] = v / s; } return out; };
  return pass(pass(src, 1, 0), 0, 1);
}

/** The damage JPEG does: round off each 8x8 block's frequencies. */
function blocks(src, w, h, quality) {
  const table = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
  const k = (quality < 50 ? 5000 / quality : 200 - 2 * quality) / 100;
  const C = Array.from({ length: 8 }, (_, u) => Array.from({ length: 8 }, (_, x) => (u ? 0.5 : Math.SQRT1_2 / 2) * Math.cos((2 * x + 1) * u * Math.PI / 16)));
  const out = src.slice(), a = new Float64Array(64), b = new Float64Array(64);
  for (let by = 0; by + 8 <= h; by += 8) for (let bx = 0; bx + 8 <= w; bx += 8) {
    for (let u = 0; u < 8; u++) for (let y = 0; y < 8; y++) { let s = 0; for (let x = 0; x < 8; x++) s += C[u][x] * src[(by + y) * w + bx + x]; a[y * 8 + u] = s; }
    for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) { let s = 0; for (let y = 0; y < 8; y++) s += C[v][y] * a[y * 8 + u]; const q = Math.max(1, table[v * 8 + u] * k); b[v * 8 + u] = Math.round(s / q) * q; }
    for (let v = 0; v < 8; v++) for (let x = 0; x < 8; x++) { let s = 0; for (let u = 0; u < 8; u++) s += C[u][x] * b[v * 8 + u]; a[v * 8 + x] = s; }
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { let s = 0; for (let v = 0; v < 8; v++) s += C[v][y] * a[v * 8 + x]; out[(by + y) * w + bx + x] = s; }
  }
  return out;
}

/** A made-up photo with a random view, reference and clutter. */
export function randomScene(seed, { refs = ['card', 'a4', 'letter'], sizes, tilt = [0, 50], width = 1280, height = 960, ...more } = {}) {
  const r = random(seed), ref = r.pick(refs), { w, h } = sizes[ref], size = { width, height };
  const wide = Math.max(w, 120), reach = ref === 'card' ? r.between(1.7, 4.2) * wide : r.between(1.25, 2.6) * wide;
  const focal35 = r.pick([24, 26, 28, 52]), focal = Math.hypot(width, height) * focal35 / 43.27;
  const angle = r.between(-0.6, 0.6) + (r() < 0.3 ? Math.PI / 2 : 0), c = Math.cos(angle), s = Math.sin(angle);
  const middle = [w / 2 * c - h / 2 * s, w / 2 * s + h / 2 * c];
  const camera = lookAt({ at: [middle[0] + r.between(-0.2, 0.2) * reach, middle[1] + r.between(-0.15, 0.15) * reach], far: reach * focal / width, tilt: r.between(...tilt), turn: r.between(-20, 20), roll: r.between(-5, 5), focal, bend: 0.004 * r.normal(), size });
  const card = ref === 'card';
  const colour = card ? r.pick([[36, 66, 140], [170, 40, 50], [230, 230, 226], [30, 32, 36], [40, 130, 110]]) : [236, 235, 230].map(v => v * r.between(0.92, 1.02));
  const surface = r.pick(card && colour[0] < 50 ? ['wood', 'stone', 'cloth', 'pale', 'tiles'] : card && colour[0] > 200 ? ['wood', 'dark', 'cloth'] : Object.keys(SURFACES));
  const real = { w: w + r.normal() * sizes[ref].sd, h: h + r.normal() * sizes[ref].sd };
  const sheets = [{ x: 0, y: 0, angle, ...real, round: card ? 3.18 : 0, colour, print: card ? 'card' : r() < 0.6 ? 'text' : '' }];
  for (let i = 0; i < 3; i++) { const a = r.between(0, 6.28), d = r.between(0.9, 1.3) * Math.hypot(w, h); sheets.push({ x: middle[0] + d * Math.cos(a), y: middle[1] + d * Math.sin(a), angle: r.between(0, 3), w: r.between(0.2, 0.3) * w, h: r.between(0.55, 0.9) * w, colour: [r.between(30, 230), r.between(30, 230), r.between(30, 230)] }); }
  const corners = [[0, 0], [real.w, 0], [real.w, real.h], [0, real.h]].map(([a, b]) => camera.toPhoto(a * c - b * s, a * s + b * c));
  return { ref, real, camera, corners, focal35, angle, image: render({ camera, surface, seed, sheets, grain: r.between(1, 5), blur: r.between(0.5, 1.4), jpeg: r.between(70, 95), ...more }), rnd: r, sheets };
}
