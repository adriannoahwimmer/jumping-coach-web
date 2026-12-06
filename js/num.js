// Numeric helpers that behave like the numpy/scipy functions the Python analysis uses,
// so that the browser gives the same numbers as the laptop version.

export const NaN_ = Number.NaN;
export const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/** Python's round(): halves go to the even neighbour (round(2.5) == 2). */
export function pyRound(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

export const full = (n, v = NaN_) => new Float64Array(n).fill(v);

export function finite(a) {
  const out = [];
  for (const v of a) if (isNum(v)) out.push(v);
  return out;
}

/** numpy.median of plain numbers (no NaN expected). */
export function median(values) {
  const v = Float64Array.from(values).sort();
  const n = v.length;
  if (!n) return NaN_;
  return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
}

export const nanmedian = (a) => median(finite(a));

/** numpy.percentile with the default linear interpolation. */
export function percentile(values, q) {
  const v = Float64Array.from(values).sort();
  const n = v.length;
  if (!n) return NaN_;
  const pos = (n - 1) * q / 100;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

export const nanpercentile = (a, q) => percentile(finite(a), q);

export function nanmean(a) {
  const f = finite(a);
  return f.length ? f.reduce((s, v) => s + v, 0) / f.length : NaN_;
}

export function mean(a) {
  let s = 0;
  for (const v of a) s += v;
  return a.length ? s / a.length : NaN_;
}

export function nanmax(a) {
  let m = -Infinity, any = false;
  for (const v of a) if (isNum(v)) { any = true; if (v > m) m = v; }
  return any ? m : NaN_;
}

export function nanmin(a) {
  let m = Infinity, any = false;
  for (const v of a) if (isNum(v)) { any = true; if (v < m) m = v; }
  return any ? m : NaN_;
}

/** Index of the largest finite value among the given indices (first one on ties). */
export function argmaxAt(x, idx) {
  let best = -1, m = -Infinity;
  for (const i of idx) if (isNum(x[i]) && x[i] > m) { m = x[i]; best = i; }
  return best;
}

export function argminAt(x, idx) {
  let best = -1, m = Infinity;
  for (const i of idx) if (isNum(x[i]) && x[i] < m) { m = x[i]; best = i; }
  return best;
}

/** numpy.fmax / fmin: the other value when one is NaN. */
export const fmax = (a, b) => (isNum(a) ? (isNum(b) ? Math.max(a, b) : a) : b);
export const fmin = (a, b) => (isNum(a) ? (isNum(b) ? Math.min(a, b) : a) : b);

export function fmaxArrays(...arrays) {
  const n = arrays[0].length;
  const out = full(n);
  for (let i = 0; i < n; i++) {
    let v = NaN_;
    for (const a of arrays) v = fmax(v, a[i]);
    out[i] = v;
  }
  return out;
}

export function fminArrays(...arrays) {
  const n = arrays[0].length;
  const out = full(n);
  for (let i = 0; i < n; i++) {
    let v = NaN_;
    for (const a of arrays) v = fmin(v, a[i]);
    out[i] = v;
  }
  return out;
}

/** numpy.searchsorted on a sorted array. */
export function searchsorted(a, v, side = "left") {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (side === "left" ? a[mid] < v : a[mid] <= v) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** numpy.interp: linear, clamped at both ends. xp must be increasing. */
export function interp(x, xp, fp) {
  const n = xp.length;
  if (!n) return NaN_;
  if (x <= xp[0]) return fp[0];
  if (x >= xp[n - 1]) return fp[n - 1];
  const j = searchsorted(xp, x, "right");
  const i = j - 1;
  const w = (x - xp[i]) / (xp[j] - xp[i]);
  return fp[i] + w * (fp[j] - fp[i]);
}

/** Least-squares polynomial (numpy.polyfit): coefficients, highest power first. */
export function polyfit(x, y, deg) {
  const m = deg + 1;
  // Scale x for a well-conditioned system (numpy scales the columns as well).
  let scale = 0;
  for (const v of x) scale = Math.max(scale, Math.abs(v));
  scale = scale || 1;
  const ata = Array.from({ length: m }, () => new Float64Array(m));
  const aty = new Float64Array(m);
  for (let k = 0; k < x.length; k++) {
    const xs = x[k] / scale;
    const pow = new Float64Array(m);
    pow[0] = 1;
    for (let j = 1; j < m; j++) pow[j] = pow[j - 1] * xs;
    for (let i = 0; i < m; i++) {
      aty[i] += pow[i] * y[k];
      for (let j = 0; j < m; j++) ata[i][j] += pow[i] * pow[j];
    }
  }
  const c = solve(ata, aty);   // c[j]: coefficient of (x/scale)^j
  const out = new Float64Array(m);
  for (let j = 0; j < m; j++) out[deg - j] = c[j] / scale ** j;
  return out;
}

export function polyval(p, x) {
  let v = 0;
  for (const c of p) v = v * x + c;
  return v;
}

/** Solve a small linear system (Gaussian elimination with partial pivoting). */
export function solve(a, b) {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
    [m[col], m[piv]] = [m[piv], m[col]];
    const d = m[col][col];
    if (d === 0) continue;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r][col] / d;
      if (f === 0) continue;
      for (let c = col; c <= n; c++) m[r][c] -= f * m[col][c];
    }
  }
  return Float64Array.from({ length: n }, (_, i) => m[i][n] / m[i][i]);
}

const factorial = (k) => (k <= 1 ? 1 : k * factorial(k - 1));

/** scipy.signal.savgol_coeffs(window, poly, deriv, delta, use="dot"): weights for x[i-half .. i+half]. */
function savgolWeights(window, poly, deriv, delta) {
  const half = (window - 1) / 2;
  const m = poly + 1;
  // Minimum-norm solution of A c = y with A[j][k] = (k - half)^j: c = A^T (A A^T)^-1 y.
  const xs = Array.from({ length: window }, (_, k) => k - half);
  const a = Array.from({ length: m }, (_, j) => xs.map((x) => x ** j));
  const aat = Array.from({ length: m }, (_, i) => Float64Array.from({ length: m }, (_, j) =>
    a[i].reduce((s, v, k) => s + v * a[j][k], 0)));
  const y = new Float64Array(m);
  y[deriv] = factorial(deriv) / delta ** deriv;
  const z = solve(aat, y);
  return xs.map((_, k) => a.reduce((s, row, j) => s + row[k] * z[j], 0));
}

function polyder(p, d) {
  let q = Array.from(p);
  for (let r = 0; r < d; r++) {
    const n = q.length - 1;
    q = q.slice(0, -1).map((c, i) => c * (n - i));
  }
  return q.length ? q : [0];
}

/** scipy.signal.savgol_filter(x, window, poly, deriv, delta) with the default mode "interp". */
export function savgolFilter(x, window, poly, deriv = 0, delta = 1) {
  const n = x.length;
  const half = (window - 1) / 2;
  const w = savgolWeights(window, poly, deriv, delta);
  const out = full(n, 0);
  for (let i = half; i < n - half; i++) {
    let s = 0;
    for (let k = 0; k < window; k++) s += w[k] * x[i - half + k];
    out[i] = s;
  }
  const edge = (start, from, to) => {
    const xs = Array.from({ length: window }, (_, k) => k);
    let p = polyfit(xs, Array.from({ length: window }, (_, k) => x[start + k]), poly);
    if (deriv > 0) p = polyder(p, deriv);
    for (let i = from; i < to; i++) out[i] = polyval(p, i - start) / delta ** deriv;
  };
  edge(0, 0, half);
  edge(n - window, n - half, n);
  return out;
}

/** angles.fill_gaps: linearly interpolate interior NaN runs of at most maxGap samples. */
export function fillGaps(x, maxGap) {
  const out = Float64Array.from(x);
  const n = out.length;
  const known = [];
  for (let i = 0; i < n; i++) if (!Number.isNaN(out[i])) known.push(i);
  if (known.length === 0 || known.length === n) return out;
  let start = -1;
  for (let i = 0; i <= n; i++) {
    if (i < n && Number.isNaN(x[i])) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      const length = i - start;
      if (length <= maxGap && start > 0 && i < n) {
        const a = start - 1, b = i;
        for (let j = start; j < i; j++) out[j] = x[a] + (x[b] - x[a]) * (j - a) / (b - a);
      }
      start = -1;
    }
  }
  return out;
}

/** angles.smooth: Savitzky-Golay smoothing (or smoothed derivative per second) that tolerates NaN. */
export function smooth(x, fps, windowS = 0.09, poly = 3, deriv = 0) {
  const n = x.length;
  const window = Math.max(pyRound(windowS * fps) | 1, 3);
  poly = Math.min(poly, window - 1);
  if (n < window) return deriv ? full(n) : Float64Array.from(x);
  const known = [];
  for (let i = 0; i < n; i++) if (!Number.isNaN(x[i])) known.push(i);
  if (!known.length) return Float64Array.from(x);
  const filled = full(n);
  const kx = known.map((i) => i), ky = known.map((i) => x[i]);
  for (let i = 0; i < n; i++) filled[i] = Number.isNaN(x[i]) ? interp(i, kx, ky) : x[i];
  const out = savgolFilter(filled, window, poly, deriv, 1 / fps);
  if (known.length < n) {
    // Values next to missing data are not trusted (numpy.convolve(nan, ones(window), "same") > 0).
    const half = (window - 1) / 2;
    const nan = Uint8Array.from({ length: n }, (_, i) => (Number.isNaN(x[i]) ? 1 : 0));
    for (let i = 0; i < n; i++) {
      for (let k = Math.max(0, i - half); k <= Math.min(n - 1, i + half); k++) {
        if (nan[k]) { out[i] = NaN_; break; }
      }
    }
  }
  return out;
}

/** angles.interp_at: value at a time, linearly interpolated; NaN outside. */
export function interpAt(t, x, time) {
  const n = t.length;
  if (!n || !(t[0] <= time && time <= t[n - 1])) return NaN_;
  const i = searchsorted(t, time, "left");
  if (i === 0) return x[0];
  const t0 = t[i - 1], t1 = t[i];
  const w = t1 === t0 ? 0 : (time - t0) / (t1 - t0);
  return (1 - w) * x[i - 1] + w * x[i];
}

/** video_events.rolling_median: median within ±half seconds around every sample (NaN ignored). */
export function rollingMedian(t, x, half) {
  const n = x.length;
  const out = full(n);
  for (let i = 0; i < n; i++) {
    const lo = searchsorted(t, t[i] - half, "left");
    const hi = searchsorted(t, t[i] + half, "right");
    const w = [];
    for (let k = lo; k < hi; k++) if (isNum(x[k])) w.push(x[k]);
    if (w.length) out[i] = median(w);
  }
  return out;
}

/** video_events._runs: index ranges where mask is true, bridging gaps up to maxGap. */
export function runs(mask, maxGap = 1) {
  const idx = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) idx.push(i);
  if (!idx.length) return [];
  const out = [];
  let start = idx[0], prev = idx[0];
  for (const i of idx.slice(1)) {
    if (i - prev > maxGap + 1) { out.push([start, prev]); start = i; }
    prev = i;
  }
  out.push([start, prev]);
  return out;
}

export function where(mask) {
  const out = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) out.push(i);
  return out;
}

/** Indices with t0 <= t <= t1. */
export function windowIdx(t, t0, t1) {
  const out = [];
  for (let i = 0; i < t.length; i++) if (t[i] >= t0 && t[i] <= t1) out.push(i);
  return out;
}

export const take = (x, idx) => idx.map((i) => x[i]);
export const nanToNum = (v) => (Number.isNaN(v) ? 0 : v);
export const degrees = (r) => r * 180 / Math.PI;

/** numpy.unwrap applied to the finite values of an array (in place on those positions). */
export function unwrapFinite(a) {
  const idx = where(Array.from(a, (v) => isNum(v)));
  const orig = idx.map((i) => a[i]);
  let correction = 0;
  for (let k = 1; k < idx.length; k++) {
    const dd = orig[k] - orig[k - 1];
    const m = 2 * Math.PI;
    let ddmod = (((dd + Math.PI) % m) + m) % m - Math.PI;
    if (ddmod === -Math.PI && dd > 0) ddmod = Math.PI;
    let pc = ddmod - dd;
    if (Math.abs(dd) < Math.PI) pc = 0;
    correction += pc;
    a[idx[k]] = orig[k] + correction;
  }
  return a;
}
