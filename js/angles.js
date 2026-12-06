// Joint angles from a side-view skeleton (port of app/analysis/angles.py).
//
//   knee   angle at the knee between thigh and shank       180° = straight leg
//   hip    angle at the hip between trunk and thigh        180° = fully extended
//   ankle  angle at the ankle between shank and foot       about 100° standing, 140° pointed
//   arm    upper arm relative to the trunk                 0° hanging down, 90° horizontal in
//                                                          front, 180° overhead, negative = behind
//   trunk  lean of the trunk from vertical                 0° upright, positive = leaning forward

import { IDX, N } from "./pose.js";
import { degrees, fillGaps, full, interpAt, isNum, median, nanmean, pyRound, smooth, unwrapFinite } from "./num.js";

export const SIDE_LANDMARKS = ["shoulder", "elbow", "wrist", "hip", "knee", "ankle", "heel", "foot_index"];

function jointAngle(a, b, c) {
  const n = a.x.length;
  const out = full(n);
  for (let i = 0; i < n; i++) {
    const v1x = a.x[i] - b.x[i], v1y = a.y[i] - b.y[i], v2x = c.x[i] - b.x[i], v2y = c.y[i] - b.y[i];
    out[i] = degrees(Math.atan2(Math.abs(v1x * v2y - v1y * v2x), v1x * v2x + v1y * v2y));
  }
  return out;
}

function visMean(pose, side, use) {
  let s = 0, k = 0;
  for (let i = 0; i < pose.length; i++) {
    if (!use[i]) continue;
    for (const name of SIDE_LANDMARKS) { s += pose.vis[i * N + IDX[`${side}_${name}`]]; k++; }
  }
  return k ? s / k : 0;
}

/** The side of the body that faces the camera. `sel` restricts the decision to some pictures. */
export function chooseSide(pose, sel = null) {
  let use = Array.from(pose.valid, (v, i) => !!v && (sel ? !!sel[i] : true));
  if (!use.some(Boolean)) use = Array.from(pose.valid, Boolean);
  const scores = { left: visMean(pose, "left", use), right: visMean(pose, "right", use) };
  if (Math.abs(scores.left - scores.right) < 0.03 && use.some(Boolean)) {
    const z = {};
    for (const side of ["left", "right"]) {
      const vals = [];
      for (let i = 0; i < pose.length; i++) {
        if (!use[i]) continue;
        vals.push(pose.z[i * N + IDX[`${side}_hip`]], pose.z[i * N + IDX[`${side}_shoulder`]]);
      }
      z[side] = nanmean(vals);
    }
    return z.left <= z.right ? "left" : "right";
  }
  return scores.left >= scores.right ? "left" : "right";
}

/** How well the model saw one body side (0..1). */
export function sideVisibility(pose, side, sel = null) {
  const use = Array.from(pose.valid, (v, i) => !!v && (sel ? !!sel[i] : true));
  return visMean(pose, side, use);
}

/** +1 when the athlete faces the right edge of the picture, -1 when facing left. */
export function facingDirection(pose, side) {
  const toe = pose.point(`${side}_foot_index`).x, heel = pose.point(`${side}_heel`).x;
  const d = [];
  for (let i = 0; i < toe.length; i++) if (isNum(toe[i] - heel[i])) d.push(toe[i] - heel[i]);
  if (d.length && Math.abs(median(d)) > 1e-6) return median(d) > 0 ? 1 : -1;
  const nose = pose.point("nose").x, ls = pose.point("left_shoulder").x, rs = pose.point("right_shoulder").x;
  const e = [];
  for (let i = 0; i < nose.length; i++) { const v = nose[i] - (ls[i] + rs[i]) / 2; if (isNum(v)) e.push(v); }
  return e.length === 0 || median(e) >= 0 ? 1 : -1;
}

export class AngleSeries {
  constructor(t, fps, side, facing) {
    Object.assign(this, { t, fps, side, facing, angle: {}, velocity: {} });
  }
  at(name, time) { return interpAt(this.t, this.angle[name], time); }
}

export function computeAngles(pose, side = null) {
  side = side || chooseSide(pose);
  const facing = facingDirection(pose, side);
  const fps = pose.fps || 30;
  const p = Object.fromEntries(SIDE_LANDMARKS.map((n) => [n, pose.point(`${side}_${n}`)]));
  const maxGap = Math.max(1, pyRound(0.08 * fps));
  const raw = {
    knee: jointAngle(p.hip, p.knee, p.ankle),
    hip: jointAngle(p.shoulder, p.hip, p.knee),
    ankle: jointAngle(p.knee, p.ankle, p.foot_index),
  };
  const n = pose.length;
  // Upper arm relative to the trunk, signed: positive in front of the body.
  const arm = full(n);
  for (let i = 0; i < n; i++) {
    const tx = p.hip.x[i] - p.shoulder.x[i], ty = p.hip.y[i] - p.shoulder.y[i];
    const ux = p.elbow.x[i] - p.shoulder.x[i], uy = p.elbow.y[i] - p.shoulder.y[i];
    arm[i] = -facing * Math.atan2(tx * uy - ty * ux, tx * ux + ty * uy);
  }
  const ok = [];
  for (let i = 0; i < n; i++) if (isNum(arm[i])) ok.push(i);
  if (ok.length) {
    unwrapFinite(arm);   // no jump from +180° to -180° when the arm passes overhead
    // Keep the series anchored so that a hanging arm reads close to 0°.
    const firstK = Math.max(3, Math.trunc(0.3 * fps));
    const head = ok.slice(0, firstK).map((i) => arm[i]);
    const shift = 2 * Math.PI * pyRound(median(head) / (2 * Math.PI));
    for (const i of ok) arm[i] -= shift;
  }
  raw.arm = arm.map(degrees);
  const trunk = full(n);
  for (let i = 0; i < n; i++) {
    const ux = p.shoulder.x[i] - p.hip.x[i], uy = p.shoulder.y[i] - p.hip.y[i];
    trunk[i] = degrees(Math.atan2(facing * ux, -uy));
  }
  raw.trunk = trunk;
  const series = new AngleSeries(pose.t, fps, side, facing);
  for (const [name, values] of Object.entries(raw)) {
    const filled = fillGaps(values, maxGap);
    series.angle[name] = smooth(filled, fps, 0.09, 3);
    series.velocity[name] = smooth(filled, fps, 0.11, 3, 1);
  }
  return series;
}
