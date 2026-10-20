# Flowmotion

Create a 2D character animation from an image and a motion reference. Images and videos are processed in your browser, with no added watermark on exports.

## Hosting

Upload the repository contents to a static web host. Use the repository root as the publish directory, with `index.html` as the entry point. Leave the build command empty; no package installation or build step is needed.

Keep `vendor/` alongside the application files. It contains the pose model, browser runtime, MP4 writer and optional video converter. Serve the site over HTTPS (or localhost for development) rather than opening `index.html` directly from disk. MP4 export requires a browser with WebCodecs H.264 encoding support, such as a current Chrome or Edge browser.

## Usage

1. Add a full-body character image. Joints are detected automatically; a transparent PNG works best.
2. Add a video with one person clearly visible. MP4, MOV, MKV, AVI, WebM, HEVC/H.265, MPEG and other common formats are accepted, up to 100 MB.
3. Review any uncertain joints in **Adjust joints**. **Detect again** retries detection, and **Reset to detected pose** restores the automatic placement.
4. Choose the duration, resolution and background, then select **Animate**.
5. Keep the tab visible during export, then download the video.

New exports are silent H.264 MP4 videos at 24 frames per second, with no watermark. If the browser cannot encode H.264, the app explains the problem instead of changing the file extension on another format. The library saves videos in this browser's storage; download a copy before clearing browser data. Older WebM exports keep their original format.

## Video imports

Playable files use the browser's decoder directly. When a codec or container is not supported by the browser, Flowmotion loads its local FFmpeg converter in a background worker and creates an H.264 editing copy. Only the first 10 seconds are converted, at up to 720p; this covers the available animation durations. The original file is unchanged, and media is never uploaded. Raw HEVC/H.264 streams can have estimated timing when timestamps are unavailable.

The converter is downloaded only when needed (about 32 MB of WASM). Conversion uses more time and memory than a native import, especially with high-resolution HEVC. You can cancel an import or replace the file. Corrupt, encrypted and unsupported streams return an error rather than being accepted based on their extension alone.

## Performance

Pose inference runs in a background worker where supported. Image segmentation uses the CPU for dependable mask readback; video tracking uses the GPU when available, with a CPU fallback. Tracking frames are sized for analysis instead of sending full-resolution video frames through the model. The Full pose model remains in use.

Completed tracks are reused for matching clips and settings. Changing the source invalidates the cache. Exports reuse prepared character geometry and bound intermediate image buffers to reduce repeated work and memory usage.

## Animation

Motion is transferred onto the character's own proportions. A single scale is calibrated from the clip, while the torso, limb lengths, hands and feet retain their source shape. The face rotates and moves as one intact texture, so changes in the reference person's head size or shoulder width do not stretch it.

The head and neck are fitted once from the source face landmarks and foreground outline. A short tapered neck joins the collar to the jaw; it does not stretch the face down to the shoulders. All of this runs locally in the browser using the existing pose model and Canvas renderer.

## Limits

The animation moves sections of the original image. It cannot draw unseen body parts or change facial expressions. Large turns, overlapping limbs and fast movement can cause stretching or visible seams.

The **Reference video** background keeps the original video, including its person, visible behind the character.

## Dependencies

Motion tracking uses [MediaPipe Tasks Vision](https://github.com/google-ai-edge/mediapipe) and Pose Landmarker Full. Image detection refines the subject crop where useful and flags low-confidence joints. Video tracking uses temporal tracking and confidence-aware smoothing. See the [license](vendor/mediapipe/LICENSE) and [upstream notices](vendor/mediapipe/NOTICE.md).

MP4 files are written with [Mediabunny](https://github.com/Vanilagy/mediabunny) and the browser's H.264 encoder. See its [license](vendor/mediabunny/LICENSE) and [upstream notices](vendor/mediabunny/NOTICE.md).

Additional video decoding uses [FFmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm). Its package versions, licenses, source links and asset checksums are included in `vendor/ffmpeg/`.

Run `npm test` for the geometry, tracking-quality and export-lifecycle checks. The pages in `test/` also exercise the real browser model and encoder when served from the same origin as the app.
