// How closely a traced outline follows shapes of known size, and how simply it is described.
//   node bench/trace.mjs [photos] [thick]    thick: things 3 to 15 mm high seen from 15 to 45 degrees
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { render, random, lookAt, SURFACES } from '../test/scene.mjs';
import { SHAPES } from '../test/shapes.mjs';
import { REFERENCES } from '../src/camera.js';
import { trace, ringArea } from '../src/trace.js';
import { simplify, flatten } from '../src/outline.js';
import { calibrateWith, measure, tightBox } from '../src/measure.js';
import { savePng } from '../test/png-write.mjs';

const names = Object.keys(SHAPES);
if (isMainThread) {
  const count = +process.argv[2] || 60, jobs = Math.max(1, availableParallelism() - 2), rows = [];
  await Promise.all(Array.from({ length: jobs }, (_, k) => new Promise((done, fail) => {
    new Worker(new URL(import.meta.url), { workerData: { count, jobs, k, thick: process.argv[3] === 'thick', save: process.argv[4] } }).on('message', m => rows.push(m)).on('error', fail).on('exit', done);
  })));
  rows.sort((a, b) => a.seed - b.seed);
  const middle = list => [...list].sort((a, b) => a - b)[list.length >> 1];
  for (const n of names) {
    const r = rows.filter(q => q.name === n), ok = r.filter(q => q.miss < 1);
    console.log(`${n.padEnd(9)} ${ok.length}/${r.length} within 1 mm   holes ${r.reduce((s, q) => s + (q.holes || 0), 0)}/${r.reduce((s, q) => s + (q.of || 0), 0)}   width ${middle(ok.map(q => q.width))?.toFixed(2)} mm out   area ${middle(ok.map(q => q.area))?.toFixed(2)}% out   edge ${middle(ok.map(q => q.miss))?.toFixed(2)} mm out (${middle(ok.map(q => q.miss / q.grain))?.toFixed(2)} px)   pieces ${middle(ok.map(q => q.pieces))} for ${r[0].best}   ${middle(r.map(q => q.ms)).toFixed(0)} ms   ${r.filter(q => !(q.miss < 1)).map(q => `[${q.seed} ${q.surface} ${q.miss?.toFixed(1)}]`).join(' ')}`);
  }
  const sure = k => { const all = rows.flatMap(q => q[k] || []); return `${Math.round(100 * all.filter(Boolean).length / all.length)}%`; };
  console.log(`length and width inside the ±: ${sure('said')} with the thickness given, ${sure('unsaid')} without`);
  if (process.argv[3] === 'thick') { const s = rows.filter(q => q.slip >= 0).map(q => q.slip).sort((a, b) => a - b); console.log(`length and width out, as a share of how much of the near side shows: ${[0.5, 0.8, 0.95].map(q => s[Math.floor(q * s.length)].toFixed(2)).join(', ')} (50, 80, 95%)`); }
} else {
  for (let seed = 1 + workerData.k; seed <= workerData.count; seed += workerData.jobs) {
    const r = random(seed), name = names[seed % names.length], up = workerData.thick ? r.between(3, 15) : r.pick([0.5, 2, 4]), size = { width: 1280, height: 960 }, focal = 1000;
    const colour = r.pick([[40, 42, 48], [200, 60, 50], [214, 214, 208], [60, 120, 190], [230, 190, 60]]), a = r.between(0, 6.28), surface = r.pick(Object.keys(SURFACES));
    const place = ([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
    const { shapes, best } = SHAPES[name], rings = shapes.map(s => flatten(s, 0.01).map(place)), far = r.between(260, 420);
    const camera = lookAt({ at: [0, 0], far, tilt: workerData.thick ? r.between(15, 45) : r.between(0, 14), turn: r.between(-20, 20), focal, size });
    const image = render({ camera, surface, seed, over: workerData.thick ? 1 : 2, things: [{ rings, up, colour }], grain: r.between(1, 4), blur: r.between(0.5, 1.2), jpeg: r.between(75, 95) });
    const xs = rings[0].map(p => p[0]), ys = rings[0].map(p => p[1]), slop = r.between(4, 14) + (workerData.thick ? up : 0);
    const t = performance.now(), found = trace(image, camera, [Math.min(...xs) - slop, Math.min(...ys) - slop, Math.max(...xs) + slop, Math.max(...ys) + slop], { up });
    const ms = performance.now() - t, row = { seed, name, surface, ms, best };
    if (found) {
      const got = found.rings.map(q => q.map(p => camera.toSurface(...p, up)));
      const near = (p, ring) => Math.min(...ring.map((q, i) => { const b = ring[(i + 1) % ring.length], dx = b[0] - q[0], dy = b[1] - q[1], s = Math.max(0, Math.min(1, ((p[0] - q[0]) * dx + (p[1] - q[1]) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(q[0] + s * dx - p[0], q[1] + s * dy - p[1]); }));
      const simple = got.map(q => simplify(q, 0.45 * found.grain)), tidy = simple.map(q => flatten(q, 0.02));
      const wall = up * Math.tan(camera.tilt * Math.PI / 180), box = [tightBox(tidy[0]), tightBox(rings[0])];
      Object.assign(row, { slip: Math.max(Math.abs(box[0][0] - box[1][0]), Math.abs(box[0][1] - box[1][1])) / wall, holes: Math.min(found.rings.length, rings.length) - 1, of: rings.length - 1, grain: found.grain, miss: Math.sqrt(tidy[0].reduce((s, p) => s + near(p, rings[0]) ** 2, 0) / tidy[0].length), width: Math.abs(tightBox(tidy[0])[0] - tightBox(rings[0])[0]), area: 100 * Math.abs(Math.abs(ringArea(tidy[0])) / Math.abs(ringArea(rings[0])) - 1), pieces: simple.reduce((s, q) => s + (q.circle ? 1 : q.path.length), 0) });
    }
    // What the page would say, with a card beside it and the thickness given or not.
    const card = [[-60, 50], [25.6, 50], [25.6, 103.98], [-60, 103.98]].map(p => [...camera.toPhoto(...p), 0.3]), cam = calibrateWith(card, REFERENCES.card, size, focal / 1600 * 43.27, []);
    for (const [key, f, how] of [['said', found, { up }], ['unsaid', trace(image, camera, [Math.min(...xs) - slop, Math.min(...ys) - slop, Math.max(...xs) + slop, Math.max(...ys) + slop], {}), { up: 0 }]]) {
      const m = f && measure(cam, { kind: 'outline', rings: f.rings, grain: f.grain, ...how }), want = tightBox(rings[0]);
      if (m) row[key] = [0, 1].map(n => Math.abs(m.values[n] - want[n]) < 2 * m.sds[n]);
    }
    if (workerData.save && !(row.miss < 1)) savePng(`${workerData.save}/t${seed}.png`, image);
    parentPort.postMessage(row);
  }
}
