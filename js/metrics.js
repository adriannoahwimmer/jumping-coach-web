// The numbers of one clip: the two jump heights and the joint angles of both body sides
// (port of app/analysis/perspective.py and app/analysis/video_metrics.py of the minimal version).

import { IDX, N } from "./pose.js";
import { chooseSide, computeAngles, sideVisibility } from "./angles.js";
import { G, SHOULDER_TO_ANKLE, detectJump, hipY, jumpEvents } from "./events.js";
import { DEPTH_CHANGE, analysePhases } from "./phases.js";
import { SAME_DISTANCE, findReachStance, jumpReach, segmentsPx, standingMeasures, tipPeak } from "./heights.js";
import { fillGaps, fmaxArrays, interp, interpAt, isNum, nanmax, nanmedian, nanpercentile, nanmin, pyRound, smooth, windowIdx } from "./num.js";

const ASSUMED_BODY_HEIGHT_M = 1.75;
const HEADROOM_WANTED_CM = 90.0;
const REACH_MAX_SHORT_CM = 8.0;
const REACH_MAX_EXTRA_CM = 40.0;
const SIDES = ["left", "right"];
const JOINTS = ["hip", "knee", "ankle"];

// ---- the ruler: floor row and pixels per metre at the athlete ----

export class Ruler {
  constructor(t, floorY, pxPerM, source) { Object.assign(this, { t, floorY, pxPerM, source }); }
  at(arr, time) {
    const xp = [], fp = [];
    for (let i = 0; i < this.t.length; i++) if (isNum(arr[i])) { xp.push(this.t[i]); fp.push(arr[i]); }
    if (!xp.length || !isNum(time)) return NaN;
    return interp(time, xp, fp);
  }
  floor(time) { return this.at(this.floorY, time); }
  scale(time) { return this.at(this.pxPerM, time); }
  heightM(y, time) {
    const s = this.scale(time);
    return isNum(s) && s > 0 ? (this.floor(time) - y) / s : NaN;
  }
  heightsM(y) { return y.map((v, i) => (this.floorY[i] - v) / this.pxPerM[i]); }
  rowOf(heightM, time) { return this.floor(time) - heightM * this.scale(time); }
}

function buildRuler(pose, ev, { chainM, jumpChainPx, source, constScale = null }) {
  const t = pose.t;
  const landing = isNum(ev.ground_y_landing) ? ev.ground_y_landing : ev.ground_y;
  const span = Math.max(ev.t_landing - ev.t_takeoff, 1e-6);
  const floor = t.map((x) => {
    if (x >= ev.t_takeoff && x <= ev.t_landing) return ev.ground_y + (landing - ev.ground_y) * (x - ev.t_takeoff) / span;
    return x <= ev.t_takeoff ? ev.ground_y : landing;
  });
  const value = chainM ? jumpChainPx / chainM : (constScale ? constScale : NaN);
  return new Ruler(t, floor, new Float64Array(t.length).fill(value), source);
}

// ---- helpers ----

export const flag = (key, level, text, ...about) => ({ key, level, text, about });

export function confidenceOf(flags) {
  const warnings = flags.filter((f) => f.level === "warning").length;
  if (flags.some((f) => f.level === "critical") || warnings >= 2) return "low";
  return warnings === 1 ? "medium" : "high";
}

function lowerBodyVisible(pose, side, sel = null) {
  const n = pose.length;
  let used = 0, okCount = 0;
  for (let i = 0; i < n; i++) {
    if (!pose.valid[i] || (sel && !sel[i])) continue;
    used++;
    let ok = true;
    for (const name of ["hip", "knee", "ankle", "heel", "foot_index"]) {
      const j = IDX[`${side}_${name}`];
      const x = pose.x[i * N + j], y = pose.y[i * N + j];
      if (!(x >= 0 && x <= pose.width && y >= 0 && y <= pose.height && pose.vis[i * N + j] >= 0.5)) { ok = false; break; }
    }
    if (ok) okCount++;
  }
  return used ? okCount / used : 0;
}

function findJump(pose) {
  let side = chooseSide(pose);
  let ev = detectJump(pose, side);
  if (!ev.found) return [side, ev];
  const around = Array.from(pose.t, (x) => x >= ev.t_takeoff - 1.5 && x <= ev.t_landing + 0.3);
  const near = chooseSide(pose, around);
  if (near !== side) {
    const again = detectJump(pose, near);
    if (again.found && Math.abs(again.t_takeoff - ev.t_takeoff) < 0.2) { side = near; ev = again; }
  }
  let first = pose.t[0];
  for (let i = 0; i < pose.length; i++) if (pose.valid[i]) { first = pose.t[i]; break; }
  if (ev.t_takeoff - first < 0.25) return [side, jumpEvents(false, "no jump found: the clip starts in the middle of the jump", { body_px: ev.body_px })];
  if (lowerBodyVisible(pose, side, around) < 0.5) {
    return [side, jumpEvents(false, "no jump found: legs or feet are not visible during the jump", { body_px: ev.body_px })];
  }
  return [side, ev];
}

function reachOnly(pose, side, stance, bodyHeightM, tapeReachM) {
  const va = { status: "reach", message: "", fps: pose.fps, side, stance, values: {}, flags: [], notes: {} };
  const standing = standingMeasures(stance, null, bodyHeightM, tapeReachM);
  va.levels = { ground_y: stance.ground_y, standing_hand_y: stance.hand_y, head_y: stance.head_y, tip_y: stance.tip_y };
  if (standing === null) {
    va.message = "Standing reach found. Enter your body height to get it in centimetres.";
    return va;
  }
  const scale = stance.ref_px / standing.ref_m;
  va.px_per_m = scale;
  va.scale_source = "standing reach";
  const topRow = stance.tip_y !== null ? stance.tip_y : stance.hand_y;
  va.values = { standing_reach_cm: 100 * standing.reach_m, reach_ratio: stance.reach_ratio, seg_ratio: stance.seg_ratio,
                headroom_cm: 100 * topRow / scale };
  if (standing.tip_m) {
    va.values.standing_touch_cm = 100 * standing.tip_m;
    va.values.camera_touch_cm = 100 * standing.camera_tip_m;
  }
  va.notes.ref_kind = standing.ref_kind;
  va.message = "Standing reach measured.";
  if (stance.tiptoe) {
    va.flags.push(flag("tiptoe", "warning", "The heels looked lifted. Stand flat on both feet for the standing reach, "
      + "otherwise every jump height comes out too low. Measure again if you were on your toes.", "reach"));
  }
  if (va.values.headroom_cm < HEADROOM_WANTED_CM) {
    va.flags.push(flag("headroom", "warning", `Only ${va.values.headroom_cm.toFixed(0)} cm of picture are left above the hand. `
      + "A higher jump takes the hand out of the picture and cannot be measured. Film from further away or hold the phone upright.", "reach"));
  }
  return va;
}

function measureReach(pose, ev, ruler, standing, hand, detail, hipS) {
  const t = pose.t;
  const out = { v: {}, m: {}, reach: null };
  const flight = windowIdx(t, ev.t_takeoff, ev.t_landing);
  const hipH = ruler.heightsM(hipS);
  if (flight.length && flight.some((i) => isNum(hipH[i]))) {
    const hipPeak = nanmax(flight.map((i) => hipH[i]));
    const hipTakeoff = ruler.heightM(interpAt(t, hipS, ev.t_takeoff), ev.t_takeoff);
    if (isNum(hipTakeoff)) out.v.hip_rise_flight_cm = 100 * (hipPeak - hipTakeoff);
  }
  if (standing !== null && hand !== null) {
    const knuckles = ruler.heightM(hand.hand_y, hand.t);
    const gain = knuckles - standing.reach_m;
    const reach = { source: standing.source, hand: hand.hand, cut_off: hand.cut_off, above_head: hand.above_head, t: hand.t,
                    point: "knuckles", standing_reach_cm: 100 * standing.reach_m, jump_reach_cm: 100 * knuckles,
                    gain_cm: 100 * gain, knuckle_gain_cm: 100 * gain, touch_cm: null, tip_y: null };
    if (standing.tip_m) {
      const tip = tipPeak(detail, ruler, hand.t, hand.hand);
      if (tip !== null && Math.abs((tip.height_m - standing.tip_m) - gain) <= 0.10) {
        Object.assign(reach, { point: "fingertips", standing_reach_cm: 100 * standing.tip_m, jump_reach_cm: 100 * tip.height_m,
                               gain_cm: 100 * (tip.height_m - standing.tip_m), touch_cm: 100 * tip.height_m, t: tip.t, tip_y: tip.tip_y });
      } else {
        reach.touch_cm = 100 * (standing.tip_m + gain);
      }
    }
    out.m.hand_peak = reach.jump_reach_cm / 100;
    out.m.hand_standing = reach.standing_reach_cm / 100;
    out.reach = reach;
  }
  return out;
}

/**
 * All numbers of one clip. `calibration`: body proportions from an earlier standing reach;
 * `detail`: top of the head and fingertips (detail.js); `tapeReachM`: tape-measured standing reach.
 */
export function analysePose(pose, bodyHeightM = null, calibration = null, detail = null, tapeReachM = null) {
  if (pose.valid.reduce((s, v) => s + v, 0) < 10) {
    return { status: "no_person", message: "No person was found in this video.", fps: pose.fps, flags: [], values: {} };
  }
  const [side, ev] = findJump(pose);
  if (!ev.found) {
    const stance = findReachStance(pose, side, null, detail);
    if (stance !== null) return reachOnly(pose, side, stance, bodyHeightM, tapeReachM);
    const va = { status: "no_jump", message: "", fps: pose.fps, side, events: ev, flags: [], values: {} };
    if (ev.reason.includes("no person")) va.status = "no_person";
    else if (lowerBodyVisible(pose, side) < 0.5 && !ev.reason.includes("middle of the jump")) {
      va.status = "no_person";
      va.message = "The whole body must be in the picture: legs or feet are not visible.";
      return va;
    }
    va.message = ev.reason[0].toUpperCase() + ev.reason.slice(1) + ".";
    return va;
  }

  const sides = Object.fromEntries(SIDES.map((s) => [s, computeAngles(pose, s)]));
  const phases = analysePhases(pose, ev, side);
  const va = { status: "ok", message: "", fps: pose.fps, side, facing: sides[side].facing, events: ev, sides, phases,
               values: {}, flags: [], notes: {}, levels: {} };
  const t = pose.t;
  const v = va.values;
  const flags = va.flags;
  const approach = phases.jump_type !== "standing";

  // ---- height from flight time ----
  const T = ev.flight_time;
  v.flight_time_s = T;
  v.jump_height_cm = 100 * G * T * T / 8;
  v.fps = pose.fps;

  // ---- picture scale and floor ----
  const startOfJump = Math.min(...[ev.t_start, phases.t_plant, ev.t_takeoff - 1.0].filter(isNum));
  const stance = findReachStance(pose, side, [startOfJump - 0.2, ev.t_landing + 0.5], detail);
  const standing = standingMeasures(stance, calibration, bodyHeightM, tapeReachM);
  let jumpChain = ev.body_px * SHOULDER_TO_ANKLE;
  const ls = pose.point("left_shoulder").x, rs = pose.point("right_shoulder").x;
  const sh = pose.point(`${side}_shoulder`), hp = pose.point(`${side}_hip`);
  const shouldersW = ls.map((x, i) => Math.abs(x - rs[i]));
  const torso = sh.x.map((x, i) => Math.hypot(x - hp.x[i], sh.y[i] - hp.y[i]));
  const aroundJump = windowIdx(t, ev.t_takeoff - 0.5, ev.t_landing);
  const frontRatio = aroundJump.length ? nanmedian(aroundJump.map((i) => shouldersW[i] / torso[i])) : NaN;
  if (isNum(frontRatio) && frontRatio > 0.45) {
    const both = fmaxArrays(segmentsPx(pose, "left"), segmentsPx(pose, "right"));
    const part = aroundJump.map((i) => both[i]);
    if (part.filter(isNum).length >= 4) {
      jumpChain = Math.max(jumpChain, nanpercentile(part, 85));
      va.notes.body_length = "stretched";
    }
  }
  let chainM, source, constScale = null, sameSpot = false;
  if (standing !== null) {
    chainM = standing.chain_m;
    source = standing.source === "this clip" ? "standing reach" : "profile";
    if (standing.source === "this clip" && Math.abs(jumpChain / stance.segments_px - 1) <= SAME_DISTANCE) {
      jumpChain = stance.segments_px;
      sameSpot = true;
    }
  } else if (bodyHeightM) {
    chainM = SHOULDER_TO_ANKLE * bodyHeightM; source = "body height";
  } else if (isNum(ev.px_per_m) && ev.body_px / ev.px_per_m >= 1.35 && ev.body_px / ev.px_per_m <= 2.25) {
    chainM = null; source = "gravity"; constScale = ev.px_per_m;
  } else {
    chainM = null; source = "assumed"; constScale = ev.body_px / ASSUMED_BODY_HEIGHT_M;
  }
  const ruler = buildRuler(pose, ev, { chainM, jumpChainPx: jumpChain, source, constScale });
  const scale = ruler.scale(ev.t_takeoff);
  Object.assign(va, { ruler, px_per_m: scale, scale_source: source, stance });
  v.body_height_est_m = ev.body_px / scale;

  // ---- height at the hand, against the standing reach ----
  const gap = Math.max(1, Math.trunc(0.08 * pose.fps));
  const hipS = smooth(fillGaps(hipY(pose), gap), pose.fps, 0.07, 2);
  const hand = jumpReach(pose, ev.t_takeoff, ev.t_landing);
  const measured = measureReach(pose, ev, ruler, standing, hand, detail, hipS);
  Object.assign(v, measured.v);
  const heightsM = measured.m;
  const reach = measured.reach;
  if (reach !== null) {
    reach.accuracy_cm = sameSpot ? 2.0 : 5.0;
    v.standing_reach_cm = reach.standing_reach_cm;
    let usable = reach.above_head && !reach.cut_off && reach.gain_cm >= 3.0 && reach.gain_cm <= 150.0;
    const rise = Math.max(v.jump_height_cm, v.hip_rise_flight_cm ?? 0);
    reach.implausible = Boolean(usable && reach.gain_cm > rise + REACH_MAX_EXTRA_CM);
    reach.arm_not_stretched = Boolean(usable && reach.gain_cm < v.jump_height_cm - REACH_MAX_SHORT_CM);
    usable = usable && !reach.implausible && !reach.arm_not_stretched;
    reach.usable = Boolean(usable);
    if (usable) {
      v.jump_reach_cm = reach.jump_reach_cm;
      v.reach_jump_cm = reach.gain_cm;
      if (reach.touch_cm !== null) v.touch_cm = reach.touch_cm;
      if (reach.gain_cm < v.jump_height_cm - 3.0) {
        flags.push(flag("reach_low", "warning", "The hand rose less than the body did: the arm was probably not fully "
          + "stretched at the top, or the standing reach was taken on tiptoes.", "reach"));
      }
    } else if (reach.arm_not_stretched) {
      flags.push(flag("arm_not_stretched", "info", `The hand rose only ${reach.gain_cm.toFixed(0)} cm above the standing reach `
        + `while the body rose about ${v.jump_height_cm.toFixed(0)} cm: the arm was not stretched at the top as it was in the `
        + "standing reach, so the height at the hand is not shown. Reach up fully at the top of the jump.", "reach"));
    } else if (reach.implausible) {
      flags.push(flag("reach_implausible", "info", `The height at the hand came out as ${reach.gain_cm.toFixed(0)} cm, far more `
        + "than the body rose. The picture scale does not fit this jump (jump at another distance from the camera than the "
        + "standing reach, or filmed from the front), so it is not shown.", "reach"));
    } else if (reach.cut_off) {
      flags.push(flag("hand_cut_off", "info", "The hand left the picture at the top, so the height at the hand could not be "
        + "measured. Film from further away or hold the phone upright.", "reach"));
    }
    va.reach = reach;
  }
  if (stance !== null && stance.tiptoe) {
    flags.push(flag("tiptoe", "warning", "The heels looked lifted during the standing reach. Stand flat on both feet for it, "
      + "otherwise the jump height comes out too low.", "reach"));
  }

  // Image rows of the measured heights in the picture of the top of the jump, for drawing.
  const tShow = reach !== null && reach.usable ? reach.t : ev.t_peak;
  const levels = va.levels;
  levels.t_show = tShow;
  levels.ground_y = ruler.floor(tShow);
  for (const [key, name] of [["hand_peak", "hand_peak_y"], ["hand_standing", "standing_hand_y"]]) {
    if (key in heightsM && isNum(heightsM[key])) levels[name] = ruler.rowOf(heightsM[key], tShow);
  }
  if (hand !== null) levels.t_hand_peak = hand.t;

  // ---- joint angles of both body sides: deepest in the dip, and at takeoff ----
  let dipStart;
  if (approach && isNum(phases.t_plant)) dipStart = phases.t_plant - 0.05;
  else dipStart = isNum(ev.t_start) ? ev.t_start : ev.t_lowest - 0.6;
  va.dip_start = isNum(dipStart) ? dipStart : ev.t_takeoff - 1.0;
  const dip = windowIdx(t, dipStart, ev.t_takeoff);
  const swing = windowIdx(t, dipStart - 0.3, ev.t_takeoff);
  const around = Array.from(t, (x) => x >= dipStart - 0.2 && x <= ev.t_landing + 0.2);
  for (const [s, series] of Object.entries(sides)) {
    v[`${s}_visibility`] = sideVisibility(pose, s, around);
    for (const name of JOINTS) {
      if (isNum(ev.t_lowest)) v[`${s}_${name}_lowest_deg`] = series.at(name, ev.t_lowest);
      v[`${s}_${name}_takeoff_deg`] = series.at(name, ev.t_takeoff);
      const a = dip.map((i) => series.angle[name][i]);
      if (a.some(isNum)) v[`${s}_${name}_min_deg`] = nanmin(a);
    }
    const a = swing.map((i) => series.angle.arm[i]);
    v[`${s}_arm_takeoff_deg`] = series.at("arm", ev.t_takeoff);
    if (a.some(isNum)) {
      v[`${s}_arm_min_deg`] = nanmin(a);
      v[`${s}_arm_max_deg`] = nanmax(a);
      v[`${s}_arm_range_deg`] = v[`${s}_arm_max_deg`] - v[`${s}_arm_min_deg`];
    }
  }
  const kneeLanding = sides[side].at("knee", ev.t_landing);
  v.knee_landing_deg = kneeLanding;
  v.landing_knee_bend_deg = sides[side].at("knee", ev.t_takeoff) - kneeLanding;

  // ---- remarks on the measurement: each one names the numbers it is about ----
  if (!ev.fit_used) {
    const reason = ev.hip_confirmed ? "Hip motion confirms the jump, but the feet do not follow a clean flight arc"
      : "The flight of the feet did not follow a clean curve (legs pulled up or feet hidden)";
    flags.push(flag("fit", "warning", reason + ", so the flight time and the height from it are rougher.", "flight"));
  }
  const move = windowIdx(t, dipStart - 0.2, ev.t_landing + 0.2);
  if (move.length && move.reduce((s, i) => s + pose.valid[i], 0) / move.length < 0.9) {
    flags.push(flag("lost", "warning", "The skeleton was lost during part of the jump.", "all"));
  }
  if (isNum(v.landing_knee_bend_deg) && v.landing_knee_bend_deg > 25) {
    flags.push(flag("bent_landing", "warning", "Landed with bent knees: that keeps you in the air longer, so the height "
      + "from the flight time is too large.", "flight"));
  }
  const ratio = move.length ? nanmedian(move.map((i) => shouldersW[i] / torso[i])) : NaN;
  v.side_on_ratio = ratio;
  v.side_view = isNum(ratio) && ratio > 0.45 ? 0 : 1;
  if (v.side_view < 0.5) {
    flags.push(flag("not_side_on", "info", "Filmed from the front or at an angle: heights and timing are measured as usual, "
      + "but joint angles are not reliable. Film from the side for the angles.", "angles"));
  }
  if (Math.abs(phases.depth_change) > DEPTH_CHANGE) {
    flags.push(flag("toward_camera", "warning", "You came towards the camera (or moved away), so the height at the hand is "
      + "less exact here. Jump across the picture, at the distance of the standing reach.", "reach"));
  }
  const flight = windowIdx(t, ev.t_takeoff, ev.t_landing);
  if (flight.length) {
    const margin = 0.01;
    const leftPicture = (...parts) => {
      const idx = SIDES.flatMap((s) => parts.map((p) => IDX[`${s}_${p}`]));
      let k = 0;
      for (const i of flight) {
        if (idx.some((j) => {
          const x = pose.x[i * N + j], y = pose.y[i * N + j];
          return x < margin * pose.width || x > (1 - margin) * pose.width || y < margin * pose.height || y > (1 - margin) * pose.height;
        })) k++;
      }
      return k / flight.length > 0.2;
    };
    if (leftPicture("ankle", "heel", "foot_index")) {
      flags.push(flag("out_of_frame", "warning", "The feet left the picture during the flight, so takeoff and landing are "
        + "timed less exactly.", "flight"));
    }
    if (leftPicture("wrist", "index", "pinky", "thumb") && !(va.reach && va.reach.usable)) {
      flags.push(flag("hands_out", "info", "A hand left the picture during the flight.", "reach"));
    }
  }
  if (source === "assumed") {
    flags.push(flag("scale", "warning", "No body height is known for this jump, so centimetres use an assumed height of "
      + "1.75 m. Enter your body height to get real values.", "reach"));
  }
  if (pose.fps < 50) {
    const stepCm = 100 * G * T / 4 / pose.fps;
    flags.push(flag("fps", "info", `Flight time measured at ${pose.fps.toFixed(0)} pictures per second: one picture of timing `
      + `error is about ${stepCm.toFixed(1)} cm in the height from it.`, "flight"));
  }
  return va;
}

export { pyRound };
