// The three MediaPipe models, loaded from this site (nothing is fetched from elsewhere).
//
//   pose_landmarker_full     skeleton, 33 points
//   hand_landmarker          21 points per hand: the fingertips
//   selfie_multiclass        hair and face per pixel: the top of the head

import { FilesetResolver, HandLandmarker, ImageSegmenter, PoseLandmarker } from "../vendor/mediapipe/vision_bundle.mjs";

const BASE = new URL("../", import.meta.url).href;
let fileset = null;
let delegate = softwareGraphics() ? "CPU" : "GPU";

/** True when the browser has no real graphics chip (or "?cpu" is in the address): then the
 *  processor is faster than the graphics emulation. */
function softwareGraphics() {
  if (new URLSearchParams(location.search).has("cpu")) return true;
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return true;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
    return /swiftshader|llvmpipe|software|basic render/i.test(renderer);
  } catch {
    return true;
  }
}

async function vision() {
  if (!fileset) fileset = await FilesetResolver.forVisionTasks(`${BASE}vendor/mediapipe/wasm`);
  return fileset;
}

const NETWORK = "A file of this page could not be loaded (the internet connection dropped). Check the connection and try again.";

/** Create a task with the graphics card, and with the processor when that fails. A model file
 *  that did not arrive (the connection dropped) is fetched once more. */
async function create(Task, options) {
  for (let attempt = 0; ; attempt++) {
    try {
      const fs = await vision();
      try {
        return await Task.createFromOptions(fs, { ...options, baseOptions: { ...options.baseOptions, delegate } });
      } catch (error) {
        if (delegate === "CPU" || error instanceof Event) throw error;
        delegate = "CPU";
        return await Task.createFromOptions(fs, { ...options, baseOptions: { ...options.baseOptions, delegate } });
      }
    } catch (error) {
      if (!(error instanceof Event) && !/fetch|network|load/i.test(String(error && error.message))) throw error;
      fileset = null;
      if (attempt >= 1) throw new Error(NETWORK);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

export const usedDelegate = () => delegate;

/** A fresh skeleton model for one pass over the video (it follows the person from picture to picture). */
export function poseModel() {
  return create(PoseLandmarker, {
    baseOptions: { modelAssetPath: `${BASE}models/pose_landmarker_full.task` },
    runningMode: "VIDEO", numPoses: 1,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
}

let detailModels = null;

/** The close-up models for the top of the head and the fingertips (loaded once). */
export async function closeUpModels() {
  if (!detailModels) {
    const [segmenter, hands] = await Promise.all([
      create(ImageSegmenter, {
        baseOptions: { modelAssetPath: `${BASE}models/selfie_multiclass_256x256.tflite` },
        runningMode: "IMAGE", outputCategoryMask: true, outputConfidenceMasks: false,
      }),
      create(HandLandmarker, {
        baseOptions: { modelAssetPath: `${BASE}models/hand_landmarker.task` },
        runningMode: "IMAGE", numHands: 2, minHandDetectionConfidence: 0.25, minHandPresenceConfidence: 0.25,
      }),
    ]);
    detailModels = { segmenter, hands };
  }
  return detailModels;
}
