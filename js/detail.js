// A closer look at single pictures: the top of the head and the fingertips
// (port of app/analysis/detail.py).
//
//   head   MediaPipe Image Segenter (selfie multiclass): hair and face pixel by pixel in a
//          cut-out around the head. The highest row of hair or face is the top of the head.
//   hand   MediaPipe Hand Landmarker: 21 points of a hand in a cut-out around the wrist. The
//          highest of them is the fingertip that would touch the wall.
//
// They run only on the pictures that matter (the standing reach and the top of the jump).

import { IDX } from "./pose.js";
import { SHOULDER_TO_ANKLE } from "./events.js";
import { isNum, median, percentile } from "./num.js";

const HAIR = 1, FACE = 3;
const HAND_LENGTH = [0.065, 0.15];

export class Detail {
  constructor(t = [], headY = [], tipY = { left: [], right: [] }, tipX = { left: [], right: [] }) {
    Object.assign(this, { t: Float64Array.from(t), head_y: Float64Array.from(headY),
                          tip_y: { left: Float64Array.from(tipY.left), right: Float64Array.from(tipY.right) },
                          tip_x: { left: Float64Array.from(tipX.left), right: Float64Array.from(tipX.right) } });
  }

  get length() { return this.t.length; }

  headBetween(t0, t1) {
    const v = [];
    for (let i = 0; i < this.t.length; i++) if (this.t[i] >= t0 - 1e-6 && this.t[i] <= t1 + 1e-6 && isNum(this.head_y[i])) v.push(this.head_y[i]);
    return v.length >= 2 ? median(v) : NaN;
  }

  /** Fingertip row of a hand that is held still (the upper part of what was seen). */
  tipBetween(t0, t1, hand) {
    const rows = this.tip_y[hand], v = [];
    for (let i = 0; i < this.t.length; i++) if (this.t[i] >= t0 - 1e-6 && this.t[i] <= t1 + 1e-6 && isNum(rows[i])) v.push(rows[i]);
    return v.length >= 2 ? percentile(v, 25) : NaN;
  }

  tipsNear(time, windowS, hand) {
    const rows = this.tip_y[hand], times = [], out = [];
    for (let i = 0; i < this.t.length; i++) if (Math.abs(this.t[i] - time) <= windowS && isNum(rows[i])) { times.push(this.t[i]); out.push(rows[i]); }
    return { times, rows: out };
  }

  static fromJson(d) {
    const arr = (a) => (a || []).map((v) => (v === null ? NaN : v));
    return new Detail(d.t || [], arr(d.head_y), { left: arr((d.tip_y || {}).left), right: arr((d.tip_y || {}).right) },
      { left: arr((d.tip_x || {}).left), right: arr((d.tip_x || {}).right) });
  }

  /** Merge new measurements (entries {t, head, tips: {left: [x,y]|null, right}}) into this one. */
  merged(entries) {
    const byTime = new Map();
    for (let i = 0; i < this.t.length; i++) {
      byTime.set(this.t[i].toFixed(4), { t: this.t[i], head: this.head_y[i], tips: Object.fromEntries(["left", "right"].map((s) =>
        [s, isNum(this.tip_y[s][i]) ? [this.tip_x[s][i], this.tip_y[s][i]] : null])) });
    }
    for (const e of entries) byTime.set(e.t.toFixed(4), e);
    const list = [...byTime.values()].sort((a, b) => a.t - b.t);
    const col = (s, k) => list.map((e) => (e.tips[s] ? e.tips[s][k] : NaN));
    return new Detail(list.map((e) => e.t), list.map((e) => e.head), { left: col("left", 1), right: col("right", 1) },
      { left: col("left", 0), right: col("right", 0) });
  }
}

/** Shoulder-hip-knee-ankle length of one side in one picture (landmarks as [[x, y], ...]). */
export function chainOf(xy, side) {
  const p = ["shoulder", "hip", "knee", "ankle"].map((n) => xy[IDX[`${side}_${n}`]]);
  let total = 0;
  for (let i = 0; i < 3; i++) total += Math.hypot(p[i][0] - p[i + 1][0], p[i][1] - p[i + 1][1]);
  return isNum(total) ? total : 0;
}

export const bodyPxOf = (xy) => Math.max(chainOf(xy, "left"), chainOf(xy, "right")) / SHOULDER_TO_ANKLE;

/** A cut-out of the frame, enlarged so that its longer side is `size` pixels. */
function cutOut(frame, x0, y0, x1, y1, size) {
  const zoom = size / Math.max(x1 - x0, y1 - y0);
  const canvas = new OffscreenCanvas(Math.round((x1 - x0) * zoom), Math.round((y1 - y0) * zoom));
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(frame, x0, y0, x1 - x0, y1 - y0, 0, 0, canvas.width, canvas.height);
  return { canvas, zoom };
}

/** Pixels of the 8-connected blob that contains (fx, fy) in a 0/1 mask. */
function blobAt(head, w, h, fx, fy) {
  const out = new Uint8Array(w * h);
  const stack = [fy * w + fx];
  out[fy * w + fx] = 1;
  while (stack.length) {
    const k = stack.pop();
    const x = k % w, y = (k - x) / w;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const j = yy * w + xx;
      if (head[j] && !out[j]) { out[j] = 1; stack.push(j); }
    }
  }
  return out;
}

/** Image row of the top of the head, or NaN. */
export function headTop(segmenter, frame, xy, bodyPx) {
  const pts = ["nose", "left_eye", "right_eye", "left_ear", "right_ear"].map((n) => xy[IDX[n]]).filter((p) => isNum(p[0]) && isNum(p[1]));
  if (pts.length < 2 || !isNum(bodyPx) || bodyPx < 60) return NaN;
  const cx = median(pts.map((p) => p[0])), cy = median(pts.map((p) => p[1]));
  const W = frame.width, H = frame.height;
  const x0 = Math.trunc(Math.max(cx - 0.17 * bodyPx, 0)), x1 = Math.trunc(Math.min(cx + 0.17 * bodyPx, W));
  const y0 = Math.trunc(Math.max(cy - 0.26 * bodyPx, 0)), y1 = Math.trunc(Math.min(cy + 0.12 * bodyPx, H));
  if (x1 - x0 < 24 || y1 - y0 < 24) return NaN;
  const { canvas, zoom } = cutOut(frame, x0, y0, x1, y1, 512);
  const result = segmenter.segment(canvas);
  const maskObj = result.categoryMask;
  const w = maskObj.width, h = maskObj.height;
  const mask = Uint8Array.from(maskObj.getAsUint8Array());
  result.close();
  const head = mask.map((c) => (c === HAIR || c === FACE ? 1 : 0));
  // Only the blob the face belongs to: not somebody else's hair at the edge of the cut-out.
  let fx = Math.min(Math.max(Math.trunc((cx - x0) * zoom), 0), w - 1);
  let fy = Math.min(Math.max(Math.trunc((cy - y0) * zoom), 0), h - 1);
  let blob;
  if (head[fy * w + fx]) {
    blob = blobAt(head, w, h, fx, fy);
  } else {
    // The blob with the most pixels next to the face point.
    let best = null, bestCount = 0;
    const seen = new Uint8Array(w * h);
    for (let y = Math.max(fy - 12, 0); y < Math.min(fy + 13, h); y++) for (let x = Math.max(fx - 12, 0); x < Math.min(fx + 13, w); x++) {
      if (!head[y * w + x] || seen[y * w + x]) continue;
      const b = blobAt(head, w, h, x, y);
      let count = 0;
      for (let yy = Math.max(fy - 12, 0); yy < Math.min(fy + 13, h); yy++) for (let xx = Math.max(fx - 12, 0); xx < Math.min(fx + 13, w); xx++) {
        if (b[yy * w + xx]) { count++; seen[yy * w + xx] = 1; }
      }
      if (count > bestCount) { bestCount = count; best = b; }
    }
    if (!best) return NaN;
    blob = best;
  }
  // The head's top must be a real edge, not a speckle, and not touch the upper edge.
  const minRow = Math.max(4, Math.trunc(0.02 * w));
  let top = -1;
  for (let y = 0; y < h && top < 0; y++) {
    let s = 0;
    for (let x = 0; x < w; x++) s += blob[y * w + x];
    if (s >= minRow) top = y;
  }
  if (top <= 1) return NaN;
  // A hood or a cap is "clothes" to the model: straight above the face it belongs to the head.
  const band = Math.max(3, Math.trunc(0.04 * bodyPx * zoom));
  const covered = (y) => {
    let s = 0, k = 0;
    for (let x = Math.max(fx - band, 0); x < Math.min(fx + band + 1, w); x++) { s += mask[y * w + x] !== 0 ? 1 : 0; k++; }
    return k > 0 && s / k >= 0.5;
  };
  const limit = Math.max(top - Math.trunc(0.07 * bodyPx * zoom), 1);
  while (top > limit && covered(top - 1)) top--;
  if (top <= 1) return NaN;
  return y0 + top / zoom;
}

/** [x, y] of the highest point of one hand, or null. */
export function handTip(hands, frame, xy, vis, side, bodyPx) {
  const wrist = xy[IDX[`${side}_wrist`]], elbow = xy[IDX[`${side}_elbow`]];
  const W = frame.width, H = frame.height;
  if (![...wrist, ...elbow].every(isNum) || vis[IDX[`${side}_wrist`]] < 0.4) return null;
  if (!(wrist[0] >= 0 && wrist[0] <= W && wrist[1] >= 0 && wrist[1] <= H) || !isNum(bodyPx) || bodyPx < 60) return null;
  const len = Math.max(Math.hypot(wrist[0] - elbow[0], wrist[1] - elbow[1]), 1);
  const cx = wrist[0] + (wrist[0] - elbow[0]) / len * 0.05 * bodyPx, cy = wrist[1] + (wrist[1] - elbow[1]) / len * 0.05 * bodyPx;
  const r = 0.17 * bodyPx;
  const x0 = Math.trunc(Math.max(cx - r, 0)), x1 = Math.trunc(Math.min(cx + r, W));
  const y0 = Math.trunc(Math.max(cy - r, 0)), y1 = Math.trunc(Math.min(cy + r, H));
  if (x1 - x0 < 24 || y1 - y0 < 24) return null;
  const { canvas, zoom } = cutOut(frame, x0, y0, x1, y1, 384);
  const found = hands.detect(canvas).landmarks || [];
  let best = null;
  for (const hand of found) {
    const pts = hand.map((p) => [p.x * canvas.width / zoom + x0, p.y * canvas.height / zoom + y0]);
    const length = Math.hypot(pts[12][0] - pts[0][0], pts[12][1] - pts[0][1]) / bodyPx;
    const off = Math.hypot(pts[0][0] - wrist[0], pts[0][1] - wrist[1]) / bodyPx;
    if (!(length >= HAND_LENGTH[0] && length <= HAND_LENGTH[1]) || off > 0.08) continue;
    if (best === null || off < best[0]) {
      let top = pts[0];
      for (const p of pts) if (p[1] < top[1]) top = p;
      best = [off, top[0], top[1]];
    }
  }
  return best === null ? null : [best[1], best[2]];
}
