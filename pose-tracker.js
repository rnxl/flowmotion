/**
 * Browser-local pose extraction using the vendored MediaPipe Tasks Vision 0.10.32.
 * Landmarks use normalized image coordinates. A mask is a single-channel
 * Float32Array of person probabilities (0..1), with its own width and height.
 * Reference: https://developers.google.com/mediapipe/solutions/vision/pose_landmarker/web_js
 */

import { assessPose, cropFromAlpha, cropFromPose, projectLandmarks, projectMask, createPoseSmoother, alignedInferenceSize } from './pose-quality.js';

const ASSETS = new URL('./vendor/mediapipe/', import.meta.url);
let visionModule;

function codedError(message, code, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = code;
  return error;
}

function abortError() {
  return new DOMException('Motion tracking was cancelled.', 'AbortError');
}

function checkSignals(signals) {
  if (signals.some((signal) => signal?.aborted)) throw abortError();
}

function report(callback, phase, progress, message) {
  callback?.({ phase, progress, message });
}

function nextPaint() {
  // A timer also runs when the document is hidden, unlike animation frames.
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function waitForMedia(element, events, ready, signals, message, timeout = 15000) {
  checkSignals(signals);
  if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      for (const event of events) element.removeEventListener(event, onReady);
      element.removeEventListener('error', onError);
      for (const signal of signals) signal?.removeEventListener('abort', onAbort);
    };
    const finish = (error) => {
      cleanup();
      error ? reject(error) : resolve();
    };
    const onReady = () => { if (ready()) finish(); };
    const onError = () => finish(new Error(message));
    const onAbort = () => finish(abortError());
    for (const event of events) element.addEventListener(event, onReady);
    element.addEventListener('error', onError, { once: true });
    for (const signal of signals) signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(new Error(message)), timeout);
    // Handle readiness or cancellation changing while listeners were attached.
    if (signals.some((signal) => signal?.aborted)) onAbort();
    else onReady();
  });
}

function getImageSize(image) {
  const width = image.naturalWidth || image.videoWidth || image.width;
  const height = image.naturalHeight || image.videoHeight || image.height;
  if (!(width > 0 && height > 0)) {
    throw new Error('The character image could not be decoded. Try a PNG or JPG.');
  }
  return { width, height };
}

function newCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width)); canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function prepareImage(image, size) {
  const scale = Math.min(1, 1600 / Math.max(size.width, size.height));
  // Non-aligned float mask rows hit a native ImageFrame copy assertion in the
  // vendored runtime. Resize both detection inputs to four-pixel-wide strides.
  // Resizing the whole input preserves its normalized landmark coordinates.
  const inputSize = alignedInferenceSize(size.width * scale, size.height * scale);
  const canvas = newCanvas(inputSize.width, inputSize.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const sampleScale = Math.min(1, 384 / Math.max(canvas.width, canvas.height));
  const sample = newCanvas(canvas.width * sampleScale, canvas.height * sampleScale);
  const sampleCtx = sample.getContext('2d', { willReadFrequently: true });
  sampleCtx.drawImage(canvas, 0, 0, sample.width, sample.height);
  const alphaCrop = cropFromAlpha(sampleCtx.getImageData(0, 0, sample.width, sample.height).data, sample.width, sample.height);
  // Alpha is undefined input to an RGB model. Composite onto a neutral surface
  // for detection only; the original image and transparency remain untouched.
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = '#e4e4e4'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalCompositeOperation = 'source-over';
  return { canvas, alphaCrop };
}

function cropCanvas(source, crop) {
  const sourceWidth = source.width * crop.width, sourceHeight = source.height * crop.height;
  const scale = Math.min(2, 1280 / Math.max(sourceWidth, sourceHeight));
  const inputSize = alignedInferenceSize(sourceWidth * scale, sourceHeight * scale);
  const canvas = newCanvas(inputSize.width, inputSize.height);
  canvas.getContext('2d').drawImage(source, source.width * crop.x, source.height * crop.y, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function seekVideo(video, time, signals) {
  checkSignals(signals);
  if (video.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - time) < 0.0001) return;
  // Register first: cached videos can complete a seek very quickly.
  let requested = false;
  const waiting = waitForMedia(
    video,
    ['seeked', 'loadeddata', 'canplay'],
    () => requested && !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - time) < 0.025,
    signals,
    'This video frame could not be decoded. Try a standard MP4 or WebM video.',
  );
  requested = true;
  video.currentTime = time;
  await waiting;
}

/**
 * Loads the local WASM runtime and pose model on demand; media is never uploaded.
 * onProgress receives {phase, progress: 0..1, message}.
 * Each tracker processes one operation at a time. close() cancels pending work.
 */
export async function createPoseTracker({ onProgress, signal } = {}) {
  checkSignals([signal]);
  report(onProgress, 'loading', 0.05, 'Loading the browser pose tracker…');
  visionModule ??= import(new URL('vision_bundle.mjs', ASSETS).href).catch((error) => {
    visionModule = undefined;
    throw error;
  });
  let landmarker, fileset, PoseLandmarker, modelBuffer;
  try {
    const module = await visionModule;
    PoseLandmarker = module.PoseLandmarker;
    checkSignals([signal]);
    report(onProgress, 'loading', 0.3, 'Preparing local motion tracking…');
    fileset = await module.FilesetResolver.forVisionTasks(new URL('wasm', ASSETS).href);
    const response = await fetch(new URL('pose_landmarker_full.task', ASSETS), { signal });
    if (!response.ok) throw new Error(`Pose model download failed (${response.status}).`);
    modelBuffer = new Uint8Array(await response.arrayBuffer());
    checkSignals([signal]);
    landmarker = await PoseLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetBuffer: modelBuffer,
        delegate: 'CPU',
      },
      runningMode: 'IMAGE',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputSegmentationMasks: true,
    });
    checkSignals([signal]);
    report(onProgress, 'loading', 1, 'Motion tracker ready.');
  } catch (error) {
    landmarker?.close();
    if (error?.name === 'AbortError') throw error;
    throw codedError('The pose model could not load. Check the connection, refresh the page, and use an up-to-date Chrome or Edge browser.', 'MODEL_LOAD_FAILED', error);
  }

  const lifecycle = new AbortController();
  let busy = false;
  let closed = false;
  let activeVideoTask;

  function enter(operationSignal) {
    if (closed) throw new Error('This pose tracker has been closed.');
    checkSignals([operationSignal]);
    if (busy) throw new Error('The pose tracker is already processing another clip.');
    busy = true;
    return [operationSignal, lifecycle.signal];
  }

  function detect(task, source, copyMask, timestamp) {
    let output;
    // The callback owns borrowed masks only until it returns. Copy here, before
    // MediaPipe releases its WASM buffers. Avoid the result-returning overload,
    // which creates masks that the caller would need to close explicitly.
    const collect = (result) => {
      const pose = result.landmarks[0];
      if (!pose || pose.length !== 33 || !pose.every(point => Number.isFinite(point.x) && Number.isFinite(point.y))) return;
      output = { landmarks: pose.map((point) => ({ ...point })) };
      const mask = copyMask && result.segmentationMasks?.[0];
      if (mask) {
        output.mask = {
          data: new Float32Array(mask.getAsFloat32Array()),
          width: mask.width,
          height: mask.height,
        };
      }
    };
    if (timestamp === undefined) task.detect(source, collect);
    else task.detectForVideo(source, timestamp, collect);
    return output;
  }

  return {
    async rigImage(image, { signal: operationSignal, onProgress: progress = onProgress } = {}) {
      const signals = enter(operationSignal);
      try {
        if (image?.tagName === 'IMG' && !image.complete) {
          await waitForMedia(image, ['load'], () => image.complete && image.naturalWidth > 0,
            signals, 'The character image could not be loaded.');
        }
        const size = getImageSize(image);
        report(progress, 'rigging', 0.1, 'Finding the character’s pose…');
        await nextPaint();
        checkSignals(signals);
        const prepared = prepareImage(image, size);
        let result = detect(landmarker, prepared.canvas, true);
        if (result) result.quality = { ...assessPose(result.landmarks), method: 'full-frame' };
        const crop = prepared.alphaCrop || (result && cropFromPose(result.landmarks));
        if (crop) {
          report(progress, 'rigging', .55, 'Refining the character’s face and body joints…');
          await nextPaint(); checkSignals(signals);
          const refined = detect(landmarker, cropCanvas(prepared.canvas, crop), true);
          if (refined) {
            refined.landmarks = projectLandmarks(refined.landmarks, crop);
            refined.quality = { ...assessPose(refined.landmarks), method: 'subject-crop' };
            if (!result || refined.quality.score > result.quality.score + .01) {
              if (refined.mask) {
                const maskScale = Math.min(1, 512 / Math.max(size.width, size.height));
                refined.mask = projectMask(refined.mask, crop, Math.max(1, Math.round(size.width * maskScale)), Math.max(1, Math.round(size.height * maskScale)));
              }
              result = refined;
            }
          }
        }
        checkSignals(signals);
        if (!result) {
          throw codedError('No person was found. Use a clear, full-body picture, or place the character’s joints manually.', 'POSE_NOT_FOUND');
        }
        report(progress, 'rigging', 1, result.quality.needsReview ? 'Pose found. Review the uncertain joints before animating.' : 'Character pose ready.');
        return { ...result, ...size };
      } finally {
        busy = false;
      }
    },

    async traceVideo(video, {
      duration = 5,
      fps = 12,
      onProgress: progress = onProgress,
      signal: operationSignal,
    } = {}) {
      const signals = enter(operationSignal);
      let originalTime;
      let videoTask;
      try {
        if (!(Number.isFinite(duration) && duration > 0)) throw new Error('Choose a positive clip duration.');
        if (!(Number.isFinite(fps) && fps > 0 && fps <= 60)) throw new Error('Tracking frame rate must be between 1 and 60.');
        await waitForMedia(video, ['loadedmetadata', 'loadeddata'], () => video.readyState >= 1,
          signals, 'The motion video could not be loaded. Try an MP4 or WebM file.');
        if (!(Number.isFinite(video.duration) && video.duration > 0 && video.videoWidth > 0)) {
          throw new Error('The motion video has no readable duration or video frames.');
        }
        const clipDuration = Math.min(duration, video.duration);
        const count = Math.max(1, Math.ceil(clipDuration * fps));
        const frames = [];
        const smoother = createPoseSmoother();
        let detectedFrames = 0, heldJoints = 0, confidenceSum = 0;
        originalTime = video.currentTime;
        video.pause();
        report(progress, 'tracking', 0, 'Preparing temporal motion tracking…');
        // A fresh VIDEO graph per clip resets MediaPipe's temporal state and
        // timestamps. Do not reuse tracking history from a different upload or
        // from an earlier pass over the same video. Keep model bytes in memory.
        videoTask = await PoseLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetBuffer: modelBuffer, delegate: 'CPU' },
          runningMode: 'VIDEO', numPoses: 1,
          minPoseDetectionConfidence: .5, minPosePresenceConfidence: .5,
          minTrackingConfidence: .6, outputSegmentationMasks: false,
        });
        activeVideoTask = videoTask;
        checkSignals(signals);
        for (let index = 0; index < count; index += 1) {
          checkSignals(signals);
          const time = Math.min(index / fps, Math.max(0, video.duration - 0.001));
          await seekVideo(video, time, signals);
          checkSignals(signals);
          // detectForVideo takes increasing milliseconds, not wall-clock time.
          const pose = detect(videoTask, video, false, time * 1000 + 1);
          if (pose) {
            const quality = assessPose(pose.landmarks);
            if (quality.coreConfidence >= .35) {
              const landmarks = smoother.update(pose.landmarks, time);
              if (landmarks) {
                detectedFrames++; confidenceSum += quality.score;
                heldJoints += landmarks.filter(point => point.held).length;
                frames.push({ time, landmarks });
              }
            }
          }
          report(progress, 'tracking', (index + 1) / count, `Tracing motion: ${index + 1} of ${count} frames`);
          // Each synchronous inference finishes before seeking the next frame;
          // yield so progress and cancellation controls remain usable.
          await nextPaint();
        }
        checkSignals(signals);
        if (!frames.length) {
          throw codedError('No person was found in the motion video. Use a well-lit clip with one person visible from head to feet.', 'POSE_NOT_FOUND');
        }
        const coverage = detectedFrames / count;
        if (coverage < .5) throw codedError('The person was lost in more than half of the motion clip. Choose a clearer clip with the full body in view.', 'POSE_TRACKING_UNRELIABLE');
        return { frames, duration: clipDuration, fps, quality: {
          model: 'pose-landmarker-full', coverage, detectedFrames, totalFrames: count, heldJoints,
          meanConfidence: confidenceSum / detectedFrames,
          warnings: coverage < .9 ? ['The person was briefly lost in parts of this clip; those gaps are interpolated.'] : [],
        } };
      } finally {
        if (videoTask && activeVideoTask === videoTask) { videoTask.close(); activeVideoTask = undefined; }
        if (originalTime !== undefined && video.readyState >= 1) {
          try { video.currentTime = originalTime; } catch { /* The caller may have unloaded the video. */ }
        }
        busy = false;
      }
    },

    close() {
      if (closed) return;
      closed = true;
      lifecycle.abort();
      landmarker.close();
      activeVideoTask?.close(); activeVideoTask = undefined;
    },
  };
}
