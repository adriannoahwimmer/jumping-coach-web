// Where the jump starts: a standing start or the plant after an approach
// (port of app/analysis/jump_phases.py; only what the minimal version needs).
//
// A foot counts as "on the ground" while it is low (close to the local ground line) AND not
// moving. From the last ground contact of each foot before the flight follow the jump type
// (standing / approach) and the moment the first foot was planted for the jump.

import { bodySizeSeries, lowestFootY } from "./events.js";
import {
  fillGaps, fmaxArrays, fminArrays, interp, interpAt, isNum, median, percentile, pyRound, rollingMedian, runs, smooth,
} from "./num.js";

const ON_GROUND_HEIGHT = 0.045;
const ON_GROUND_SPEED = 0.9;
const EARLY_LIFT_S = 0.10;
const APPROACH_TRAVEL = 0.30;
const STEP_TRAVEL = 0.15;
const RECENT_PLANT_S = 1.5;
export const DEPTH_CHANGE = 0.15;

function speed(point, fps, gap) {
  const vx = smooth(fillGaps(point.x, gap), fps, 0.11, 2, 1);
  const vy = smooth(fillGaps(point.y, gap), fps, 0.11, 2, 1);
  return vx.map((v, i) => Math.hypot(v, vy[i]));
}

function tidy(mask, hole) {
  const out = new Array(mask.length).fill(false);
  for (const [i0, i1] of runs(mask, hole)) if (i1 > i0) for (let i = i0; i <= i1; i++) out[i] = true;
  return out;
}

/** Image y of the floor under the athlete at every sample, the flight left out. */
export function groundLine(pose, ev) {
  const t = pose.t;
  const fps = pose.fps || 30;
  const gap = Math.max(1, pyRound(0.08 * fps));
  const low = smooth(fillGaps(lowestFootY(pose), gap), fps, 0.05, 2);
  for (let i = 0; i < t.length; i++) if (t[i] > ev.t_takeoff - 0.02 && t[i] < ev.t_landing + 0.02) low[i] = NaN;
  let ground = rollingMedian(t, low, 0.6);
  const okIdx = [];
  for (let i = 0; i < t.length; i++) if (isNum(ground[i])) okIdx.push(i);
  if (okIdx.length && okIdx.length < t.length) {
    const xp = okIdx.map((i) => t[i]), fp = okIdx.map((i) => ground[i]);
    ground = Float64Array.from(t, (x) => interp(x, xp, fp));
  }
  return ground;
}

function footDown(pose, side, ground, body) {
  const fps = pose.fps || 30;
  const gap = Math.max(1, pyRound(0.08 * fps));
  const heel = pose.point(`${side}_heel`), toe = pose.point(`${side}_foot_index`);
  const low = smooth(fillGaps(fmaxArrays(heel.y, toe.y), gap), fps, 0.05, 2);
  let height = low.map((v, i) => (ground[i] - v) / body[i]);
  const sh = speed(heel, fps, gap), st = speed(toe, fps, gap);
  const spd = fminArrays(sh, st).map((v, i) => v / body[i]);
  // The far foot stands a little higher in the picture: its own resting height is its zero.
  const resting = [];
  for (let i = 0; i < height.length; i++) if (spd[i] < 0.5 && Math.abs(height[i]) < 0.09) resting.push(height[i]);
  if (resting.length >= 5) {
    const m = median(resting);
    height = height.map((v) => v - m);
  }
  const down = Array.from(height, (h, i) => h < ON_GROUND_HEIGHT && spd[i] < ON_GROUND_SPEED);
  return tidy(down, Math.max(1, pyRound(0.04 * fps)));
}

export function analysePhases(pose, ev, side) {
  const t = pose.t;
  const fps = pose.fps || 30;
  const half = 0.5 / fps;
  const gap = Math.max(1, pyRound(0.08 * fps));
  const out = { jump_type: "standing", takeoff_feet: "both", contacts: {}, t_plant: NaN, contact_time: NaN,
                approach_travel_body: NaN, flight_travel_body: NaN, depth_change: 0, time_resolution: 1 / fps };
  let body = bodySizeSeries(pose, side);
  body = body.map((v) => (isNum(v) ? v : ev.body_px));
  const ground = groundLine(pose, ev);
  let firstSeen = t[0];
  for (let i = 0; i < t.length; i++) if (pose.valid[i]) { firstSeen = t[i]; break; }

  for (const foot of ["left", "right"]) {
    const down = footDown(pose, foot, ground, body);
    const contact = { touchdown: NaN, toe_off: NaN, pushed: false, intervals: runs(down).map(([a, b]) => [t[a] - half, t[b] + half]) };
    const before = runs(down).filter(([a]) => t[a] <= ev.t_takeoff);
    if (before.length) {
      const [a, b] = before[before.length - 1];
      const rawOff = t[b] + half;
      contact.pushed = ev.t_takeoff - rawOff < EARLY_LIFT_S;
      contact.toe_off = contact.pushed ? ev.t_takeoff : rawOff;
      if (t[a] - firstSeen > 2.5 / fps) contact.touchdown = t[a] - half;
    }
    contact.duration = contact.toe_off - contact.touchdown;
    out.contacts[foot] = contact;
  }
  const pushed = ["left", "right"].filter((f) => out.contacts[f].pushed);
  out.takeoff_feet = pushed.length === 2 ? "both" : pushed.length ? pushed[0] : "unknown";

  // Sideways travel of the hips, and movement towards the camera (the athlete grows).
  const lh = pose.point("left_hip").x, rh = pose.point("right_hip").x;
  const hipX = smooth(fillGaps(lh.map((v, i) => (v + rh[i]) / 2), gap), fps, 0.09, 2);
  const tBefore = Math.max(ev.t_takeoff - 1.0, t[0]);
  const xTakeoff = interpAt(t, hipX, ev.t_takeoff), xBefore = interpAt(t, hipX, tBefore), xLanding = interpAt(t, hipX, ev.t_landing);
  if (isNum(xTakeoff) && isNum(xBefore)) out.approach_travel_body = Math.abs(xTakeoff - xBefore) / ev.body_px;
  if (isNum(xTakeoff) && isNum(xLanding)) out.flight_travel_body = (xLanding - xTakeoff) / ev.body_px;
  const seg = bodySizeSeries(pose, side);
  const stretched = (t0, t1) => {
    const part = [];
    for (let i = 0; i < t.length; i++) if (t[i] >= t0 && t[i] <= t1 && isNum(seg[i])) part.push(seg[i]);
    return part.length >= 3 ? percentile(part, 90) : NaN;
  };
  const sizeTakeoff = stretched(ev.t_takeoff - 0.15, ev.t_landing), sizeBefore = stretched(tBefore - 0.5, tBefore + 0.1);
  if (isNum(sizeTakeoff) && isNum(sizeBefore) && sizeBefore > 0) out.depth_change = sizeTakeoff / sizeBefore - 1;

  // Approach or standing: the hips travelled, or a foot was planted shortly before takeoff.
  const planted = pushed.filter((f) => isNum(out.contacts[f].duration) && out.contacts[f].duration < RECENT_PLANT_S);
  const travel = isNum(out.approach_travel_body) ? out.approach_travel_body : 0;
  const approach = travel > APPROACH_TRAVEL || Math.abs(out.depth_change) > DEPTH_CHANGE || (planted.length > 0 && travel > STEP_TRAVEL);
  if (!approach) return out;
  out.jump_type = ["left", "right"].includes(out.takeoff_feet) ? "approach_one" : "approach_two";
  if (planted.length) {
    out.t_plant = Math.min(...planted.map((f) => out.contacts[f].touchdown));
    out.contact_time = ev.t_takeoff - out.t_plant;
  }
  return out;
}
