// How many of the things like the first are found, how many wrong ones, and how well they are sized.
//   node bench/alike.mjs [photos]
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { render, random, lookAt } from '../test/scene.mjs';
import { SHAPES } from '../test/shapes.mjs';
import { trace, ringArea } from '../src/trace.js';
import { alike } from '../src/alike.js';
import { flatten } from '../src/outline.js';
import { tightBox } from '../src/measure.js';
import { savePng } from '../test/png-write.mjs';

const oval = (a, b) => Array.from({ length: 60 }, (_, i) => [a * Math.cos(i * Math.PI / 30), b * Math.sin(i * Math.PI / 30)]);
const THINGS = {
  coin: [oval(12, 12)], bean: [oval(8, 5)], leaf: [Array.from({ length: 60 }, (_, i) => { const t = i * Math.PI / 30; return [22 * Math.cos(t), 9 * Math.sin(t) * (1 + 0.3 * Math.cos(t)) + 2 * Math.sin(5 * t) * Math.abs(Math.sin(t))]; })],
  washer: SHAPES.washer.shapes.map(s => flatten(s, 0.02).map(p => p.map(v => v / 2))), bracket: SHAPES.bracket.shapes.map(s => flatten(s, 0.02).map(p => p.map(v => v / 2))), screw: [[[-20, -4], [-16, -4], [-16, -2], [18, -2], [20, 0], [18, 2], [-16, 2], [-16, 4], [-20, 4]]],
};
const names = Object.keys(THINGS);
if (isMainThread) {
  const count = +process.argv[2] || 60, jobs = Math.max(1, availableParallelism() - 2), rows = [];
  await Promise.all(Array.from({ length: jobs }, (_, k) => new Promise((done, fail) => { new Worker(new URL(import.meta.url), { workerData: { count, jobs, k, save: process.argv[3] } }).on('message', m => rows.push(m)).on('error', fail).on('exit', done); })));
  rows.sort((a, b) => a.seed - b.seed);
  const sum = (r, k) => r.reduce((s, q) => s + (q[k] || 0), 0), middle = l => l.sort((a, b) => a - b)[l.length >> 1];
  for (const n of [...names, '']) {
    const r = rows.filter(q => !n || q.name === n), ok = r.filter(q => q.started);
    console.log(`${(n || 'all').padEnd(8)} first traced ${ok.length}/${r.length}   others found ${sum(ok, 'found')}/${sum(ok, 'there')} (touching ${sum(ok, 'pairs')}/${sum(ok, 'paired')})   wrong ${sum(ok, 'wrong')}   clumps said ${sum(ok, 'clumps')}   width ${middle(ok.flatMap(q => q.out)).toFixed(2)}% out   look ${middle(ok.map(q => q.ms)).toFixed(0)} ms, each ${middle(ok.map(q => q.each)).toFixed(0)} ms   ${n ? ok.filter(q => q.found < q.there || q.wrong).map(q => `[${q.seed} ${q.surface} ${q.found}/${q.there} +${q.wrong} ${q.extra.join(' ')}]`).join(' ') : ''}`);
  }
} else {
  for (let seed = 1 + workerData.k; seed <= workerData.count; seed += workerData.jobs) {
    const r = random(seed), name = names[seed % names.length], up = r.pick([0.5, 1.5, 3]), size = { width: 1600, height: 1200 };
    const [surface, colours] = r.pick([['wood', [[214, 214, 208], [60, 120, 190], [40, 42, 48]]], ['pale', [[90, 60, 40], [60, 120, 90], [40, 42, 48]]], ['cloth', [[200, 60, 50], [230, 190, 60]]], ['stone', [[200, 60, 50], [40, 42, 48]]], ['dark', [[214, 214, 208], [230, 190, 60]]]]), colour = r.pick(colours);
    const camera = lookAt({ at: [0, 0], far: 420, tilt: r.between(0, 25), turn: r.between(-20, 20), focal: 1250, size });
    const card = { x: -120, y: -75, angle: 0.1, w: 85.6, h: 53.98, round: 3.18, colour: [36, 66, 140], print: 'card' }, across = tightBox(THINGS[name][0])[0], spots = [], things = [];
    const put = (x, y, angle, k) => { const c = Math.cos(angle) * k, s = Math.sin(angle) * k; spots.push([x, y]); things.push({ up, colour: colour.map(v => v * r.between(0.94, 1.06)), rings: THINGS[name].map(q => q.map(([a, b]) => [x + a * c - b * s, y + a * s + b * c])) }); };
    for (let t = 0; t < 400 && things.length < 12; t++) {
      const x = r.between(-120, 120), y = r.between(-85, 85), k = r.between(0.85, 1.15);
      if (x < -20 && y < -5 || spots.some(q => Math.hypot(q[0] - x, q[1] - y) < 1.35 * across)) continue;
      put(x, y, r.between(0, 6.28), k);
      const a = r.between(0, 6.28), u = x + 24.4 * k * Math.cos(a), v = y + 24.4 * k * Math.sin(a);
      if ((name === 'coin' || name === 'washer') && things.length > 1 && r() < 0.5 && !(u < -20 && v < -5) && !spots.slice(0, -1).some(q => Math.hypot(q[0] - u, q[1] - v) < 1.35 * across)) { put(u, v, 0, k); things.at(-1).pair = things.at(-2).pair = true; }
    }
    const decoys = [0, 1].map(k => ({ up, colour: [[180, 60, 170], [110, 170, 40]][k], rings: [oval(9, 7).map(([a, b]) => [-60 + 60 * k + a, 98 + b])] }));
    const image = render({ camera, surface, seed, sheets: [card], things: [...things, ...decoys], over: 1, grain: r.between(1, 3.5), blur: r.between(0.6, 1), jpeg: r.between(80, 95) });
    const box = q => [Math.min(...q.map(p => p[0])) - 4, Math.min(...q.map(p => p[1])) - 4, Math.max(...q.map(p => p[0])) + 4, Math.max(...q.map(p => p[1])) + 4], first = trace(image, camera, box(things[0].rings[0]), { up }), row = { seed, name, surface, out: [], started: !!first && first.rings.length === THINGS[name].length };
    if (row.started) {
      const c = Math.cos(card.angle), s = Math.sin(card.angle), corners = [[0, 0], [card.w, 0], [card.w, card.h], [0, card.h]].map(([a, b]) => camera.toPhoto(card.x + a * c - b * s, card.y + a * s + b * c));
      let t = performance.now();
      const { spots: places, clumps } = alike(image, camera, { ...first, up }, [corners], corners);
      row.ms = performance.now() - t; t = performance.now();
      const got = places.map(p => trace(image, camera, p.box, { up, mine: p.mine, others: p.others })).filter(Boolean).map(f => tightBox(f.rings[0].map(p => camera.toSurface(...p, up))).slice(0, 2).concat(f.rings[0].map(p => camera.toSurface(...p, up)).reduce((a, p, _, l) => [a[0] + p[0] / l.length, a[1] + p[1] / l.length], [0, 0])));
      row.each = (performance.now() - t) / (places.length || 1);
      // Only things wholly in the photo can be found.
      const seen = things.slice(1).filter(q => q.rings[0].every(p => { const v = camera.toPhoto(...p, up); return v[0] > 6 && v[1] > 6 && v[0] < size.width - 7 && v[1] < size.height - 7; })), used = new Set();
      for (const q of seen) {
        const m = q.rings[0].reduce((a, p, _, l) => [a[0] + p[0] / l.length, a[1] + p[1] / l.length], [0, 0]), want = tightBox(q.rings[0]), k = got.findIndex((g, i) => !used.has(i) && Math.hypot(g[2] - m[0], g[3] - m[1]) < 0.15 * across && Math.abs(g[0] / want[0] - 1) < 0.1);
        if (k >= 0) { used.add(k); row.out.push(100 * Math.abs(got[k][0] / want[0] - 1)); if (q.pair) row.pairs = (row.pairs || 0) + 1; }
      }
      const cut = things.slice(1).filter(q => !seen.includes(q)).map(q => q.rings[0].reduce((a, p, _, l) => [a[0] + p[0] / l.length, a[1] + p[1] / l.length], [0, 0]));
      Object.assign(row, { found: used.size, there: seen.length, paired: seen.filter(q => q.pair).length, wrong: got.filter((g, i) => !used.has(i) && !cut.some(m => Math.hypot(g[2] - m[0], g[3] - m[1]) < across)).length, clumps, extra: got.filter((g, i) => !used.has(i)).map(g => g.map(v => v.toFixed(0)).join('/')) });
    }
    if (workerData.save && (!row.started || row.found < row.there || row.wrong)) savePng(`${workerData.save}/s${seed}.png`, image);
    parentPort.postMessage(row);
  }
}
