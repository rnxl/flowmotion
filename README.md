# Flowmotion

Create a 2D character animation from an image and a motion reference. Images and videos are processed in your browser, with no added watermark on exports.

## Hosting

Upload the repository contents to a static web host. Use the repository root as the publish directory, with `index.html` as the entry point. Leave the build command empty; no package installation or build step is needed.

Keep `vendor/mediapipe/` alongside the application files. It contains the pose model and browser runtime. Serve the site over HTTP or HTTPS rather than opening `index.html` directly from disk. HTTPS and a current Chrome or Edge browser are recommended for video export.

## Usage

1. Add a full-body character image. A transparent PNG works best.
2. Add a video with one person clearly visible.
3. Use **Adjust joints** if the character's pose needs correction.
4. Choose the duration, resolution and background, then select **Animate**.
5. Keep the tab visible during export, then download the video.

Chrome and Edge export silent WebM videos. The library saves videos in this browser's storage; download a copy before clearing browser data.

## Limits

The animation moves sections of the original image. It cannot draw unseen body parts or change facial expressions. Large turns, overlapping limbs and fast movement can cause stretching or visible seams.

The **Reference video** background keeps the original video, including its person, visible behind the character.

## Dependencies

Motion tracking uses [MediaPipe Tasks Vision](https://github.com/google-ai-edge/mediapipe) and Pose Landmarker Lite. The bundled runtime, model sources and notices are in `vendor/mediapipe/`. See its [license](vendor/mediapipe/LICENSE) and [upstream notices](vendor/mediapipe/NOTICE.md).
