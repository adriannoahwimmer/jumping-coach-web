# Jumping Coach — web version

Measure your jump from a video, in the browser: **https://jumpingcoach.mtv-basketball.de**

- **Jump height**, two ways side by side: from the flight time (like a jump mat) and at the fingertips above your standing reach (like a Vertec).
- **Joint angles over time** for the left and right hip, knee and ankle, and the arm swing of both arms.
- The video **never leaves your device**. Skeleton, hand and head models run in the browser (MediaPipe, WebAssembly). There is no server that computes or stores anything; the site only serves static files.

This is the web version of the [Jumping Coach](https://github.com/adriannoahwimmer/jumping-coach) built at the KA:IGNITE hardware hackathon (KIT nova, Karlsruhe, 04.–06.12.2026). The laptop version there works with a depth camera, pressure insoles and a coaching voice; the branch `minimal` of that repository is the version this one follows.

## How it works

1. You enter your body height and, optionally, your standing reach measured with a tape. Both are kept in your browser (localStorage) only.
2. You choose a video, ideally filmed from the side: stand tall for 2 s, stretch one hand up for 2 s (the standing reach), then jump and reach up at the top.
3. The page reads the video picture by picture, finds the skeleton in every picture around the jump, and a closer look with the head and hand models finds the top of the head (the ruler) and the fingertips.
4. The analysis (`js/`) is a line-by-line port of the Python analysis of the Jumping Coach. `tests/parity.test.mjs` checks it against the Python version on the recorded jumps: on the same skeletons all 1745 numbers of 82 recordings agree.

A standing reach measured in one video is stored on the device and used for later jump videos, as long as you jump at the same distance from the phone.

## What is measured and what is simplified

- **From flight time**: only the time in the air is measured; the height follows from gravity. It leaves out the stretch onto the toes, and it is too large when you land with bent knees or pulled-up legs. At 30 pictures per second one picture of timing error is about 5 cm (for 0.6 s in the air), at 60 about 2.5 cm; a parabola fitted to the feet during the flight narrows that.
- **At the hand**: a distance measured in the picture. Pixels become centimetres through your own body (floor to the top of the head = your body height, or floor to the eyes = 93.6 % of it), or through your tape-measured standing reach. One picture scale is used for the whole jump: jump across the picture, at the distance of the standing reach, not towards the phone. A value that cannot be right (the hand rising far more or clearly less than the body) is not shown.
- **Joint angles** are measured in the picture plane and only mean something from the side. The side away from the camera is partly hidden: its values are the model's estimate (dashed in the charts).
- The skeleton model in the browser is the same model as in the Python version, but it runs on a different engine; skeletons can differ slightly from the laptop version on the same video.
- Nothing here is validated against a jump mat, a force plate or a Vertec.

## Running it locally

Any static web server, for example:

```
python -m http.server 8000
```

then open http://127.0.0.1:8000. `?cpu` in the address forces the processor instead of the graphics chip.

Tests (Node 20+): `npm test`. The parity test needs the recorded jumps of the Jumping Coach and a reference file written by `tools/python_reference.py`:

```
cd <jumping-coach, branch minimal>
PYTHONPATH=. .venv/Scripts/python <this repo>/tools/python_reference.py data/jumps reference.json
cd <this repo>
JC_JUMPS=<jumping-coach>/data/jumps JC_REFERENCE=reference.json npm test
```

## Hosting

Cloudflare Pages project `jumping-coach`, deployed from this folder with `npx wrangler pages deploy . --project-name jumping-coach --branch main`. `_headers` sets caching and security headers. The site is independent of the club website (own repository, own Pages project, own subdomain).

## Credits

| What | Used for | Licence |
|---|---|---|
| [MediaPipe Tasks Vision](https://www.npmjs.com/package/@mediapipe/tasks-vision) 1.3.0 (Google), in `vendor/mediapipe/` | Running the models in the browser | Apache 2.0 (`vendor/mediapipe/LICENSE`, `NOTICE`) |
| [MediaPipe Pose Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker), full model | Skeleton | Apache 2.0 |
| [MediaPipe Hand Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker) | Fingertips | Apache 2.0 |
| [MediaPipe Image Segmenter](https://developers.google.com/edge/mediapipe/solutions/vision/image_segmenter), selfie multiclass model | Top of the head | Apache 2.0 |
| [uPlot](https://github.com/leeoniya/uPlot), in `vendor/uplot/` | Charts | MIT |

All application code was written with Claude Code, ported from the Python analysis of the Jumping Coach.
