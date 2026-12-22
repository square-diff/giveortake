const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

// ---------- what the page knows ----------
let photo = null;       // { canvas, image: { width, height, data } }
let state = null;       // { ref, refw, refh, corners, focal35, items } - everything Undo covers
let camera = null;      // from calibrateWith, or null
let guesses = [];       // other rectangles that might be the reference
let past = [], future = [], unsaved = false, checked = true;
let tool = 'move', chosen = 0, points = [], mark = null, busy = 0;
let unit = 'cm';
try { unit = localStorage.getItem('unit') || (/-(US|LR|MM)$/.test(navigator.language) ? 'in' : 'cm'); } catch { /* storage is off: use the default */ }
if (!Object.hasOwn(UNITS, unit)) unit = 'cm';

const TOOLS = {
  move: ['Move', '<path d="M6 3l14 8-6 2-3 6z"/>', 'Drag any point to adjust it. Drag the photo to move it; scroll or pinch to zoom.'],
  length: ['Length', '<path d="M4 18L22 4M2 15l5 6M19 1l5 6"/>', 'Press at one end.', 'Now the other end.'],
  area: ['Area', '<path d="M4 18L7 5l12-2 4 12-9 4z"/>', 'Press the first corner.', 'Go round the edge, one corner at a time.', 'And the next corner.', 'Go on round, or press the first corner again to finish.'],
  circle: ['Circle', '<circle cx="13" cy="11" r="9"/><path d="M4 11h18"/>', 'Press a place on the rim.', 'A second place on the rim, well away from the first.', 'And a third, well away from both.'],
  angle: ['Angle', '<path d="M22 19H4L18 4M11 19a8 8 0 0 0-2.500-5.500"/>', 'Press somewhere along one arm.', 'Now the corner between the arms.', 'Now somewhere along the other arm.'],
  height: ['Height', '<path d="M3 20h20M13 17V3M9 7l4-4 4 4"/>', 'Press the foot, where it meets the surface.', 'Now the top, straight above the foot.'],
  box: ['Box', '<path d="M3 7l10-5 10 5v9l-10 5-10-5zM3 7l10 5 10-5M13 12v9"/>', 'Press three bottom corners, left to right. First the left one.', 'Now the bottom corner nearest you.', 'Now the bottom corner on the right.', 'Now the top, straight above the middle one of those three.'],
  outline: ['Trace', '<path d="M5 14c-3-6 3-12 8-9s9-1 9 5-4 4-7 8-8 1-10-4z" stroke-dasharray="3 3"/>', 'Drag a box round one thing. Its outline is found for you, ready for a cutter or 3-D printer.'],
  flat: ['Flat copy', '<path d="M3 18L8 4h10l5 14zM8 4v14M18 4v14M5 11h16"/>', 'Drag a box over part of the surface to save it seen from straight above, at true size.'],
};
const NAMES = { length: 'Length', area: 'Area', circle: 'Circle', angle: 'Angle', height: 'Height', box: 'Box', outline: 'Outline' };
const PARTS = { length: 'Length', across: 'Across', angle: 'Angle', height: 'Height', area: 'Area', edge: 'Edge', long: 'Long', wide: 'Wide', high: 'High', volume: 'Volume' };

const refSize = () => state.ref === 'other' ? { w: state.refw, h: state.refh, sd: 0.3 + 0.001 * Math.max(state.refw, state.refh) } : REFERENCES[state.ref];
const NO_REF = 'No card or paper found. Drag the four red corners onto any flat rectangle you know the size of, then say what it is.';
const refName = () => ({ card: 'a bank or ID card', dollar: 'a US banknote', other: 'a rectangle of that size' })[state.ref] || REFERENCES[state.ref].name;
/** The first `n` numbers of a result as one phrase, "8.2 × 5.6 ± 0.1 cm", with the largest of their doubts. */
function sizes(r, n, power = 1) {
  const all = r.values.slice(0, n).map(v => say(v, Math.max(...r.sds.slice(0, n)), power, unit)), value = all.map(t => t.value).join(' × '), { doubt, unit: u } = all[0];
  return { value, doubt, unit: u, text: `${value} ± ${doubt}${u === '°' ? '' : ' '}${u}` };
}
const item = id => state?.items.find(i => i.id === id);

// ---------- the worker ----------
const worker = new Worker(URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' })));
const waiting = new Map();
let calls = 0;
worker.onerror = e => { for (const w of waiting.values()) w.fail(new Error(e.message || 'the page ran out of room')); waiting.clear(); };
worker.onmessage = ({ data: { id, result, error } }) => { const w = waiting.get(id); waiting.delete(id); error ? w.fail(new Error(error)) : w.done(result); };
const ask = (job, ...args) => new Promise((done, fail) => { waiting.set(++calls, { done, fail }); worker.postMessage({ id: calls, job, args }); });

// ---------- undo ----------
let ids = 0; // never used twice, even after Undo, so that a slow trace cannot land on the wrong thing
const freeze = () => ({ ...state, corners: state.corners, items: state.items.map(i => ({ ...i })) });
function change(edit) {
  past.push(freeze()); if (past.length > 200) past.shift();
  future = []; unsaved = true; message = '';
  edit(); refresh();
}
function travel(from, to) {
  if (from === past && points.length) { points.pop(); message = ''; controls(); return draw(); } // take back a point first
  if (!from.length) return;
  letGo(); to.push(freeze()); state = from.pop(); points = []; mark = null; unsaved = true;
  if (!item(chosen)) chosen = 0;
  refresh();
}

// ---------- opening a photo ----------
const LONGEST = 4000;
let asks = 0, latest = 0; // the last photo asked for, and the last of them that could be read
/** The picture in a file, the right way up. */
async function decode(blob) {
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch { /* older browsers do not know that option */ }
  const img = new Image(), url = URL.createObjectURL(blob);
  try { img.src = url; await img.decode(); return img; } finally { URL.revokeObjectURL(url); }
}
async function open(blob, ready = null) {
  const turn = ++asks;
  say_('Opening the photo…');
  try {
    let bytes = new Uint8Array(await blob.arrayBuffer());
    const packed = unpack(bytes), kept = tidyState(ready || packed?.state);
    if (kept && packed) { bytes = packed.photo; blob = new Blob([bytes], { type: 'image/jpeg' }); }
    let bitmap;
    try { bitmap = await decode(blob); } catch { return say_('This browser cannot open that file as a photo. A JPEG or PNG will work. For an iPhone HEIC photo, use Safari or export it as JPEG.', true); }
    if (turn < latest) return;
    if (Math.min(bitmap.width, bitmap.height) < 100) return say_('That picture is too small to measure from.', true);
    latest = turn;
    const k = Math.min(1, LONGEST / Math.max(bitmap.width, bitmap.height)), canvas = el('canvas', { width: Math.round(bitmap.width * k), height: Math.round(bitmap.height * k) });
    const c = canvas.getContext('2d', { willReadFrequently: true });
    c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height); c.imageSmoothingQuality = 'high';
    c.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close?.();
    const { width, height, data } = c.getImageData(0, 0, canvas.width, canvas.height);
    photo = { canvas, image: { width, height, data } };
    ask('photo', photo.image);
    past = []; future = []; points = []; mark = null; chosen = 0; guesses = []; camera = null; held = null; unsaved = false; tool = 'move';
    whole();
    message = '';
    checked = !!kept;
    if (kept) {
      const { lost, ...rest } = kept;
      state = rest; refresh();
      return lost ? say_(`${lost} of the measurements in that picture could not be read, and ${lost > 1 ? 'are' : 'is'} left out.`, true) : undefined;
    }
    state = { ref: 'card', refw: 0, refh: 0, corners: null, focal35: focalLength(bytes), items: [] };
    refresh();
    say_('Looking for a card or a sheet of paper…');
    const found = await ask('find', state.focal35);
    if (turn !== latest) return;
    guesses = found;
    if (guesses[0]?.score > 0.6) useGuess(0); else own();
    message = '';
    refresh();
  } catch (e) { say_(`Something went wrong opening that: ${e.message}`, true); }
}
const useGuess = i => { const g = guesses[i]; state.ref = g.ref; state.corners = g.corners; state.guess = i; state.unsure = null; };
/** Leave the corners to the person. */
const own = () => { state.corners = middle(); state.guess = -1; state.unsure = state.corners; };
/** After one corner has been put somewhere: true once all four have. */
const allPlaced = () => { state.unsure = state.unsure?.filter(p => state.corners.includes(p)); if (!state.unsure?.length) state.unsure = null; return !state.unsure; };
const middle = () => { const { width: w, height: h } = photo.image, s = 0.006 * w; return [[0.35, 0.38], [0.65, 0.38], [0.65, 0.62], [0.35, 0.62]].map(([x, y]) => [x * w, y * h, s]); };

const plain = s => String(s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80);
/** The corners clockwise, whatever order they were dragged into, the first still first. */
function inOrder(c) {
  const x = c.reduce((s, p) => s + p[0], 0) / 4, y = c.reduce((s, p) => s + p[1], 0) / 4, round = [...c].sort((a, b) => Math.atan2(a[1] - y, a[0] - x) - Math.atan2(b[1] - y, b[0] - x)), n = round.indexOf(c[0]);
  return [...round.slice(n), ...round.slice(0, n)];
}
/** A saved file could hold anything, so take only what makes sense. */
function tidyState(s) {
  const num = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi, pt = p => Array.isArray(p) && num(p[0], -1e5, 1e5) && num(p[1], -1e5, 1e5) && num(p[2], 0, 1e4) && num(p[3] ?? 0, -7, 7) && num(p[4] ?? 0, 0, 1e4);
  if (!s || s.app !== 'giveortake' || !Array.isArray(s.corners) || s.corners.length !== 4 || !s.corners.every(pt) || !Array.isArray(s.items)) return null;
  if (!Object.hasOwn(REFERENCES, s.ref) && s.ref !== 'other') return null;
  if (Object.hasOwn(UNITS, s.unit)) $('unit').value = unit = s.unit;
  let room = 150000; // outline points in all, so that no file can bring the page to a stop
  const items = s.items.slice(0, 1000).flatMap(i => {
    if (!i || typeof i !== 'object') return [];
    const base = { id: ++ids, kind: i.kind, name: plain(i.name ?? ''), up: num(i.up, 0, 1e6) ? i.up : 0, told: !!i.told, known: num(i.known, 0, 1e7) ? i.known : 0, room: num(i.room, 0, 1e5) ? i.room : 0 };
    if (i.kind === 'outline') {
      const spot = p => Array.isArray(p) && num(p[0], -1e5, 1e5) && num(p[1], -1e5, 1e5), spots = l => Array.isArray(l) ? l.slice(0, 200).filter(spot) : [];
      if (!Array.isArray(i.rings) || !i.rings.length || !i.rings.every(r => Array.isArray(r) && r.length > 7 && r.length < 2000 && (room -= r.length) > 0 && r.every(spot)) || spots(i.box).length !== 2 || !num(i.grain, 1e-6, 1e5)) return [];
      return [{ ...base, rings: i.rings, box: i.box, grain: i.grain, marks: spots(i.marks), others: spot(i.mine) ? spots(i.others) : [], mine: spot(i.mine) ? i.mine : null }];
    }
    const k = Object.hasOwn(KINDS, i.kind) && KINDS[i.kind];
    if (!k || !Array.isArray(i.points) || i.points.length < k.least || i.points.length > k.most || !i.points.every(pt)) return [];
    return [{ ...base, points: i.points }];
  });
  return { ref: s.ref, corners: inOrder(s.corners), refw: num(s.refw, 1, 1e5) ? s.refw : 0, refh: num(s.refh, 1, 1e5) ? s.refh : 0, focal35: num(s.focal35, 0, 2000) ? s.focal35 : 0, items, lost: s.items.length - items.length };
}

// ---------- working things out ----------
const results = new Map();
function refresh() {
  results.clear(); camera = null;
  if (state?.corners && !state.unsure && refSize().w && refSize().h) { // no sizes until something gives the scale
    const { width, height } = photo.image, ref = refSize();
    camera = calibrateWith(state.corners, ref, { width, height }, state.focal35, state.items);
    if (camera) for (const i of state.items) results.set(i.id, measure(camera, i));
  }
  list(); controls(); draw();
}
const trusted = () => camera && camera.misfit < 2;

/** Which way round the reference lies: its long side may be along the first side or the second. */
function turnToFit() {
  state.corners = inOrder(state.corners);
  if (!refSize().w || !refSize().h) return;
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
  const taken = [], tags = [];
  const small = live && wide < 500, W = live ? wide : c.canvas.width, H = live ? tall : c.canvas.height;
  const tag = (p, text, on, down = 0) => {
    if (!p) return;
    const [ax, ay] = T(p).map((v, n) => v + n * down), size = (small ? 14 : 16) * k;
    c.font = `700 ${size}px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
    const w = c.measureText(text).width + (small ? 10 : 14) * k, h = size * 1.5;
    if (ax < -w || ay < -h || ax > W + w || ay > H + h) return;
    // Stay on the picture, and step aside until clear of the labels already there.
    const hold = (v, half, end) => Math.max(half + 3 * k, Math.min(end - half - 3 * k, v)), clear = ([x, y]) => taken.every(q => Math.abs(q[0] - x) > (q[2] + w) / 2 || Math.abs(q[1] - y) > (q[3] + h) / 2 + 2 * k);
    const tries = [0, 1, -1, 2, -2, 3, -3, 4, -4].flatMap(n => [0, 1, -1].map(m => [hold(ax + m * (w / 2 + 12 * k), w / 2, W), hold(ay + n * (h + 3 * k), h / 2, H)])).sort((a, b) => Math.hypot(a[0] - ax, a[1] - ay) - Math.hypot(b[0] - ax, b[1] - ay));
    const [x, y] = tries.find(clear) ?? tries[0];
    taken.push([x, y, w, h]);
    tags.push({ x, y, ax, ay, w, h, text, on });
  };
  /** The labels go on last, over every line, and over the pointers from those that stepped aside. */
  const stick = () => {
    c.strokeStyle = DARK; c.lineWidth = 1.5 * k;
    for (const { x, y, ax, ay, h } of tags) if (Math.hypot(x - ax, y - ay) > h) { c.beginPath(); c.moveTo(ax, ay); c.lineTo(x, y); c.stroke(); }
    for (const { x, y, w, h, text, on } of tags) {
      c.fillStyle = on ? RED : TAPE; c.strokeStyle = DARK; c.lineWidth = 1.5 * k;
      c.beginPath(); c.roundRect ? c.roundRect(x - w / 2, y - h / 2, w, h, 4 * k) : c.rect(x - w / 2, y - h / 2, w, h); c.fill(); c.stroke();
      c.fillStyle = on ? '#fff' : DARK; c.fillText(text, x, y + 0.5 * k);
    }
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
  if (live) for (const i of state.items) if (i.points && (tool === 'move' || i.id === chosen)) for (const q of i.points) taken.push([...T(q), 14, 14]);
  // With many outlines there is only room for their numbers. The list has their sizes.
  const crowd = state.items.filter(i => i.kind === 'outline').length > 8;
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
        if (lo[0] && lo[1] && lo[2] && hi[1]) { const q = +(Math.hypot(a[0] - b[0], a[1] - b[1]) < Math.hypot(e[0] - b[0], e[1] - b[1])), word = ['Long', 'Wide']; tag(mid(lo[0], lo[1]), `${word[q]} ${value(q)}`, on); tag(mid(lo[1], lo[2]), `${word[1 - q]} ${value(1 - q)}`, on); tag(mid(lo[1], hi[1]), `High ${value(2)}`, on); }
      }
    }
    if (i.kind === 'outline') {
      c.beginPath(); for (const ring of i.rings) { ring.forEach((q, n) => n ? c.lineTo(...T(q)) : c.moveTo(...T(q))); c.closePath(); }
      c.fillStyle = 'rgba(255,207,26,.28)'; c.fill('evenodd');
      for (const ring of i.rings) line(ring, { ...style, close: true, width: 2 });
      const xs = i.rings[0].map(q => q[0]), ys = i.rings[0].map(q => q[1]);
      tag([(Math.min(...xs) + Math.max(...xs)) / 2, Math.max(...ys) + 0], crowd && !on ? i.name.match(/\d+$/)?.[0] || i.name : r ? sizes(r, 2).text : '?', on, 20 * k);
    }
    if (live && i.points && (on || tool === 'move')) i.points.forEach(q => knob(q, on));
  };
  for (const i of state.items) if (i.id !== chosen || !live) shape(i, false);
  if (live && item(chosen)) shape(item(chosen), true);
  stick();
  if (!live) return;
  if (points.length) { line([...points, ...(aim ? [aim] : [])], { dash: [6, 5] }); points.forEach(p => knob(p)); }
  if (held?.fresh && aim) knob(aim, true);
  const drag = shapeBox && boxOn(shapeBox);
  if (drag) { const [x0, y0, x1, y1] = drag.box, B = turned(V, drag.turn); line([[x0, y0], [x1, y0], [x1, y1], [x0, y1]].flatMap(([x, y], n, all) => { const [u, v] = all[(n + 1) % 4]; return Array.from({ length: 8 }, (_, s) => B.toPhoto(x + (u - x) * s / 8, y + (v - y) * s / 8)); }), { close: true, dash: [6, 5], fill: 'rgba(255,207,26,.15)' }); }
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
  const p = toPhotoPx(x, y), hand = Math.max(0.7, 1.5 / at.z), s = loose ? null : snap(photo.image, ...p, Math.min(14, 6 / at.z));
  return s?.length > 3 ? [...s, Math.max(s[2], hand)] : s || [...p, hand]; // an edge says nothing about where along it
}
const where = p => { const k = tool === 'move' ? item(chosen) : null; return camera?.view.toSurface(p[0], p[1], k?.up || 0); };

/** The box dragged from photo point p to q, as a box on the surface that is square to the photo rather than to the reference. */
function boxOn([p, q], up = 0) {
  const a = camera?.view.toSurface(p[0], p[1], up), b = camera?.view.toSurface(p[0] + 1, p[1], up);
  if (!a || !b) return null;
  const turn = Math.atan2(b[1] - a[1], b[0] - a[0]), V = turned(camera.view, turn), u = V.toSurface(p[0], p[1], up), v = V.toSurface(q[0], q[1], up);
  return v && { turn, V, box: [Math.min(u[0], v[0]), Math.min(u[1], v[1]), Math.max(u[0], v[0]), Math.max(u[1], v[1])] };
}

/** The highest number in use after a name. */
const last = stem => Math.max(0, ...state.items.map(i => i.name.startsWith(stem) ? +i.name.slice(stem.length) || 0 : 0));
function finishShape() {
  if (tool === 'area' && crossed(points)) { controls(); return say_('The side that closes it would cross another. Go on round the edge, or press Undo to take back a point.', true); }
  const kind = tool;
  const got = points; points = [];
  change(() => {
    const id = ++ids;
    state.items.push({ id, kind, name: `${NAMES[kind]} ${last(NAMES[kind]) + 1}`, points: got, up: 0, known: 0 });
    chosen = id;
  });
  const i = item(chosen), r = results.get(chosen);
  if (!r) { travel(past, []); return say_('That is beyond where the surface can be seen. Try again nearer the reference.', true); }
  say_(`${i.name}: ${sizes(r, kind === 'box' ? 3 : 1, KINDS[kind].gives[0][1]).text}.`); // read out, too
}
/** Why the last of these points cannot be the top of something standing on the foot, or ''. */
function offTop() {
  const V = camera.view, foot = points[points.length - 1 >> 1], top = points.at(-1), base = V.toSurface(foot[0], foot[1]), h = base && V.heightAt(...base, top[0], top[1]);
  if (!base) return 'The foot is beyond where the surface can be seen.';
  const middle = tool === 'box' ? 'the middle bottom corner' : 'the foot', up = h > 0 && V.toPhoto(...base, h);
  if (!up) return `The top has to be above ${middle}. Press the top again.`;
  return Math.hypot(up[0] - top[0], up[1] - top[1]) > Math.max(12 / at.z, 0.3 * Math.hypot(foot[0] - top[0], foot[1] - top[1])) ? `That is not straight above ${middle}. Press the top again.` : '';
}
function place(p) {
  const k = KINDS[tool];
  message = '';
  if (!inPhoto(p)) return;
  if (tool === 'area' && points.length >= 3 && Math.hypot(points[0][0] - p[0], points[0][1] - p[1]) * at.z < 16) return finishShape();
  if (points.length && Math.hypot(points.at(-1)[0] - p[0], points.at(-1)[1] - p[1]) * at.z < 4) return;
  if (tool === 'area' && points.slice(0, -2).some((q, i) => crosses(q, points[i + 1], points.at(-1), p))) { controls(); draw(); return say_('That side would cross another. Go round the edge in order.', true); }
  points.push(p);
  if (points.length === k.most) {
    const why = k.stands && offTop();
    if (!why) return finishShape();
    points.pop(); say_(why, true);
  }
  controls(); draw();
}

/** Trace what is in the box, from photo points. The box is where the thing appears, so it is taken at the height of its top. */
async function traceBox({ box, up = 0, marks = [], mine, others = [] }) {
  const on = boxOn(box, up), put = p => on.V.toSurface(p[0], p[1], up), v = camera?.view;
  if (!on) return null;
  const found = await ask('trace', v.p, v.size, on.turn, on.box, { up, marks: marks.flatMap(m => { const s = put(m); return s ? [[...s, m[2]]] : []; }), mine: mine && put(mine), others: mine ? others.map(put).filter(Boolean) : [] });
  return found;
}
/** Run a slow job with the page showing that it is busy. */
async function slowly(text, work) {
  const keep = document.activeElement?.dataset?.keep;
  busy++; controls(); say_(text);
  try { return await work(); } catch (e) { say_(`That did not work: ${e.message}`, true); return null; } finally {
    busy--; lock();
    if (keep && document.activeElement === document.body) document.querySelector(`[data-keep="${keep}"]`)?.focus({ preventScroll: true });
    while (held?.before) await new Promise(r => setTimeout(r, 50)); // do not cut into a drag
  }
}
async function newOutline(box) {
  const mine = photo, found = await slowly('Finding the outline…', () => traceBox({ box }));
  if (photo !== mine) return;
  if (!found) { controls(); return say_('Nothing in that box stands out from what it is lying on. Try a tighter box, or a plainer background.', true); }
  change(() => { const id = ++ids; state.items.push({ id, kind: 'outline', name: `Outline ${last('Outline') + 1}`, ...found, box, marks: [], up: 0, told: false, known: 0, room: 0 }); chosen = id; });
  const { V, box: b } = boxOn(box), close = 0.012 * Math.max(b[2] - b[0], b[3] - b[1]), ring = found.rings[0], cut = ring.filter(q => { const s = V.toSurface(q[0], q[1]); return !s || Math.min(s[0] - b[0], s[1] - b[1], b[2] - s[0], b[3] - s[1]) < close; }).length > 0.02 * ring.length;
  if (cut) say_('It runs right to the edge of your box, so part of it may be cut off. If so, press Undo and drag a bigger box.', true);
  else say_('Traced. Now type how thick it is, or it will come out a little too big.');
}
/** Trace again with something changed. One at a time, so that each starts from what the last one left. */
let line = Promise.resolve();
const retrace = (id, edit) => line = line.then(() => redo(id, edit));
async function redo(id, edit) {
  const i = item(id);
  if (!i) return;
  const was = i.rings, next = { up: i.up, marks: i.marks, ...edit(i) }, mine = photo, found = await slowly('Finding the outline…', () => traceBox({ ...i, ...next }));
  if (photo !== mine || item(id)?.rings !== was) return controls();
  if (!found) { controls(); return say_('That left nothing to trace, so the outline is unchanged.', true); }
  change(() => Object.assign(item(id), next, found));
  if (results.get(id)) say_(`${item(id).name}: ${sizes(results.get(id), 2).text}.`);
}

/** Trace everything else in the photo that looks like this one. */
let halt = false;
async function findOthers(id) {
  const i = { ...item(id) }, mine = photo, on = boxOn(i.box, i.up), v = camera.view, got = [], round = r => r.reduce((s, p) => [s[0] + p[0] / r.length, s[1] + p[1] / r.length], [0, 0]);
  const has = (ring, [x, y]) => ring.reduce((on, a, n) => { const b = ring[(n + 1) % ring.length]; return a[1] > y !== b[1] > y && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0] ? !on : on; }, false);
  halt = false; $('stop').hidden = false;
  const clumps = await slowly('Looking for others like it…', async () => {
    const small = Math.max(refSize().w, refSize().h) < 160, taken = [...state.items.flatMap(q => q.rings ? [q.rings[0]] : []), ...(small ? [state.corners] : [])]; // things may lie on a sheet, but not on a card
    const { spots, clumps } = await ask('alike', v.p, v.size, on.turn, { rings: i.rings, up: i.up }, taken, state.corners);
    const flat = p => on.V.toPhoto(p[0], p[1], i.up);
    for (const [n, s] of spots.slice(0, 200).entries()) {
      if (halt || photo !== mine) break;
      say_(`Tracing ${n + 1} of ${spots.length}.`);
      const shape = { mine: s.mine && flat(s.mine), others: s.mine ? s.others.map(flat) : [] }, found = await ask('trace', v.p, v.size, on.turn, s.box, { up: i.up, mine: s.mine, others: s.others });
      if (found && !got.some(g => has(g.rings[0], round(found.rings[0])))) got.push({ ...shape, ...found, box: around(found.rings[0], i.up) });
    }
    return clumps;
  });
  $('stop').hidden = true;
  if (photo !== mine || clumps === null || !item(id)) return controls();
  if (item(id).up !== i.up || item(id).rings !== i.rings) { controls(); return say_('The outline changed while looking, so nothing was added. Press Find others like it again.', true); }
  const rest = clumps ? ` ${clumps === 1 ? 'One pile was' : `${clumps} piles were`} too tangled to tell apart, so drag a box round each thing in it.` : '';
  if (!got.length) { controls(); return say_(`Nothing else like it was found.${rest}`); }
  const stem = i.name.replace(/\s*\d+$/, '') || 'Outline';
  change(() => {
    let n = Math.max(1, last(stem));
    for (const g of got) state.items.push({ id: ++ids, kind: 'outline', name: `${stem} ${++n}`, marks: [], up: i.up, told: i.told, known: 0, room: i.room, ...g });
  });
  say_(`Found ${got.length} more.${rest} Delete any that do not belong.`);
}
/** Two photo points for a box with a little space round a traced ring. */
function around(ring, up) {
  const { V } = boxOn([ring[0], ring[0]], up), mm = ring.map(p => V.toSurface(p[0], p[1], up)), xs = mm.map(p => p[0]), ys = mm.map(p => p[1]), x = [Math.min(...xs), Math.max(...xs)], y = [Math.min(...ys), Math.max(...ys)], pad = 0.1 * Math.max(x[1] - x[0], y[1] - y[0]);
  return [V.toPhoto(x[0] - pad, y[0] - pad, up), V.toPhoto(x[1] + pad, y[1] + pad, up)];
}

// ---------- pointer ----------
/** Drop whatever is half done, and put back what it had moved. */
function letGo() {
  if (held?.before) state = held.before;
  held = null; shapeBox = null; aim = null; magnify(null);
}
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
    letGo(); refresh();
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
  if (tool === 'outline' || tool === 'flat') { held = { box: toPhotoPx(...s) }; return; }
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
  if (!held || held.key) { if (points.length && !held) { aim = toPhotoPx(...s); draw(); } board.style.cursor = tool !== 'move' || mark ? 'crosshair' : state && grab(s) ? 'move' : 'grab'; return; }
  if (held.pan) { at.x += s[0] - held.pan[0]; at.y += s[1] - held.pan[1]; held.pan = s; fitted = false; return draw(); }
  if (held.box) { shapeBox = [held.box, toPhotoPx(...s)]; return draw(); }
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
  if (e.type === 'pointercancel') { letGo(); return refresh(); }
  const h = held, s = spot(e); held = null; magnify(null);
  if (!h || h.key || !photo) return;
  if (h.mark) return void addMark(toPhotoPx(...s));
  if (h.fresh) { aim = null; return place(settlePoint(...s, e.altKey)); }
  if (h.box) {
    const q = shapeBox; shapeBox = null; draw();
    if (!q || !camera) return;
    if (Math.hypot(q[0][0] - q[1][0], q[0][1] - q[1][1]) * at.z < 20) return say_('Press at one corner of the box and drag to the opposite one.');
    return tool === 'flat' ? flatCopy(q) : newOutline(q);
  }
  if (h.from) { if (Math.hypot(s[0] - h.from[0], s[1] - h.from[1]) < 5) { chosen = under(s)?.id || 0; refresh(); } return; }
  if (!h.moved) return refresh();
  const now = state; state = h.before;
  change(() => {
    state = now;
    if (h.id) { const i = item(h.id); i.points = i.points.map((q, n) => n === h.n && inPhoto(q) ? settlePoint(...s, e.altKey) : q); }
    else {
      state.guess = -1;
      if (!allPlaced()) return;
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
let pinched = 1; // Safari on a Mac tells of a pinch on the trackpad in its own way
board.addEventListener('gesturestart', e => { e.preventDefault(); pinched = 1; });
board.addEventListener('gesturechange', e => { e.preventDefault(); if (photo && !fingers.size) { fitted = false; zoomBy(e.scale / pinched, ...spot(e)); pinched = e.scale; } });
board.addEventListener('dblclick', () => { if (tool === 'area' && points.length >= 3) finishShape(); });

function addMark(p) {
  const i = item(mark.id);
  const spot = [p[0], p[1], mark.keep];
  if (i) retrace(i.id, now => ({ marks: [...now.marks, spot] }));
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
      if (h.id && !item(h.id)) return;
      return change(() => { if (h.id) { const i = item(h.id); i.points = i.points.map((q, n) => n === h.n ? settlePoint(...s, e.altKey) : q); } else { state.corners = state.corners.map((q, n) => n === h.corner ? settlePoint(...s, true) : q); state.guess = -1; if (allPlaced()) turnToFit(); } });
    }
    if (!trusted()) return say_('Set the scale first: put the four corners on the card or paper.', true);
    if (tool === 'outline' || tool === 'flat') {
      if (!points.length) { points = [aim]; return say_('Now move to the opposite corner and press Enter.'); }
      const q = [points[0], aim]; points = [];
      return tool === 'flat' ? flatCopy(q) : newOutline(q);
    }
    place(settlePoint(...s, e.altKey));
  }
});
board.addEventListener('focus', () => {
  if (!photo || !board.matches(':focus-visible')) return;
  keyed = true; aim ||= toPhotoPx(wide / 2, tall / 2); magnify(aim, toScreen(aim)); draw();
  say_('Arrow keys move the aim, with Shift to go faster. Enter places a point.');
});
board.addEventListener('blur', () => { if (keyed) { magnify(null); keyed = false; aim = null; held = null; draw(); } });
addEventListener('keydown', e => {
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && !/checkbox|file/.test(e.target.type);
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); e.shiftKey ? travel(future, past) : travel(past, future); }
  else if (e.key === 'Escape') { halt = true; if (points.length || mark || held) { letGo(); points = []; mark = null; message = ''; refresh(); } else setTool('move'); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && !typing && item(chosen)) { e.preventDefault(); remove(chosen); }
});
function remove(id) {
  const n = state.items.findIndex(i => i.id === id);
  change(() => { state.items = state.items.filter(i => i.id !== id); chosen = 0; mark = null; held = null; });
  const next = state.items[Math.min(n, state.items.length - 1)]; // keep the keyboard's place
  if (document.activeElement === document.body) (next ? document.querySelector(`[data-keep="pick${next.id}"]`) : board).focus({ preventScroll: true });
}

// ---------- panel ----------
let message = '', messageBad = false;
function say_(text, bad = false) { message = text; messageBad = bad; $('hint').textContent = text; }
function setTool(name) { tool = name; if (name !== 'move') checked = true; points = []; mark = null; aim = null; message = ''; if (name !== 'move') chosen = 0; refresh(); }

const inUnit = v => v ? String(+(v / UNITS[unit].mm).toPrecision(v / UNITS[unit].mm < 1 ? 3 : 5)) : '';
function controls() {
  for (const b of $('tools').children) { b.setAttribute('aria-pressed', b.dataset.tool === tool); b.disabled = !state?.corners; }
  $('undo').disabled = !past.length && !points.length; $('redo').disabled = !future.length;
  $('done').hidden = !(tool === 'area' && points.length >= 3);
  $('next').hidden = $('wrong').hidden = !(state?.guess >= 0); if (checked || busy || points.length || state?.items.length) $('wrong').hidden = true;
  $('picture').disabled = !camera; $('table').disabled = ![...results.values()].some(Boolean);
  $('ref').disabled = !state?.corners; $('custom').hidden = state?.ref !== 'other';
  if (state) { $('ref').value = state.ref; for (const id of ['refw', 'refh']) if (document.activeElement !== $(id)) $(id).value = inUnit(state[id]); $('refunit').textContent = UNITS[unit].name; }
  if (!busy && !messageBad) $('hint').textContent = mark ? (mark.keep ? 'Press a place that should be part of it.' : 'Press a place that should not be part of it.') : message || (state?.unsure ? NO_REF : !checked && trusted() && tool === 'move' ? `Sizes come from the yellow frame, taken as ${refName()}. If that is right, pick a tool.` : TOOLS[tool][Math.min(TOOLS[tool].length - 1, 2 + points.length)]);
  if (!busy) { message = ''; messageBad = false; }
  lock();
  const fit = $('fit'); fit.className = '';
  if (!state?.corners) fit.textContent = photo ? '' : 'Open a photo to begin.';
  else if (!refSize().w || !refSize().h) fit.textContent = 'Type how wide and how high it is.';
  else if (state.unsure) fit.textContent = `Drag ${state.unsure.length === 4 ? 'the four corners' : `the other ${state.unsure.length === 1 ? 'corner' : `${state.unsure.length} corners`}`} onto your card or paper.`;
  else if (!camera) { fit.textContent = 'Those four corners do not make a rectangle seen from any angle. Drag them onto the reference.'; fit.className = 'bad'; }
  else if (camera.misfit >= 2) { fit.textContent = `The corners do not match ${refName()}. Check where they are, and that the right kind is chosen. If both are right, the photo may have been cropped: use the original.`; fit.className = 'bad'; }
  else {
    const lean = camera.view.tilt, odd = camera.odd?.map(item) || [], given = state.items.filter(i => i.known > 0).length - odd.length;
    // Two likely rectangles: say so, rather than let a wrong one pass for the scale.
    const rival = state.guess >= 0 && guesses.some((g, n) => n !== state.guess && g.score > guesses[state.guess].score - 0.12);
    fit.textContent = `${rival ? 'Check that the yellow corners are on your card or paper, as something else here looks like one too. ' : ''}The yellow frame is taken as ${refName()}, seen ${lean < 8 ? 'from almost straight above' : `leaning ${lean.toFixed(0)}° from straight above`}.${state.ref === 'a4' ? ' A5 and A3 are the same shape, so say if it is one of those.' : ''}${given ? ` Also using ${given} length${given > 1 ? 's' : ''} you gave.` : ''}${lean > 60 ? ' That is a very low angle, so expect a wide ±.' : ''}`;
    if (odd.length) { fit.textContent = `${odd.map(i => `The ${say(i.known, 0, 1, unit).value} ${UNITS[unit].name} you gave for ${i.name}`).join(', and ')} ${odd.length > 1 ? 'do' : 'does'} not fit ${refName()}, so ${odd.length > 1 ? 'they are' : 'it is'} left out. Check that number, and that the yellow frame is on the right thing.`; fit.className = 'bad'; }
  }
}

// Drawing the list afresh must not pull a button out from under the press that is on its way to it, take
// the keyboard's place while it moves from one field to the next, or lose what is half typed.
let pressing = 0, leaving = false, later = false;
const again = () => { if (later) list(); };
addEventListener('pointerdown', e => { clearTimeout(pressing); pressing = $('items').contains(e.target) ? -1 : 0; }, true);
for (const up of ['pointerup', 'pointercancel']) addEventListener(up, () => { if (pressing) pressing = setTimeout(() => { pressing = 0; again(); }, 500); }); // on a phone the click comes well after
addEventListener('click', () => { if (pressing) { clearTimeout(pressing); pressing = 0; setTimeout(again); } });
$('items').addEventListener('focusout', () => setTimeout(again));
/** Buttons that have to wait for a slow job. */
const lock = () => { for (const b of $('items').querySelectorAll('[data-waits]')) b.disabled = !!busy; };
function list() {
  const focus = document.activeElement, typing = $('items').contains(focus) && focus.tagName === 'INPUT' && focus.value !== focus.defaultValue;
  later = !!pressing || leaving || typing;
  if (later) return;
  const items = state?.items || [], keep = focus?.dataset?.keep;
  $('empty').hidden = items.length > 0;
  const many = items.filter(i => i.kind === 'outline' && results.get(i.id)).map(i => results.get(i.id).values), tally = $('tally');
  tally.hidden = many.length < 3;
  if (many.length > 2) {
    const span = n => { const v = many.map(q => q[n]), f = x => say(x, 0.004 * x, 1, unit).value; return `${f(v.reduce((a, b) => a + b) / v.length)} (${f(Math.min(...v))} to ${f(Math.max(...v))})`; }, all = many.reduce((s, q) => s + q[2], 0);
    tally.textContent = `${many.length} outlines. On average ${span(0)} ${UNITS[unit].name} long and ${span(1)} wide. They cover ${say(all, 0.004 * all, 2, unit).value} ${UNITS[unit].name}² in all.`;
  }
  $('items').replaceChildren(...items.map(i => {
    const r = results.get(i.id), on = i.id === chosen, gives = i.kind === 'outline' ? [['long', 1], ['wide', 1], ['area', 2]] : KINDS[i.kind].gives;
    const texts = gives.map(([, power], n) => r ? say(r.values[n], r.sds[n], power, unit) : null), both = i.kind === 'outline', first = r && sizes(r, i.kind === 'box' ? 3 : both ? 2 : 1, gives[0][1]);
    const li = el('li', { className: on ? 'on' : '' });
    const size = el('span', { className: 'size' });
    if (first) size.append(`${first.value} `, el('small', { textContent: `± ${first.doubt} ${first.unit}` })); else size.textContent = camera ? 'Does not work out' : 'No scale yet';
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
      const input = el('input', { type: wide ? 'text' : 'number', defaultValue: value, id: `f${i.id}${label[0]}` }); input.dataset.keep = input.id;
      if (!wide) { input.min = 0; input.step = 'any'; input.inputMode = 'decimal'; }
      input.onchange = () => { const v = wide ? plain(input.value) : Math.max(0, parseFloat(input.value) || 0); input.defaultValue = input.value; leaving = true; set(v); leaving = false; setTimeout(again); };
      more.append(el('label', { className: wide ? 'wide' : '' }, label, input));
    };
    const u = UNITS[unit], round = inUnit, shape = both || i.kind === 'area';
    field('Name', i.name, v => change(() => { item(i.id).name = v || i.name; }), true);
    field(both ? `How thick it is, ${u.name}` : `Raised above the surface, ${u.name}`, round(i.up) || (i.told ? '0' : ''), v => both ? retrace(i.id, () => ({ up: v * u.mm, told: true })) : change(() => { item(i.id).up = v * u.mm; }));
    if (KINDS[i.kind]?.one) field(`Known true size, ${u.name}`, round(i.known), v => change(() => { item(i.id).known = v * u.mm; }));
    if (shape && camera) field(`Room to leave round it when cut, ${u.name}`, round(i.room), v => change(() => { item(i.id).room = Math.min(v * u.mm, 1e4); }));
    const waits = (b, keep) => { b.dataset.waits = ''; b.dataset.keep = keep; return b; };
    if (both && r) {
      const others = waits(el('button', { textContent: 'Find others like it', onclick: () => findOthers(i.id) }), 'others');
      const toggle = (keep, text) => { const b = el('button', { textContent: text, onclick: () => { mark = mark?.keep === keep ? null : { id: i.id, keep }; tool = 'move'; refresh(); if (mark) $('stage').scrollIntoView({ block: 'nearest' }); } }); b.setAttribute('aria-pressed', mark?.keep === keep); return waits(b, `mark${keep}`); };
      more.append(el('div', { className: 'row' }, toggle(1, 'Add a missed bit'), toggle(0, 'Take a bit out'), others));
    }
    if (shape && r) {
      const out = (name, text, make) => waits(el('button', { textContent: text, onclick: () => { try { save(make(drawn(i)), `${slug(i.name)}.${name}`, i.room ? ` It has ${inUnit(i.room)} ${u.name} of room all round.` : ''); } catch (e) { say_(e.message, true); } } }), name);
      const kinds = [out('pdf', 'Full-size print', printed), out('svg', 'SVG', q => new Blob([toSvg(q)], { type: 'image/svg+xml' })), out('dxf', 'DXF', q => new Blob([toDxf(q)], { type: 'image/vnd.dxf' }))];
      if (both) kinds.push(out('stl', 'STL', q => new Blob([toStl(q, i.up || 3)], { type: 'model/stl' })));
      more.append(el('div', { className: 'row' }, ...kinds), el('p', { textContent: `The print is a PDF, over several sheets if need be. SVG and DXF are for cutters and drawing programs.${both ? ` STL is for 3-D printing, ${i.up ? 'as thick as you said' : '3 mm thick unless you say how thick it is'}.` : ''}` }));
    }
    more.append(el('div', { className: 'row' }, bin)); li.append(more);
    return li;
  }));
  lock();
  if (keep) { const to = document.querySelector(`[data-keep="${keep}"]`); to?.focus({ preventScroll: true }); to?.select?.(); }
}
/** The edge of an outline or area as lines and arcs in mm, its long side level, with any room asked for. */
function drawn(i) {
  const start = i.rings ? i.rings[0][0] : i.points[0], { V } = boxOn([start, start], i.up);
  let rings = surfaceRings({ view: V }, i.rings ? i : { ...i, rings: [i.points] });
  // Of the two ways round that are level, take the one nearer to how it looks in the photo.
  const long = tightBox(rings[0])[2], turn = long - Math.PI * Math.round(long / Math.PI), c = Math.cos(turn), s = Math.sin(turn);
  rings = rings.map(r => r.map(([x, y]) => [x * c + y * s, y * c - x * s]));
  const shapes = i.rings ? rings.map(r => simplify(r, 0.45 * i.grain)) : [{ path: rings[0].map(p => [...p, 0]) }];
  return i.room ? grow(shapes, i.room) : shapes;
}
function printed(shapes) {
  const inches = unit === 'in' || unit === 'ft', { file, sheets } = toPdf(shapes, inches ? [215.9, 279.4] : [210, 297], inches);
  return Object.assign(new Blob([file], { type: 'application/pdf' }), { note: sheets > 1 ? ` ${sheets} sheets, to trim along the dashed lines and tape together.` : ' One sheet.' });
}

// ---------- saving ----------
const slug = s => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'giveortake';
function save(blob, name, note = '') {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  say_(`Saved ${name}.${blob.note || ''}${note}`);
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
  const cell = s => { s = String(s); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [['Name', 'What', 'Size', 'Plus or minus', 'Unit']];
  for (const i of state.items) {
    const r = results.get(i.id), gives = i.kind === 'outline' ? [['long', 1], ['wide', 1], ['area', 2]] : KINDS[i.kind].gives;
    if (r) gives.forEach(([part, power], n) => { const t = say(r.values[n], r.sds[n], power, unit); rows.push([i.name, PARTS[part], t.value.replace(/,/g, ''), t.doubt.replace(/,/g, ''), t.unit]); });
  }
  save(new Blob(['\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' }), 'sizes.csv');
}

async function flatCopy(drag) {
  const on = boxOn(drag);
  if (!on) return say_('That is beyond where the surface can be seen.', true);
  const { box: b, turn, V: v } = on, w = b[2] - b[0], h = b[3] - b[1], m = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  // As sharp as the photo is there, up to 300 dots an inch and the 16 megapixels that phones allow.
  const p = v.toPhoto(...m), q = v.toPhoto(m[0] + 1, m[1]), r = v.toPhoto(m[0], m[1] + 1);
  if (!p || !q || !r) return;
  const density = Math.min(300 / 25.4, 1.2 * Math.max(Math.hypot(q[0] - p[0], q[1] - p[1]), Math.hypot(r[0] - p[0], r[1] - p[1])), Math.sqrt(16e6 / (w * h)), 8000 / Math.max(w, h));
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
$('unit').onchange = () => { const told = $('hint').textContent === sampleSaid; unit = $('unit').value; try { localStorage.setItem('unit', unit); } catch { /* not remembered, that is all */ } refresh(); if (told) aboutSample(); };
$('ref').onchange = () => { change(() => { state.ref = $('ref').value; turnToFit(); }); if (state.ref === 'other' && !state.refw) $('refw').focus(); };
for (const id of ['refw', 'refh']) $(id).onchange = () => { const v = parseFloat($(id).value) * UNITS[unit].mm; if (v >= 1 && v <= 1e5) change(() => { state[id] = v; turnToFit(); }); else controls(); };
$('next').onclick = $('wrong').onclick = () => { checked = false; change(() => { const n = (state.guess ?? -1) + 1; n < guesses.length ? useGuess(n) : own(); }); };
$('done').onclick = finishShape; $('stop').onclick = () => { halt = true; };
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
addEventListener('beforeunload', e => { if (unsaved && state?.items.length) { e.preventDefault(); e.returnValue = true; } });

// A tape measure along the top, because it is that sort of page.
let tape = '';
for (let i = 0; i < 260; i++) tape += `<path d="M${i * 10 + 4.5} 34V${i % 10 ? i % 5 ? 24 : 18 : 10}" stroke="#181712" stroke-width="${i % 10 ? 1 : 1.6}"/>` + (i && i % 10 === 0 ? `<text x="${i * 10 + 9}" y="17">${i / 10}</text>` : '');
$('tape').innerHTML = tape;

refresh();
let sampleSaid = null;
function aboutSample() {
  const s = v => (v / UNITS[unit].mm).toPrecision(v / UNITS[unit].mm < 10 ? 3 : 4).replace(/\.0+$/, '');
  say_(sampleSaid = `This photo is a drawing, so its true sizes are known: the parcel is ${s(82)} × ${s(56)} × ${s(42)} ${UNITS[unit].name} and the washer ${s(48)} ${UNITS[unit].name} across. Try a tool, or use a photo of your own.`);
}
fetch(SAMPLE.photo).then(r => r.blob()).then(b => open(b, SAMPLE.state)).then(() => { if (state && !past.length) aboutSample(); });
