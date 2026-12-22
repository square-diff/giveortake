// Is the ± honest? Measure made-up photos whose true sizes are known, starting from the photo alone,
// and count how often the truth lies inside the ±. It should be close to 95 times in 100.
//   node bench/measure.mjs [photos]
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { randomScene } from '../test/scene.mjs';
import { findReference } from '../src/detect.js';
import { REFERENCES } from '../src/camera.js';
import { calibrateWith, measure } from '../src/measure.js';

if (isMainThread) {
  const count = +process.argv[2] || 96, jobs = Math.max(1, availableParallelism() - 2), rows = [];
  await Promise.all(Array.from({ length: jobs }, (_, k) => new Promise((done, fail) => {
    new Worker(new URL(import.meta.url), { workerData: { count, jobs, k } }).on('message', m => rows.push(...m)).on('error', fail).on('exit', done);
  })));
  const middle = list => [...list].sort((a, b) => a - b)[list.length >> 1];
  for (const what of [...new Set(rows.map(r => r.what))]) {
    const r = rows.filter(q => q.what === what);
    console.log(`${what.padEnd(26)} ${String(r.length).padStart(5)} tries   typical error ${(100 * middle(r.map(q => Math.abs(q.got / q.truth - 1)))).toFixed(2)}%   typical ± ${(100 * middle(r.map(q => 2 * q.sd / q.got))).toFixed(2)}%   truth inside the ± ${(100 * r.filter(q => Math.abs(q.got - q.truth) < 2 * q.sd).length / r.length).toFixed(0)}%`);
  }
} else {
  for (let seed = 1 + workerData.k; seed <= workerData.count; seed += workerData.jobs) {
    const s = randomScene(seed, { sizes: REFERENCES, over: 1 }), size = s.camera.size, r = s.rnd, out = [];
    const seen = p => p && p[0] > 2 && p[1] > 2 && p[0] < size.width - 2 && p[1] < size.height - 2;
    if (!s.corners.every(seen)) continue;
    const exif = seed % 2 ? s.focal35 : 0, g = findReference(s.image, { focal35: exif })[0];
    if (!g || g.ref !== s.ref) continue;
    const camera = calibrateWith(g.corners, REFERENCES[g.ref], size, exif, []);
    const click = p => [p[0] + r.normal(), p[1] + r.normal(), 1];
    const spot = () => { for (;;) { const p = [r() * size.width, r() * size.height], q = s.camera.toSurface(...p); if (q) return [p, q]; } };
    for (let k = 0; k < 12; k++) {
      const [a, A] = spot(), [b, B] = spot(), truth = Math.hypot(A[0] - B[0], A[1] - B[1]);
      const add = (what, item, want) => { const m = measure(camera, item); if (m) out.push({ what, got: m.values[0], sd: m.sds[0], truth: want }); };
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 150) add('lengths' + (exif ? ', lens known' : ', lens guessed'), { kind: 'length', points: [click(a), click(b)] }, truth);
      const [c, C] = spot(), area = Math.abs((B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0])) / 2;
      if (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) > 60000) add('areas', { kind: 'area', points: [click(a), click(b), click(c)] }, area);
      const h = r.between(0.2, 0.8) * s.real.w, top = s.camera.toPhoto(...A, h);
      if (s.camera.tilt > 20 && seen(top) && Math.hypot(top[0] - a[0], top[1] - a[1]) > 80) add('heights, 20°+ slant', { kind: 'height', points: [click(a), click(top)] }, h);
      const up = 0.1 * s.real.w, p = s.camera.toPhoto(...A, up), q = s.camera.toPhoto(...B, up);
      if (seen(p) && seen(q) && Math.hypot(p[0] - q[0], p[1] - q[1]) > 150) add('lengths on a raised top', { kind: 'length', up, points: [click(p), click(q)] }, truth);
    }
    parentPort.postMessage(out);
  }
}
