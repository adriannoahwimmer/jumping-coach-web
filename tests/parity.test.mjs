// The JavaScript analysis must give the same numbers as the Python analysis of the Jumping
// Coach (minimal branch) on the same stored skeletons.
//
//   JC_JUMPS=<Jumping Coach>/data/jumps JC_REFERENCE=<reference.json> node --test tests/
//
// reference.json is written by tools/python_reference.py.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PoseSeries } from "../js/pose.js";
import { Detail } from "../js/detail.js";
import { analysePose } from "../js/metrics.js";

const JUMPS = process.env.JC_JUMPS;
const REFERENCE = process.env.JC_REFERENCE;
const ready = JUMPS && REFERENCE && existsSync(REFERENCE);

function close(a, b, tol) {
  if (a === null || a === undefined || Number.isNaN(a)) return b === null || b === undefined || Number.isNaN(b);
  if (b === null || b === undefined) return false;
  if (typeof a === "boolean" || typeof b === "boolean") return Boolean(a) === Boolean(b);
  if (typeof a === "string") return a === b;
  return Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
}

test("same numbers as the Python analysis on every stored recording", { skip: !ready && "set JC_JUMPS and JC_REFERENCE" }, () => {
  const reference = JSON.parse(readFileSync(REFERENCE, "utf8"));
  const problems = [];
  let compared = 0;
  for (const [name, ref] of Object.entries(reference)) {
    const folder = join(JUMPS, name);
    const pose = PoseSeries.fromCsv(readFileSync(join(folder, "pose_color.csv"), "utf8"));
    const detailFile = join(folder, "detail_color.json");
    const detail = existsSync(detailFile) ? Detail.fromJson(JSON.parse(readFileSync(detailFile, "utf8"))) : null;
    const a = ref.athlete;
    const va = analysePose(pose, a.body_height_m, a.reach, detail && detail.length ? detail : null,
      a.reach_tape_cm ? a.reach_tape_cm / 100 : null);
    compared++;
    const bad = (what, js, py) => problems.push(`${name} ${what}: js ${js} vs py ${py}`);
    if (va.status !== ref.status) { bad("status", va.status, ref.status); continue; }
    if (va.side !== ref.side) bad("side", va.side, ref.side);
    if (ref.events && va.events) {
      for (const k of ["t_start", "t_lowest", "t_takeoff", "t_peak", "t_landing", "flight_time", "fit_used"]) {
        if (!close(va.events[k], ref.events[k], 1e-6)) bad(`events.${k}`, va.events[k], ref.events[k]);
      }
    }
    for (const [k, py] of Object.entries(ref.values || {})) {
      if (!close(va.values[k], py, 1e-6)) bad(`values.${k}`, va.values[k], py);
    }
    for (const k of Object.keys(va.values || {})) if (!(k in (ref.values || {}))) bad(`values.${k}`, va.values[k], "missing");
    if (ref.reach) {
      for (const k of ["gain_cm", "usable", "point", "touch_cm"]) {
        if (!close(va.reach && va.reach[k], ref.reach[k], 1e-6)) bad(`reach.${k}`, va.reach && va.reach[k], ref.reach[k]);
      }
    }
    if (ref.stance) {
      for (const k of ["reach_ratio", "seg_ratio", "tip_ratio", "ref_kind", "t0", "t1"]) {
        if (!close(va.stance && va.stance[k], ref.stance[k], 1e-6)) bad(`stance.${k}`, va.stance && va.stance[k], ref.stance[k]);
      }
    }
    if (ref.jump_type && va.phases && va.phases.jump_type !== ref.jump_type) bad("jump_type", va.phases.jump_type, ref.jump_type);
    const flags = (va.flags || []).map((f) => f.key).sort().join(",");
    if (flags !== ref.flags.join(",")) bad("flags", flags, ref.flags.join(","));
  }
  if (problems.length) console.log(problems.slice(0, 60).join("\n") + (problems.length > 60 ? `\n… ${problems.length - 60} more` : ""));
  assert.ok(compared > 0);
  assert.equal(problems.length, 0, `${problems.length} differences`);
});
