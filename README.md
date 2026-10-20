# Flowmotion

A browser motion studio: track a person in a reference video, retarget their pose onto a character cutout, and export a new video without added branding. Files are processed on your device. There is no paid inference service, account system inside the app, or NVIDIA GPU requirement.

## Run

Open the hosted app, or double-click **Start Flowmotion.cmd** on Windows. You can also run `node server.mjs` and visit http://127.0.0.1:8080. Node only serves the static files; it does not receive or process the images or videos. Any static HTTP host can serve `public/`. Opening the HTML with a `file:` URL will not work because the pose model uses WebAssembly.

1. Choose a front-facing, full-body character image. A transparent PNG works best. For photos, the pose model attempts to isolate the person.
2. Choose a short video with one clearly visible person.
3. Check the detected character joints. Adjust the rig when needed, particularly for illustrations.
4. Choose clip length, output size, and background, then generate. Keep the tab visible during export.
5. Preview and download the result. The library is local to this browser; download important outputs.

## What this makes

This is **2D pose-based puppet animation**, not a reimplementation of Viggle's generative model. The browser finds body joints, moves textured segments from your image, and records the result to WebM (or a browser-supported video format). It does not redraw unseen body parts, synthesize realistic 3D turns, or erase a person from the reference video. Fast rotations, occlusion, and crossed limbs can produce visible seams or stretching. A reference background is an overlay: the original person remains visible behind the puppet.

The export is silent and has no Flowmotion watermark. Existing marks in user-supplied images or video are preserved. Higher output resolution does not invent additional detail. The full pose model and runtime are included in `public/vendor`; these assets load into the browser, while source media stays local. Current Chrome or Edge is recommended for video capture and encoding.

## Implementation

- `public/pose-tracker.js`: MediaPipe Pose Landmarker, CPU/WebAssembly, one subject.
- `public/puppet.js`: source-image capsule and triangle warps onto tracked joints.
- `public/engine.js`: segmentation cutout, pose interpolation, canvas rendering, video recording.
- `public/app.js`: upload, rig editing, progress, local library, downloads.
- `server.mjs`: dependency-free static preview server, loopback only.

Run geometry checks with `node --test test/puppet.test.mjs`. The test model and sample media used for QA are not user media and are not included in exports.

## Upstream documentation and licenses

- [MediaPipe Pose Landmarker for web](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker/web_js)
- [MediaPipe project](https://github.com/google-ai-edge/mediapipe) (Apache-2.0)
- [MediaPipe Tasks Vision package](https://www.npmjs.com/package/@mediapipe/tasks-vision)

Upstream model/runtime assets are included with their notices in `public/vendor`. No Viggle assets, weights, branding, or paid service are used.
