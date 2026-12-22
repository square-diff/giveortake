const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

// ---------- what the page knows ----------
let photo = null;       // { canvas, image: { width, height, data } }
let state = null;       // { ref, refw, refh, corners, focal35, items, next } - everything Undo covers
let camera = null;      // from calibrateWith, or null
let guesses = [];       // other rectangles that might be the reference
let past = [], future = [], unsaved = false;
let tool = 'move', chosen = 0, points = [], mark = null, busy = 0;
let unit = 'cm';
try { unit = localStorage.getItem('unit') || (/-(US|LR|MM)$/.test(navigator.language) ? 'in' : 'cm'); } catch { /* storage is off: use the default */ }
if (!UNITS[unit]) unit = 'cm';

const TOOLS = {
  move: ['Move', '<path d="M6 3l14 8-6 2-3 6z"/>', 'Drag any point to adjust it. Drag the photo to move it; scroll or pinch to zoom.'],
  length: ['Length', '<path d="M4 18L22 4M2 15l5 6M19 1l5 6"/>', 'Press at one end, then the other.'],
  area: ['Area', '<path d="M4 18L7 5l12-2 4 12-9 4z"/>', 'Go round the edge, one corner at a time. Press the first point again to finish.'],
  circle: ['Circle', '<circle cx="13" cy="11" r="9"/><path d="M4 11h18"/>', 'Press three places on the rim, spread well apart.'],
  angle: ['Angle', '<path d="M22 19H4L18 4M11 19a8 8 0 0 0-2.500-5.500"/>', 'Press along one arm, then the corner, then along the other arm.'],
  height: ['Height', '<path d="M3 20h20M13 17V3M9 7l4-4 4 4"/>', 'Press the foot, where it meets the surface, then the top straight above it.'],
  box: ['Box', '<path d="M3 7l10-5 10 5v9l-10 5-10-5zM3 7l10 5 10-5M13 12v9"/>', 'Press three corners along the bottom, left to right, then the top above the middle one.'],
  outline: ['Trace', '<path d="M5 14c-3-6 3-12 8-9s9-1 9 5-4 4-7 8-8 1-10-4z" stroke-dasharray="3 3"/>', 'Drag a box round one thing. Its outline is found for you, ready for a cutter or 3-D printer.'],
  flat: ['Flat copy', '<path d="M3 18L8 4h10l5 14zM8 4v14M18 4v14M5 11h16"/>', 'Drag a box over part of the surface to save it seen from straight above, at true size.'],
};
const NAMES = { length: 'Length', area: 'Area', circle: 'Circle', angle: 'Angle', height: 'Height', box: 'Box', outline: 'Outline' };
const PARTS = { length: 'Length', across: 'Across', angle: 'Angle', height: 'Height', area: 'Area', edge: 'Edge', long: 'Long', wide: 'Wide', high: 'High', volume: 'Volume' };

const refSize = () => state.ref === 'other' ? { w: state.refw, h: state.refh, sd: 0.3 + 0.001 * Math.max(state.refw, state.refh) } : REFERENCES[state.ref];
const refName = () => ({ card: 'a bank or ID card', dollar: 'a US banknote', other: 'a rectangle of that size' })[state.ref] || REFERENCES[state.ref].name;
const item = id => state?.items.find(i => i.id === id);

// ---------- the worker ----------
const worker = new Worker(URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' })));
const waiting = new Map();
let calls = 0;
worker.onmessage = ({ data: { id, result, error } }) => { const w = waiting.get(id); waiting.delete(id); error ? w.fail(new Error(error)) : w.done(result); };
const ask = (job, ...args) => new Promise((done, fail) => { waiting.set(++calls, { done, fail }); worker.postMessage({ id: calls, job, args }); });

// ---------- undo ----------
const freeze = () => ({ ...state, corners: state.corners, items: state.items.map(i => ({ ...i })) });
function change(edit) {
  past.push(freeze()); if (past.length > 200) past.shift();
  future = []; unsaved = true;
  edit(); refresh();
}
function travel(from, to) {
  if (!from.length) return;
  to.push(freeze()); state = from.pop(); points = []; mark = null;
  if (!item(chosen)) chosen = 0;
  refresh();
}

// ---------- opening a photo ----------
const LONGEST = 4000;
let opening = 0;
async function open(blob, ready = null) {
  const turn = ++opening;
  say_('Opening the photo…');
  try {
    let bytes = new Uint8Array(await blob.arrayBuffer());
    const packed = unpack(bytes), kept = tidyState(ready || packed?.state);
    if (kept && packed) { bytes = packed.photo; blob = new Blob([bytes], { type: 'image/jpeg' }); }
    let bitmap;
    try { bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch { return say_('This browser cannot open that file as a photo. A JPEG or PNG will work. For an iPhone HEIC photo, use Safari or export it as JPEG.', true); }
    if (turn !== opening) return;
    if (Math.min(bitmap.width, bitmap.height) < 100) return say_('That picture is too small to measure from.', true);
    const k = Math.min(1, LONGEST / Math.max(bitmap.width, bitmap.height)), canvas = el('canvas', { width: Math.round(bitmap.width * k), height: Math.round(bitmap.height * k) });
    const c = canvas.getContext('2d', { willReadFrequently: true });
    c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height); c.imageSmoothingQuality = 'high';
    c.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close();
    const { width, height, data } = c.getImageData(0, 0, canvas.width, canvas.height);
    photo = { canvas, image: { width, height, data } };
    ask('photo', photo.image);
    past = []; future = []; points = []; mark = null; chosen = 0; guesses = []; camera = null; unsaved = false; tool = 'move';
    whole();
    message = '';
    if (kept) { state = kept; refresh(); return; }
    state = { ref: 'card', refw: 200, refh: 100, corners: null, focal35: focalLength(bytes), items: [], next: 1 };
    refresh();
    say_('Looking for a card or a sheet of paper…');
    guesses = await ask('find', state.focal35);
    if (turn !== opening) return;
    if (guesses[0]?.score > 0.6) { useGuess(0); message = ''; } else { state.corners = middle(); state.unsure = true; say_('No card or paper stood out. Drag the four yellow corners onto yours, and choose what it is.'); }
    refresh();
  } catch (e) { say_(`Something went wrong opening that: ${e.message}`, true); }
}
const useGuess = i => { const g = guesses[i]; state.ref = g.ref; state.corners = g.corners; state.guess = i; state.unsure = false; };
const middle = () => { const { width: w, height: h } = photo.image, s = 0.006 * w; return [[0.35, 0.38], [0.65, 0.38], [0.65, 0.62], [0.35, 0.62]].map(([x, y]) => [x * w, y * h, s]); };

/** A saved file could hold anything, so take only what makes sense. */
function tidyState(s) {
  const num = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi, pt = p => Array.isArray(p) && num(p[0], -1e5, 1e5) && num(p[1], -1e5, 1e5) && num(p[2], 0, 1e4);
  if (!s || s.app !== 'giveortake' || !Array.isArray(s.corners) || s.corners.length !== 4 || !s.corners.every(pt) || !Array.isArray(s.items)) return null;
  if (!Object.hasOwn(REFERENCES, s.ref) && s.ref !== 'other') return null;
  if (UNITS[s.unit]) unit = s.unit;
  let next = 1;
  const items = s.items.slice(0, 500).flatMap(i => {
    if (!i || typeof i !== 'object') return [];
    const base = { id: next, kind: i.kind, name: String(i.name ?? '').slice(0, 80), up: num(i.up, 0, 1e6) ? i.up : 0, known: num(i.known, 0, 1e7) ? i.known : 0 };
    if (i.kind === 'outline') {
      if (!Array.isArray(i.rings) || !i.rings.length || !i.rings.every(r => Array.isArray(r) && r.length > 7 && r.length < 2000 && r.every(p => Array.isArray(p) && num(p[0], -1e5, 1e5) && num(p[1], -1e5, 1e5))) || !Array.isArray(i.box) || i.box.length !== 4 || !i.box.every(v => num(v, -1e7, 1e7)) || !num(i.grain, 1e-6, 1e5)) return [];
      next++;
      return [{ ...base, rings: i.rings, box: i.box, turn: num(i.turn, -7, 7) ? i.turn : 0, grain: i.grain, marks: Array.isArray(i.marks) ? i.marks.filter(m => Array.isArray(m) && m.every(v => num(v, -1e7, 1e7))) : [] }];
    }
    const k = Object.hasOwn(KINDS, i.kind) && KINDS[i.kind];
    if (!k || !Array.isArray(i.points) || i.points.length < k.least || i.points.length > k.most || !i.points.every(pt)) return [];
    next++;
    return [{ ...base, points: i.points }];
  });
  return { ref: s.ref, refw: num(s.refw, 1, 1e5) ? s.refw : 200, refh: num(s.refh, 1, 1e5) ? s.refh : 100, corners: s.corners, focal35: num(s.focal35, 0, 2000) ? s.focal35 : 0, items, next };
}

// ---------- working things out ----------
const results = new Map();
function refresh() {
  results.clear(); camera = null;
  if (state?.corners) {
    const { width, height } = photo.image, ref = refSize();
    camera = calibrateWith(state.corners, ref, { width, height }, state.focal35, state.items);
    if (camera) for (const i of state.items) results.set(i.id, measure(camera, i));
  }
  list(); controls(); draw();
}
const trusted = () => camera && !state.unsure && camera.misfit < 3;

/** Which way round the reference lies: its long side may be along the first side or the second. */
function turnToFit() {
  const { width, height } = photo.image, ref = { key: 'x', ...refSize() }, best = bestReference(state.corners, { width, height }, { focal35: state.focal35, refs: [ref] });
  if (best.turn) state.corners = state.corners.map((_, i) => state.corners[(i + 1) % 4]);
}

// ---------- the picture on screen ----------
const board = $('photo'), pen = board.getContext('2d'), loupe = $('loupe');
const at = { z: 1, x: 0, y: 0 };      // screen = photo * z + (x, y), in CSS pixels
let wide = 1, tall = 1, aim = null, held = null, shapeBox = null;
const toScreen = p => [p[0] * at.z + at.x, p[1] * at.z + at.y];
const toPhotoPx = (x, y) => [(x - at.x) / at.z, (y - at.y) / at.z];
function whole() {
  if (!photo) return;
  const { width: w, height: h } = photo.image;
  at.z = Math.min(wide / w, tall / h); at.x = (wide - w * at.z) / 2; at.y = (tall - h * at.z) / 2;
}
function zoomBy(k, x = wide / 2, y = tall / 2) {
  if (!photo) return;
  const least = 0.5 * Math.min(wide / photo.image.width, tall / photo.image.height), z = Math.min(24, Math.max(least, at.z * k));
  at.x = x - (x - at.x) * z / at.z; at.y = y - (y - at.y) * z / at.z; at.z = z;
  draw();
}
let fitted = true;
new ResizeObserver(() => {
  const r = $('stage').getBoundingClientRect(), d = Math.min(3, devicePixelRatio || 1);
  const was = [wide, tall];
  wide = r.width || 1; tall = r.height || 1;
  board.width = Math.round(wide * d); board.height = Math.round(tall * d);
  if (fitted) whole(); else { at.x += (wide - was[0]) / 2; at.y += (tall - was[1]) / 2; }
  paint();
}).observe($('stage'));

let queued = false;
const draw = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; paint(); }); } };
function paint() {
  const d = board.width / wide;
  pen.setTransform(1, 0, 0, 1, 0, 0); pen.clearRect(0, 0, board.width, board.height);
  if (!photo) return;
  pen.setTransform(d * at.z, 0, 0, d * at.z, d * at.x, d * at.y);
  pen.imageSmoothingEnabled = at.z < 3;
  pen.drawImage(photo.canvas, 0, 0);
  pen.setTransform(d, 0, 0, d, 0, 0);
  overlay(pen, toScreen, 1, true);
}

const TAPE = '#ffcf1a', DARK = '#181712', RED = '#e0322b', FONT = '"DIN Alternate", Bahnschrift, "Roboto Condensed", "Arial Narrow", sans-serif';
/** Draw the marks. `k` scales pens and letters; `live` adds handles and whatever is half done. */
function overlay(c, T, k, live) {
  const line = (pts, { close, dash = [], colour = TAPE, width = 2.5, fill } = {}) => {
    pts = pts.filter(Boolean).map(T);
    if (pts.length < 2) return;
    c.beginPath(); pts.forEach((p, i) => i ? c.lineTo(...p) : c.moveTo(...p)); if (close) c.closePath();
    c.lineJoin = 'round'; c.lineCap = 'round';
    if (fill) { c.fillStyle = fill; c.fill('evenodd'); }
    c.setLineDash([]); c.strokeStyle = 'rgba(24,23,18,.75)'; c.lineWidth = (width + 2) * k; if (!dash.length) c.stroke();
    c.setLineDash(dash.map(v => v * k)); c.strokeStyle = colour; c.lineWidth = width * k; c.stroke(); c.setLineDash([]);
  };
  const taken = [];
  const tag = (p, text, on) => {
    if (!p) return;
    let [x, y] = T(p);
    const size = 16 * k;
    c.font = `700 ${size}px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
    const w = c.measureText(text).width + 14 * k, h = 24 * k;
    // Step aside, up or down, until clear of the labels already there.
    const clear = v => taken.every(q => Math.abs(q[0] - x) > (q[2] + w) / 2 || Math.abs(q[1] - v) > h + 2 * k);
    y = [0, 1, -1, 2, -2, 3, -3].map(n => y + n * (h + 3 * k)).find(clear) ?? y;
    taken.push([x, y, w]);
    c.fillStyle = on ? RED : TAPE; c.strokeStyle = DARK; c.lineWidth = 1.5 * k;
    c.beginPath(); c.roundRect(x - w / 2, y - h / 2, w, h, 4 * k); c.fill(); c.stroke();
    c.fillStyle = on ? '#fff' : DARK; c.fillText(text, x, y + 0.5 * k);
  };
  const knob = (p, on) => { const [x, y] = T(p); c.beginPath(); c.arc(x, y, 6 * k, 0, 7); c.fillStyle = on ? RED : '#fff'; c.fill(); c.lineWidth = 2 * k; c.strokeStyle = DARK; c.stroke(); };
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

  if (camera && $('grid').checked && live) {
    // The surface, ruled in centimetres (or whatever power of ten keeps the lines apart).
    const seen = [[0, 0], [wide, 0], [wide, tall], [0, tall]].map(p => camera.view.toSurface(...toPhotoPx(...p))), o = camera.view.toSurface(...toPhotoPx(wide / 2, tall / 2));
    if (o) {
      const q = camera.view.toSurface(...toPhotoPx(wide / 2 + 40, tall / 2)), step = 10 ** Math.ceil(Math.log10(q ? Math.hypot(q[0] - o[0], q[1] - o[1]) : 10));
      const reach = Math.min(60 * step, Math.max(...seen.map(p => p ? Math.hypot(p[0] - o[0], p[1] - o[1]) : 60 * step)));
      c.strokeStyle = 'rgba(255,207,26,.55)'; c.lineWidth = k;
      for (let v = -Math.ceil(reach / step); v <= reach / step; v++) for (const across of [0, 1]) {
        c.beginPath(); let down = false;
        for (let s = -20; s <= 20; s++) {
          const g = (Math.round(o[across ? 1 : 0] / step) + v) * step, f = o[across ? 0 : 1] + s / 20 * reach, p = camera.view.toPhoto(across ? f : g, across ? g : f);
          if (p) { down ? c.lineTo(...T(p)) : c.moveTo(...T(p)); down = true; } else down = false;
        }
        c.stroke();
      }
    }
  }
  if (state?.corners && live) {
    line(state.corners, { close: true, dash: [7, 6], colour: trusted() ? TAPE : RED });
    state.corners.forEach(p => { const [x, y] = T(p); c.strokeStyle = DARK; c.lineWidth = 5; c.strokeRect(x - 7, y - 7, 14, 14); c.strokeStyle = trusted() ? TAPE : RED; c.lineWidth = 2.5; c.strokeRect(x - 7, y - 7, 14, 14); });
  }
  if (!camera) return;
  const V = camera.view;
  if (live) for (const i of state.items) if (i.points && (tool === 'move' || i.id === chosen)) for (const q of i.points) taken.push([...T(q), 14]);
  const shape = (i, on) => {
    const r = results.get(i.id), up = i.up || 0, value = (n = 0) => r ? say(r.values[n], r.sds[n], KINDS[i.kind]?.gives[n][1] ?? 1, unit).text : '?', p = i.points;
    const style = { colour: on ? RED : TAPE };
    if (i.kind === 'length') { line(p, style); tag(mid(...p), value(), on); }
    if (i.kind === 'area') { line(p, { ...style, close: true, fill: 'rgba(255,207,26,.22)' }); tag([p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length], value(), on); }
    if (i.kind === 'angle') { line(p, style); tag(p[1], value(), on); }
    if (i.kind === 'circle') {
      const s = p.map(q => V.toSurface(q[0], q[1], up));
      if (s.every(Boolean) && r) {
        const [[ax, ay], [bx, by], [cx, cy]] = s, d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by)), a = ax * ax + ay * ay, b = bx * bx + by * by, e = cx * cx + cy * cy;
        const x = (a * (by - cy) + b * (cy - ay) + e * (ay - by)) / d, y = (a * (cx - bx) + b * (ax - cx) + e * (bx - ax)) / d, rad = r.values[0] / 2;
        line(Array.from({ length: 72 }, (_, n) => V.toPhoto(x + rad * Math.cos(n * Math.PI / 36), y + rad * Math.sin(n * Math.PI / 36), up)), { ...style, close: true });
        tag(V.toPhoto(x, y, up), value(), on);
      }
    }
    if (i.kind === 'height') { line(p, style); tag(mid(...p), value(), on); }
    if (i.kind === 'box') {
      const [a, b, e] = p.slice(0, 3).map(q => V.toSurface(q[0], q[1], up));
      if (a && b && e && r) {
        const f = [a[0] + e[0] - b[0], a[1] + e[1] - b[1]], h = up + r.values[2], lo = [a, b, e, f].map(q => V.toPhoto(...q, up)), hi = [a, b, e, f].map(q => V.toPhoto(...q, h));
        line([lo[2], lo[3], lo[0]], { ...style, dash: [5, 6], width: 1.5 }); line([lo[3], hi[3]], { ...style, dash: [5, 6], width: 1.5 });
        line(hi, { ...style, close: true, fill: 'rgba(255,207,26,.16)' }); line([lo[0], lo[1], lo[2]], style); [0, 1, 2].forEach(n => line([lo[n], hi[n]], style));
        if (lo[0] && lo[1] && lo[2] && hi[1]) { tag(mid(lo[0], lo[1]), value(0), on); tag(mid(lo[1], lo[2]), value(1), on); tag(mid(lo[1], hi[1]), value(2), on); }
      }
    }
    if (i.kind === 'outline') {
      c.beginPath(); for (const ring of i.rings) { ring.forEach((q, n) => n ? c.lineTo(...T(q)) : c.moveTo(...T(q))); c.closePath(); }
      c.fillStyle = 'rgba(255,207,26,.28)'; c.fill('evenodd');
      for (const ring of i.rings) line(ring, { ...style, close: true, width: 2 });
      const xs = i.rings[0].map(q => q[0]), ys = i.rings[0].map(q => q[1]);
      tag([(Math.min(...xs) + Math.max(...xs)) / 2, Math.max(...ys) + (live ? 20 / at.z : 20 * k)], r ? `${say(r.values[0], r.sds[0], 1, unit).value} × ${say(r.values[1], r.sds[1], 1, unit).text}` : '?', on);
    }
    if (live && i.points && (on || tool === 'move')) i.points.forEach(q => knob(q, on));
  };
  for (const i of state.items) if (i.id !== chosen || !live) shape(i, false);
  if (live && item(chosen)) shape(item(chosen), true);
  if (!live) return;
  if (points.length) { line([...points, ...(aim ? [aim] : [])], { dash: [6, 5] }); points.forEach(p => knob(p)); }
  if (held?.fresh && aim) knob(aim, true);
  if (shapeBox) { const [x0, y0, x1, y1] = shapeBox.box, B = turned(V, shapeBox.turn); line([[x0, y0], [x1, y0], [x1, y1], [x0, y1]].flatMap(([x, y], n, all) => { const [u, v] = all[(n + 1) % 4]; return Array.from({ length: 8 }, (_, s) => B.toPhoto(x + (u - x) * s / 8, y + (v - y) * s / 8)); }), { close: true, dash: [6, 5], fill: 'rgba(255,207,26,.15)' }); }
  if (aim && keyed) { const [x, y] = T(aim); for (const [col, w] of [[DARK, 4], [TAPE, 2]]) { c.strokeStyle = col; c.lineWidth = w; c.beginPath(); c.moveTo(x - 14, y); c.lineTo(x - 4, y); c.moveTo(x + 4, y); c.lineTo(x + 14, y); c.moveTo(x, y - 14); c.lineTo(x, y - 4); c.moveTo(x, y + 4); c.lineTo(x, y + 14); c.stroke(); } }
}

/** The magnifier beside a point being placed. */
function magnify(p, screen) {
  loupe.hidden = !p;
  if (!p) return;
  const c = loupe.getContext('2d'), z = Math.max(4, at.z * 2.5) * 2, half = 140;
  c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = '#000'; c.fillRect(0, 0, 280, 280);
  c.imageSmoothingEnabled = false;
  // Pixel centres are whole numbers here, but the canvas counts from pixel corners.
  c.drawImage(photo.canvas, half - (p[0] + 0.5) * z, half - (p[1] + 0.5) * z, photo.image.width * z, photo.image.height * z);
  for (const [col, w] of [[DARK, 5], [TAPE, 2]]) { c.strokeStyle = col; c.lineWidth = w; c.beginPath(); c.moveTo(half, 40); c.lineTo(half, half - 10); c.moveTo(half, half + 10); c.lineTo(half, 240); c.moveTo(40, half); c.lineTo(half - 10, half); c.moveTo(half + 10, half); c.lineTo(240, half); c.stroke(); }
  const left = screen[0] < wide / 2 ? screen[0] + 40 : screen[0] - 180, top = screen[1] > 190 ? screen[1] - 180 : screen[1] + 40;
  loupe.style.left = `${Math.max(4, Math.min(wide - 144, left))}px`; loupe.style.top = `${Math.max(4, Math.min(tall - 144, top))}px`;
}

// ---------- placing points ----------
const inPhoto = p => p[0] >= 0 && p[1] >= 0 && p[0] <= photo.image.width - 1 && p[1] <= photo.image.height - 1;
/** Pull a rough point onto the edge or corner under it, unless Alt is down. */
function settlePoint(x, y, loose) {
  const p = toPhotoPx(x, y);
  const s = loose ? null : snap(photo.image, ...p, Math.min(24, 7 / at.z));
  return s || [...p, Math.max(0.7, 1.5 / at.z)];
}
const where = p => { const k = tool === 'move' ? item(chosen) : null; return camera?.view.toSurface(p[0], p[1], k?.up || 0); };

/** A box on the surface, square to the photo where it starts rather than to the reference. */
function startBox(p) {
  const a = camera.view.toSurface(p[0], p[1]), b = camera.view.toSurface(p[0] + 1, p[1]), turn = a && b ? Math.atan2(b[1] - a[1], b[0] - a[0]) : 0;
  return { box: turned(camera.view, turn).toSurface(p[0], p[1]), turn };
}
function stretch({ box: a, turn }, p) {
  const b = a && camera && turned(camera.view, turn).toSurface(p[0], p[1]);
  return b && { turn, box: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])] };
}

function finishShape() {
  const kind = tool;
  const got = points; points = [];
  change(() => {
    const id = state.next++, n = state.items.filter(i => i.kind === kind).length + 1;
    state.items.push({ id, kind, name: `${NAMES[kind]} ${n}`, points: got, up: 0, known: 0 });
    chosen = id;
  });
  if (!results.get(chosen)) { travel(past, []); say_(kind === 'height' || kind === 'box' ? 'That does not work out. The top has to be above the foot, seen from the side.' : 'That is beyond where the surface can be seen. Try again nearer the reference.', true); }
}
function place(p) {
  const k = KINDS[tool];
  if (!inPhoto(p)) return;
  if (tool === 'area' && points.length >= 3 && Math.hypot(points[0][0] - p[0], points[0][1] - p[1]) * at.z < 16) return finishShape();
  if (points.length && Math.hypot(points.at(-1)[0] - p[0], points.at(-1)[1] - p[1]) * at.z < 4) return;
  points.push(p);
  if (points.length === k.most) finishShape(); else { controls(); draw(); }
}

async function traceBox(turn, box, up, marks) {
  const v = camera.view;
  busy++; controls(); say_('Finding the outline…');
  try { return await ask('trace', v.p, v.size, turn, box, { up, marks }); }
  catch (e) { say_(`The outline could not be found: ${e.message}`, true); return null; }
  finally { busy--; controls(); }
}
async function newOutline(box, turn) {
  const mine = photo, found = await traceBox(turn, box, 0, []);
  if (photo !== mine) return;
  if (!found) return say_('Nothing in that box stands out from what it is lying on. Try a tighter box, or a plainer background.', true);
  change(() => { const id = state.next++; state.items.push({ id, kind: 'outline', name: `Outline ${state.items.filter(i => i.kind === 'outline').length + 1}`, ...found, box, turn, marks: [], up: 0, known: 0 }); chosen = id; });
  say_('Traced. If it took too much or too little, use the two buttons beside its size.');
}
async function retrace(id, edit) {
  const i = item(id), next = { up: i.up, marks: i.marks, ...edit }, mine = photo, found = await traceBox(i.turn, i.box, next.up, next.marks);
  if (photo !== mine || !item(id)) return;
  if (!found) return say_('That left nothing to trace, so the outline is unchanged.', true);
  change(() => Object.assign(item(id), next, found));
  controls();
}

// ---------- pointer ----------
const fingers = new Map();
let keyed = false, pinch = null;
const spot = e => { const r = board.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
const near = (p, s, r) => { const q = toScreen(p); return Math.hypot(q[0] - s[0], q[1] - s[1]) < r; };

function grab(s, touch) {
  const r = touch ? 24 : 13, order = [item(chosen), ...[...(state?.items || [])].reverse()].filter(Boolean);
  for (const i of order) for (let n = 0; n < (i.points?.length || 0); n++) if (near(i.points[n], s, r)) return { id: i.id, n };
  const c = state?.corners?.findIndex(p => near(p, s, r + 4)) ?? -1;
  return c >= 0 ? { corner: c } : null;
}
function under(s) {
  const p = toPhotoPx(...s), close = (a, b) => { const A = toScreen(a), B = toScreen(b), dx = B[0] - A[0], dy = B[1] - A[1], t = Math.max(0, Math.min(1, ((s[0] - A[0]) * dx + (s[1] - A[1]) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(A[0] + t * dx - s[0], A[1] + t * dy - s[1]) < 12; };
  const inside = ring => ring.reduce((on, a, n) => { const b = ring[(n + 1) % ring.length]; return a[1] > p[1] !== b[1] > p[1] && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0] ? !on : on; }, false);
  return [...state.items].reverse().find(i => { const ring = i.rings?.[0] || i.points; return ring.some((a, n) => (n < ring.length - 1 || i.kind !== 'length') && close(a, ring[(n + 1) % ring.length])) || (i.kind === 'area' || i.kind === 'outline' || i.kind === 'circle') && inside(ring); });
}

board.addEventListener('pointerdown', e => {
  if (!photo || e.button > 1) return;
  const s = spot(e), touch = e.pointerType === 'touch';
  board.setPointerCapture(e.pointerId); fingers.set(e.pointerId, s); keyed = false;
  if (fingers.size === 2) { // a second finger turns whatever was happening into a pinch
    held = null; shapeBox = null; aim = null; magnify(null);
    const [a, b] = [...fingers.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
    return draw();
  }
  if (fingers.size > 2) return;
  if (e.button === 1 || !state) { held = { pan: s }; return; }
  if (mark) return void (held = { mark: true, s });
  if (tool === 'move') {
    const g = grab(s, touch);
    if (g) { held = { ...g, s, before: freeze(), touch }; if (g.id) { chosen = g.id; list(); } magnify(g.id ? item(g.id).points[g.n] : state.corners[g.corner], s); return draw(); }
    held = { pan: s, from: s }; return;
  }
  if (!trusted()) { say_('Set the scale first: put the four corners on the card or paper, and check that it is the right kind.', true); held = { pan: s }; return; }
  if (tool === 'outline' || tool === 'flat') { held = startBox(toPhotoPx(...s)); return; }
  held = { fresh: true, s }; aim = settlePoint(...s, e.altKey); magnify(aim, s); draw();
});
board.addEventListener('pointermove', e => {
  if (!photo) return;
  const s = spot(e);
  if (fingers.has(e.pointerId)) fingers.set(e.pointerId, s);
  if (pinch && fingers.size === 2) {
    const [a, b] = [...fingers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]), m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    at.x += m[0] - pinch.m[0]; at.y += m[1] - pinch.m[1]; fitted = false; zoomBy(d / (pinch.d || 1), ...m); pinch = { d, m };
    return;
  }
  if (!held) { if (points.length) { aim = toPhotoPx(...s); draw(); } board.style.cursor = tool !== 'move' || mark ? 'crosshair' : state && grab(s) ? 'move' : 'grab'; return; }
  if (held.pan) { at.x += s[0] - held.pan[0]; at.y += s[1] - held.pan[1]; held.pan = s; fitted = false; return draw(); }
  if (held.box) { shapeBox = stretch(held, toPhotoPx(...s)) || shapeBox; return draw(); }
  if (held.fresh) { aim = settlePoint(...s, e.altKey); magnify(aim, s); return draw(); } // what you see is where it will go
  if (held.mark) return;
  // Dragging a point that already exists: move by the same amount, so it does not jump to the finger.
  const p = [...toPhotoPx(...s), Math.max(0.7, 1.5 / at.z)];
  if (!held.moved && Math.hypot(s[0] - held.s[0], s[1] - held.s[1]) < 3) return;
  held.moved = true;
  if (held.id) { const i = item(held.id); i.points = i.points.map((q, n) => n === held.n ? p : q); const r = camera && measure(camera, i); results.set(i.id, r); } else state.corners = state.corners.map((q, n) => n === held.corner ? p : q);
  magnify(p, s); draw();
});
function release(e) {
  if (!fingers.delete(e.pointerId)) return;
  if (pinch) { if (!fingers.size) pinch = null; return; }
  const h = held, s = spot(e); held = null; magnify(null);
  if (!h || !photo) return;
  if (e.type === 'pointercancel') { shapeBox = null; aim = null; if (h.before) { state = h.before; refresh(); } return draw(); }
  if (h.mark) return void addMark(toPhotoPx(...s));
  if (h.fresh) { aim = null; return place(settlePoint(...s, e.altKey)); }
  if (h.box) {
    const q = shapeBox; shapeBox = null; draw();
    if (!q || !camera) return;
    const { box: b, turn } = q, V = turned(camera.view, turn), a = V.toPhoto(b[0], b[1]), c = V.toPhoto(b[2], b[3]);
    if (!a || !c || Math.hypot(a[0] - c[0], a[1] - c[1]) * at.z < 20) return say_('Press at one corner of the box and drag to the opposite one.');
    return tool === 'flat' ? flatCopy(b, turn) : newOutline(b, turn);
  }
  if (h.from) { if (Math.hypot(s[0] - h.from[0], s[1] - h.from[1]) < 5) { chosen = under(s)?.id || 0; refresh(); } return; }
  if (!h.moved) return refresh();
  const now = state; state = h.before;
  change(() => {
    state = now;
    if (h.id) { const i = item(h.id); i.points = i.points.map((q, n) => n === h.n && inPhoto(q) ? settlePoint(...s, e.altKey) : q); }
    else {
      state.unsure = false; state.guess = -1;
      // Fit the sides again near where the corners were put. It is kept only if it stays close by.
      const near = state.corners.map((q, n) => n === h.corner ? [q[0], q[1], Math.max(2, 6 / at.z)] : [q[0], q[1], Math.max(2, q[2])]), sharp = e.altKey ? null : sharpen(photo.image, near);
      if (sharp && sharp.every((q, n) => Math.hypot(q[0] - near[n][0], q[1] - near[n][1]) < 2.5 * near[n][2])) state.corners = sharp;
      turnToFit();
    }
  });
}
board.addEventListener('pointerup', release);
board.addEventListener('pointercancel', release);
board.addEventListener('wheel', e => { if (!photo) return; e.preventDefault(); fitted = false; zoomBy(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : e.ctrlKey ? 0.01 : 0.0022)), ...spot(e)); }, { passive: false });
board.addEventListener('dblclick', () => { if (tool === 'area' && points.length >= 3) finishShape(); });

function addMark(p) {
  const i = item(mark.id), s = i && turned(camera.view, i.turn).toSurface(...p, i.up), keep = mark.keep;
  if (s) retrace(i.id, { marks: [...i.marks, [...s, keep]] });
}

// ---------- keyboard ----------
board.addEventListener('keydown', e => {
  if (!photo || e.metaKey || e.ctrlKey) return;
  const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (step) {
    e.preventDefault(); keyed = true;
    const d = (e.shiftKey ? 20 : 2) / at.z;
    aim ||= toPhotoPx(wide / 2, tall / 2);
    aim = [Math.max(0, Math.min(photo.image.width - 1, aim[0] + step[0] * d)), Math.max(0, Math.min(photo.image.height - 1, aim[1] + step[1] * d))];
    magnify(aim, toScreen(aim)); draw();
  } else if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    if (e.key === 'Enter' && tool === 'area' && points.length >= 3 && !keyed) return finishShape();
    if (!aim || !keyed) return;
    const s = toScreen(aim);
    if (mark) return addMark(aim);
    if (tool === 'move') { // pick up what is under the aim, then put it down
      if (!held?.key) { const g = grab(s); if (g) { held = { key: true, ...g }; if (g.id) chosen = g.id; say_('Picked up. Move it with the arrows and press Enter to put it down.'); refresh(); } return; }
      const h = held; held = null;
      return change(() => { if (h.id) { const i = item(h.id); i.points = i.points.map((q, n) => n === h.n ? settlePoint(...s, e.altKey) : q); } else { state.corners = state.corners.map((q, n) => n === h.corner ? settlePoint(...s, true) : q); state.unsure = false; turnToFit(); } });
    }
    if (!trusted()) return say_('Set the scale first: put the four corners on the card or paper.', true);
    if (tool === 'outline' || tool === 'flat') {
      if (!points.length) { points = [[...aim, 1]]; return say_('Now move to the opposite corner and press Enter.'); }
      const q = stretch(startBox(points[0]), aim); points = [];
      if (!q) return;
      return tool === 'flat' ? flatCopy(q.box, q.turn) : newOutline(q.box, q.turn);
    }
    place(settlePoint(...s, e.altKey));
  }
});
board.addEventListener('blur', () => { if (keyed) { magnify(null); keyed = false; aim = null; held = null; draw(); } });
addEventListener('keydown', e => {
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && !/checkbox|file/.test(e.target.type);
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); e.shiftKey ? travel(future, past) : travel(past, future); }
  else if (e.key === 'Escape') { if (points.length || mark || held) { points = []; mark = null; held = null; shapeBox = null; aim = null; magnify(null); controls(); draw(); } else setTool('move'); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && !typing && item(chosen)) { e.preventDefault(); remove(chosen); }
});
const remove = id => change(() => { state.items = state.items.filter(i => i.id !== id); chosen = 0; mark = null; });

// ---------- panel ----------
let message = '', messageBad = false;
function say_(text, bad = false) { message = text; messageBad = bad; $('hint').textContent = text; }
function setTool(name) { tool = name; points = []; mark = null; aim = null; message = ''; if (name !== 'move') chosen = 0; refresh(); }

function controls() {
  for (const b of $('tools').children) { b.setAttribute('aria-pressed', b.dataset.tool === tool); b.disabled = !state?.corners; }
  $('undo').disabled = !past.length; $('redo').disabled = !future.length;
  $('done').hidden = !(tool === 'area' && points.length >= 3);
  $('next').hidden = guesses.length < 2; $('picture').disabled = !camera; $('table').disabled = !state?.items.length;
  $('ref').disabled = !state; $('custom').hidden = state?.ref !== 'other';
  if (state) { $('ref').value = state.ref; if (document.activeElement !== $('refw')) $('refw').value = state.refw; if (document.activeElement !== $('refh')) $('refh').value = state.refh; }
  if (!busy && !messageBad) $('hint').textContent = mark ? (mark.keep ? 'Press a place that should be part of it.' : 'Press a place that should not be part of it.') : message || (points.length && tool !== 'area' ? `Next: point ${points.length + 1} of ${KINDS[tool]?.most ?? 2}.` : TOOLS[tool][2]);
  if (!busy) { message = ''; messageBad = false; }
  const fit = $('fit'); fit.className = '';
  if (!state?.corners) fit.textContent = photo ? '' : 'Open a photo to begin.';
  else if (!camera) { fit.textContent = 'Those four corners do not make a rectangle seen from any angle. Drag them onto the reference.'; fit.className = 'bad'; }
  else if (state.unsure) fit.textContent = 'Drag the four corners onto your card or paper.';
  else if (camera.misfit > 3) { fit.textContent = `The corners do not match ${refName()}. Check where they are, and that the right kind is chosen.`; fit.className = 'bad'; }
  else {
    const lean = camera.view.tilt, given = state.items.filter(i => i.known > 0).length;
    // Two likely rectangles: say so, rather than let a wrong one pass for the scale.
    const rival = state.guess >= 0 && guesses.some((g, n) => n !== state.guess && g.score > guesses[state.guess].score - 0.12);
    fit.textContent = `${rival ? 'Check that the yellow corners are on your card or paper, as something else here looks like one too. ' : ''}The corners match ${refName()}, seen ${lean < 8 ? 'from almost straight above' : `leaning ${lean.toFixed(0)}° from straight above`}.${given ? ` Also using ${given} length${given > 1 ? 's' : ''} you gave.` : ''}${lean > 60 ? ' That is a very low angle, so expect a wide ±.' : ''}`;
  }
}

function list() {
  const items = state?.items || [], keep = document.activeElement?.dataset?.keep;
  $('empty').hidden = items.length > 0;
  $('items').replaceChildren(...items.map(i => {
    const r = results.get(i.id), on = i.id === chosen, gives = i.kind === 'outline' ? [['long', 1], ['wide', 1], ['area', 2]] : KINDS[i.kind].gives;
    const texts = gives.map(([, power], n) => r ? say(r.values[n], r.sds[n], power, unit) : null), first = texts[0], both = i.kind === 'outline', sides = i.kind === 'box' ? 3 : both ? 2 : 1;
    const li = el('li', { className: on ? 'on' : '' });
    const size = el('span', { className: 'size' });
    if (first) size.append(`${texts.slice(0, sides).map(t => t.value).join(' × ')} `, el('small', { textContent: sides > 1 ? first.unit : `± ${first.doubt} ${first.unit}` })); else size.textContent = 'Cannot be seen from here';
    const pick = el('button', { onclick: () => { chosen = on ? 0 : i.id; mark = null; refresh(); } }, el('span', { className: 'name', textContent: i.name }), size);
    pick.setAttribute('aria-expanded', on); pick.dataset.keep = `pick${i.id}`;
    const bin = el('button', { textContent: 'Delete', onclick: () => remove(i.id) }); bin.setAttribute('aria-label', `Delete ${i.name}`);
    li.append(el('div', { className: 'top' }, pick));
    if (!on) return li;
    const more = el('div', { className: 'more' });
    if (texts.length > 1 && r) more.append(el('dl', {}, ...gives.flatMap(([part], n) => [el('dt', { textContent: PARTS[part] }), el('dd', { textContent: texts[n].text })])));
    const tip = r && advice(r, i);
    if (tip) more.append(el('p', { textContent: tip }));
    const field = (label, value, set, wide) => {
      const input = el('input', { type: wide ? 'text' : 'number', value, id: `f${i.id}${label[0]}` }); input.dataset.keep = input.id;
      if (!wide) { input.min = 0; input.step = 'any'; input.inputMode = 'decimal'; }
      input.onchange = () => { const v = wide ? input.value.trim().slice(0, 80) : Math.max(0, parseFloat(input.value) || 0); set(v); };
      more.append(el('label', { className: wide ? 'wide' : '' }, label, input));
    };
    const u = UNITS[unit], round = v => v ? String(+(v / u.mm).toPrecision(4)) : '';
    field('Name', i.name, v => change(() => { item(i.id).name = v || i.name; }), true);
    field(both ? `How thick it is, ${u.name}` : `Raised above the surface, ${u.name}`, round(i.up), v => both ? retrace(i.id, { up: v * u.mm }) : change(() => { item(i.id).up = v * u.mm; }));
    if (KINDS[i.kind]?.one) field(`Known true size, ${u.name}`, round(i.known), v => change(() => { item(i.id).known = v * u.mm; }));
    if (both) {
      const toggle = (keep, text) => { const b = el('button', { textContent: text, disabled: !!busy, onclick: () => { mark = mark?.keep === keep ? null : { id: i.id, keep }; tool = 'move'; refresh(); } }); b.setAttribute('aria-pressed', mark?.keep === keep); b.dataset.keep = `mark${keep}`; return b; };
      more.append(el('div', { className: 'row' }, toggle(1, 'Add a missed bit'), toggle(0, 'Take a bit out')));
      const out = (name, text, make) => el('button', { textContent: text, onclick: () => save(make(), `${slug(i.name)}.${name}`) });
      more.append(el('div', { className: 'row' }, out('svg', 'SVG', () => new Blob([toSvg(simple(i))], { type: 'image/svg+xml' })), out('dxf', 'DXF', () => new Blob([toDxf(simple(i))], { type: 'image/vnd.dxf' })), out('stl', 'STL', () => new Blob([toStl(simple(i), i.up || 3)], { type: 'model/stl' }))));
      more.append(el('p', { textContent: `SVG and DXF are for cutters and drawing programs. STL is for 3-D printing, ${i.up ? 'as thick as you said' : '3 mm thick unless you say how thick it is'}.` }));
    }
    more.append(el('div', { className: 'row' }, bin)); li.append(more);
    return li;
  }));
  if (keep) document.querySelector(`[data-keep="${keep}"]`)?.focus();
}
const simple = i => surfaceRings(camera, i).map(r => simplify(r, 0.45 * i.grain));

// ---------- saving ----------
const slug = s => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'giveortake';
function save(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  say_(`Saved ${name}.`);
}
const toBlob = (canvas, type, q) => new Promise((done, fail) => canvas.toBlob(b => b ? done(b) : fail(new Error('this device ran out of room for the picture')), type, q));
const bytesOf = async blob => new Uint8Array(await blob.arrayBuffer());

async function savePicture() {
  try {
    const { width: w, height: h } = photo.image, k = Math.min(1, 2200 / Math.max(w, h)), canvas = el('canvas', { width: Math.round(w * k), height: Math.round(h * k) }), c = canvas.getContext('2d');
    c.imageSmoothingQuality = 'high'; c.drawImage(photo.canvas, 0, 0, canvas.width, canvas.height);
    overlay(c, p => [p[0] * k, p[1] * k], Math.max(1, Math.max(canvas.width, canvas.height) / 1300), false);
    // Encoding the photo afresh leaves behind its location and everything else the camera wrote.
    const inside = await bytesOf(await toBlob(photo.canvas, 'image/jpeg', 0.93)), { guess, unsure, ...kept } = state;
    save(new Blob([pack(await bytesOf(await toBlob(canvas, 'image/png')), { app: 'giveortake', unit, ...kept }, inside)], { type: 'image/png' }), 'measured.png');
    unsaved = false;
  } catch (e) { say_(`The picture could not be saved: ${e.message}`, true); }
}

function saveTable() {
  const cell = s => { s = String(s); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [['Name', 'What', 'Size', 'Plus or minus', 'Unit']];
  for (const i of state.items) {
    const r = results.get(i.id), gives = i.kind === 'outline' ? [['long', 1], ['wide', 1], ['area', 2]] : KINDS[i.kind].gives;
    if (r) gives.forEach(([part, power], n) => { const t = say(r.values[n], r.sds[n], power, unit); rows.push([i.name, PARTS[part], t.value.replace(/,/g, ''), t.doubt.replace(/,/g, ''), t.unit]); });
  }
  save(new Blob(['\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' }), 'sizes.csv');
}

async function flatCopy(b, turn) {
  const v = turned(camera.view, turn), w = b[2] - b[0], h = b[3] - b[1], m = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  // As sharp as the photo is there, up to 300 dots an inch and 24 megapixels.
  const p = v.toPhoto(...m), q = v.toPhoto(m[0] + 1, m[1]), r = v.toPhoto(m[0], m[1] + 1);
  if (!p || !q || !r) return;
  const density = Math.min(300 / 25.4, 1.2 * Math.max(Math.hypot(q[0] - p[0], q[1] - p[1]), Math.hypot(r[0] - p[0], r[1] - p[1])), Math.sqrt(24e6 / (w * h)), 8000 / Math.max(w, h));
  busy++; controls(); say_('Flattening…');
  try {
    const f = await ask('flat', v.p, v.size, turn, b, density);
    if (!f.width || !f.height) throw new Error('the box is too small');
    const canvas = el('canvas', { width: f.width, height: f.height });
    canvas.getContext('2d').putImageData(new ImageData(f.data, f.width, f.height), 0, 0);
    save(new Blob([setScale(await bytesOf(await toBlob(canvas, 'image/png')), density)], { type: 'image/png' }), 'flat.png');
    const s = x => say(x, 0.002 * x, 1, unit).value;
    say_(`Saved flat.png, ${s(w)} × ${s(h)} ${UNITS[unit].name}. Print it at 100% and it comes out true to size.`);
  } catch (e) { say_(`The flat copy could not be made: ${e.message}`, true); }
  finally { busy--; const [t, bad] = [message, messageBad]; controls(); say_(t, bad); }
}

// ---------- wiring ----------
$('tools').append(...Object.entries(TOOLS).map(([name, [label, icon]]) => { const b = el('button', { innerHTML: `<svg viewBox="0 0 26 22" aria-hidden="true">${icon}</svg>`, onclick: () => setTool(name) }); b.append(label); b.dataset.tool = name; return b; }));
$('ref').append(...Object.entries(REFERENCES).map(([value, r]) => el('option', { value, textContent: r.name })), el('option', { value: 'other', textContent: 'Another rectangle' }));
$('unit').append(...Object.entries(UNITS).map(([value, u]) => el('option', { value, textContent: u.name }))); $('unit').value = unit;
$('unit').onchange = () => { unit = $('unit').value; try { localStorage.setItem('unit', unit); } catch { /* not remembered, that is all */ } refresh(); };
$('ref').onchange = () => change(() => { state.ref = $('ref').value; turnToFit(); });
for (const id of ['refw', 'refh']) $(id).onchange = () => { const v = parseFloat($(id).value); if (v >= 1 && v <= 1e5) change(() => { state[id] = v; turnToFit(); }); else controls(); };
$('next').onclick = () => change(() => useGuess(((state.guess ?? -1) + 1) % guesses.length));
$('done').onclick = finishShape;
$('undo').onclick = () => travel(past, future); $('redo').onclick = () => travel(future, past);
$('closer').onclick = () => { fitted = false; zoomBy(1.5); }; $('further').onclick = () => { fitted = false; zoomBy(1 / 1.5); }; $('whole').onclick = () => { fitted = true; whole(); draw(); };
$('grid').onchange = draw; $('picture').onclick = savePicture; $('table').onclick = saveTable;
const take = file => { if (file && (!unsaved || !state.items.length || confirm('Open another photo? The measurements on this one have not been saved.'))) open(file); };
$('file').onchange = e => { take(e.target.files[0]); e.target.value = ''; };
addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])].find(q => q.type.startsWith('image/')); if (f) { e.preventDefault(); take(f); } });
let over = 0;
addEventListener('dragenter', e => { e.preventDefault(); over++; $('drop').hidden = false; });
addEventListener('dragleave', () => { if (--over <= 0) { over = 0; $('drop').hidden = true; } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); over = 0; $('drop').hidden = true; take(e.dataTransfer.files[0]); });
addEventListener('beforeunload', e => { if (unsaved && state?.items.length) e.preventDefault(); });

// A tape measure along the top, because it is that sort of page.
let tape = '';
for (let i = 0; i < 260; i++) tape += `<path d="M${i * 10 + 4.5} 34V${i % 10 ? i % 5 ? 24 : 18 : 10}" stroke="#181712" stroke-width="${i % 10 ? 1 : 1.6}"/>` + (i && i % 10 === 0 ? `<text x="${i * 10 + 9}" y="17">${i / 10}</text>` : '');
$('tape').innerHTML = tape;

refresh();
fetch(SAMPLE.photo).then(r => r.blob()).then(b => open(b, SAMPLE.state)).then(() => {
  if (state && !past.length) {
    const s = v => +(v / UNITS[unit].mm).toPrecision(3);
    say_(`This photo is a drawing, so its true sizes are known: the parcel is ${s(82)} × ${s(56)} × ${s(42)} ${UNITS[unit].name} and the washer ${s(48)} ${UNITS[unit].name} across. Try a tool, or use a photo of your own.`);
  }
});
