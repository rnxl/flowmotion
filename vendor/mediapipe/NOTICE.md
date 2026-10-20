# MediaPipe browser assets

This directory vendors `@mediapipe/tasks-vision` version **0.10.32** and the
**Pose Landmarker Full float16 v1** model. Files are unmodified upstream assets.
The JavaScript package is licensed Apache-2.0; see `LICENSE`.

Sources:

- https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.32/vision_bundle.mjs
- https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.32/wasm/vision_wasm_internal.js
- https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.32/wasm/vision_wasm_internal.wasm
- https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.32/wasm/vision_wasm_nosimd_internal.js
- https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.32/wasm/vision_wasm_nosimd_internal.wasm
- https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task
- https://github.com/google-ai-edge/mediapipe/blob/master/LICENSE

API documentation: https://developers.google.com/mediapipe/solutions/vision/pose_landmarker/web_js

VIDEO timestamp and callback lifecycle reference:
https://developers.google.com/edge/api/mediapipe/js/tasks-vision.poselandmarker

The Full model is 9,398,198 bytes. The application uses IMAGE mode for still
images and creates a fresh VIDEO-mode tracker for each motion clip. Tracking
quality and speed depend on the input and device; no benchmark gain is implied.

Privacy notice: https://github.com/google-ai-edge/mediapipe/blob/master/mediapipe/tasks/web/vision/README.md#privacy-notice

MediaPipe documents on-device media processing and performance/utilization
metrics. The application serves these dependencies from its own origin and
does not upload character images or motion videos to an inference server.
