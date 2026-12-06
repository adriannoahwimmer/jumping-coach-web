// Reading a video file picture by picture in the browser, with the true time of every picture.
//
// The browser does not say how many pictures per second a video has. It is measured by
// playing the first second and noting the time stamp of every picture shown
// (requestVideoFrameCallback). Every picture is then reached by seeking to the middle of its
// time slot; the time stamp the browser reports for the shown picture is kept.

import { median, percentile } from "./num.js";

const COMMON_RATES = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 90, 100, 119.88, 120, 240];

export async function openVideo(file) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  const url = URL.createObjectURL(file);
  video.src = url;
  await new Promise((resolve, reject) => {
    video.onloadedmetadata = resolve;
    video.onerror = () => reject(new Error("This file cannot be read as a video by this browser. Try an MP4 (H.264) file."));
  });
  if (!video.videoWidth || !isFinite(video.duration)) throw new Error("This video has no pictures or no length.");
  const fps = await measureFps(video);
  return { video, url, width: video.videoWidth, height: video.videoHeight, duration: video.duration, fps, name: file.name };
}

/** Pictures per second, from the time stamps of the pictures shown while playing. */
async function measureFps(video) {
  const times = [];
  if (video.requestVideoFrameCallback) {
    await new Promise((resolve) => {
      let stop = false;
      const done = () => { if (!stop) { stop = true; video.pause(); resolve(); } };
      const tick = (now, meta) => {
        times.push(meta.mediaTime);
        if (times.length >= 40 || video.currentTime > 1.5) done(); else video.requestVideoFrameCallback(tick);
      };
      video.requestVideoFrameCallback(tick);
      video.playbackRate = 0.5;              // slower, so that no picture is skipped
      video.play().catch(done);
      setTimeout(done, 6000);
    });
  }
  const steps = [];
  for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] > 1e-4) steps.push(times[i] - times[i - 1]);
  let fps = 30;
  if (steps.length >= 5) {
    // Skipped pictures make a step longer, never shorter: the short steps are the true spacing.
    const dt = median(steps.filter((s) => s <= percentile(steps, 40) * 1.2));
    fps = 1 / dt;
    const nearest = COMMON_RATES.reduce((a, b) => (Math.abs(b - fps) < Math.abs(a - fps) ? b : a));
    if (Math.abs(nearest - fps) / fps < 0.03) fps = nearest;
  }
  video.playbackRate = 1;
  await seekVideo(video, 0);
  return fps;
}

/** Seek and wait until the picture is shown; resolves with its time stamp (or the asked time). */
export function seekVideo(video, time) {
  return new Promise((resolve) => {
    let finished = false;
    const finish = (t) => { if (!finished) { finished = true; resolve(t); } };
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback((now, meta) => finish(meta.mediaTime));
    video.addEventListener("seeked", () => setTimeout(() => finish(time), 250), { once: true });
    if (Math.abs(video.currentTime - time) < 1e-6) { setTimeout(() => finish(time), 0); return; }
    video.currentTime = time;
  });
}

/** Time stamps of all pictures of the video (constant rate assumed: picture k at k / fps). */
export function frameTimes(src) {
  const n = Math.max(1, Math.floor(src.duration * src.fps + 1e-6));
  return Array.from({ length: n }, (_, k) => k / src.fps);
}

/** The current picture of the video, reduced so that its longer side is at most maxSide. */
export function grab(video, maxSide = null, canvas = null) {
  const w = video.videoWidth, h = video.videoHeight;
  const scale = maxSide ? Math.min(1, maxSide / Math.max(w, h)) : 1;
  const cw = Math.round(w * scale), ch = Math.round(h * scale);
  canvas = canvas || new OffscreenCanvas(cw, ch);
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  const ctx = canvas.getContext("2d", { willReadFrequently: false });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(video, 0, 0, cw, ch);
  return canvas;
}

/** Visit the pictures at the given times in order; calls visit(time, video) for each. */
export async function visitFrames(src, times, visit, progress = null) {
  for (let k = 0; k < times.length; k++) {
    const shown = await seekVideo(src.video, times[k] + 0.5 / src.fps);
    // The browser reports the start of the shown picture's time slot.
    const t = Math.abs(shown - times[k]) < 0.75 / src.fps ? shown : times[k];
    await visit(t, src.video);
    if (progress) progress(k + 1, times.length);
  }
}
