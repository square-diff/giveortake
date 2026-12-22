import test from 'node:test';
import assert from 'node:assert/strict';
import { calibrate, REFERENCES } from '../src/camera.js';
import { findReference, bestReference, snap } from '../src/detect.js';
import { cut } from '../src/cut.js';
import { trace, loops, ringArea, evenly } from '../src/trace.js';
import { alike } from '../src/alike.js';
import { simplify, flatten, toSvg, toDxf, toStl, toPdf, grow, triangles } from '../src/outline.js';
import { calibrateWith, measure, say, tightBox, advice, crossed } from '../src/measure.js';
import { focalLength, setScale, pack, unpack } from '../src/file.js';
import { render, lookAt, random } from './scene.mjs';
import { SHAPES } from './shapes.mjs';

const size = { width: 1200, height: 900 }, focal = 900;
const near = (got, want, by, what = '') => assert.ok(Math.abs(got - want) <= by, `${what} ${got} should be within ${by} of ${want}`);
const seen = (camera, { w, h }) => [[0, 0], [w, 0], [w, h], [0, h]].map(p => [...camera.toPhoto(...p), 0.3]);

test('a camera is recovered from four exact corners, from above and from low down', () => {
  for (const tilt of [0, 3, 25, 55, 70]) for (const turn of [0, 40, 90, 180]) {
    const true_ = lookAt({ at: [60, 40], far: 500, tilt, turn, focal, size });
    const got = calibrate(seen(true_, REFERENCES.card), REFERENCES.card, size, { focal35: focal / 1500 * 43.27 });
    assert.ok(got && got.misfit < 0.2, `tilt ${tilt} turn ${turn} misfit ${got?.misfit}`);
    const a = true_.toPhoto(-20, 100), b = true_.toPhoto(150, -10), m = measure(got, { kind: 'length', points: [[...a, 0.5], [...b, 0.5]] });
    near(m.values[0], Math.hypot(170, 110), Math.max(2 * m.sds[0], 0.5), `tilt ${tilt} turn ${turn}`);
  }
});

test('the wrong reference does not fit, and the right one is told apart', () => {
  const c = lookAt({ at: [140, 100], far: 700, tilt: 30, turn: 10, focal, size }), refs = ['card', 'a4', 'letter'].map(key => ({ key, ...REFERENCES[key] }));
  for (const key of ['a4', 'letter']) assert.equal(bestReference(seen(c, REFERENCES[key]), size, { focal35: 26, refs }).ref, key);
  assert.ok(calibrate(seen(c, REFERENCES.a4), REFERENCES.dollar, size).misfit > 5);
});

test('heights, boxes, circles, angles and areas come out right', () => {
  const c = lookAt({ at: [60, 40], far: 520, tilt: 40, focal, size }), cam = calibrateWith(seen(c, REFERENCES.card), REFERENCES.card, size, focal / 1500 * 43.27, []);
  const p = (x, y, up = 0) => [...c.toPhoto(x, y, up), 0.5], check = (item, ...want) => { const m = measure(cam, item); want.forEach((w, k) => near(m.values[k], w, 2.5 * m.sds[k], `${item.kind} ${k}`)); };
  check({ kind: 'height', points: [p(100, 60), p(100, 60, 80)] }, 80);
  check({ kind: 'box', points: [p(0, 90), p(70, 90), p(70, 50), p(70, 90, 55)] }, 70, 40, 55, 70 * 40 * 55);
  check({ kind: 'circle', points: [0.2, 2.2, 4.5].map(a => p(120 + 30 * Math.cos(a), 30 * Math.sin(a))) }, 60);
  check({ kind: 'angle', points: [p(0, 80), p(0, 0), p(60, 60)] }, 45);
  check({ kind: 'area', points: [p(0, 0), p(100, 0), p(100, 50), p(0, 50)] }, 5000, 300);
  check({ kind: 'length', up: 30, points: [p(10, 10, 30), p(110, 10, 30)] }, 100);
});

test('nothing is measured beyond the horizon', () => {
  const c = lookAt({ at: [40, 25], far: 300, tilt: 80, focal, size }), cam = calibrateWith(seen(c, REFERENCES.card), REFERENCES.card, size, focal / 1500 * 43.27, []);
  assert.ok(cam);
  assert.equal(measure(cam, { kind: 'length', points: [[600, 2, 1], [600, 850, 1]] }), null);
});

test('a known length sharpens the others', () => {
  const c = lookAt({ at: [300, 200], far: 1500, tilt: 35, focal, size }), corners = seen(c, REFERENCES.card).map(([u, v, s], i) => [u + [0.4, -0.3, 0.3, -0.4][i], v + 0.3 * (i % 2), s]);
  const bar = (a, b) => ({ kind: 'length', points: [[...c.toPhoto(...a), 0.5], [...c.toPhoto(...b), 0.5]] }), far = bar([500, 0], [500, 400]);
  const before = measure(calibrateWith(corners, REFERENCES.card, size, 0, []), far), after = measure(calibrateWith(corners, REFERENCES.card, size, 0, [{ ...bar([100, 350], [600, 350]), known: 500 }]), far);
  assert.ok(after.sds[0] < 0.8 * before.sds[0], `${after.sds[0]} against ${before.sds[0]}`);
  near(after.values[0], 400, 2.5 * after.sds[0]);
  assert.match(advice(before, far), /distance from the reference/);
});

test('a card is found in a photo, and its corners to a fraction of a pixel', () => {
  const camera = lookAt({ at: [70, 30], far: 300, tilt: 25, turn: 15, focal, size });
  const image = render({ camera, surface: 'wood', seed: 3, sheets: [{ x: 0, y: 0, w: 85.6, h: 53.98, round: 3.18, colour: [40, 70, 150], print: 'card' }, { x: 120, y: -30, angle: 0.5, w: 20, h: 60, colour: [200, 60, 60] }] });
  const [best] = findReference(image);
  assert.equal(best.ref, 'card');
  for (const q of seen(camera, REFERENCES.card)) assert.ok(Math.min(...best.corners.map(c => Math.hypot(c[0] - q[0], c[1] - q[1]))) < 0.6);
  const [u, v] = camera.toPhoto(40, 0), s = snap(image, u + 1, v + 4, 9);
  near(s[1], v, 1, 'snapped to the edge');
  assert.equal(snap(image, ...camera.toPhoto(40, 38), 3), null);
});

test('an empty table gives no card', () => {
  for (const g of findReference(render({ camera: lookAt({ far: 400, focal, size }), surface: 'stone', seed: 8, over: 1 }))) assert.ok(g.score < 0.6, `claimed something with score ${g.score}`);
});

test('the cut is the cheapest there is', () => {
  const r = random(5), w = 4, h = 3, n = w * h;
  for (let t = 0; t < 60; t++) {
    const pull = Float32Array.from({ length: n }, () => Math.round(r.between(-9, 9))), keep = pull.slice(), L = new Map();
    const cost = m => { let s = 0; for (let i = 0; i < n; i++) s += m[i] ? Math.max(0, -keep[i]) : Math.max(0, keep[i]); for (const [i, j, c] of L.values()) if (m[i] !== m[j]) s += c; return s; };
    const got = cut(w, h, pull, (i, dx, dy) => { const c = Math.floor(r() * 6); L.set(`${i},${dx},${dy}`, [i, i + dx + dy * w, c]); return c; });
    let best = Infinity;
    for (let b = 0; b < 1 << n; b++) best = Math.min(best, cost(Array.from({ length: n }, (_, i) => b >> i & 1)));
    assert.equal(cost(got), best);
  }
});

test('loops close, even round shapes that touch the edge or only meet at a point', () => {
  const r = random(9);
  for (let t = 0; t < 40; t++) { const m = Uint8Array.from({ length: 400 }, () => +(r() < 0.6)); for (const l of loops(m, 20, 20)) l.forEach((p, i) => { const q = l[(i + 1) % l.length]; assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) < 1.5); }); }
  assert.ok(ringArea(loops(new Uint8Array(100).fill(1), 10, 10)[0]) > 60);
});

test('a traced part keeps its size, its holes and its simple shape', () => {
  const camera = lookAt({ far: 300, tilt: 6, focal, size }), rings = SHAPES.plate.shapes.map(s => flatten(s, 0.01));
  const image = render({ camera, surface: 'pale', seed: 4, things: [{ rings, up: 1, colour: [50, 70, 120] }] });
  const got = trace(image, camera, [-48, -28, 48, 28], { up: 1 });
  assert.equal(got.rings.length, 3);
  const mm = got.rings.map(q => q.map(p => camera.toSurface(...p, 1))), [long, wide] = tightBox(mm[0]);
  near(long, 80, 0.7, 'long'); near(wide, 40, 0.7, 'wide');
  const shapes = mm.map(q => simplify(q, 0.45 * got.grain));
  assert.ok(shapes[0].path.length <= 10, `${shapes[0].path.length} pieces`);
  for (const s of shapes.slice(1)) near(s.circle[2], 4, 0.4, 'hole');
  assert.equal(trace(image, camera, [500, 500, 501, 501]), null);
});

test('lines and arcs fit exactly when the points are exact', () => {
  for (const [name, { shapes }] of Object.entries(SHAPES)) for (const s of shapes) {
    const dense = flatten(s, 0.0005), per = dense.reduce((t, p, i) => { const q = dense[(i + 1) % dense.length]; return t + Math.hypot(q[0] - p[0], q[1] - p[1]); }, 0), ring = [];
    let left = 0;
    dense.forEach((p, i) => { const q = dense[(i + 1) % dense.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]); for (; left < l; left += per / 300) ring.push([p[0] + (q[0] - p[0]) * left / l, p[1] + (q[1] - p[1]) * left / l]); left -= l; });
    const got = simplify(ring, 0.05);
    near(Math.abs(ringArea(flatten(got, 0.001))), Math.abs(ringArea(dense)), 0.004 * Math.abs(ringArea(dense)), name);
    if (s.circle) assert.ok(got.circle, name); else assert.ok(got.path.length <= s.path.length + 3, `${name}: ${got.path.length} pieces for ${s.path.length}`);
  }
});

test('SVG, DXF and STL describe the same shape', () => {
  const { shapes } = SHAPES.plate, want = 80 * 40 - (4 - Math.PI) * 25 - 2 * Math.PI * 16;
  const svg = toSvg(shapes);
  assert.match(svg, /width="84mm" height="44mm" viewBox="0 0 84 44"/);
  assert.equal(svg.match(/A5 5 0 0 1/g).length, 4);
  const dxf = toDxf(shapes).split('\n'), pairs = dxf.flatMap((v, i) => i % 2 ? [] : [[+v, dxf[i + 1]]]);
  assert.equal(pairs.filter(([c, v]) => c === 0 && v === 'CIRCLE').length, 2);
  const at = c => pairs.filter(([k, v], i) => k === c && pairs.slice(0, i).findLast(q => q[0] === 0)[1] === 'VERTEX').map(q => +q[1]), xs = at(10), ys = at(20), bulge = at(42);
  const path = xs.map((x, i) => [x, ys[i], bulge[i]]);
  near(Math.abs(ringArea(flatten({ path }, 0.001))), 80 * 40 - (4 - Math.PI) * 25, 0.5, 'DXF area');
  const stl = toStl(shapes, 5), v = new DataView(stl.buffer), n = v.getUint32(80, true), edges = new Map();
  assert.equal(stl.length, 84 + 50 * n);
  let volume = 0;
  for (let i = 0; i < n; i++) {
    const p = [0, 1, 2].map(k => [0, 1, 2].map(c => v.getFloat32(96 + 50 * i + 12 * k + 4 * c, true))), [a, b, c] = p;
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    p.forEach((q, k) => { const e = [q.join(), p[(k + 1) % 3].join()], back = `${e[1]}|${e[0]}`; edges.get(back) ? edges.set(back, edges.get(back) - 1) : edges.set(e.join('|'), (edges.get(e.join('|')) || 0) + 1); });
  }
  near(volume, 5 * want, 5 * want * 0.002, 'STL volume');
  assert.equal([...edges.values()].filter(Boolean).length, 0, 'every edge of the solid is shared by two faces');
});

test('triangles cover random shapes with holes exactly', () => {
  const r = random(21);
  for (let t = 0; t < 60; t++) {
    const star = (x, y, R, k) => Array.from({ length: k }, (_, i) => { const a = 2 * Math.PI * i / k, d = R * r.between(0.6, 1); return [x + d * Math.cos(a), y + d * Math.sin(a)]; });
    const rings = [star(0, 0, 100, 40), star(-22, 0, 14, 9), star(22, 5, 14, 12), star(0, 28, 10, 7)];
    const want = Math.abs(ringArea(rings[0])) - rings.slice(1).reduce((s, q) => s + Math.abs(ringArea(q)), 0);
    near(triangles(rings).reduce((s, q) => s + ringArea(q), 0), want, 1e-6 * want, `shape ${t}`);
  }
});

test('sizes are written with as many digits as they deserve', () => {
  assert.equal(say(243.2, 2.1, 1, 'cm').text, '24.3 ± 0.4 cm');
  assert.equal(say(243.2, 0.07, 1, 'mm').text, '243.20 ± 0.14 mm');
  assert.equal(say(2432, 160, 1, 'mm').text, '2,400 ± 300 mm');
  assert.equal(say(90.04, 0.3, 'deg', 'cm').text, '90.0 ± 0.6°');
  assert.equal(say(645.16, 6, 2, 'in').text, '1.000 ± 0.019 in²');
});

test('a saved picture gives back what was put in it, and damage is noticed', () => {
  const blank = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), photo = Uint8Array.from({ length: 999 }, (_, i) => i);
  const png = pack(setScale(new Uint8Array(blank), 300 / 25.4), { hello: 'wörld' }, photo), back = unpack(png);
  assert.deepEqual(back.state, { hello: 'wörld' }); assert.deepEqual([...back.photo], [...photo]);
  assert.equal(new DataView(png.buffer).getUint32(png.findIndex((_, i) => String.fromCharCode(...png.subarray(i, i + 4)) === 'pHYs') + 4), 11811);
  assert.equal(unpack(new Uint8Array(blank)), null); assert.equal(unpack(new Uint8Array([1, 2, 3])), null);
  for (let n = 0; n < png.length; n += 7) unpack(png.slice(0, n));
});

test('focal length is read from EXIF, and bad files are survived', () => {
  for (const little of [true, false]) {
    const b = new Uint8Array(80), v = new DataView(b.buffer), base = 12;
    v.setUint16(0, 0xffd8); v.setUint16(2, 0xffe1); v.setUint16(4, 70); v.setUint32(6, 0x45786966); v.setUint16(base, little ? 0x4949 : 0x4d4d); v.setUint16(base + 2, 42, little); v.setUint32(base + 4, 8, little);
    v.setUint16(base + 8, 1, little); v.setUint16(base + 10, 0x8769, little); v.setUint32(base + 18, 26, little);
    v.setUint16(base + 26, 1, little); v.setUint16(base + 28, 0xa405, little); v.setUint16(base + 36, 26, little);
    assert.equal(focalLength(b), 26);
    for (let n = 0; n < 60; n++) assert.equal(focalLength(b.slice(0, n)) || 26, 26);
  }
});

test('a photo of an odd shape has been cropped, so the lens data in it is not trusted', () => {
  const cut = { width: 1000, height: 900 }, c = lookAt({ at: [60, 40], far: 500, tilt: 40, focal: 1300, size: cut });
  const got = calibrate(seen(c, REFERENCES.card), REFERENCES.card, cut, { focal35: 26 });
  assert.ok(got.misfit < 1, `misfit ${got.misfit}`);
  assert.ok(calibrate(seen(c, REFERENCES.card), REFERENCES.card, { width: 1200, height: 900 }, { focal35: 26 }).misfit > got.misfit);
});

test('a length that does not fit is left out and named, and one that fits is used', () => {
  const c = lookAt({ at: [60, 40], far: 500, tilt: 30, focal, size }), ends = [[-20, 100], [150, 100]].map(p => [...c.toPhoto(...p), 0.5]), of = known => calibrateWith(seen(c, REFERENCES.card), REFERENCES.card, size, 0, [{ id: 5, kind: 'length', points: ends, known }]);
  assert.deepEqual(of(17).odd, [5]);
  near(measure(of(17), { kind: 'length', points: ends }).values[0], 170, 3, 'left out');
  const plain = measure(of(0), { kind: 'length', points: ends }).sds[0], told = measure(of(170), { kind: 'length', points: ends }).sds[0];
  assert.deepEqual(of(170).odd, []); assert.ok(told < plain);
});

test('a point on an edge is only sure square to it', () => {
  const c = lookAt({ at: [60, 40], far: 500, tilt: 0, focal, size }), camera = calibrate(seen(c, REFERENCES.card), REFERENCES.card, size, {}), [a, b] = [[0, 90], [100, 90]].map(p => c.toPhoto(...p));
  const along = measure(camera, { kind: 'length', points: [[...a, 0.5, Math.PI / 2, 8], [...b, 0.5]] }).sds[0], square = measure(camera, { kind: 'length', points: [[...a, 0.5, 0, 8], [...b, 0.5]] }).sds[0];
  assert.ok(along > 8 * 500 / focal * 0.9 && square < along / 3, `${along} ${square}`);
});

test('a top below its foot and an area that crosses itself have no size', () => {
  const c = lookAt({ at: [60, 40], far: 500, tilt: 45, focal, size }), camera = calibrate(seen(c, REFERENCES.card), REFERENCES.card, size, {}), px = (x, y, up) => [...c.toPhoto(x, y, up), 0.5];
  near(measure(camera, { kind: 'height', points: [px(60, 90, 0), px(60, 90, 40)] }).values[0], 40, 1, 'height');
  assert.equal(measure(camera, { kind: 'height', points: [px(60, 90, 40), px(60, 90, 0)] }), null);
  assert.equal(measure(camera, { kind: 'area', points: [px(0, 60), px(50, 60), px(0, 90), px(50, 90)] }), null);
  assert.equal(crossed([[0, 0], [1, 0], [1, 1], [0, 1]]), false);
});

test('things like the first are found, a pair that touch are told apart, and other things are left', () => {
  const disc = (x, y, r = 11) => [Array.from({ length: 50 }, (_, i) => [x + r * Math.cos(i * Math.PI / 25), y + r * Math.sin(i * Math.PI / 25)])], view = { width: 1000, height: 750 };
  const camera = lookAt({ at: [40, 30], far: 330, tilt: 12, focal: 900, size: view }), up = 1, card = [[-60, -40], [25.6, -40], [25.6, 14], [-60, 14]];
  const spots = [[60, -10], [100, 0], [60, 60], [82.4, 60], [0, 70], [-40, 60]], image = render({ camera, surface: 'pale', over: 1, sheets: [{ x: -60, y: -40, w: 85.6, h: 54, round: 3.2, colour: [36, 66, 140], print: 'card' }], things: [...spots.map(p => ({ rings: disc(...p), up, colour: [90, 60, 40] })), { rings: disc(100, 35, 9), up, colour: [40, 140, 60] }] });
  const first = trace(image, camera, [45, -25, 75, 5], { up }), { spots: found } = alike(image, camera, { ...first, up }, [card.map(p => camera.toPhoto(...p))], card.map(p => camera.toPhoto(...p)));
  assert.equal(found.length, 5);
  for (const f of found) {
    const ring = trace(image, camera, f.box, { up, mine: f.mine, others: f.others }).rings[0].map(p => camera.toSurface(...p, up)), [long, wide] = tightBox(ring);
    near(long, 22, 0.8, 'across'); near(wide, 22, 0.8, 'across');
    assert.ok(spots.slice(1).some(([x, y]) => Math.hypot(ring.reduce((s, p) => s + p[0], 0) / ring.length - x, ring.reduce((s, p) => s + p[1], 0) / ring.length - y) < 1));
  }
});

test('two washers that touch are told apart', () => {
  const ring = (x, y, r) => Array.from({ length: 50 }, (_, i) => [x + r * Math.cos(i * Math.PI / 25), y + r * Math.sin(i * Math.PI / 25)]), washer = (x, y) => ({ rings: [ring(x, y, 11), ring(x, y, 5)], up: 1, colour: [90, 60, 40] }), view = { width: 1000, height: 750 };
  const camera = lookAt({ at: [40, 30], far: 330, tilt: 12, focal: 900, size: view }), image = render({ camera, surface: 'pale', over: 1, things: [washer(60, -10), washer(60, 60), washer(82.3, 60)] }), corners = [[-60, -40], [-50, -40], [-50, -34], [-60, -34]].map(p => camera.toPhoto(...p));
  const first = trace(image, camera, [45, -25, 75, 5], { up: 1 }); assert.equal(first.rings.length, 2);
  assert.equal(alike(image, camera, { ...first, up: 1 }, [], corners).spots.length, 2);
});

test('the visible side and the shadow of a thick thing are left out of its outline', () => {
  const view = { width: 1000, height: 750 }, camera = lookAt({ at: [0, 0], far: 330, tilt: 25, focal: 900, size: view }), up = 10, rings = [[[-35, -20], [35, -20], [35, 20], [-35, 20]]];
  const image = render({ camera, surface: 'pale', over: 1, things: [{ rings, up, colour: [200, 60, 50] }] }), got = trace(image, camera, [-50, -35, 55, 40], { up }), [long, wide] = tightBox(got.rings[0].map(p => camera.toSurface(...p, up)));
  near(long, 70, 1.2, 'long'); near(wide, 40, 1.2, 'wide');
});

test('room left all round is there everywhere, and holes shrink by it', () => {
  const [long, wide] = tightBox(flatten(grow(SHAPES.plate.shapes, 1.5)[0])); near(long, 83, 0.02, 'long'); near(wide, 43, 0.02, 'wide');
  near(grow(SHAPES.plate.shapes, 1.5)[1].circle[2], 2.5, 1e-9, 'hole');
  const from = (p, sides) => Math.min(...sides.map(([[a, b], [c, d]]) => { const ux = c - a, uy = d - b, t = Math.max(0, Math.min(1, ((p[0] - a) * ux + (p[1] - b) * uy) / (ux * ux + uy * uy || 1))); return Math.hypot(a + t * ux - p[0], b + t * uy - p[1]); }));
  const sides = shapes => shapes.flatMap(s => flatten(s, 0.002)).length && shapes.flatMap(s => { const r = flatten(s, 0.002); return r.map((p, i) => [p, r[(i + 1) % r.length]]); });
  const star = seed => { const r = random(seed), n = 4 + seed % 9, way = seed % 2 ? 1 : -1; return [{ path: Array.from({ length: n }, (_, i) => { const a = way * 2 * Math.PI * i / n, d = r.between(20, 200); return [d * Math.cos(a), d * Math.sin(a), r() < 0.4 ? r.between(-0.15, 0.15) : 0]; }) }]; };
  const gap = [{ path: [[0, 0, 0], [60, 0, 0], [60, 40, 0], [31, 40, 0], [31, 10, 0], [29, 10, 0], [29, 40, 0], [0, 40, 0]] }]; // a slot that 1.5 mm of room closes
  for (const [name, shapes] of [['sheet', [{ path: [[0, 0, 0], [600, 0, 0], [600, 400, 0], [0, 400, 0]] }]], ['slot', gap], ...Object.entries(SHAPES).map(([n, s]) => [n, s.shapes]), ...Array.from({ length: 40 }, (_, k) => [`star ${k}`, star(k)])]) for (const room of [0.2, 0.5, 1.5]) {
    const a = sides(shapes), b = sides(grow(shapes, room)), least = Math.min(...a.map(([p]) => from(p, b)), ...b.map(([p]) => from(p, a)));
    assert.ok(least > 0.85 * room - 0.004, `${name}: only ${least} where ${room} was asked for`);
  }
});

test('a print is a sound PDF at true size, on as few sheets as will do', () => {
  const { shapes } = SHAPES.plate, one = toPdf(shapes, [210, 297]), big = toPdf([{ path: [[0, 0, 0], [500, 0, 0], [500, 180, 0], [0, 180, 0]] }], [210, 297]);
  assert.equal(one.sheets, 1); assert.equal(big.sheets, 2); assert.throws(() => toPdf([{ path: [[0, 0, 0], [2e5, 0, 0], [2e5, 2e5, 0]] }], [210, 297]), /sheets of paper/); // two on their side, rather than three upright
  for (const { file, sheets } of [one, big]) {
    const table = file.slice(file.lastIndexOf('xref\n', file.lastIndexOf('trailer'))), starts = [...table.matchAll(/^(\d{10}) 00000 n $/gm)].map(m => +m[1]);
    starts.forEach((at, i) => assert.ok(file.startsWith(`${i + 1} 0 obj\n`, at), `object ${i + 1}`));
    assert.equal(+file.match(/startxref\n(\d+)/)[1], file.indexOf('xref\n0 ')); assert.equal(file.match(/\/Type \/Page /g).length, sheets);
    for (const [, n, body] of file.matchAll(/\/Length (\d+) >>\nstream\n([^]*?)\nendstream/g)) assert.equal(body.length, +n);
    near(+file.match(/^([\d.]+) 0 0 -/m)[1], 72 / 25.4, 0.001, 'points to the millimetre');
  }
});

test('a length that would only fit by spoiling the corners is left out, near misses too', () => {
  const c = lookAt({ at: [60, 40], far: 500, tilt: 30, focal, size }), ends = [[-150, 100], [300, 100]].map(p => [...c.toPhoto(...p), 0.5]);
  for (const [known, left] of [[380, true], [400, true], [500, true], [520, true], [450, false], [452, false]]) {
    const got = calibrateWith(seen(c, REFERENCES.card), REFERENCES.card, size, 0, [{ id: 5, kind: 'length', points: ends, known }]);
    if (left) assert.deepEqual(got.odd, [5], `${known}`); else assert.deepEqual(got.odd, [], `${known}`);
    assert.ok(got.misfit < 1.5, `${known} misfit ${got.misfit}`);
  }
});

test('a box is longest first, and a traced thing of unsaid thickness is less sure', () => {
  const c = lookAt({ at: [60, 40], far: 500, tilt: 45, focal, size }), camera = calibrate(seen(c, REFERENCES.card), REFERENCES.card, size, {}), px = (x, y, up = 0) => [...c.toPhoto(x, y, up), 0.5];
  const { values } = measure(camera, { kind: 'box', points: [px(20, 130), px(60, 130), px(60, 60), px(60, 130, 30)] }); near(values[0], 70, 2, 'long'); near(values[1], 40, 2, 'wide'); near(values[2], 30, 2, 'high');
  const ring = Array.from({ length: 60 }, (_, i) => c.toPhoto(60 + 20 * Math.cos(i * Math.PI / 30), 100 + 20 * Math.sin(i * Math.PI / 30))), of = more => measure(camera, { kind: 'outline', rings: [ring], grain: 0.4, up: 0, ...more }).sds[0];
  assert.ok(of({}) > 2 * of({ told: true }));
});
