// Where the camera was, worked out from one flat rectangle of known size, and how sure that is.
//
// Surface coordinates are millimetres on the surface the rectangle lies on: x right, y down, as
// seen from the camera, and "up" is the height above that surface. Photo coordinates are pixels.
import { solve, leastSquares, jacobian } from './linear.js';

/** Things people have to hand. `sd` is how far a real one strays from its nominal size, in mm. */
export const REFERENCES = {
  card: { name: 'Bank or ID card', w: 85.6, h: 53.98, sd: 0.1 },
  a4: { name: 'A4 paper', w: 297, h: 210, sd: 0.7 },
  letter: { name: 'US Letter paper', w: 279.4, h: 215.9, sd: 0.7 },
  a5: { name: 'A5 paper', w: 210, h: 148, sd: 0.7 },
  a3: { name: 'A3 paper', w: 420, h: 297, sd: 0.7 },
  dollar: { name: 'US banknote', w: 155.96, h: 66.29, sd: 0.4 },
};

// The camera is twelve numbers: rotation (3), position (3), log focal length, lens bend, optical
// centre (2), and the true width and height of the reference. All but the pose start from what is
// typical of a phone or camera and only move if the photo says so.
const N = 12, F = 6, BEND = 7, CX = 8, CY = 9, W = 10, H = 11;

function rotation([x, y, z]) {
  const a = Math.hypot(x, y, z);
  if (a < 1e-12) return [1, -z, y, z, 1, -x, -y, x, 1];
  const c = Math.cos(a), s = Math.sin(a) / a, t = (1 - c) / (a * a);
  return [
    c + t * x * x, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, c + t * y * y, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, c + t * z * z,
  ];
}

function rotationVector(R) {
  const c = Math.min(1, Math.max(-1, (R[0] + R[4] + R[8] - 1) / 2)), a = Math.acos(c);
  const v = [R[7] - R[5], R[2] - R[6], R[3] - R[1]];
  if (a < 1e-7) return v.map(q => q / 2);
  // Turned almost exactly half way round, the usual formula loses the axis; read it off the diagonal.
  if (Math.PI - a < 1e-4) {
    const d = [R[0], R[4], R[8]].map(q => Math.sqrt(Math.max(0, (q + 1) / 2)));
    const k = d.indexOf(Math.max(...d));
    const col = [R[k] + R[3 * k], R[3 + k] + R[3 * k + 1], R[6 + k] + R[3 * k + 2]];
    return col.map((q, i) => a * (i === k ? d[k] : q / (4 * d[k])));
  }
  return v.map(q => q * a / (2 * Math.sin(a)));
}

/** The view through a camera with these twelve numbers. */
export function view(p, size) {
  const R = rotation(p), f = Math.exp(p[F]), t = [p[3], p[4], p[5]];
  const half = Math.hypot(size.width, size.height) / 2;
  const eye = [0, 1, 2].map(i => -(R[i] * t[0] + R[3 + i] * t[1] + R[6 + i] * t[2]));
  const ray = (u, v) => {
    let x = u - p[CX], y = v - p[CY];
    const k = 1 + p[BEND] * (x * x + y * y) / (half * half);
    x = x * k / f; y = y * k / f;
    return [R[0] * x + R[3] * y + R[6], R[1] * x + R[4] * y + R[7], R[2] * x + R[5] * y + R[8]];
  };
  return {
    p, size, eye, focal: f, ray,
    /** Photo pixel -> surface point, on the plane `up` mm above the surface. Null above the horizon. */
    toSurface(u, v, up = 0) {
      const d = ray(u, v), s = (-up - eye[2]) / d[2];
      return s > 0 && Number.isFinite(s) ? [eye[0] + s * d[0], eye[1] + s * d[1]] : null;
    },
    /** Surface point -> photo pixel. Null behind the camera. */
    toPhoto(x, y, up = 0) {
      const X = R[0] * x + R[1] * y - R[2] * up + t[0], Y = R[3] * x + R[4] * y - R[5] * up + t[1];
      const Z = R[6] * x + R[7] * y - R[8] * up + t[2];
      if (Z <= 1e-6) return null;
      const a = X / Z * f, b = Y / Z * f;
      let k = 1;
      for (let i = 0; i < 4; i++) k = 1 + p[BEND] * (a * a + b * b) / (k * k * half * half);
      return [a / k + p[CX], b / k + p[CY]];
    },
    /** How high above surface point (x, y) the thing seen at pixel (u, v) is. */
    heightAt(x, y, u, v) {
      // The nearest approach of the line of sight to the upright through (x, y).
      const d = ray(u, v), dx = x - eye[0], dy = y - eye[1];
      const s = (dx * d[0] + dy * d[1]) / (d[0] * d[0] + d[1] * d[1]);
      return s > 0 && Number.isFinite(s) ? -(eye[2] + s * d[2]) : null;
    },
    /** Degrees between the line of sight and straight down onto the surface. */
    tilt: Math.acos(Math.min(1, Math.abs(R[8]))) * 180 / Math.PI,
  };
}

/** The same view with the surface's x axis turned by `angle`, so that a box can sit square to the photo. */
export function turned(v, angle) {
  const c = Math.cos(angle), s = Math.sin(angle);
  return { ...v, toPhoto: (x, y, up) => v.toPhoto(x * c - y * s, x * s + y * c, up), toSurface(u, w, up) { const p = v.toSurface(u, w, up); return p && [p[0] * c + p[1] * s, p[1] * c - p[0] * s]; } };
}

/** The 3x3 map taking four surface points to four photo points. */
function homography(from, to) {
  const A = [], b = [];
  from.forEach(([x, y], i) => {
    const [u, v] = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(u, v);
  });
  const h = solve(A, b);
  return h && [...h, 1];
}

/** A first guess at the pose, given a focal length. */
function firstPose(corners, w, h, f, cx, cy) {
  const Q = homography([[0, 0], [w, 0], [w, h], [0, h]], corners.map(([u, v]) => [(u - cx) / f, (v - cy) / f]));
  if (!Q) return null;
  let a = [Q[0], Q[3], Q[6]], b = [Q[1], Q[4], Q[7]], t = [Q[2], Q[5], Q[8]];
  const scale = 2 / (Math.hypot(...a) + Math.hypot(...b)) * Math.sign(t[2] || 1);
  a = a.map(v => v * scale); b = b.map(v => v * scale); t = t.map(v => v * scale);
  const unit = v => { const n = Math.hypot(...v); return v.map(q => q / n); };
  const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  // Split the error evenly between the two axes rather than trusting the first.
  const A = unit(a), B = unit(b), s = unit(A.map((v, i) => v + B[i])), d = unit(A.map((v, i) => v - B[i]));
  const r1 = unit(s.map((v, i) => v + d[i])), r2 = unit(s.map((v, i) => v - d[i])), r3 = cross(r1, r2);
  return [...rotationVector([r1[0], r2[0], r3[0], r1[1], r2[1], r3[1], r1[2], r2[2], r3[2]]), ...t];
}

const STEPS = [1e-5, 1e-5, 1e-5, 1e-2, 1e-2, 1e-2, 1e-5, 1e-5, 1e-2, 1e-2, 1e-3, 1e-3];

/**
 * What is known of the lens before looking, as [value, sd] in pixels. Phones cut their 16:9 and
 * square pictures out of a 4:3 one, which is what the file's focal length goes by. Any other shape
 * has been cropped by hand, and then neither that number nor the middle of the picture can be relied on.
 */
function lens(focal35, { width, height }) {
  const long = Math.max(width, height), short = Math.min(width, height), is = shape => Math.abs(long / short / shape - 1) < 0.01;
  const diagonal = is(16 / 9) ? long * 1.25 : is(1) ? short * 5 / 3 : Math.hypot(long, short), whole = [4 / 3, 3 / 2, 16 / 9, 1].some(is);
  // Without data from the file, assume a phone's main lens but accept anything from wide to tele.
  return { focal: diagonal * (whole && focal35 || 26) / 43.27, focalSd: whole ? focal35 ? 0.04 : 0.35 : 0.5, middleSd: (whole ? 0.012 : 0.15) * diagonal };
}

/**
 * Work out the camera.
 * @param corners four photo points, clockwise from the reference's top left: [u, v, sd] in pixels
 * @param ref     { w, h, sd } in mm, w along the first side
 * @param size    { width, height } of the photo
 * @param opts    focal35: focal length from the photo's own data, in 35 mm terms;
 *                known: [{ value, sd, measure }] lengths the person has told us, where
 *                measure(view) gives [length] and sd covers how well they were clicked;
 *                quick: one starting point only, for ranking many guesses
 * @returns { view, covariance, misfit } or null. A misfit well above 1 means "not that rectangle".
 */
export function calibrate(corners, ref, size, { focal35 = 0, known = [], quick = false } = {}) {
  const cx = size.width / 2, cy = size.height / 2, { focal, focalSd, middleSd } = lens(focal35, size);
  const priors = [[F, Math.log(focal), focalSd], [BEND, 0, 0.004], [CX, cx, middleSd], [CY, cy, middleSd], [W, ref.w, ref.sd], [H, ref.h, ref.sd]];
  const misses = (p, extra) => {
    const c = view(p, size), out = [];
    for (let i = 0; i < 4; i++) {
      const q = c.toPhoto(i === 1 || i === 2 ? p[W] : 0, i > 1 ? p[H] : 0);
      if (!q) return null;
      const sd = corners[i][2] || 1;
      out.push((q[0] - corners[i][0]) / sd, (q[1] - corners[i][1]) / sd);
    }
    for (const [i, mean, sd] of priors) out.push((p[i] - mean) / sd);
    for (const k of extra) {
      const m = k.measure(c);
      if (!m) return null;
      out.push((m[0] - k.value) / k.sd);
    }
    return out;
  };
  let best = null;
  for (const stretch of quick ? [1] : [1, 0.6, 1.7]) {
    const pose = firstPose(corners, ref.w, ref.h, focal * stretch, cx, cy);
    if (!pose) continue;
    const start = [...pose, Math.log(focal * stretch), 0, cx, cy, ref.w, ref.h];
    let fit = leastSquares(p => misses(p, []), start, STEPS, quick ? 12 : 60);
    if (fit && known.length) fit = leastSquares(p => misses(p, known), fit.x, STEPS) || fit;
    if (fit?.covariance && fit.x[5] > 0 && (!best || fit.cost < best.cost)) best = fit;
  }
  if (!best) return null;
  // Eight corner coordinates, less six for the pose, leave two that can disagree.
  const misfit = Math.sqrt(best.cost / (2 + known.length)), worse = Math.max(1, misfit) ** 2; // a poor fit is trusted less
  return { view: view(best.x, size), covariance: best.covariance.map(r => r.map(v => v * worse)), misfit };
}

/**
 * Run `measure(view, points)` and say how sure the answer is.
 * @param points photo points [u, v, sd], or [u, v, sd, angle, along] for one that was pulled onto an
 *               edge: sd holds in the direction of `angle`, and `along` at right angles to it
 * @returns { values, sds, from } where `from` splits the first value's variance by cause.
 */
export function withDoubt(camera, points, measure) {
  const { view: c, covariance } = camera;
  const values = measure(c, points);
  if (!values) return null;
  const byCamera = jacobian(p => measure(view(p, c.size), points), c.p, STEPS);
  const flat = points.flatMap(p => [p[0], p[1]]);
  const unflat = x => points.map((p, i) => [x[2 * i], x[2 * i + 1], ...p.slice(2)]);
  const byPoint = flat.length ? jacobian(x => measure(c, unflat(x)), flat, flat.map(() => 0.05)) : values.map(() => []);
  if (!byCamera || !byPoint) return null;
  const sds = [], from = { points: 0, size: 0, camera: 0 };
  values.forEach((_, k) => {
    const J = byCamera[k];
    let cam = 0, size = 0, pts = 0;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) cam += J[i] * covariance[i][j] * J[j];
    for (const i of [W, H]) size += covariance[i][i] * J[i] * J[i];
    points.forEach(([, , sd, angle = 0, along = sd], i) => { const [a, b] = byPoint[k].slice(2 * i), c = Math.cos(angle), s = Math.sin(angle); pts += ((a * c + b * s) * sd) ** 2 + ((b * c - a * s) * along) ** 2; });
    sds.push(Math.sqrt(Math.max(0, cam) + pts));
    if (!k) Object.assign(from, { points: pts, size: Math.min(size, cam), camera: Math.max(0, cam - size) });
  });
  return { values, sds, from };
}
