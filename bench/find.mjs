// How often the reference is found and named correctly, and how close its corners are.
//   node bench/find.mjs [photos] [show every one]
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { randomScene } from '../test/scene.mjs';
import { findReference } from '../src/detect.js';
import { REFERENCES } from '../src/camera.js';

const off = (g, s) => Math.min(...[0, 1, 2, 3].map(k => Math.max(...g.corners.map((c, i) => Math.hypot(c[0] - s.corners[(i + k) % 4][0], c[1] - s.corners[(i + k) % 4][1])))));

if (isMainThread) {
  const count = +process.argv[2] || 96, jobs = Math.max(1, availableParallelism() - 2), rows = [];
  await Promise.all(Array.from({ length: jobs }, (_, k) => new Promise((done, fail) => {
    new Worker(new URL(import.meta.url), { workerData: { count, jobs, k } }).on('message', m => rows.push(m)).on('error', fail).on('exit', done);
  })));
  rows.sort((a, b) => a.seed - b.seed);
  for (const r of rows) if (r.rank || !r.named || process.argv[3]) console.log(r.line);
  const errs = rows.map(r => r.off).sort((a, b) => a - b), n = rows.length;
  console.log(`${n} photos: right one first ${rows.filter(r => !r.rank).length}, offered ${rows.filter(r => r.rank >= 0).length}, named ${rows.filter(r => !r.rank && r.named).length}, median corner error ${errs[n >> 1].toFixed(2)} px, ${(rows.reduce((s, r) => s + r.ms, 0) / n).toFixed(0)} ms each`);
  const pulls = rows.filter(r => !r.rank).flatMap(r => r.pulls).sort((a, b) => a - b);
  console.log(`corner error over claimed sd: rms ${Math.sqrt(pulls.reduce((s, v) => s + v * v, 0) / pulls.length).toFixed(2)}, 95% under ${pulls[Math.floor(pulls.length * 0.95)].toFixed(2)}`);
} else {
  for (let seed = 1 + workerData.k; seed <= workerData.count; seed += workerData.jobs) {
    const s = randomScene(seed, { sizes: REFERENCES });
    if (!s.corners.every(c => c && c[0] > 3 && c[1] > 3 && c[0] < s.image.width - 3 && c[1] < s.image.height - 3)) continue;
    const t = performance.now(), guesses = findReference(s.image, { focal35: seed % 2 ? s.focal35 : 0 }), ms = performance.now() - t;
    const rank = guesses.findIndex(g => off(g, s) < 6), g = guesses[0], e = g ? off(g, s) : NaN;
    const pulls = rank ? [] : g.corners.map(c => Math.min(...s.corners.map(q => Math.hypot(c[0] - q[0], c[1] - q[1]))) / c[2] / Math.SQRT2);
    parentPort.postMessage({ seed, rank, ms, off: e, pulls, named: g?.ref === s.ref, line: `${seed} ${s.ref} tilt ${s.camera.tilt.toFixed(0)} rank ${rank} said ${g?.ref} off ${e.toFixed(2)} sd ${g?.corners.map(c => c[2].toFixed(2)).join(' ')} scores ${guesses.map(q => q.score.toFixed(2)).join(' ')}` });
  }
}
