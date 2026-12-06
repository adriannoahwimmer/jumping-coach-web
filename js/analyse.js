// From a video file to the numbers, in stages (port of pipeline.analyse_folder):
//
//   0. Long videos only: a quick look at about 10 pictures per second to find the jump and
//      the standing reach. Only those parts are analysed carefully.
//   1. Skeleton of every picture in those parts -> first result.
//   2. A closer look at the pictures that matter (top of the head while standing tall,
//      fingertips while reaching and at the top of the jump) -> final result.

import { N, PoseSeries } from "./pose.js";
import { chooseSide } from "./angles.js";
import { flightCandidates } from "./events.js";
import { findReachStance } from "./heights.js";
import { analysePose } from "./metrics.js";
import { Detail, bodyPxOf, handTip, headTop } from "./detail.js";
import { closeUpModels, poseModel } from "./models.js";
import { frameTimes, grab, visitFrames } from "./video.js";
import { pyRound } from "./num.js";

const LONG_CLIP_S = 6.5;
const COARSE_RATE = 10.0;
const BEFORE_JUMP_S = 2.2;
const AFTER_JUMP_S = 0.9;
const TALL_BEFORE_REACH_S = 2.5;   // standing tall before reaching up: the head is measured there
const POSE_MAX_SIDE = 640;          // as the Python version: the model looks at a 256-pixel crop anyway
const MAX_CLOSE_UPS = 60;

export const timing = { frames: 0, seekMs: 0, modelMs: 0, closeUps: 0, closeUpMs: 0 };

/** Run the skeleton model over the pictures at the given times. */
async function extractPose(src, times, onProgress) {
  const model = await poseModel();
  let mark = performance.now();
  const t = [], x = [], y = [], z = [], vis = [], valid = [];
  let t0 = null, lastMs = -1, prev = -Infinity;
  const canvas = new OffscreenCanvas(2, 2);
  try {
    await visitFrames(src, times, (time) => {
      const reached = performance.now();
      timing.seekMs += reached - mark;
      mark = reached;
      if (time <= prev + 1e-6) return;                  // the browser showed the same picture again
      prev = time;
      const image = grab(src.video, POSE_MAX_SIDE, canvas);
      if (t0 === null) t0 = time;
      const ms = Math.max(pyRound((time - t0) * 1000), lastMs + 1);
      lastMs = ms;
      const found = model.detectForVideo(image, ms);
      const lm = found.landmarks && found.landmarks[0];
      t.push(time);
      for (let j = 0; j < N; j++) {
        const p = lm ? lm[j] : null;
        x.push(p ? p.x * src.width : NaN);
        y.push(p ? p.y * src.height : NaN);
        z.push(p ? p.z * src.width : NaN);
        vis.push(p ? (p.visibility ?? 0) : 0);
      }
      valid.push(lm ? 1 : 0);
      timing.frames += 1;
      const done = performance.now();
      timing.modelMs += done - mark;
      mark = done;
    }, onProgress);
  } finally {
    model.close();
  }
  return new PoseSeries("video", src.width, src.height, Float64Array.from(t), Float64Array.from(x), Float64Array.from(y),
    Float64Array.from(z), Float64Array.from(vis), Uint8Array.from(valid));
}

/** The parts of a long video worth analysing carefully: around the jump and the standing reach. */
function findClipWindows(coarse) {
  if (coarse.valid.reduce((s, v) => s + v, 0) < 6) return [];
  const side = chooseSide(coarse);
  const spans = [];
  let exclude = null;
  const jumps = flightCandidates(coarse, side);
  if (jumps.length) {
    const [up, down] = jumps[0];
    spans.push([up - BEFORE_JUMP_S, down + AFTER_JUMP_S]);
    exclude = [up - 1.0, down + 0.5];
  }
  const stance = findReachStance(coarse, side, exclude);
  if (stance) spans.push([stance.t0 - 0.25 - TALL_BEFORE_REACH_S, Math.min(stance.t1, stance.t0 + 1.5) + 0.25]);
  spans.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [a, b] of spans) {
    if (merged.length && a <= merged[merged.length - 1][1] + 0.3) merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], b);
    else merged.push([a, b]);
  }
  return merged;
}

const r3 = (v) => Math.round(v * 1000) / 1000;

/** The parts of the clip the close-up models should look at: (from, to, every n-th picture). */
function detailSpans(va, bodyHeightM) {
  const spans = [];
  if (va.stance) {
    spans.push([r3(va.stance.t0), r3(Math.min(va.stance.t1, va.stance.t0 + 2.5)), 2]);
    const up = va.stance.upright;
    if (up) spans.push([r3(up.t0), r3(Math.min(up.t1, up.t0 + 2.0)), 2]);
  }
  const peak = va.levels && va.levels.t_hand_peak;
  if (va.status === "ok" && peak !== undefined && peak !== null && bodyHeightM) spans.push([r3(peak - 0.14), r3(peak + 0.14), 1]);
  return spans;
}

/** Top of the head and fingertips in the pictures inside the spans. */
async function measureDetails(src, pose, spans, detail, onProgress) {
  const stepOf = (time) => {
    const steps = spans.filter(([a, b]) => a - 1e-6 <= time && time <= b + 1e-6).map((s) => s[2]);
    return steps.length ? Math.min(...steps) : 0;
  };
  const wanted = [], rows = [];
  const counters = {};
  for (let k = 0; k < pose.length; k++) {
    const step = stepOf(pose.t[k]);
    if (step && pose.valid[k]) {
      counters[step] = (counters[step] || 0) + 1;
      if ((counters[step] - 1) % step === 0) { wanted.push(pose.t[k]); rows.push(k); }
    }
  }
  const times = wanted.slice(0, MAX_CLOSE_UPS), ks = rows.slice(0, MAX_CLOSE_UPS);
  if (!times.length) return detail;
  const { segmenter, hands } = await closeUpModels();
  const entries = [];
  let n = 0;
  const canvas = new OffscreenCanvas(2, 2);
  await visitFrames(src, times, (time) => {
    const started = performance.now();
    const k = ks[n++];
    const frame = grab(src.video, null, canvas);
    const xy = Array.from({ length: N }, (_, j) => [pose.x[k * N + j], pose.y[k * N + j]]);
    const vis = Array.from({ length: N }, (_, j) => pose.vis[k * N + j]);
    const bodyPx = bodyPxOf(xy);
    entries.push({ t: pose.t[k], head: headTop(segmenter, frame, xy, bodyPx),
                   tips: { left: handTip(hands, frame, xy, vis, "left", bodyPx), right: handTip(hands, frame, xy, vis, "right", bodyPx) } });
    timing.closeUps += 1;
    timing.closeUpMs += performance.now() - started;
  }, onProgress);
  return (detail || new Detail()).merged(entries);
}

const sameSpan = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/**
 * profile: {bodyHeightM, tapeReachM, calibration}; progress(stage, fraction).
 * Returns {pose, detail, va}.
 */
export async function analyseVideo(src, profile, progress) {
  Object.assign(timing, { frames: 0, seekMs: 0, modelMs: 0, closeUps: 0, closeUpMs: 0, started: performance.now() });
  const times = frameTimes(src);
  const duration = times[times.length - 1] - times[0];
  const stage = (label, lo, hi) => (i, total) => progress(label, lo + (hi - lo) * i / total);
  let begin = 0;
  let wanted = times;
  if (duration > LONG_CLIP_S) {
    const step = Math.max(1, pyRound(src.fps / COARSE_RATE));
    const coarse = await extractPose(src, times.filter((_, i) => i % step === 0), stage("looking for the jump", 0, 0.25));
    begin = 0.25;
    const windows = findClipWindows(coarse);
    if (!windows.length) {
      progress("done", 1);
      return { pose: coarse, detail: null, va: analysePose(coarse, profile.bodyHeightM, profile.calibration, null, profile.tapeReachM) };
    }
    wanted = times.filter((t) => windows.some(([a, b]) => a <= t && t <= b));
  }
  const pose = await extractPose(src, wanted, stage("finding the skeleton", begin, 0.8));
  const run = (detail) => analysePose(pose, profile.bodyHeightM, profile.calibration, detail, profile.tapeReachM);
  let va = run(null);
  let detail = null;
  const spans = detailSpans(va, profile.bodyHeightM);
  if (spans.length) {
    try {
      detail = await measureDetails(src, pose, spans, null, stage("measuring head and fingertips", 0.8, 0.95));
      va = run(detail);
      // The top of the jump may have moved a little with the new numbers: look again there if needed.
      const again = detailSpans(va, profile.bodyHeightM).filter((s) => !spans.some((o) => sameSpan(o, s)));
      if (again.length) {
        detail = await measureDetails(src, pose, again, detail, stage("measuring head and fingertips", 0.95, 0.99));
        va = run(detail);
      }
    } catch (error) {
      console.error(error);
      va.closeUpError = String(error && error.message ? error.message : error);
    }
  }
  progress("done", 1);
  timing.totalMs = performance.now() - timing.started;
  return { pose, detail, va, timing: { ...timing } };
}
