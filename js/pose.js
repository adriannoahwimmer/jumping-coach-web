// The skeleton of every analysed picture of a clip (port of app/analysis/pose.py PoseSeries).

import { median } from "./num.js";

export const LANDMARKS = [
  "nose", "left_eye_inner", "left_eye", "left_eye_outer", "right_eye_inner", "right_eye",
  "right_eye_outer", "left_ear", "right_ear", "mouth_left", "mouth_right",
  "left_shoulder", "right_shoulder", "left_elbow", "right_elbow", "left_wrist", "right_wrist",
  "left_pinky", "right_pinky", "left_index", "right_index", "left_thumb", "right_thumb",
  "left_hip", "right_hip", "left_knee", "right_knee", "left_ankle", "right_ankle",
  "left_heel", "right_heel", "left_foot_index", "right_foot_index",
];
export const IDX = Object.fromEntries(LANDMARKS.map((n, i) => [n, i]));
export const N = LANDMARKS.length;

export class PoseSeries {
  /**
   * t: seconds per picture; x, y, z, vis: Float64Array(n * 33) (pixels, y grows downwards);
   * valid: Uint8Array(n), 0 where no person was found.
   */
  constructor(stream, width, height, t, x, y, z, vis, valid) {
    Object.assign(this, { stream, width, height, t, x, y, z, vis, valid });
    this._cache = new Map();
  }

  get length() { return this.t.length; }

  /** Pictures per second, from the usual spacing of the pictures. */
  get fps() {
    if (this.t.length < 2) return 0;
    const d = [];
    for (let i = 1; i < this.t.length; i++) d.push(this.t[i] - this.t[i - 1]);
    const dt = median(d);
    return dt > 0 ? 1 / dt : 0;
  }

  /** {x, y} of one landmark over all pictures. */
  point(name) {
    if (!this._cache.has(name)) {
      const j = IDX[name];
      const n = this.t.length;
      const px = new Float64Array(n), py = new Float64Array(n);
      for (let i = 0; i < n; i++) { px[i] = this.x[i * N + j]; py[i] = this.y[i * N + j]; }
      this._cache.set(name, { x: px, y: py });
    }
    return this._cache.get(name);
  }

  visOf(i, name) { return this.vis[i * N + IDX[name]]; }
  zOf(i, name) { return this.z[i * N + IDX[name]]; }

  /** A part of the series (indices into it), e.g. only the flight. */
  subset(indices, stream = this.stream) {
    const n = indices.length;
    const pick = (arr, per) => {
      const out = new Float64Array(n * per);
      indices.forEach((i, k) => out.set(arr.subarray(i * per, (i + 1) * per), k * per));
      return out;
    };
    return new PoseSeries(stream, this.width, this.height, Float64Array.from(indices, (i) => this.t[i]),
      pick(this.x, N), pick(this.y, N), pick(this.z, N), pick(this.vis, N), Uint8Array.from(indices, (i) => this.valid[i]));
  }

  /** Read a pose_<stream>.csv written by the Python version (for the tests). */
  static fromCsv(text, stream = "color") {
    const lines = text.trim().split(/\r?\n/).slice(1);
    const n = lines.length;
    const t = new Float64Array(n), valid = new Uint8Array(n);
    const x = new Float64Array(n * N), y = new Float64Array(n * N), z = new Float64Array(n * N), vis = new Float64Array(n * N);
    let width = 0, height = 0;
    lines.forEach((line, i) => {
      const v = line.split(",").map(Number);
      t[i] = v[1]; width = v[2]; height = v[3]; valid[i] = v[4] > 0.5 ? 1 : 0;
      for (let j = 0; j < N; j++) {
        x[i * N + j] = v[5 + 4 * j]; y[i * N + j] = v[6 + 4 * j]; z[i * N + j] = v[7 + 4 * j]; vis[i * N + j] = v[8 + 4 * j];
      }
    });
    return new PoseSeries(stream, width, height, t, x, y, z, vis, valid);
  }
}

export const segLen = (a, b, i) => Math.hypot(a.x[i] - b.x[i], a.y[i] - b.y[i]);
