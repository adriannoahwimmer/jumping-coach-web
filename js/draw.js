// Drawing the skeleton and the measured heights into pictures of the video.

import { IDX, N } from "./pose.js";
import { isNum, percentile } from "./num.js";

const LEFT = "#3caaff", RIGHT = "#ffaa3c", MID = "#ebebeb";
export const LEVEL_COLOURS = { floor: "#cdcdcd", hand: "#d28e05", head: "#00a888" };
const BONES = [
  ["left_shoulder", "left_elbow", LEFT], ["left_elbow", "left_wrist", LEFT], ["left_hip", "left_knee", LEFT],
  ["left_knee", "left_ankle", LEFT], ["left_ankle", "left_heel", LEFT], ["left_heel", "left_foot_index", LEFT],
  ["left_ankle", "left_foot_index", LEFT],
  ["right_shoulder", "right_elbow", RIGHT], ["right_elbow", "right_wrist", RIGHT], ["right_hip", "right_knee", RIGHT],
  ["right_knee", "right_ankle", RIGHT], ["right_ankle", "right_heel", RIGHT], ["right_heel", "right_foot_index", RIGHT],
  ["right_ankle", "right_foot_index", RIGHT],
  ["left_shoulder", "right_shoulder", MID], ["left_hip", "right_hip", MID], ["left_shoulder", "left_hip", MID],
  ["right_shoulder", "right_hip", MID],
];
const JOINTS = ["nose", ...["shoulder", "elbow", "wrist", "hip", "knee", "ankle", "heel", "foot_index"].flatMap((p) => [`left_${p}`, `right_${p}`])];

/** Row of the skeleton nearest to a video time, or -1 when none is close enough. */
export function rowAt(pose, time) {
  if (!pose || !pose.length) return -1;
  let best = 0;
  for (let i = 1; i < pose.length; i++) if (Math.abs(pose.t[i] - time) < Math.abs(pose.t[best] - time)) best = i;
  const fps = pose.fps || 30;
  return Math.abs(pose.t[best] - time) <= Math.max(0.6 / fps, 0.02) ? best : -1;
}

/** Skeleton of row k, drawn with picture coordinates mapped by (scale, offset). */
export function drawSkeleton(ctx, pose, k, map = (x, y) => [x, y], lineWidth = 3) {
  if (k < 0 || !pose.valid[k]) return;
  const at = (name) => {
    const j = IDX[name];
    const x = pose.x[k * N + j], y = pose.y[k * N + j];
    return isNum(x) && isNum(y) && pose.vis[k * N + j] >= 0.3 ? map(x, y) : null;
  };
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineWidth = lineWidth;
  for (const [a, b, colour] of BONES) {
    const pa = at(a), pb = at(b);
    if (!pa || !pb) continue;
    ctx.strokeStyle = colour;
    ctx.beginPath(); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pb[0], pb[1]); ctx.stroke();
  }
  ctx.fillStyle = "#ffffff";
  for (const name of JOINTS) {
    const p = at(name);
    if (!p) continue;
    ctx.beginPath(); ctx.arc(p[0], p[1], 0.8 * lineWidth, 0, 2 * Math.PI); ctx.fill();
  }
  ctx.restore();
}

/** Box around the athlete over a time span, with some image rows that must be inside too. */
export function cropBox(pose, t0, t1, extraY = [], margin = 0.14) {
  const xs = [], ys = [];
  for (let i = 0; i < pose.length; i++) {
    if (pose.t[i] < t0 || pose.t[i] > t1 || !pose.valid[i]) continue;
    for (let j = 0; j < N; j++) {
      const x = pose.x[i * N + j], y = pose.y[i * N + j];
      if (isNum(x) && isNum(y)) { xs.push(x); ys.push(y); }
    }
  }
  if (!xs.length) return null;
  let x0 = percentile(xs, 1), x1 = percentile(xs, 99), y0 = percentile(ys, 1), y1 = percentile(ys, 99);
  for (const y of extraY) if (isNum(y)) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const mx = margin * (x1 - x0) + 30, my = margin * (y1 - y0) + 20;
  x0 = Math.max(0, Math.trunc(x0 - mx)); x1 = Math.min(pose.width, Math.trunc(x1 + mx));
  y0 = Math.max(0, Math.trunc(y0 - my)); y1 = Math.min(pose.height, Math.trunc(y1 + my));
  const missing = Math.trunc(0.62 * (y1 - y0)) - (x1 - x0);         // wide enough for the labels
  if (missing > 0) {
    x0 -= missing >> 1; x1 += missing - (missing >> 1);
    if (x0 < 0) { x1 = Math.min(pose.width, x1 - x0); x0 = 0; }
    if (x1 > pose.width) { x0 = Math.max(0, pose.width - (x1 - x0)); x1 = pose.width; }
  }
  return x1 - x0 < 40 || y1 - y0 < 40 ? null : [x0, y0, x1, y1];
}

function label(ctx, text, x, y, colour, size) {
  ctx.font = `600 ${size}px system-ui, sans-serif`;
  const w = ctx.measureText(text).width;
  ctx.fillStyle = "rgba(0,0,0,0.62)";
  ctx.fillRect(x - 4, y - size, w + 8, size + 6);
  ctx.fillStyle = colour;
  ctx.fillText(text, x, y);
  return w;
}

/**
 * One key moment as a picture: the video picture cut to `box`, the skeleton, the joint values
 * and horizontal lines at measured heights ([image row, text, colour key, "left"|"right"]).
 */
export function drawMoment(canvas, frame, pose, k, box, { levels = [], labels = {}, side = "right", facing = 1 } = {}) {
  const [x0, y0, x1, y1] = box;
  const scale = Math.min(1, 520 / (y1 - y0));
  canvas.width = Math.round((x1 - x0) * scale);
  canvas.height = Math.round((y1 - y0) * scale);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(frame, x0, y0, x1 - x0, y1 - y0, 0, 0, canvas.width, canvas.height);
  const map = (x, y) => [(x - x0) * scale, (y - y0) * scale];
  const lw = Math.max(2, canvas.height / 170);
  drawSkeleton(ctx, pose, k, map, lw);
  const size = Math.max(11, Math.round(canvas.height / 34));
  for (const [y, text, colour, anchor] of levels) {
    if (!isNum(y)) continue;
    const yy = Math.min(Math.max((y - y0) * scale, 2), canvas.height - 3);
    ctx.strokeStyle = LEVEL_COLOURS[colour] || colour;
    ctx.lineWidth = lw;
    ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(canvas.width, yy); ctx.stroke();
    ctx.font = `600 ${size}px system-ui, sans-serif`;
    const w = ctx.measureText(text).width;
    label(ctx, text, anchor === "left" ? 8 : canvas.width - w - 10, yy - 6, LEVEL_COLOURS[colour] || colour, size);
  }
  if (k >= 0 && pose.valid[k]) {
    for (const [joint, text] of Object.entries(labels)) {
      const j = IDX[`${side}_${joint}`];
      const x = pose.x[k * N + j], y = pose.y[k * N + j];
      if (!isNum(x) || !isNum(y) || text === "–") continue;
      const [px, py] = map(x, y);
      // Behind the athlete, so the value does not cover the arms.
      const dx = -facing * 0.08 * canvas.width;
      label(ctx, text, px + dx - (dx < 0 ? size * 2.2 : 0), py, "#ffffff", size);
    }
  }
}
