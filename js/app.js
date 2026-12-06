// The page: profile on this device, choosing a video, progress, and the result.

import { openVideo, seekVideo, grab } from "./video.js";
import { analyseVideo } from "./analyse.js";
import { buildResult } from "./result.js";
import { buildCharts } from "./charts.js";
import { cropBox, drawMoment, drawSkeleton, rowAt } from "./draw.js";
import { usedDelegate } from "./models.js";

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const KEY = "jumping-coach.profile";

// ---- profile, kept in this browser only ----

function loadProfile() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}
function saveProfile(p) { localStorage.setItem(KEY, JSON.stringify(p)); }

function readInputs() {
  const p = loadProfile();
  const h = parseFloat($("#height").value), tape = parseFloat($("#tape").value);
  p.heightCm = h >= 100 && h <= 250 ? h : null;
  p.tapeCm = tape >= 120 && tape <= 330 ? tape : null;
  saveProfile(p);
  return p;
}

function renderStored() {
  const p = loadProfile();
  const box = $("#stored");
  const c = p.calibration;
  box.hidden = !c;
  if (!c) return;
  const cm = c.standing_touch_cm || c.standing_reach_cm;
  box.innerHTML = `Standing reach stored on this device: <b>${esc(cm)} cm</b> (${c.standing_touch_cm ? "fingertips" : "knuckles"},
    measured ${esc(c.measured || "")}). Used for jump videos without their own standing reach.
    <button class="ghost small" id="forget">Forget it</button>`;
  $("#forget").onclick = () => { const q = loadProfile(); delete q.calibration; saveProfile(q); renderStored(); };
}

// ---- running the analysis ----

let current = null;      // {src, analysis, result, charts}

function showProgress(stage, fraction) {
  $("#progress").hidden = false;
  $("#stage").textContent = stage === "done" ? "Done" : stage[0].toUpperCase() + stage.slice(1) + "…";
  $("#percent").textContent = `${Math.round(100 * fraction)} %`;
  $("#bar").style.width = `${Math.round(100 * fraction)}%`;
}

async function analyseFile(file) {
  $("#error").hidden = true;
  $("#result").innerHTML = "";
  if (current) {
    if (current.charts) current.charts.destroy();
    URL.revokeObjectURL(current.src.url);
    current = null;
  }
  const profile = readInputs();
  $("#file-name").textContent = file.name;
  $("#choose").disabled = true;
  showProgress("reading the video", 0);
  try {
    const src = await openVideo(file);
    if (src.duration > 120) throw new Error("The video is longer than two minutes. Cut it to the standing reach and the jump.");
    showProgress("loading the models", 0);
    const analysis = await analyseVideo(src, {
      bodyHeightM: profile.heightCm ? profile.heightCm / 100 : null,
      tapeReachM: profile.tapeCm ? profile.tapeCm / 100 : null,
      calibration: profile.calibration || null,
    }, showProgress);
    const result = buildResult(analysis.va, analysis.pose, { bodyHeightM: profile.heightCm ? profile.heightCm / 100 : null,
                                                             tapeReachM: profile.tapeCm ? profile.tapeCm / 100 : null });
    if (result.status === "reach" && result.store) {
      const p = loadProfile();
      p.calibration = result.store;
      saveProfile(p);
      renderStored();
    }
    current = { src, analysis, result };
    await renderResult();
    $("#progress").hidden = true;
  } catch (error) {
    console.error(error);
    $("#progress").hidden = true;
    $("#error").hidden = false;
    const text = error instanceof Event ? "a file of this page could not be loaded (the internet connection dropped). Try again."
      : error && error.message ? error.message : String(error);
    $("#error").textContent = `This video could not be analysed: ${text}`;
  } finally {
    $("#choose").disabled = false;
  }
}

// ---- the result ----

function explainHtml(e, reason, careful) {
  e = e || {};
  const row = (k, v, cls = "") => (v ? `<div class="row ${cls}"><span class="k">${k}</span><span>${esc(v)}</span></div>` : "");
  return `${row("Not shown", reason)}${row("What", e.what)}${row("How", e.how)}${row("Note", e.caveat)}${
    (careful || []).map((t) => row("Careful", t, "careful")).join("")}`;
}

function heightCard(h) {
  const missing = h.value === null || h.value === undefined;
  const level = { high: "good", medium: "warning", low: "critical" }[h.confidence] || "";
  return `<details class="height ${missing ? "missing" : ""}">
    <summary>
      <div class="label">${esc(h.label)} <span class="help">how?</span></div>
      <div class="value">${missing ? "–" : esc(h.value)}<small>${missing ? "" : esc(h.unit)}</small></div>
      <div class="sub">${esc(missing ? h.reason : h.text)}</div>
      ${!missing && h.confidence ? `<div class="conf"><span class="dot ${level}"></span>confidence ${esc(h.confidence)}${
        (h.careful || []).length ? ` · ${h.careful.length} remark${h.careful.length > 1 ? "s" : ""}` : ""}</div>` : ""}
    </summary>
    <div class="explain">${explainHtml(h.explain, missing ? null : null, h.careful)}</div>
  </details>`;
}

function flagsHtml(flags) {
  if (!flags || !flags.length) return "";
  return `<div class="flags">${flags.map((f) => `<div class="flag ${esc(f.level)}"><span class="icon">${f.level === "info" ? "i" : "!"}</span>
    <span>${f.topic ? `<b>${esc(f.topic)}:</b> ` : ""}${esc(f.text)}</span></div>`).join("")}</div>`;
}

function jointsHtml(j) {
  const head = ["left", "right"].map((s) => `<th colspan="2">${s === "left" ? "Left" : "Right"}<br><span class="muted small">${esc(j.sides[s].state)}</span></th>`).join("");
  const sub = ["left", "right"].map(() => j.columns.map((c) => `<th>${esc(c)}</th>`).join("")).join("");
  const arm = [["Arm: backswing", "backswing"], ["Arm: at takeoff", "takeoff"], ["Arm: swing range", "range"]]
    .map(([label, k]) => `<tr><td>${label}</td><td colspan="2">${esc(j.arm.left[k])}</td><td colspan="2">${esc(j.arm.right[k])}</td></tr>`).join("");
  return `<div class="card"><h2>Joint angles, left and right</h2><p class="hint">${esc(j.note)}</p>
    <div class="table-wrap"><table class="values"><thead><tr><th></th>${head}</tr><tr><th></th>${sub}</tr></thead>
    <tbody>${j.rows.map((r) => `<tr><td>${esc(r.label)}</td>${r.left.map((v) => `<td>${esc(v)}</td>`).join("")}${r.right.map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}
    ${arm}</tbody></table></div><p class="hint">${esc(j.arm_note)}</p></div>`;
}

async function renderResult() {
  const { src, analysis, result: r } = current;
  const parts = [];
  if (r.status === "ok") {
    parts.push(`<div class="card hero"><h2>Jump height</h2><div class="two">${r.heights.map(heightCard).join("")}</div>
      ${r.extra.map((h) => `<details class="extra"><summary><span>${esc(h.label)}</span><b>${esc(h.value)} ${esc(h.unit)}</b>
        <span class="muted small">${esc(h.text)}</span></summary><div class="explain">${explainHtml(h.explain)}</div></details>`).join("")}
      ${flagsHtml(r.flags)}</div>`);
  } else if (r.status === "reach") {
    const h = r.headline;
    parts.push(`<div class="card hero"><h2>Standing reach</h2><div class="two">${heightCard({ ...h, text: h.sub, careful: [] })}
      <div class="calib">${h.value ? `<b>Stored on this device</b> for your jump videos.` : ""}
        ${r.calibration.headroom_cm !== null ? `The picture has room for a jump of up to about ${esc(r.calibration.headroom_cm)} cm at this distance.` : ""}
        <p class="muted small">${esc(h.note)}</p><p>Next: film a jump at the same distance from the phone and reach up with one hand at the top.</p></div></div>
      ${flagsHtml(r.flags)}</div>`);
  } else {
    parts.push(`<div class="card"><h2>${r.status === "no_person" ? "No person found" : "No jump found"}</h2>
      <p>${esc(r.message || "")}</p><p class="hint">Keep the whole body in the picture, film from the side, and keep the phone still.</p></div>`);
  }
  parts.push(`<div class="card player"><h2>Video with skeleton</h2>
    <div class="video-wrap"><video id="video" playsinline muted controls preload="auto"></video><canvas id="overlay"></canvas></div>
    <div class="controls" id="player-controls">
      ${[["1×", 1], ["½×", 0.5], ["¼×", 0.25], ["⅒×", 0.1]].map(([l, v]) => `<button data-rate="${v}" class="${v === 0.25 ? "on" : ""}">${l}</button>`).join("")}
      <span class="sep"></span><button data-step="-1" title="One picture back">◀</button><button data-step="1" title="One picture forward">▶</button>
      <span class="sep"></span><button data-skeleton="1" class="on">Skeleton</button>
    </div>
    <p class="muted small">${src.width}×${src.height}, ${src.fps.toFixed(src.fps % 1 ? 2 : 0)} pictures per second, analysed with ${usedDelegate() === "GPU" ? "the graphics chip" : "the processor"}${
      analysis.timing ? `: ${analysis.timing.frames} pictures with the skeleton model and ${analysis.timing.closeUps} close-ups in ${(analysis.timing.totalMs / 1000).toFixed(0)} s
      (reading the pictures ${(analysis.timing.seekMs / 1000).toFixed(0)} s, skeleton model ${(analysis.timing.modelMs / 1000).toFixed(0)} s, close-ups ${(analysis.timing.closeUpMs / 1000).toFixed(0)} s)` : ""}.</p></div>`);
  if (r.moments && r.moments.length) parts.push(`<div class="card"><h2>Key moments</h2><div class="moments" id="moments"></div></div>`);
  if (r.status === "ok") {
    parts.push(jointsHtml(r.joints));
    parts.push(`<div class="card"><h2>Joint angles over time</h2><p class="hint">Blue = left, orange = right (as in the skeleton).
      0 s is the takeoff. Tap a curve to move the video there.</p><div id="charts"></div></div>`);
  }
  $("#result").innerHTML = parts.join("");
  setupPlayer();
  if (r.status === "ok") {
    current.charts = buildCharts($("#charts"), r.series, r.events, () => current.videoT ?? null,
      (t) => { const v = $("#video"); v.pause(); v.currentTime = Math.max(0, t + r.tRef); });
  }
  $("#result").scrollIntoView({ behavior: "smooth", block: "start" });
  await renderMoments();
}

function setupPlayer() {
  const { src, analysis, result: r } = current;
  const video = $("#video"), canvas = $("#overlay");
  video.src = src.url;
  video.playbackRate = 0.25;
  let skeleton = true;
  const draw = () => {
    const cw = video.clientWidth, ch = video.clientHeight, dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) { canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr); }
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    current.videoT = r.tRef !== undefined ? video.currentTime - r.tRef : null;
    if (current.charts) current.charts.redraw();
    if (!skeleton || !video.videoWidth) return;
    const k = Math.min(cw / video.videoWidth, ch / video.videoHeight) * dpr;
    const ox = (canvas.width - video.videoWidth * k) / 2, oy = (canvas.height - video.videoHeight * k) / 2;
    drawSkeleton(ctx, analysis.pose, rowAt(analysis.pose, video.currentTime), (x, y) => [ox + x * k, oy + y * k],
      Math.max(2, 0.006 * Math.max(video.videoWidth, video.videoHeight) * k));
  };
  video.onloadedmetadata = () => {
    video.playbackRate = 0.25;
    if (r.view) video.currentTime = Math.max(0, r.view[0]);
    else if (r.moments && r.moments.length) video.currentTime = r.moments[0].time;
  };
  video.ontimeupdate = draw;
  video.onseeked = draw;
  if (video.requestVideoFrameCallback) {
    const tick = () => { if (!video.isConnected) return; draw(); video.requestVideoFrameCallback(tick); };
    video.requestVideoFrameCallback(tick);
  }
  window.addEventListener("resize", draw);
  $("#player-controls").onclick = (event) => {
    const b = event.target.closest("button");
    if (!b) return;
    if (b.dataset.rate) {
      video.playbackRate = parseFloat(b.dataset.rate);
      for (const x of $("#player-controls").querySelectorAll("[data-rate]")) x.classList.toggle("on", x === b);
    } else if (b.dataset.step) {
      video.pause();
      video.currentTime = Math.max(0, video.currentTime + parseInt(b.dataset.step, 10) / src.fps);
    } else if (b.dataset.skeleton) {
      skeleton = !skeleton;
      b.classList.toggle("on", skeleton);
      draw();
    }
  };
}

async function renderMoments() {
  const { src, analysis, result: r } = current;
  const root = $("#moments");
  if (!root) return;
  const pose = analysis.pose;
  const all = r.moments;
  const levelsY = all.flatMap((m) => (m.levels || []).map((l) => l[0]));
  const jumpBox = r.view ? cropBox(pose, r.view[0] - 0.1, r.view[1] + 0.2, levelsY) : null;
  for (const m of all) {
    const fig = document.createElement("figure");
    fig.className = "moment";
    const canvas = document.createElement("canvas");
    fig.appendChild(canvas);
    const cap = document.createElement("figcaption");
    cap.innerHTML = `<div class="name">${esc(m.name)}</div><div class="lines">${m.lines.map(esc).join("<br>")}</div>`;
    fig.appendChild(cap);
    fig.onclick = () => { const v = $("#video"); v.pause(); v.currentTime = m.time; };
    root.appendChild(fig);
    const k = rowAt(pose, m.time);
    const box = m.span ? cropBox(pose, m.span[0], m.span[1], (m.levels || []).map((l) => l[0])) : jumpBox;
    await seekVideo(src.video, (k >= 0 ? pose.t[k] : m.time) + 0.5 / src.fps);
    const frame = grab(src.video);
    drawMoment(canvas, frame, pose, k, box || [0, 0, src.width, src.height],
      { levels: m.levels || [], labels: m.labels || {}, side: r.side || "right", facing: r.facing || 1 });
  }
}

// ---- wiring ----

const p = loadProfile();
if (p.heightCm) $("#height").value = p.heightCm;
if (p.tapeCm) $("#tape").value = p.tapeCm;
renderStored();
$("#profile").oninput = readInputs;
$("#choose").onclick = () => $("#file").click();
$("#file").onchange = (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (file) analyseFile(file);
};
