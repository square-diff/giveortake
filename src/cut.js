// The cheapest way to cut a picture in two (Boykov and Kolmogorov's max-flow on an 8-way grid).

/**
 * @param w, h grid size
 * @param pull Float32Array(w*h): positive leans "object", negative leans "background". Overwritten.
 * @param link (i, dx, dy) => cost of putting pixel i and its neighbour on different sides
 * @returns Uint8Array(w*h), 1 where object
 */
export function cut(w, h, pull, link) {
  // One spare pixel all round saves checking the edges everywhere.
  const W = w + 2, H = h + 2, n = W * H;
  const DX = [1, -1, 0, 0, 1, -1, 1, -1], DY = [0, 0, 1, -1, 1, -1, -1, 1]; // d ^ 1 is the way back
  const off = DX.map((x, d) => x + DY[d] * W);
  const cap = new Float32Array(n * 8), ends = new Float32Array(n);
  const tree = new Uint8Array(n), parent = new Int8Array(n), stamp = new Int32Array(n), dist = new Int32Array(n);
  const FREE = 0, S = 1, T = 2, ROOT = 8, ORPHAN = 9, NONE = -1;
  const queued = new Uint8Array(n);
  let active = [], coming = [], orphans = [], time = 0, at = 0;
  const wake = i => { if (!queued[i]) { queued[i] = 1; coming.push(i); } };
  parent.fill(NONE);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y + 1) * W + x + 1, p = pull[y * w + x];
    ends[i] = p;
    if (p) { tree[i] = p > 0 ? S : T; parent[i] = ROOT; dist[i] = 1; wake(i); }
    for (let d = 0; d < 8; d += 2) {
      const u = x + DX[d], v = y + DY[d];
      if (u < 0 || v < 0 || u >= w || v >= h) continue;
      const c = link(y * w + x, DX[d], DY[d]);
      cap[i * 8 + d] = c; cap[(i + off[d]) * 8 + (d ^ 1)] = c;
    }
  }
  // Capacity from parent p to child i (object tree), or child i to parent p (background tree).
  const room = (i, d, side) => side === S ? cap[(i + off[d]) * 8 + (d ^ 1)] : cap[i * 8 + d];

  const grow = i => {
    const side = tree[i];
    for (let d = 0; d < 8; d++) {
      const j = i + off[d];
      if (!((side === S ? cap[i * 8 + d] : cap[j * 8 + (d ^ 1)]) > 0)) continue;
      if (tree[j] === FREE) { tree[j] = side; parent[j] = d ^ 1; stamp[j] = stamp[i]; dist[j] = dist[i] + 1; wake(j); }
      else if (tree[j] !== side) return side === S ? [i, d] : [j, d ^ 1];
      else if (stamp[j] <= stamp[i] && dist[j] > dist[i] + 1) { parent[j] = d ^ 1; stamp[j] = stamp[i]; dist[j] = dist[i] + 1; }
    }
    return null;
  };

  const push = (i, d) => {
    const j = i + off[d];
    let flow = cap[i * 8 + d];
    let k = i;
    while (parent[k] !== ROOT) { flow = Math.min(flow, room(k, parent[k], S)); k += off[parent[k]]; }
    flow = Math.min(flow, ends[k]);
    for (k = j; parent[k] !== ROOT; k += off[parent[k]]) flow = Math.min(flow, room(k, parent[k], T));
    flow = Math.min(flow, -ends[k]);
    cap[i * 8 + d] -= flow; cap[j * 8 + (d ^ 1)] += flow;
    const orphan = q => { parent[q] = ORPHAN; orphans.push(q); };
    for (k = i; parent[k] !== ROOT;) {
      const e = parent[k], p = k + off[e];
      cap[k * 8 + e] += flow;
      if (!((cap[p * 8 + (e ^ 1)] -= flow) > 0)) orphan(k);
      k = p;
    }
    if (!((ends[k] -= flow) > 0)) orphan(k);
    for (k = j; parent[k] !== ROOT;) {
      const e = parent[k], p = k + off[e];
      cap[p * 8 + (e ^ 1)] += flow;
      if (!((cap[k * 8 + e] -= flow) > 0)) orphan(k);
      k = p;
    }
    if (!((ends[k] += flow) < 0)) orphan(k);
  };

  const adopt = i => {
    const side = tree[i];
    let best = NONE, least = Infinity;
    for (let d = 0; d < 8; d++) {
      const j = i + off[d];
      if (tree[j] !== side || !(room(i, d, side) > 0)) continue;
      // Follow j to its root to be sure it still has one.
      let k = j, steps = 0;
      while (true) {
        if (stamp[k] === time) { steps += dist[k]; break; }
        steps++;
        if (parent[k] === ROOT) { stamp[k] = time; dist[k] = 1; break; }
        if (parent[k] === ORPHAN || parent[k] === NONE) { steps = Infinity; break; }
        k += off[parent[k]];
      }
      if (steps === Infinity) continue;
      if (steps < least) { least = steps; best = d; }
      for (k = j; stamp[k] !== time; k += off[parent[k]]) { stamp[k] = time; dist[k] = steps--; }
    }
    if (best !== NONE) { parent[i] = best; stamp[i] = time; dist[i] = least + 1; return; }
    for (let d = 0; d < 8; d++) {
      const j = i + off[d];
      if (tree[j] !== side) continue;
      if (room(i, d, side) > 0) wake(j);
      if (parent[j] >= 0 && parent[j] < 8 && j + off[parent[j]] === i) { parent[j] = ORPHAN; orphans.push(j); }
    }
    tree[i] = FREE; parent[i] = NONE;
  };

  for (let i = -1; ;) {
    if (i < 0 || tree[i] === FREE) {
      if (at === active.length) { active = coming; coming = []; at = 0; if (!active.length) break; }
      i = active[at++]; queued[i] = 0;
      if (tree[i] === FREE) { i = -1; continue; }
    }
    const bridge = grow(i);
    if (!bridge) { i = -1; continue; }
    time++;
    push(...bridge);
    while (orphans.length) adopt(orphans.pop());
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = +(tree[(y + 1) * W + x + 1] === S);
  return out;
}
