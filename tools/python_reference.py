"""Dump what the Python analysis (minimal branch of the Jumping Coach) says about every stored
recording, so the JavaScript port can be checked against it (tests/parity.test.mjs).

Run with the Python environment of the Jumping Coach, from its repository folder:
    python <this file> <jumps folder> <output.json>
"""
import json
import math
import sys
from pathlib import Path

import numpy as np

from app.analysis.detail import load_detail
from app.analysis.pose import PoseSeries
from app.analysis.video_metrics import analyse_pose


def clean(v):
    if isinstance(v, dict):
        return {k: clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [clean(x) for x in v]
    if isinstance(v, (float, np.floating)):
        return float(v) if math.isfinite(v) else None
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, np.bool_):
        return bool(v)
    return v


out = {}
for folder in sorted(Path(sys.argv[1]).iterdir()):
    pose_file = folder / "pose_color.csv"
    if not pose_file.exists():
        continue
    meta = json.loads((folder / "meta.json").read_text(encoding="utf-8")) if (folder / "meta.json").exists() else {}
    athlete = meta.get("athlete") if isinstance(meta.get("athlete"), dict) else {}
    tape = athlete.get("reach_tape_cm")
    va = analyse_pose(PoseSeries.load(pose_file, stream="color"), athlete.get("body_height_m"), athlete.get("reach"),
                      detail=load_detail(folder, "color"), tape_reach_m=tape / 100.0 if tape else None)
    ev = va.events
    out[folder.name] = clean({
        "athlete": {"body_height_m": athlete.get("body_height_m"), "reach": athlete.get("reach"), "reach_tape_cm": tape},
        "status": va.status, "side": va.side, "scale_source": va.scale_source, "px_per_m": va.px_per_m,
        "events": None if ev is None else {k: getattr(ev, k) for k in ("found", "t_start", "t_lowest", "t_takeoff", "t_peak",
                                                                        "t_landing", "flight_time", "fit_used")},
        "values": va.values, "flags": sorted(f["key"] for f in va.flags),
        "reach": None if va.reach is None else {k: va.reach.get(k) for k in ("gain_cm", "usable", "point", "touch_cm")},
        "stance": None if va.stance is None else {k: va.stance.get(k) for k in ("reach_ratio", "seg_ratio", "hip_ratio", "tip_ratio",
                                                                               "ref_kind", "t0", "t1")},
        "jump_type": va.phases.jump_type if va.phases else None,
    })
Path(sys.argv[2]).write_text(json.dumps(out, indent=1), encoding="utf-8")
print(len(out), "recordings")
