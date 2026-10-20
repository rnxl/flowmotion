/**
 * Browser-local pose extraction using the vendored MediaPipe Tasks Vision 0.10.32.
 * Landmarks use normalized image coordinates. A mask is a single-channel
 * Float32Array of person probabilities (0..1), with its own width and height.
 * Reference: https://developers.google.com/mediapipe/solutions/vision/pose_landmarker/web_js
 */

const ASSETS = new URL('./vendor/mediapipe/', import.meta.url);
let visionModule;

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
  const width = image.naturalWidth ?? image.videoWidth ?? image.width;
  const height = image.naturalHeight ?? image.videoHeight ?? image.height;
  if (!(width > 0 && height > 0)) {
    throw new Error('The character image could not be decoded. Try a PNG or JPG.');
  }
  return { width, height };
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
  let landmarker;
  try {
    const { FilesetResolver, PoseLandmarker } = await visionModule;
    checkSignals([signal]);
    report(onProgress, 'loading', 0.3, 'Preparing local motion tracking…');
    const fileset = await FilesetResolver.forVisionTasks(new URL('wasm', ASSETS).href);
    checkSignals([signal]);
    landmarker = await PoseLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: new URL('pose_landmarker_lite.task', ASSETS).href,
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
    throw new Error('The local pose tracker could not start. Refresh the page and use an up-to-date Chrome or Edge browser.', { cause: error });
  }

  const lifecycle = new AbortController();
  let busy = false;
  let closed = false;

  function enter(operationSignal) {
    if (closed) throw new Error('This pose tracker has been closed.');
    checkSignals([operationSignal]);
    if (busy) throw new Error('The pose tracker is already processing another clip.');
    busy = true;
    return [operationSignal, lifecycle.signal];
  }

  function detect(source, copyMask) {
    let output;
    // The callback owns borrowed masks only until it returns. Copy here, before
    // MediaPipe releases its WASM buffers. Avoid the result-returning overload,
    // which creates masks that the caller would need to close explicitly.
    landmarker.detect(source, (result) => {
      const pose = result.landmarks[0];
      if (!pose || pose.length !== 33) return;
      output = { landmarks: pose.map((point) => ({ ...point })) };
      const mask = copyMask && result.segmentationMasks?.[0];
      if (mask) {
        output.mask = {
          data: new Float32Array(mask.getAsFloat32Array()),
          width: mask.width,
          height: mask.height,
        };
      }
    });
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
        const result = detect(image, true);
        if (!result) {
          throw new Error('No person was found in the character image. Choose a clear, full-body picture with one person facing the camera.');
        }
        report(progress, 'rigging', 1, 'Character pose ready.');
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
        originalTime = video.currentTime;
        video.pause();
        report(progress, 'tracking', 0, 'Tracing motion from the video…');
        for (let index = 0; index < count; index += 1) {
          checkSignals(signals);
          const time = Math.min(index / fps, Math.max(0, video.duration - 0.001));
          await seekVideo(video, time, signals);
          checkSignals(signals);
          const pose = detect(video, false);
          if (pose) frames.push({ time, landmarks: pose.landmarks });
          report(progress, 'tracking', (index + 1) / count, `Tracing motion: ${index + 1} of ${count} frames`);
          // Each synchronous inference finishes before seeking the next frame;
          // yield so progress and cancellation controls remain usable.
          await nextPaint();
        }
        checkSignals(signals);
        if (!frames.length) {
          throw new Error('No person was found in the motion video. Use a well-lit clip with one person visible from head to feet.');
        }
        return { frames, duration: clipDuration, fps };
      } finally {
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
    },
  };
}
