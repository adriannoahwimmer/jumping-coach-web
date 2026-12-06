// Heights measured directly in the picture: the standing reach and the reaching hand
// (port of app/analysis/heights.py).
//
//   1. Standing reach (the calibration): the athlete stands still with one hand stretched up.
//      Measured in pixels above the floor: the hand, the hips, and a reference length known in
//      metres: the top of the head (= the entered body height) when the head model found it,
//      otherwise the eyes (93.6 % of the body height). Other lengths are stored as ratios to it.
//   2. Jump reach: the highest point of the hand above the floor during the jump.

import { IDX, N, segLen } from "./pose.js";
import { SHOULDER_TO_ANKLE, lowestFootY } from "./events.js";
import { fillGaps, fmin, isNum, median, nanmedian, nanpercentile, percentile, pyRound, rollingMedian, smooth } from "./num.js";

export const EYE_HEIGHT_FRACTION = 0.936;
const HAND_POINTS = ["wrist", "index", "pinky", "thumb"];
export const SAME_DISTANCE = 0.04;
const MIN_STANCE_S = 0.35;
const HEAD_ABOVE_EYES = [0.042, 0.088];
const TAPE_FACTOR = [0.90, 1.10];
const TIP_ABOVE_KNUCKLES = [0.0, 0.11];

/** Image y of the highest visible hand point per sample, and which hand (0 = left, 1 = right). */
export function handTopY(pose) {
  const n = pose.length;
  const perHand = ["left", "right"].map((side) => {
    const out = new Float64Array(n).fill(NaN);
    for (const part of HAND_POINTS) {
      const j = IDX[`${side}_${part}`];
      for (let i = 0; i < n; i++) {
        const x = pose.x[i * N + j], y = pose.y[i * N + j], v = pose.vis[i * N + j];
        const bad = !(v >= 0.5) || y < 0 || y > pose.height || x < 0 || x > pose.width || !isNum(y);
        if (!bad) out[i] = fmin(out[i], y);
      }
    }
    return out;
  });
  const top = perHand[0].map((v, i) => fmin(v, perHand[1][i]));
  const which = Array.from({ length: n }, (_, i) => {
    const a = perHand[0][i], b = perHand[1][i];
    if (!isNum(a) && !isNum(b)) return 0;
    if (!isNum(a)) return 1;
    if (!isNum(b)) return 0;
    return b < a ? 1 : 0;
  });
  return { top, which };
}

export function eyeY(pose) {
  const l = pose.point("left_eye").y, r = pose.point("right_eye").y;
  return Float64Array.from(l, (v, i) => (isNum(v) && isNum(r[i]) ? (v + r[i]) / 2 : isNum(v) ? v : isNum(r[i]) ? r[i] : NaN));
}

/** Shoulder-hip-knee-ankle length of one body side in pixels, per sample. */
export function segmentsPx(pose, side) {
  const p = Object.fromEntries(["shoulder", "hip", "knee", "ankle"].map((n) => [n, pose.point(`${side}_${n}`)]));
  return Float64Array.from({ length: pose.length }, (_, i) => segLen(p.shoulder, p.hip, i) + segLen(p.hip, p.knee, i) + segLen(p.knee, p.ankle, i));
}

function runsOf(mask) {
  const out = [];
  let start = null;
  for (let i = 0; i <= mask.length; i++) {
    const flag = i < mask.length && mask[i];
    if (flag && start === null) start = i;
    else if (!flag && start !== null) { out.push([start, i - 1]); start = null; }
  }
  return out;
}

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a + k);

/** The moment the athlete stands still with a hand stretched up, if the clip has one. */
export function findReachStance(pose, side, exclude = null, detail = null) {
  if (pose.valid.reduce((s, v) => s + v, 0) < 10) return null;
  const t = pose.t;
  const fps = pose.fps || 30;
  const gap = Math.max(1, pyRound(0.08 * fps));
  const seg = segmentsPx(pose, side);
  let body = rollingMedian(t, seg, 0.5).map((v) => v / SHOULDER_TO_ANKLE);
  if (!body.some(isNum)) return null;
  const bm = nanmedian(body);
  body = body.map((v) => (isNum(v) ? v : bm));
  const { top, which } = handTopY(pose);
  const topS = smooth(fillGaps(top, gap), fps, 0.09, 2);
  const nose = pose.point("nose").y;
  const lh = pose.point("left_hip"), rh = pose.point("right_hip");
  const hipX = lh.x.map((v, i) => (v + rh.x[i]) / 2), hipYs = lh.y.map((v, i) => (v + rh.y[i]) / 2);
  const feet = smooth(fillGaps(lowestFootY(pose), gap), fps, 0.05, 2);
  const ground = rollingMedian(t, feet, 0.6);
  const speed = (x) => smooth(fillGaps(x, gap), fps, 0.15, 2, 1).map(Math.abs);
  const sHy = speed(hipYs), sHx = speed(hipX), sTop = speed(top);
  const n = t.length;
  const still = Array.from({ length: n }, (_, i) =>
    sHy[i] < 0.15 * body[i] && sHx[i] < 0.25 * body[i] && sTop[i] < 0.25 * body[i] && Math.abs(ground[i] - feet[i]) < 0.03 * body[i]);
  const stance = Array.from({ length: n }, (_, i) => {
    let ok = still[i] && (nose[i] - topS[i]) > 0.15 * body[i] && isNum(topS[i]);
    if (exclude && t[i] >= exclude[0] && t[i] <= exclude[1]) ok = false;
    return ok;
  });

  const eyes = eyeY(pose);
  const ls = pose.point("left_shoulder"), rs = pose.point("right_shoulder");
  const sh = pose.point(`${side}_shoulder`), hp = pose.point(`${side}_hip`);
  let best = null;
  for (const [i0, i1] of runsOf(stance)) {
    if (t[i1] - t[i0] < MIN_STANCE_S) continue;
    const sel = range(i0, i1);
    const floor = nanmedian(sel.map((i) => feet[i]));
    const hand = nanpercentile(sel.map((i) => top[i]), 25);
    const reach = floor - hand;
    const bodyMed = nanmedian(sel.map((i) => body[i]));
    if (best === null || reach / bodyMed > best.reach_px / best.body_px) {
      const eyesM = nanmedian(sel.map((i) => eyes[i]));
      const across = sel.map((i) => Math.abs(ls.x[i] - rs.x[i]));
      const trunk = sel.map((i) => segLen(sh, hp, i));
      const sideOn = nanmedian(across.map((v, k) => v / trunk[k])) <= 0.45;
      const lifts = ["left", "right"].map((s) => {
        const toe = pose.point(`${s}_foot_index`).y, heel = pose.point(`${s}_heel`).y;
        return nanmedian(sel.map((i) => toe[i] - heel[i]));
      });
      const heelLift = lifts[1] > lifts[0] ? lifts[1] : lifts[0];     // Python's max(): a NaN first stays
      let tBest = sel[0], m = Infinity;
      for (const i of sel) if (isNum(top[i]) && top[i] < m) { m = top[i]; tBest = i; }
      const whichSel = sel.map((i) => which[i]);
      best = {
        t0: t[i0], t1: t[i1], t_best: t[tBest],
        reach_px: reach, upright_px: floor - eyesM,
        segments_px: nanmedian(sel.map((i) => seg[i])), body_px: bodyMed,
        ground_y: floor, hand_y: hand, hip_px: floor - nanmedian(sel.map((i) => hipYs[i])),
        hand: median(whichSel) < 0.5 ? "left" : "right",
        tiptoe: Boolean(sideOn && heelLift > 0.03 * bodyMed),
      };
    }
  }
  if (best === null || !isNum(best.upright_px) || best.upright_px <= 0) return null;

  // Standing tall with the arms down, on the same spot: there eyes and top of the head are
  // at their true height. While reaching, the head tilts and the body leans.
  const tall = Array.from({ length: n }, (_, i) => {
    const shoulders = fmin(ls.y[i], rs.y[i]);
    let ok = still[i] && topS[i] > shoulders && Math.abs(ground[i] - best.ground_y) < 0.02 * best.body_px
      && Math.abs(seg[i] / best.segments_px - 1) < 0.05 && Math.abs(t[i] - best.t_best) < 8.0;
    if (exclude && t[i] >= exclude[0] && t[i] <= exclude[1]) ok = false;
    return ok;
  });
  best.upright = null;
  const spans = runsOf(tall).filter(([a, b]) => t[b] - t[a] >= MIN_STANCE_S);
  if (spans.length) {
    let [a, b] = spans[0];
    for (const s of spans) if (t[s[1]] - t[s[0]] > t[b] - t[a]) [a, b] = s;
    const sel = range(a, b);
    const eyesTall = nanmedian(sel.map((i) => eyes[i]));
    const floorTall = nanmedian(sel.map((i) => feet[i]));
    if (isNum(eyesTall) && floorTall - eyesTall > 0) {
      best.upright = { t0: t[a], t1: t[b], ground_y: floorTall };
      best.upright_px = floorTall - eyesTall;
    }
  }
  const measuredAt = best.upright || best;

  // The reference length known in metres: the top of the head when found and plausible, else the eyes.
  Object.assign(best, { ref_px: best.upright_px, ref_frac: EYE_HEIGHT_FRACTION, ref_kind: "eyes", head_y: null, tip_y: null });
  if (detail) {
    const head = detail.headBetween(measuredAt.t0, measuredAt.t1);
    const aboveEyes = isNum(head) ? (measuredAt.ground_y - head) - best.upright_px : NaN;
    const share = isNum(aboveEyes) ? aboveEyes / (best.upright_px / EYE_HEIGHT_FRACTION) : NaN;
    if (best.upright !== null && isNum(share) && share >= HEAD_ABOVE_EYES[0] && share <= HEAD_ABOVE_EYES[1]) {
      Object.assign(best, { ref_px: measuredAt.ground_y - head, ref_frac: 1.0, ref_kind: "head", head_y: head });
    }
    const tip = detail.tipBetween(best.t0, best.t1, best.hand);
    if (isNum(tip)) {
      const extra = (best.hand_y - tip) / (best.ref_px / best.ref_frac);
      if (extra >= TIP_ABOVE_KNUCKLES[0] && extra <= TIP_ABOVE_KNUCKLES[1]) best.tip_y = tip;
    }
  }
  const ref = best.ref_px;
  best.reach_ratio = best.reach_px / ref;
  best.seg_ratio = best.segments_px / ref;
  best.hip_ratio = best.hip_px / ref;
  best.tip_ratio = best.tip_y !== null ? (best.ground_y - best.tip_y) / ref : null;
  return best;
}

/** Highest point of the hand during the jump: its image row and when it was reached. */
export function jumpReach(pose, tTakeoff, tLanding) {
  const t = pose.t;
  const fps = pose.fps || 30;
  const gap = Math.max(1, pyRound(0.08 * fps));
  const { top, which } = handTopY(pose);
  const topS = smooth(fillGaps(top, gap), fps, 0.07, 2);
  const sel = [];
  for (let i = 0; i < t.length; i++) if (t[i] >= tTakeoff - 0.05 && t[i] <= tLanding && isNum(topS[i])) sel.push(i);
  if (sel.length < 3) return null;
  let i = sel[0];
  for (const k of sel) if (topS[k] < topS[i]) i = k;
  const nose = pose.point("nose").y[i];
  return {
    t: t[i], hand_y: topS[i], hand: which[i] === 0 ? "left" : "right",
    above_head: isNum(nose) && topS[i] < nose,
    cut_off: topS[i] < 0.02 * pose.height || !isNum(top[i]),
  };
}

/** The athlete's standing lengths in metres (hand, hips, fingertips, body chain), or null. */
export function standingMeasures(stance, calibration, bodyHeightM, tapeReachM = null) {
  if (!bodyHeightM) return null;
  let src, source;
  if (stance && stance.segments_px > 0) { src = stance; source = "this clip"; }
  else if (calibration && calibration.reach_ratio && calibration.seg_ratio) { src = calibration; source = "profile"; }
  else return null;
  const frac = src.ref_frac || EYE_HEIGHT_FRACTION;
  let refM = frac * bodyHeightM;
  const tip = src.tip_ratio, hip = src.hip_ratio;
  let ruler = src.ref_kind || "eyes";
  const cameraTip = tip ? tip * refM : null;
  if (tapeReachM && cameraTip && tapeReachM / cameraTip >= TAPE_FACTOR[0] && tapeReachM / cameraTip <= TAPE_FACTOR[1]) {
    refM *= tapeReachM / cameraTip;
    ruler = "tape";
  }
  return {
    source, ref_m: refM, ref_kind: ruler, camera_tip_m: cameraTip,
    chain_m: src.seg_ratio * refM, reach_m: src.reach_ratio * refM,
    hip_m: hip ? hip * refM : NaN, tip_m: tip ? tip * refM : null,
    stance: source === "this clip" ? stance : null,
  };
}

/** Highest fingertip height above the floor found around the top of the jump, in metres. */
export function tipPeak(detail, ruler, tPeak, hand, windowS = 0.12) {
  if (!detail) return null;
  const { times, rows } = detail.tipsNear(tPeak, windowS, hand);
  let best = null;
  times.forEach((time, k) => {
    const h = ruler.heightM(rows[k], time);
    if (isNum(h) && (best === null || h > best.height_m)) best = { t: time, tip_y: rows[k], height_m: h };
  });
  return best;
}

export { percentile };
