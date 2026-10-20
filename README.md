# Flowmotion

Animate an image or a rigged 3D character from a motion reference. Character files and videos are processed in your browser, with no added watermark on exports.

## Hosting

Upload the repository contents to a static web host. Use the repository root as the publish directory, with `index.html` as the entry point. Leave the build command empty; no package installation or build step is needed.

Keep `vendor/` alongside the application files. It contains the pose model, browser runtime, 3D renderer, MP4 writer and optional video converter. Serve the site over HTTPS (or localhost for development) rather than opening `index.html` directly from disk. MP4 export requires a browser with WebCodecs H.264 encoding support, such as a current Chrome or Edge browser. The 3D stage requires WebGL 2.

## Usage

1. Choose **3D character**, then **Image**, to create a rigged character from a full-body photo. Use one person facing the camera, with their head, hands and feet visible and limbs separated. PNG, JPEG and WebP are accepted. **Existing model** still loads rigged GLB/VRM files; the outer **Image** mode keeps the original 2D animation workflow.
2. Add a video with one person clearly visible. MP4, MOV, MKV, AVI, WebM, HEVC/H.265, MPEG and other common formats are accepted, up to 100 MB.
3. In 3D mode, review the front, side and back views. You can download the generated character as a reusable rigged GLB. For 2D images, review uncertain joints in **Adjust joints**.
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

### 3D characters

Image generation uses the detected pose and foreground silhouette to fit rounded, closed body volumes, then attaches a humanoid skeleton and skin weights. The visible face and clothing are projected from the photo. A tapered neck connects the head and torso. Depth is estimated from local body width; unseen surfaces use sampled clothing, skin and hair colors. The result is a real textured, skinned mesh that can turn, animate and export as GLB, without requiring a separate model file.

This is lightweight geometric reconstruction, not a neural model that invents detailed unseen views. Side and back shapes, hair, hands and clothing volume are approximations. Loose clothes, crossed limbs, profiles, unusual anatomy and cropped bodies can produce poor fits. Images without a reliable full-body pose or foreground mask are rejected. Review the generated character before animating it; an authored GLB/VRM remains the best option for detailed geometry.

Generation reuses the bundled pose model, bounds the texture to 2048 × 1024 pixels or less, and runs entirely in the browser. It does not download a large reconstruction model or send the image to a server. GLB export saves the character in its source rest pose and restores the current preview afterward; imported VRM materials are converted to portable standard materials when exported as GLB.

The 3D mode loads an actual skinned mesh with its skeleton, materials and textures. VRM humanoid metadata and common humanoid GLB bone names are mapped to the motion solver. Export an embedded, uncompressed binary GLB/VRM with its textures included; external file references are rejected. Non-humanoid meshes and incomplete skeletons return an explanation instead of being treated as a flat image.

MediaPipe's 33 world landmarks are retained separately from image coordinates. The solver uses them to estimate body orientation and limb directions, then rotates the character's bones relative to its rest pose. Bone lengths and scales remain unchanged, so the character keeps its own proportions. Motion is prepared once and sampled deterministically for playback, scrubbing and export. Neck and head motion use the character's existing mesh and skeleton.

These are estimated 3D poses from a single camera. Hidden joints, full turns and fast motion can still be ambiguous. Hip-centered landmarks do not provide measured global camera-space translation; root movement is an estimate from the reference image. This is not multi-camera motion capture or automatic facial animation.

### Images

Motion is transferred onto the character's own proportions. A single scale is calibrated from the clip, while the torso, limb lengths, hands and feet retain their source shape. The face rotates and moves as one intact texture, so changes in the reference person's head size or shoulder width do not stretch it.

The head and neck are fitted once from the source face landmarks and foreground outline. A short tapered neck joins the collar to the jaw; it does not stretch the face down to the shoulders. All of this runs locally in the browser using the existing pose model and Canvas renderer.

## Limits

The outer Image mode moves sections of the original image. It cannot draw unseen body parts or change facial expressions. Large turns, overlapping limbs and fast movement can cause stretching or visible seams. The 3D mode has complete surfaces for turns, but characters generated from photos have estimated depth and hidden colors rather than recovered detail.

The **Reference video** background keeps the original video, including its person, visible behind the character.

## Dependencies

Motion tracking uses [MediaPipe Tasks Vision](https://github.com/google-ai-edge/mediapipe) and Pose Landmarker Full. Image detection refines the subject crop where useful and flags low-confidence joints. Video tracking uses temporal tracking and confidence-aware smoothing. See the [license](vendor/mediapipe/LICENSE) and [upstream notices](vendor/mediapipe/NOTICE.md).

MP4 files are written with [Mediabunny](https://github.com/Vanilagy/mediabunny) and the browser's H.264 encoder. See its [license](vendor/mediabunny/LICENSE) and [upstream notices](vendor/mediabunny/NOTICE.md).

Additional video decoding uses [FFmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm). Its package versions, licenses, source links and asset checksums are included in `vendor/ffmpeg/`.

3D rendering and rig loading use [Three.js](https://threejs.org/) and [three-vrm](https://github.com/pixiv/three-vrm). Pinned runtime files, MIT licenses, upstream links and checksums are included in `vendor/three/` and `vendor/three-vrm/`. No runtime CDN or backend is required.

## Optimization direction

Keep reconstruction separate from animation: create or import a character once, cache its geometry and textures, and reuse it across clips. Track at analysis resolution, reuse completed tracks, precompute motion, and use GPU skinning for display. Future learned reconstruction models need measured browser memory, speed and visual-quality benchmarks before adding them to the app. Quantization, smaller models, cached multi-view references and WebGPU are candidates to evaluate beyond the current geometric image generator.

Cloud resources can help develop the local engine without becoming a runtime requirement:

- Ordinary [Cloudflare Workers](https://developers.cloudflare.com/workers/platform/limits/) have separate 128 MB isolates and CPU limits. They can coordinate independent work, but do not pool their memory into a shared GPU. Splitting a tightly coupled neural model across network calls would introduce substantial data-transfer and synchronization costs; that is an engineering assessment, not a browser benchmark.
- [Workers AI](https://developers.cloudflare.com/workers-ai/) is a separate service that runs models on Cloudflare's GPUs. It could support an optional future generation backend, subject to model availability and cost, but it would no longer be entirely on the user's device.
- [GitHub GPU runners](https://docs.github.com/en/actions/reference/runners/larger-runners) can support offline model conversion and benchmarks. [Larger runners](https://docs.github.com/en/actions/concepts/runners/larger-runners) require an eligible organization plan and are billed per minute. Actions would be a development tool, not this app's live rendering engine.

No cloud compute service or paid workflow is configured by this repository.

Run `npm test` for the geometry, tracking-quality and export-lifecycle checks. The pages in `test/` also exercise the real browser model and encoder when served from the same origin as the app.
