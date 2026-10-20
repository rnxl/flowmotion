/** MediaPipe inference shared by the worker and the compatibility fallback. */
import { assessPose, cropFromAlpha, cropFromPose, projectLandmarks, projectMask, createPoseSmoother, alignedInferenceSize, validateSegmentationMask } from './pose-quality.js';
const ASSETS = new URL('./vendor/mediapipe/', import.meta.url);

/** World landmarks are meters relative to the hip center, not image UVs.
 * Filter xyz together and never replace an occluded joint with an unreliable
 * coordinate. Its confidence fades while its last observed position is held. */
export function createWorldPoseSmoother({ minConfidence = .45, holdSeconds = .3 } = {}) {
  let previous, lastTime, reliableTimes = [];
  const clamp = value => Math.max(0, Math.min(1, value));
  return {
    reset() { previous = undefined; lastTime = undefined; reliableTimes = []; },
    update(points, time, imagePoints) {
      if (!Array.isArray(points) || points.length !== 33 || !Number.isFinite(time)
        || !points.every(p => p && [p.x, p.y, p.z].every(Number.isFinite))) return null;
      const restart = !previous || time <= lastTime || time - lastTime > .5;
      const dt = restart ? 0 : time - lastTime;
      if (restart) reliableTimes = [];
      const next = points.map((point, index) => {
        const visibility = Number.isFinite(point.visibility) ? point.visibility : (imagePoints?.[index]?.visibility ?? 0);
        const presence = Number.isFinite(point.presence) ? point.presence : (imagePoints?.[index]?.presence ?? 1);
        const confidence = clamp(Math.min(visibility, presence));
        if (confidence < minConfidence) {
          const age = time - reliableTimes[index];
          const retained = !restart && Number.isFinite(age);
          return { ...point, ...(retained ? { x: previous[index].x, y: previous[index].y, z: previous[index].z } : {}),
            visibility, presence, held: retained && age <= holdSeconds,
            motionConfidence: retained ? clamp(1 - Math.max(0, age - holdSeconds) / .35) : 0 };
        }
        const reusable = !restart && time - reliableTimes[index] <= holdSeconds;
        reliableTimes[index] = time;
        if (!reusable) return { ...point, visibility, presence, held: false, motionConfidence: confidence };
        const speed = Math.hypot(point.x - previous[index].x, point.y - previous[index].y, point.z - previous[index].z) / Math.max(.001, dt);
        const alpha = Math.max(.25, Math.min(.98, 1 - Math.exp(-dt / (.055 / (1 + speed * 3)))));
        return { ...point, x: previous[index].x + (point.x - previous[index].x) * alpha,
          y: previous[index].y + (point.y - previous[index].y) * alpha,
          z: previous[index].z + (point.z - previous[index].z) * alpha,
          visibility, presence, held: false, motionConfidence: confidence };
      });
      previous = next; lastTime = time; return next;
    },
  };
}

export function poseError(message, code, cause) {
  const error = new Error(message, cause ? { cause } : undefined); error.code = code; return error;
}

function makeCanvas(width, height) {
  width = Math.max(1, Math.round(width)); height = Math.max(1, Math.round(height));
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height; return canvas;
}

function prepareImage(image) {
  const size = alignedInferenceSize(image.width, image.height);
  const canvas = makeCanvas(size.width, size.height), ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const scale = Math.min(1, 384 / Math.max(canvas.width, canvas.height));
  const sample = makeCanvas(canvas.width * scale, canvas.height * scale);
  const sampleCtx = sample.getContext('2d', { willReadFrequently: true });
  sampleCtx.drawImage(canvas, 0, 0, sample.width, sample.height);
  const alphaCrop = cropFromAlpha(sampleCtx.getImageData(0, 0, sample.width, sample.height).data, sample.width, sample.height);
  ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = '#e4e4e4';
  ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.globalCompositeOperation = 'source-over';
  return { canvas, alphaCrop };
}

function cropCanvas(source, crop) {
  const width = source.width * crop.width, height = source.height * crop.height;
  const scale = Math.min(2, 1280 / Math.max(width, height));
  const size = alignedInferenceSize(width * scale, height * scale);
  const canvas = makeCanvas(size.width, size.height);
  canvas.getContext('2d').drawImage(source, source.width * crop.x, source.height * crop.y, width, height, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function detect(task, image, copyMask, timestamp) {
  let output;
  const collect = result => {
    const pose = result.landmarks[0];
    if (!pose || pose.length !== 33 || !pose.every(point => Number.isFinite(point.x) && Number.isFinite(point.y))) return;
    output = { landmarks: pose.map(point => ({ ...point })) };
    const world = result.worldLandmarks?.[0];
    if (world?.length === 33 && world.every(point => [point.x, point.y, point.z].every(Number.isFinite))) {
      output.worldLandmarks = world.map(point => ({ ...point }));
    }
    const mask = copyMask && result.segmentationMasks?.[0];
    // Copy borrowed masks before the callback returns. All IMAGE inputs have
    // aligned widths to avoid the vendored native float-mask row-copy bug.
    if (mask) output.mask = { data: new Float32Array(mask.getAsFloat32Array()), width: mask.width, height: mask.height };
  };
  if (timestamp === undefined) task.detect(image, collect);
  else task.detectForVideo(image, timestamp, collect);
  return output;
}

export async function createPoseProcessor({ delegate = 'CPU', onProgress } = {}) {
  const report = (phase, progress, message) => onProgress?.({ phase, progress, message });
  if (delegate === 'GPU') {
    const probe = makeCanvas(2, 2), gl = probe.getContext('webgl2');
    if (!gl) throw poseError('Worker WebGL2 is unavailable.', 'GPU_UNAVAILABLE');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  let imageTask, videoTask, videoPrepared = false, closed = false;
  // GPU pose masks can silently read back as all zeros on some WebGL drivers.
  // Still-image segmentation is infrequent; keep it on CPU and accelerate the
  // repeated VIDEO inference, which does not produce masks.
  const imageDelegate = 'CPU', videoDelegate = delegate;
  const { FilesetResolver, PoseLandmarker } = await import(new URL('vision_bundle.mjs', ASSETS).href);
  report('loading', .2, 'Loading the pose engine…');
  const fileset = await FilesetResolver.forVisionTasks(new URL('wasm', ASSETS).href);
  const response = await fetch(new URL('pose_landmarker_full.task', ASSETS));
  if (!response.ok) throw poseError(`The pose model could not download (${response.status}).`, 'MODEL_LOAD_FAILED');
  const model = new Uint8Array(await response.arrayBuffer());
  const createTask = runningMode => PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: model, delegate: runningMode === 'IMAGE' ? imageDelegate : videoDelegate },
    canvas: makeCanvas(1, 1), runningMode, numPoses: 1,
    minPoseDetectionConfidence: .5, minPosePresenceConfidence: .5,
    minTrackingConfidence: .6, outputSegmentationMasks: runningMode === 'IMAGE',
  });
  try {
    imageTask = await createTask('IMAGE');
    // Probe actual GPU task initialization here so the facade can retry a
    // fresh CPU worker safely. Reuse this untouched task for the first clip.
    if (videoDelegate === 'GPU') { videoTask = await createTask('VIDEO'); videoPrepared = true; }
  } catch (error) {
    try { imageTask?.close(); videoTask?.close(); } catch { /* Failed native initialization may already have closed its graph. */ }
    throw poseError('The pose engine could not initialize.', delegate === 'GPU' ? 'GPU_INIT_FAILED' : 'MODEL_LOAD_FAILED', error);
  }
  let smoother = createPoseSmoother();
  let worldSmoother = createWorldPoseSmoother();
  let lastVideoTime = -1;
  const assertOpen = () => { if (closed) throw poseError('The pose engine is closed.', 'POSE_ENGINE_CLOSED'); };
  report('loading', 1, 'Pose engine ready.');
  return {
    delegate, imageDelegate, videoDelegate,
    async rigImage(image, originalSize, progress) {
      assertOpen();
      progress?.({ phase: 'rigging', progress: .1, message: 'Finding the character’s pose…' });
      const prepared = prepareImage(image);
      let result = detect(imageTask, prepared.canvas, true);
      if (result) result.quality = { ...assessPose(result.landmarks), method: 'full-frame' };
      const crop = prepared.alphaCrop || (result && cropFromPose(result.landmarks));
      if (crop) {
        progress?.({ phase: 'rigging', progress: .55, message: 'Refining the character’s face and body joints…' });
        const refined = detect(imageTask, cropCanvas(prepared.canvas, crop), true);
        if (refined) {
          refined.landmarks = projectLandmarks(refined.landmarks, crop);
          refined.quality = { ...assessPose(refined.landmarks), method: 'subject-crop' };
          if (!result || refined.quality.score > result.quality.score + .01) {
            if (refined.mask) {
              const scale = Math.min(1, 512 / Math.max(originalSize.width, originalSize.height));
              refined.mask = projectMask(refined.mask, crop, Math.max(1, Math.round(originalSize.width * scale)), Math.max(1, Math.round(originalSize.height * scale)));
            }
            result = refined;
          }
        }
      }
      if (!result) throw poseError('No person was found. Use a clear, full-body picture, or place the character’s joints manually.', 'POSE_NOT_FOUND');
      validateSegmentationMask(result.mask);
      progress?.({ phase: 'rigging', progress: 1, message: result.quality.needsReview ? 'Pose found. Review the uncertain joints before animating.' : 'Character pose ready.' });
      return { ...result, ...originalSize };
    },
    async beginVideo() {
      assertOpen();
      smoother = createPoseSmoother(); worldSmoother = createWorldPoseSmoother(); lastVideoTime = -1;
      if (videoPrepared) { videoPrepared = false; return; }
      videoTask?.close(); videoTask = undefined;
      const created = await createTask('VIDEO');
      if (closed) { created.close(); assertOpen(); }
      videoTask = created;
    },
    frame(image, time) {
      assertOpen();
      if (!videoTask || !Number.isFinite(time) || time <= lastVideoTime) throw poseError('Video frames must arrive in increasing time order.', 'POSE_INVALID_SEQUENCE');
      lastVideoTime = time;
      const pose = detect(videoTask, image, false, time * 1000 + 1);
      if (!pose) return null;
      const quality = assessPose(pose.landmarks);
      if (quality.coreConfidence < .35) return null;
      const landmarks = smoother.update(pose.landmarks, time);
      const worldLandmarks = worldSmoother.update(pose.worldLandmarks, time, pose.landmarks);
      return landmarks ? { landmarks, ...(worldLandmarks ? { worldLandmarks } : {}), confidence: quality.score, heldJoints: landmarks.filter(point => point.held).length } : null;
    },
    endVideo() { videoTask?.close(); videoTask = undefined; videoPrepared = false; smoother.reset(); worldSmoother.reset(); lastVideoTime = -1; },
    close() { if (closed) return; closed = true; imageTask?.close(); videoTask?.close(); videoTask = undefined; },
  };
}
