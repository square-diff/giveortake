// The small amount of linear algebra everything else needs. Matrices are arrays of rows.

/** Solve A x = b by Gaussian elimination with pivoting. Returns null if A is singular. */
export function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (!(Math.abs(M[p][c]) > 1e-300)) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const k = M[r][c] / M[c][c];
      if (k) for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let j = r + 1; j < n; j++) s -= M[r][j] * x[j];
    x[r] = s / M[r][r];
  }
  return x.every(Number.isFinite) ? x : null;
}

/** Inverse of a symmetric positive definite matrix, scaled first so mixed units do not hurt it. */
export function inverse(A) {
  const n = A.length;
  const s = A.map((row, i) => 1 / Math.sqrt(row[i]));
  const S = A.map((row, i) => row.map((v, j) => v * s[i] * s[j]));
  const columns = S.map((_, j) => solve(S, S.map((_, i) => +(i === j))));
  if (columns.some(c => !c)) return null;
  return A.map((_, i) => A.map((_, j) => (columns[j][i] + columns[i][j]) / 2 * s[i] * s[j]));
}

/** J^T J and J^T r. */
function normal(J, r) {
  const n = J[0].length;
  const A = Array.from({ length: n }, () => new Array(n).fill(0));
  const g = new Array(n).fill(0);
  J.forEach((row, k) => {
    for (let i = 0; i < n; i++) {
      if (!row[i]) continue;
      g[i] += row[i] * r[k];
      for (let j = 0; j <= i; j++) A[i][j] += row[i] * row[j];
    }
  });
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) A[j][i] = A[i][j];
  return [A, g];
}

/** Central-difference Jacobian of f at x. Returns null if f fails anywhere it is asked. */
export function jacobian(f, x, step) {
  const columns = [];
  for (let i = 0; i < x.length; i++) {
    const a = [...x], b = [...x];
    a[i] += step[i]; b[i] -= step[i];
    const fa = f(a), fb = f(b);
    if (!fa || !fb) return null;
    columns.push(fa.map((v, k) => (v - fb[k]) / (2 * step[i])));
  }
  return columns[0].map((_, k) => columns.map(c => c[k]));
}

/**
 * Levenberg-Marquardt. `f` returns residuals already divided by their standard deviation, so the
 * inverse of J^T J at the answer is the covariance of x.
 */
export function leastSquares(f, x, step, rounds = 60) {
  const cost = r => r.reduce((s, v) => s + v * v, 0);
  let r = f(x);
  if (!r) return null;
  let c = cost(r), damping = 1e-3, A;
  for (let k = 0; k < rounds; k++) {
    const J = jacobian(f, x, step);
    if (!J) return null;
    let g;
    [A, g] = normal(J, r);
    let better = false;
    while (damping < 1e12) {
      const d = solve(A.map((row, i) => row.map((v, j) => i === j ? v * (1 + damping) + 1e-300 : v)), g);
      const y = d && x.map((v, i) => v - d[i]);
      const ry = y && f(y);
      const cy = ry ? cost(ry) : Infinity;
      if (cy < c) {
        const gain = (c - cy) / (c + 1e-12);
        x = y; r = ry; c = cy;
        damping = Math.max(damping / 8, 1e-12);
        better = gain > 1e-9;
        break;
      }
      damping *= 6;
    }
    if (!better) break;
  }
  const J = jacobian(f, x, step);
  return J && { x, cost: c, covariance: inverse(normal(J, r)[0]) };
}
