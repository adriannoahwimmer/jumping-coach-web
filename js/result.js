// What is shown: the two heights with their explanation, the joint angles, curves and key
// moments (port of pipeline.build_result of the minimal version, without files).

import { standingMeasures } from "./heights.js";
import { isNum } from "./num.js";

const ABOUT_LABEL = { reach: "Height at the hand", flight: "Flight time", angles: "Joint angles", all: "Whole jump" };
const SCALE_TEXT = {
  "standing reach": "your standing reach in this video",
  profile: "your standing reach measured in an earlier video (stored on this device)",
  "body height": "your entered body height and average body proportions",
  gravity: "gravity during the flight (no body height entered)",
  assumed: "an assumed body height of 1.75 m",
};
const REF_TEXT = {
  head: "the top of your head, found by the head model, which is your entered body height",
  eyes: "your eyes, which are at 93.6 % of your entered body height (a standard body proportion; the head model did not find "
    + "the top of your head while you stood tall)",
};
export const JOINT_NAME = { hip: "Hip", knee: "Knee", ankle: "Ankle", arm: "Arm swing" };
const OTHER = { left: "right", right: "left" };

const num = (v, d = 0) => (v === null || v === undefined || !isNum(v) ? null : Number(v.toFixed(d)));
export const deg = (v) => (num(v) === null ? "–" : `${num(v)}°`);
const both = (v, key) => `L ${deg(v[`left_${key}`])} · R ${deg(v[`right_${key}`])}`;

/** What is kept on this device from a standing reach, for later videos. */
export function calibrationOf(stance, bodyHeightM, tapeReachM) {
  const m = standingMeasures(stance, null, bodyHeightM, tapeReachM);
  const refM = m ? m.ref_m : null;
  const tip = stance.tip_ratio;
  return {
    reach_ratio: Number(stance.reach_ratio.toFixed(4)), seg_ratio: Number(stance.seg_ratio.toFixed(4)),
    hip_ratio: Number(stance.hip_ratio.toFixed(4)), tip_ratio: tip === null ? null : Number(tip.toFixed(4)),
    ref_frac: stance.ref_frac, ref_kind: stance.ref_kind,
    standing_reach_cm: refM === null ? null : Number((100 * stance.reach_ratio * refM).toFixed(1)),
    standing_touch_cm: refM === null || tip === null ? null : Number((100 * tip * refM).toFixed(1)),
    measured: new Date().toISOString().slice(0, 16).replace("T", " "),
  };
}

function withTopics(flags) {
  return flags.map((f) => ({ ...f, topic: f.about.length ? ABOUT_LABEL[f.about[0]] || "" : "", counts: f.level !== "info" }));
}

function standingReachResult(va, profile) {
  const v = va.values;
  const stance = va.stance;
  const byTape = va.notes.ref_kind === "tape";
  const knuckles = v.standing_reach_cm, touch = v.standing_touch_cm;
  const cm = touch || knuckles;
  const flags = withTopics(va.flags);
  const out = {
    status: "reach", message: va.message, flags,
    headline: {
      label: "Standing reach", value: num(cm, 1), unit: "cm",
      sub: touch ? "fingertips above the floor, standing flat" : "hand (knuckles) above the floor, standing flat",
      note: byTape ? `Your tape measurement is the ruler. The camera alone would have said ${v.camera_touch_cm.toFixed(0)} cm `
          + `(${(v.camera_touch_cm - touch >= 0 ? "+" : "")}${(v.camera_touch_cm - touch).toFixed(0)} cm).`
        : touch && knuckles ? `Measured at the fingertips by the hand model. The skeleton follows the knuckles: ${knuckles.toFixed(0)} cm.`
        : "Followed at the knuckles (the fingertips were not found); a fingertip measurement is about 9 cm more. Jump heights are not affected.",
      explain: cm ? {
        what: "How high your hand is when you stand flat on both feet and stretch one arm up. Every jump is compared with this: "
          + "jump height = hand at the top of the jump minus this standing reach.",
        how: byTape ? "The ruler is the standing reach you measured with a tape: the fingertips found in the picture are set to that height."
          : `Measured against your own body. The ruler in the picture is the distance from the floor to ${REF_TEXT[stance.ref_kind]}. `
            + `The hand is ${stance.reach_ratio.toFixed(2)} times as high as that.`,
        caveat: byTape ? "Stand still, heels on the floor, arm fully stretched, as at the wall when you measured."
          : "Without a tape measurement this is good to about ±5 cm (checked on 15 standing reaches of 5 people: 0.5 cm low on "
            + "average, single ones up to 10 cm off). Enter your standing reach measured with a tape to make it exact.",
      } : null,
    },
    calibration: { headroom_cm: num(v.headroom_cm), ruler: va.notes.ref_kind || stance.ref_kind, touch_cm: num(touch, 1),
                   camera_touch_cm: num(v.camera_touch_cm, 1) },
    store: cm ? calibrationOf(stance, profile.bodyHeightM, profile.tapeReachM) : null,
    moments: [],
  };
  const top = stance.tip_y !== null ? stance.tip_y : stance.hand_y;
  if (stance.upright && stance.head_y !== null) {
    const up = stance.upright;
    out.moments.push({ key: "tall", name: "Standing tall", time: (up.t0 + up.t1) / 2, span: [up.t0, up.t1],
      lines: [`Top of the head found by the head model${profile.bodyHeightM ? `: ${(100 * profile.bodyHeightM).toFixed(0)} cm (your body height)` : ""}`],
      levels: [[up.ground_y, "floor", "floor", "left"], [stance.head_y, "top of the head", "head", "left"]] });
  }
  out.moments.push({ key: "reach", name: "Standing reach", time: stance.t_best, span: [stance.t0, stance.t1],
    lines: [cm ? `${touch ? "Fingertips" : "Hand"} ${cm.toFixed(0)} cm above the floor` : "Enter your body height for centimetres",
            byTape ? "Ruler: your tape measurement"
              : `Ruler: floor to ${stance.ref_kind === "head" ? "top of the head" : "eyes"}${stance.upright ? ", taken while standing tall" : ", taken while reaching"}`],
    levels: [[stance.ground_y, "floor", "floor", "left"], ...(stance.tip_y !== null ? [[stance.hand_y, "knuckles", "floor", "right"]] : []),
             [top, `standing reach${cm ? ` ${cm.toFixed(0)} cm` : ""}`, "hand", "right"]] });
  return out;
}

/** The result of a jump video: two heights, joint angles, curves, key moments. */
export function buildResult(va, pose, profile) {
  if (va.status === "reach") return standingReachResult(va, profile);
  if (va.status !== "ok") return { status: va.status, message: va.message };
  const v = va.values, ev = va.events;
  const flags = withTopics(va.flags);
  const T = v.flight_time_s;
  const reach = va.reach && va.reach.usable ? va.reach : null;
  const scaleText = SCALE_TEXT[va.scale_source] || va.scale_source;
  const tRef = ev.t_takeoff;
  const careful = (key) => flags.filter((f) => f.level !== "info" && (f.about.includes(key) || f.about.includes("all"))).map((f) => f.text);
  const confidence = (key) => { const n = careful(key).length; return n >= 2 ? "low" : n ? "medium" : "high"; };

  const noReach = reach ? null
    : va.reach && va.reach.cut_off ? "the hand left the picture at the top: film from further away or hold the phone upright"
    : va.reach && va.reach.implausible ? "the height at the hand did not fit the rise of the body (picture scale off for this jump)"
    : va.reach && va.reach.arm_not_stretched ? "the arm was not stretched at the top as in the standing reach"
    : va.reach ? "no hand was raised above the head in this jump"
    : profile.bodyHeightM ? "no standing reach yet: film one first (stand still, one hand up), in this video before the jump or in an earlier one"
    : "enter your body height first";
  const tips = Boolean(reach) && reach.point === "fingertips";
  const point = tips ? "fingertips" : "hand";
  const flight = {
    key: "flight", label: "From flight time", value: num(v.jump_height_cm, 1), unit: "cm",
    text: `${(1000 * T).toFixed(0)} ms in the air`, confidence: confidence("flight"), careful: careful("flight"),
    explain: {
      what: "Once the feet have left the ground only gravity acts, so the time in the air fixes how far the body went up: it "
        + "rises for half of that time and falls for the other half, and a falling body covers ½ × 9.81 m/s² × time². Jump mats work the same way.",
      how: `In the air for ${(1000 * T).toFixed(0)} ms, so falling for ${(500 * T).toFixed(0)} ms: ½ × 9.81 × ${(T / 2).toFixed(3)}² = `
        + `${v.jump_height_cm.toFixed(1)} cm. ` + (ev.fit_used
          ? "A parabola is fitted to the lowest point of the feet during the flight; where it meets the floor line is takeoff and landing. "
          : "Takeoff and landing are where the feet leave and return to the floor line. ")
        + `Timed in your video at ${v.fps.toFixed(0)} pictures per second.`,
      caveat: "This is the rise after the feet leave the ground, so it leaves out the stretch onto the toes and the arm, and is "
        + "smaller than the height at the hand. It is only right if you land as stretched as you took off: pulled-up legs or "
        + "bent knees keep you in the air longer and make it too large.",
    },
  };
  let atHand;
  if (reach) {
    atHand = {
      key: "reach", label: tips ? "At the fingertips" : "At the hand", value: num(reach.gain_cm, 1), unit: "cm",
      text: `${point} above your standing reach`, confidence: confidence("reach"), careful: careful("reach"),
      explain: {
        what: "How much higher your hand gets in the jump than when you stand flat and reach up. It is measured as a distance "
          + "in the picture, like a mark on the wall or a Vertec.",
        how: `${point[0].toUpperCase() + point.slice(1)} at the top ${reach.jump_reach_cm.toFixed(0)} cm above the floor, standing reach `
          + `${reach.standing_reach_cm.toFixed(0)} cm (from ${reach.source === "this clip" ? "this video" : "an earlier video"}) → `
          + `${reach.gain_cm.toFixed(1)} cm. Pixels become centimetres through ${scaleText}.`,
        caveat: `About ±${reach.accuracy_cm.toFixed(0)} cm. ` + (tips
          ? "Both heights are fingertip heights, found by the hand model in the standing reach and at the top of the jump."
          : "The hand is followed at the knuckles (the fingertips were not found in both pictures), so both heights are about "
            + "9 cm below a fingertip measurement; their difference is not affected.")
          + " Jump at the same distance from the camera as in the standing reach, across the picture, and stretch the arm fully at the top.",
      },
    };
  } else {
    atHand = { key: "reach", label: "At the hand", value: null, unit: "cm", text: "hand above your standing reach",
               reason: noReach[0].toUpperCase() + noReach.slice(1) + "." };
  }
  const extra = [];
  if (reach && reach.touch_cm !== null) {
    extra.push({ key: "touch", label: "Highest point touched", value: num(reach.touch_cm), unit: "cm",
                 text: "fingertips above the floor at the top of the jump",
                 explain: { what: "The highest point your fingertips reached: what you could touch on a wall, a rim or a Vertec.",
                            how: tips ? "Fingertips found by the hand model at the top of the jump."
                              : "Your standing fingertip reach plus the rise of the hand in this jump (the fingertips were not found at the top)." } });
  }

  // Joint angles, both sides.
  const sideView = (v.side_view ?? 1) > 0.5;
  const far = OTHER[va.side];
  const state = { [va.side]: sideView ? "camera side" : "seen from the front",
                  [far]: sideView ? "far side, partly hidden: estimated by the model" : "seen from the front" };
  const joints = {
    sides: Object.fromEntries(["left", "right"].map((s) => [s, { state: state[s], visibility: num(v[`${s}_visibility`], 2) }])),
    note: "Angles are measured in the picture. 180° is a straight joint. " + (sideView
      ? `The ${far} side is partly hidden behind the body; its values are the model's estimate.`
      : "From the front, knee and hip bend are hardly visible: film from the side for these angles."),
    columns: ["Deepest in the dip", "At takeoff"],
    rows: ["hip", "knee", "ankle"].map((j) => ({ key: j, label: JOINT_NAME[j],
      left: [deg(v[`left_${j}_min_deg`]), deg(v[`left_${j}_takeoff_deg`])],
      right: [deg(v[`right_${j}_min_deg`]), deg(v[`right_${j}_takeoff_deg`])] })),
    arm: Object.fromEntries(["left", "right"].map((s) => [s, { backswing: deg(v[`${s}_arm_min_deg`]), takeoff: deg(v[`${s}_arm_takeoff_deg`]),
                                                               range: deg(v[`${s}_arm_range_deg`]) }])),
    arm_note: "Upper arm against the trunk: 0° hanging down, 90° horizontal in front, 180° overhead, negative = behind the body. "
      + "The swing is measured from the rearmost point (backswing) to takeoff.",
  };

  // Curves: each joint, left and right, from before the dip to after landing (time 0 = takeoff).
  const t0 = Math.max(va.dip_start - 0.6, pose.t[0]);
  const t1 = Math.min(ev.t_landing + 0.45, pose.t[pose.length - 1]);
  const sel = [];
  for (let i = 0; i < pose.length; i++) if (pose.t[i] >= t0 - 0.1 && pose.t[i] <= ev.t_landing + 0.5) sel.push(i);
  const charts = ["hip", "knee", "ankle", "arm"].map((j) => ({
    key: j, title: j === "arm" ? "Arm swing (upper arm against the trunk)" : `${JOINT_NAME[j]} angle`, unit: "°",
    note: (j === "arm" ? "0° = hanging down, 90° = horizontal in front, 180° = overhead, negative = behind. " : "180° = straight. ")
      + "The shaded band is the flight.",
    curves: ["left", "right"].map((s) => ({ label: s === "left" ? "Left" : "Right", side: s, camera: s === va.side, far: s === far,
      values: sel.map((i) => { const a = va.sides[s].angle[j][i]; return isNum(a) ? Math.round(a * 10) / 10 : null; }) })),
  }));
  const series = { t: sel.map((i) => Math.round((pose.t[i] - tRef) * 10000) / 10000), charts };
  const rel = (x) => (isNum(x) ? x - tRef : null);
  const events = { start: rel(ev.t_start), lowest: rel(ev.t_lowest), takeoff: 0, peak: rel(ev.t_peak), landing: rel(ev.t_landing) };

  // Key moments, with the measured heights drawn in.
  const lv = va.levels;
  const moments = [];
  const add = (key, name, time, lines, extraM = {}) => { if (isNum(time)) moments.push({ key, name, time, lines: lines.filter(Boolean), ...extraM }); };
  if (va.stance) {
    const st = va.stance;
    add("reach", "Standing reach", st.t_best, [va.reach ? `Hand ${va.reach.standing_reach_cm.toFixed(0)} cm above the floor` : "Standing reach"],
      { span: [st.t0, st.t1], levels: [[st.ground_y, "floor", "floor", "left"], [st.hand_y, "standing reach", "hand", "right"]] });
  }
  add("start", "Start of the dip", va.dip_start, ["Before the dip"]);
  const lowestInPush = isNum(ev.t_lowest) && ev.t_lowest < ev.t_takeoff;
  if (lowestInPush) {
    add("lowest", "Lowest point", ev.t_lowest, [`Knee ${both(v, "knee_lowest_deg")}`, `Hip ${both(v, "hip_lowest_deg")}`,
      `Ankle ${both(v, "ankle_lowest_deg")}`], { labels: { knee: deg(v[`${va.side}_knee_lowest_deg`]), hip: deg(v[`${va.side}_hip_lowest_deg`]) } });
  }
  add("takeoff", "Takeoff", ev.t_takeoff, [`Knee ${both(v, "knee_takeoff_deg")}`, `Hip ${both(v, "hip_takeoff_deg")}`,
    `Arms ${both(v, "arm_takeoff_deg")}`], { labels: { knee: deg(v[`${va.side}_knee_takeoff_deg`]), hip: deg(v[`${va.side}_hip_takeoff_deg`]),
                                                       shoulder: deg(v[`${va.side}_arm_takeoff_deg`]) } });
  const peakLevels = [[lv.ground_y, "floor", "floor", "left"]];
  if (reach) {
    peakLevels.push([lv.standing_hand_y, `standing reach ${reach.standing_reach_cm.toFixed(0)} cm`, "hand", "right"]);
    peakLevels.push([lv.hand_peak_y, `jump reach +${reach.gain_cm.toFixed(0)} cm (${point})`, "hand", "right"]);
  }
  add("peak", "Peak", reach ? reach.t : ev.t_peak, [reach ? `${atHand.value} cm ${atHand.text}` : "", `${flight.value} cm from the flight time`],
    { levels: peakLevels });
  add("landing", "Landing", ev.t_landing, [`Knee ${deg(v.knee_landing_deg)} (${va.side})`, `${(1000 * T).toFixed(0)} ms after takeoff`]);

  return {
    status: "ok", side: va.side, facing: va.facing, flags, heights: [atHand, flight], extra, joints, series, events, moments,
    view: [t0, t1], tRef, closeUpError: va.closeUpError || null,
  };
}
