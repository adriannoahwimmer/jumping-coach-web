// Finding the jump in a skeleton series: movement start, lowest point, takeoff, landing
// (port of app/analysis/video_events.py).
//
// Flight time is the key measurement. While airborne the foot follows a parabola, so instead
// of trusting the two single frames where the foot crosses a threshold, a parabola is fitted
// to all airborne samples and intersected with the ground level. That gives takeoff and
// landing times finer than the frame spacing.

import { segLen } from "./pose.js";
import {
  fillGaps, fmaxArrays, full, isNum, median, nanToNum, nanmax, nanmedian, nanmin, percentile, polyfit, polyval,
  pyRound, rollingMedian, runs, searchsorted, smooth, where,
} from "./num.js";

export const G = 9.81;
export const SHOULDER_TO_ANKLE = 0.78;   // shoulder-to-ankle length as a fraction of body height
const FIT_R2_MIN = 0.95;

export function jumpEvents(found, reason = "", extra = {}) {
  return {
    found, reason, t_start: NaN, t_lowest: NaN, t_takeoff: NaN, t_peak: NaN, t_landing: NaN,
    flight_time: NaN, flight_time_fit: NaN, flight_time_cross: NaN, fit_r2: NaN, fit_used: false,
    hip_confirmed: false, px_per_m: NaN, body_px: NaN, ground_y: NaN, ground_y_landing: NaN,
    standing_hip_y: NaN, lowest_hip_y: NaN, airborne_samples: 0, ...extra,
  };
}

export function hipY(pose) {
  const l = pose.point("left_hip").y, r = pose.point("right_hip").y;
  return Float64Array.from(l, (v, i) => (v + r[i]) / 2);
}

/** Image y of the lowest point of both feet. */
export function lowestFootY(pose) {
  return fmaxArrays(...["left", "right"].flatMap((s) => ["heel", "foot_index"].map((p) => pose.point(`${s}_${p}`).y)));
}

/** Shoulder-hip-knee-ankle length of one side per sample, divided by the body share. */
function chainOver(pose, side) {
  const p = Object.fromEntries(["shoulder", "hip", "knee", "ankle"].map((n) => [n, pose.point(`${side}_${n}`)]));
  return Float64Array.from({ length: pose.length }, (_, i) =>
    (segLen(p.shoulder, p.hip, i) + segLen(p.hip, p.knee, i) + segLen(p.knee, p.ankle, i)) / SHOULDER_TO_ANKLE);
}

/** Body height in pixels around every sample (median over about a second). */
export function bodySizeSeries(pose, side) {
  return rollingMedian(pose.t, chainOver(pose, side), 0.5);
}

/** Walk from iFrom in direction step until x <= level; interpolate the crossing time. */
export function crossTime(t, x, iFrom, step, level) {
  let i = iFrom;
  const n = x.length;
  while (i + step >= 0 && i + step < n && !(isNum(x[i + step]) && x[i + step] <= level)) i += step;
  const j = i + step;
  if (!(j >= 0 && j < n) || !isNum(x[i]) || !isNum(x[j]) || x[i] === x[j]) return t[Math.min(Math.max(j, 0), n - 1)];
  const w = (x[i] - level) / (x[i] - x[j]);
  return t[i] + w * (t[j] - t[i]);
}

function level(t, x, t0, t1) {
  const v = [];
  for (let i = 0; i < t.length; i++) if (t[i] >= t0 && t[i] <= t1 && isNum(x[i])) v.push(x[i]);
  return v.length >= 2 ? median(v) : NaN;
}

function r2Of(tau, y, p) {
  const m = y.reduce((s, v) => s + v, 0) / y.length;
  let total = 0, resid = 0;
  for (let k = 0; k < y.length; k++) { total += (y[k] - m) ** 2; resid += (y[k] - polyval(p, tau[k])) ** 2; }
  return total > 0 ? 1 - resid / total : 0;
}

/** Parabola through airborne foot samples, intersected with the ground levels. */
function fitFlight(tau, y, gPre, gPost) {
  if (tau.length < 5) return null;
  const p = polyfit(tau, y, 2);
  const [a, b, c] = p;
  const r2 = r2Of(tau, y, p);
  const dPre = b * b - 4 * a * (c - gPre);
  const dPost = b * b - 4 * a * (c - gPost);
  if (!(a > 0 && dPre > 0 && dPost > 0)) return null;
  const tauTo = (-b - Math.sqrt(dPre)) / (2 * a);
  const tauLand = (-b + Math.sqrt(dPost)) / (2 * a);
  return { tau_takeoff: tauTo, tau_landing: tauLand, tau_peak: -b / (2 * a), flight_time: tauLand - tauTo, r2,
           px_per_m: 2 * a / G };
}

/** Confirm an airborne candidate when leg movement spoils the foot parabola. */
export function hipFlightPeak(t, y, body) {
  const ok = where(Array.from(y, isNum));
  if (ok.length < Math.max(6, 0.8 * t.length)) return null;
  const tau = ok.map((i) => t[i] - t[0]), yy = ok.map((i) => y[i]);
  const p = polyfit(tau, yy, 2);
  const [a, b] = p;
  if (a <= 0) return null;
  const peak = -b / (2 * a);
  const r2 = r2Of(tau, yy, p);
  if (!(tau[0] < peak && peak < tau[tau.length - 1]) || r2 < 0.85) return null;
  if (Math.min(a * (tau[0] - peak) ** 2, a * (tau[tau.length - 1] - peak) ** 2) < 0.04 * body) return null;
  return t[0] + peak;
}

/** Moments in which both feet and the hips were clearly up: [from, to, height in body heights], highest first. */
export function flightCandidates(pose, side) {
  if (pose.valid.reduce((s, v) => s + v, 0) < 6) return [];
  const t = pose.t;
  const fps = pose.fps || 30;
  const gap = Math.max(1, pyRound(0.08 * fps));
  let body = bodySizeSeries(pose, side);
  if (!body.some(isNum)) return [];
  const bm = nanmedian(body);
  body = body.map((v) => (isNum(v) ? v : bm));
  const foot = fillGaps(lowestFootY(pose), gap);
  const hip = fillGaps(hipY(pose), gap);
  const fr = rollingMedian(t, foot, 0.7), hr = rollingMedian(t, hip, 0.7);
  const rise = foot.map((v, i) => fr[i] - v), hipRise = hip.map((v, i) => hr[i] - v);
  const airborne = Array.from(rise, (v, i) => nanToNum(v) > 0.035 * body[i]);
  const found = [];
  for (const [i0, i1] of runs(airborne, gap)) {
    const size = body[(i0 + i1) >> 1];
    const peak = nanmax(rise.slice(i0, i1 + 1)) / size;
    const hipPeak = nanmax(Array.from(hipRise.slice(i0, i1 + 1), nanToNum)) / size;
    if (t[i1] - t[i0] >= 0.08 && t[i1] - t[i0] <= 1.0 && peak >= 0.06 && hipPeak >= 0.05) found.push([t[i0], t[i1], peak]);
  }
  return found.sort((a, b) => b[2] - a[2]);
}

/** Locate the jump: candidates from the highest down, the first that really looks like a jump. */
export function detectJump(pose, side) {
  let firstFailure = null;
  for (let rank = 0; rank < 4; rank++) {
    const ev = detectJumpRanked(pose, side, rank);
    if (ev === null) break;
    if (ev.found) return ev;
    firstFailure = firstFailure || ev;
  }
  return firstFailure || jumpEvents(false, "no jump found: the feet never left the ground clearly");
}

function detectJumpRanked(pose, side, rank) {
  if (pose.valid.reduce((s, v) => s + v, 0) < 10) return rank === 0 ? jumpEvents(false, "no person found in the clip") : null;
  const t = pose.t;
  const fps = pose.fps || 30;
  const gap = Math.max(1, pyRound(0.08 * fps));

  let bodyLocal = bodySizeSeries(pose, side);
  if (!bodyLocal.some(isNum) || nanmedian(bodyLocal) < 20) {
    return rank === 0 ? jumpEvents(false, "the person is too small in the picture") : null;
  }
  const bm = nanmedian(bodyLocal);
  bodyLocal = bodyLocal.map((v) => (isNum(v) ? v : bm));

  const footRaw = lowestFootY(pose);
  const foot = smooth(fillGaps(footRaw, gap), fps, 0.05, 2);
  const hipRaw = hipY(pose);
  const hip = smooth(fillGaps(hipRaw, gap), fps, 0.07, 2);
  if (foot.filter(isNum).length < 10) return rank === 0 ? jumpEvents(false, "the feet are not visible") : null;

  const fr = rollingMedian(t, foot, 0.7), hr = rollingMedian(t, hip, 0.7);
  const rise = foot.map((v, i) => fr[i] - v);              // pixels above the local ground line
  const hipRise = hip.map((v, i) => hr[i] - v);
  const airborne = Array.from(rise, (v, i) => nanToNum(v) > 0.035 * bodyLocal[i]);
  const candidates = [];
  for (const [i0, i1] of runs(airborne, gap)) {
    const duration = t[i1] - t[i0];
    const size = bodyLocal[(i0 + i1) >> 1];
    const peak = nanmax(rise.slice(i0, i1 + 1)) / size;
    const hipPeak = nanmax(Array.from(hipRise.slice(i0, i1 + 1), nanToNum)) / size;
    if (duration >= 0.10 && duration <= 1.0 && peak >= 0.06 && hipPeak >= 0.05) candidates.push([peak, i0, i1]);
  }
  if (!candidates.length) {
    if (rank > 0) return null;
    return jumpEvents(false, "no jump found: the feet never left the ground clearly", { body_px: nanmedian(bodyLocal) });
  }
  if (rank >= candidates.length) return null;
  // Python sorts the tuples in reverse: by peak, then by the later start on ties.
  candidates.sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
  const [, i0, i1] = candidates[rank];
  const body = median(Array.from(bodyLocal.slice(Math.max(0, i0 - Math.trunc(0.5 * fps)), i1 + 1)));

  // Ground level right before takeoff and right after landing.
  let gPre = level(t, foot, t[i0] - 0.35, t[i0] - 0.03);
  if (!isNum(gPre)) gPre = foot[i0] + rise[i0];
  let gPost = level(t, foot, t[i1] + 0.03, t[i1] + 0.35);
  if (!isNum(gPost) || Math.abs(gPost - gPre) > 0.15 * body) gPost = gPre;

  // Coarse times: where the smoothed foot height crosses a low threshold.
  const low = 0.012 * body;
  const tToCross = crossTime(t, foot.map((v) => gPre - v), i0, -1, low);
  const tLandCross = crossTime(t, foot.map((v) => gPost - v), i1, +1, low);
  const tCross = tLandCross - tToCross;

  // Fine times: parabola through the airborne samples of the unsmoothed foot marker.
  const sel = [];
  for (let i = i0; i <= i1; i++) if (isNum(footRaw[i])) sel.push(i);
  const ev = jumpEvents(true, "", { body_px: body, ground_y: gPre, ground_y_landing: gPost, flight_time_cross: tCross,
                                    airborne_samples: sel.length });
  let tTakeoff = tToCross, tLanding = tLandCross, tPeak = (tToCross + tLandCross) / 2;
  const fit = fitFlight(sel.map((i) => t[i] - t[i0]), sel.map((i) => footRaw[i]), gPre, gPost);
  if (fit === null || fit.r2 < 0.8) {
    const hipPeak = hipFlightPeak(t.slice(i0, i1 + 1), hipRaw.slice(i0, i1 + 1), body);
    if (hipPeak === null) return jumpEvents(false, "no jump found: the movement does not look like a jump", { body_px: body });
    ev.hip_confirmed = true;
    tPeak = hipPeak;
  }
  if (fit !== null) {
    ev.fit_r2 = fit.r2;
    ev.flight_time_fit = fit.flight_time;
    if (fit.r2 >= FIT_R2_MIN && fit.flight_time - tCross >= -0.02 && fit.flight_time - tCross <= 0.14) {
      ev.fit_used = true;
      tTakeoff = t[i0] + fit.tau_takeoff;
      tLanding = t[i0] + fit.tau_landing;
      tPeak = t[i0] + fit.tau_peak;
      ev.px_per_m = fit.px_per_m;
    }
  }
  Object.assign(ev, { t_takeoff: tTakeoff, t_landing: tLanding, t_peak: tPeak, flight_time: tLanding - tTakeoff });
  if (!(ev.flight_time >= 0.12 && ev.flight_time <= 1.0)) {
    return jumpEvents(false, "no jump found: the flight time is not plausible", { body_px: body });
  }

  // A second scale estimate from the hip's flight parabola; average when both agree.
  const selH = [];
  for (let i = i0; i <= i1; i++) if (isNum(hipRaw[i])) selH.push(i);
  if (selH.length >= 5 && !ev.hip_confirmed) {
    const aH = polyfit(selH.map((i) => t[i] - t[i0]), selH.map((i) => hipRaw[i]), 2)[0];
    const sH = 2 * aH / G;
    if (aH > 0) {
      if (!isNum(ev.px_per_m)) ev.px_per_m = sH;
      else if (Math.abs(sH - ev.px_per_m) < 0.2 * ev.px_per_m) ev.px_per_m = (sH + ev.px_per_m) / 2;
    }
  }

  // Countermovement: lowest hip position in the 1.5 s before takeoff.
  const before = [];
  for (let i = 0; i < t.length; i++) if (t[i] >= tTakeoff - 1.5 && t[i] <= tTakeoff && isNum(hip[i])) before.push(i);
  if (before.length >= 3) {
    let iLow = before[0];
    for (const i of before) if (hip[i] > hip[iLow]) iLow = i;
    ev.t_lowest = t[iLow];
    ev.lowest_hip_y = hip[iLow];
    const prior = [];
    for (let i = 0; i < t.length; i++) if (t[i] >= t[iLow] - 1.0 && t[i] <= t[iLow] - 0.05 && isNum(hip[i])) prior.push(hip[i]);
    ev.standing_hip_y = prior.length >= 3 ? percentile(prior, 10) : nanmin(before.map((i) => hip[i]));
    // Start of the movement: the hip dropped 4 % and 1 % of body height; the dip starts
    // as far before the 1 % mark as the 4 % mark lies after it.
    const drop = hip.map((v) => v - ev.standing_hip_y);
    const t4 = crossTime(t, drop, iLow, -1, 0.04 * body);
    const i4 = searchsorted(t, t4, "left");
    const t1 = crossTime(t, drop, Math.min(Math.max(i4, 1), iLow), -1, 0.01 * body);
    ev.t_start = Math.max(t1 - (t4 - t1), t1 - 0.3, t[0]);
  }
  return ev;
}

