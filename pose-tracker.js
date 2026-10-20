/** Main-thread media decoding and background MediaPipe inference. */
import { alignedInferenceSize } from './pose-quality.js';
import { PoseWorkerClient } from './pose-worker-client.js';

const abortError = () => new DOMException('Motion tracking was cancelled.', 'AbortError');
const check = signal => { if (signal?.aborted) throw abortError(); };
const codedError = (message, code) => Object.assign(new Error(message), { code });

function waitForMedia(media, events, ready, signal, message, timeout = 15000) {
  check(signal); if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => { clearTimeout(timer); events.forEach(event => media.removeEventListener(event, onReady)); media.removeEventListener('error', onError); signal?.removeEventListener('abort', onAbort); };
    const finish = error => { cleanup(); error ? reject(error) : resolve(); };
    const onReady = () => { if (ready()) finish(); };
    const onError = () => finish(new Error(message));
    const onAbort = () => finish(abortError());
    events.forEach(event => media.addEventListener(event, onReady)); media.addEventListener('error', onError, { once: true }); signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(new Error(message)), timeout);
    if (signal?.aborted) onAbort(); else onReady();
  });
}

function imageSize(image) {
  const width = image.naturalWidth || image.videoWidth || image.width;
  const height = image.naturalHeight || image.videoHeight || image.height;
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) throw new Error('This file has no readable image dimensions.');
  return { width, height };
}

async function bitmapFor(source, maxEdge) {
  const original = imageSize(source), scale = Math.min(1, maxEdge / Math.max(original.width, original.height));
  const size = alignedInferenceSize(original.width * scale, original.height * scale);
  let image;
  if (typeof createImageBitmap === 'function') image = await createImageBitmap(source, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'medium' });
  else {
    image = document.createElement('canvas'); image.width = size.width; image.height = size.height;
    image.getContext('2d').drawImage(source, 0, 0, size.width, size.height);
  }
  return { image, size };
}

async function seekVideo(video, time, signal) {
  check(signal);
  if (video.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - time) < .0001) return;
  let requested = false;
  const waiting = waitForMedia(video, ['seeked', 'loadeddata', 'canplay'],
    () => requested && !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - time) < .025,
    signal, 'This video frame could not be decoded. Try a standard MP4 or WebM video.');
  requested = true; video.currentTime = time; await waiting;
}

/** Inference uses a worker. Only unsupported/failed initialization can choose
 * the compatibility fallback; runtime crashes reset and reject the operation. */
export async function createPoseTracker({ onProgress, signal, preferGPU = true } = {}) {
  check(signal);
  const lifecycle = new AbortController();
  let closed = false, busy = false, backend, initializing, disableGPU = !preferGPU;
  const supported = typeof Worker === 'function' && typeof OffscreenCanvas === 'function' && typeof createImageBitmap === 'function';

  async function initialize(operationSignal, progress) {
    check(operationSignal);
    if (backend && !backend.closed) return backend;
    if (initializing) return initializing;
    initializing = (async () => {
      let fallbackReason = supported ? '' : 'This browser does not support background image processing.';
      if (supported) {
        for (const delegate of disableGPU ? ['CPU'] : ['GPU', 'CPU']) {
          let client;
          try {
            // The unmodified WASM loader calls importScripts, which requires a
            // classic worker. The worker dynamically imports our ES modules.
            client = new PoseWorkerClient(new Worker(new URL('./pose-worker.js', import.meta.url)));
            const info = await client.request('init', { delegate }, { signal: operationSignal, onProgress: progress });
            backend = { info, get closed() { return client.closed; }, close: error => client.close(error),
              call: (action, payload, options) => client.request(action, payload, options) };
            return backend;
          } catch (error) {
            client?.close(); check(operationSignal);
            if (error.name === 'AbortError') throw error;
            if (delegate === 'GPU') disableGPU = true;
            fallbackReason = 'Background initialization was unavailable; using the compatibility engine.';
          }
        }
      }
      progress?.({ phase: 'loading', progress: .1, message: 'Starting the compatibility pose engine…' });
      const { createPoseProcessor } = await import('./pose-processor.js');
      const processor = await createPoseProcessor({ delegate: 'CPU', onProgress: progress });
      try { check(operationSignal); } catch (error) { processor.close(); throw error; }
      let fallbackClosed = false;
      backend = { info: { threading: 'main', delegate: 'CPU', imageDelegate: 'CPU', videoDelegate: 'CPU', fallbackReason }, get closed() { return fallbackClosed; },
        close() { if (!fallbackClosed) { fallbackClosed = true; processor.close(); } },
        async call(action, payload = {}, options = {}) {
          check(options.signal);
          if (action === 'rig') return processor.rigImage(payload.image, payload.size, options.onProgress);
          if (action === 'video-start') return processor.beginVideo();
          if (action === 'video-frame') return processor.frame(payload.image, payload.time);
          if (action === 'video-end') return processor.endVideo();
          throw new Error('Unknown pose operation.');
        },
      };
      return backend;
    })();
    try { return await initializing; } finally { initializing = undefined; }
  }

  function enter(operationSignal) {
    if (closed) throw new Error('This pose tracker has been closed.');
    check(operationSignal);
    if (busy) throw new Error('The pose tracker is already processing another clip.');
    busy = true;
    const operation = new AbortController();
    const abort = () => { operation.abort(); backend?.close(abortError()); };
    operationSignal?.addEventListener('abort', abort, { once: true });
    lifecycle.signal.addEventListener('abort', abort, { once: true });
    return { signal: operation.signal, finish() { operationSignal?.removeEventListener('abort', abort); lifecycle.signal.removeEventListener('abort', abort); busy = false; } };
  }

  function handleFailure(error) {
    if (error.name === 'AbortError') return;
    if (backend?.closed || ['POSE_INFERENCE_FAILED', 'POSE_WORKER_CRASH', 'POSE_WORKER_TIMEOUT'].includes(error.code)) {
      if (backend?.info.delegate === 'GPU') disableGPU = true;
      backend?.close(error); backend = undefined;
    }
  }

  try { await initialize(signal, onProgress); }
  catch (error) { backend?.close(error); if (error.name === 'AbortError') throw error; throw codedError('The pose model could not load. Check the connection and refresh the page.', 'MODEL_LOAD_FAILED'); }

  return {
    get info() { return backend?.info || { threading: supported ? 'worker' : 'main', delegate: disableGPU ? 'CPU' : 'GPU', imageDelegate: 'CPU', videoDelegate: disableGPU ? 'CPU' : 'GPU' }; },
    async rigImage(image, { signal: operationSignal, onProgress: progress = onProgress } = {}) {
      const operation = enter(operationSignal); let bitmap;
      try {
        const active = await initialize(operation.signal, progress);
        if (image?.tagName === 'IMG' && !image.complete) await waitForMedia(image, ['load'], () => image.complete && image.naturalWidth > 0, operation.signal, 'The character image could not be loaded.');
        const originalSize = imageSize(image);
        const frame = await bitmapFor(image, 1600); bitmap = frame.image; check(operation.signal);
        const result = await active.call('rig', { image: bitmap, size: originalSize }, { signal: operation.signal, onProgress: progress, transfer: [bitmap] });
        check(operation.signal);
        result.quality = { ...result.quality, ...active.info, delegate: active.info.imageDelegate, processingWidth: frame.size.width, processingHeight: frame.size.height };
        return result;
      } catch (error) { handleFailure(error); throw error; }
      finally { bitmap?.close?.(); operation.finish(); }
    },

    async traceVideo(video, { duration = 5, fps = 12, onProgress: progress = onProgress, signal: operationSignal } = {}) {
      const operation = enter(operationSignal); let originalTime, active, started = false;
      try {
        if (!(Number.isFinite(duration) && duration > 0)) throw new Error('Choose a positive clip duration.');
        if (!(Number.isFinite(fps) && fps > 0 && fps <= 60)) throw new Error('Tracking frame rate must be between 1 and 60.');
        await waitForMedia(video, ['loadedmetadata', 'loadeddata'], () => video.readyState >= 1, operation.signal, 'The motion video could not be loaded.');
        if (!(Number.isFinite(video.duration) && video.duration > 0 && video.videoWidth > 0 && video.videoHeight > 0)) throw new Error('The motion video has no readable duration or video frames.');
        active = await initialize(operation.signal, progress);
        const clipDuration = Math.min(duration, video.duration), count = Math.max(1, Math.ceil(clipDuration * fps));
        const frames = []; let confidenceSum = 0, heldJoints = 0, processingSize;
        originalTime = video.currentTime; video.pause();
        progress?.({ phase: 'tracking', progress: 0, message: 'Preparing temporal motion tracking…' });
        await active.call('video-start', {}, { signal: operation.signal }); started = true;
        for (let index = 0; index < count; index++) {
          check(operation.signal);
          const time = Math.min(index / fps, Math.max(0, video.duration - .001));
          await seekVideo(video, time, operation.signal);
          const frame = await bitmapFor(video, 960); processingSize = frame.size;
          let pose;
          try { check(operation.signal); pose = await active.call('video-frame', { image: frame.image, time }, { signal: operation.signal, transfer: [frame.image] }); }
          finally { frame.image.close?.(); }
          if (pose) { confidenceSum += pose.confidence; heldJoints += pose.heldJoints; frames.push({ time, landmarks: pose.landmarks, ...(pose.worldLandmarks ? { worldLandmarks: pose.worldLandmarks } : {}) }); }
          progress?.({ phase: 'tracking', progress: (index + 1) / count, message: `Tracing motion: ${index + 1} of ${count} frames` });
          if (active.info.threading === 'main') await new Promise(resolve => setTimeout(resolve, 0));
        }
        check(operation.signal);
        if (!frames.length) throw codedError('No person was found in the motion video. Use a well-lit clip with one person visible from head to feet.', 'POSE_NOT_FOUND');
        const coverage = frames.length / count;
        if (coverage < .5) throw codedError('The person was lost in more than half of the motion clip. Choose a clearer full-body clip.', 'POSE_TRACKING_UNRELIABLE');
        return { frames, duration: clipDuration, fps, width: video.videoWidth, height: video.videoHeight, quality: { model: 'pose-landmarker-full', ...active.info,
          processingWidth: processingSize.width, processingHeight: processingSize.height,
          coverage, detectedFrames: frames.length, totalFrames: count, heldJoints, meanConfidence: confidenceSum / frames.length,
          worldLandmarkFrames: frames.filter(frame => frame.worldLandmarks).length,
          warnings: coverage < .9 ? ['The person was briefly lost in parts of this clip; those gaps are interpolated.'] : [],
        } };
      } catch (error) { handleFailure(error); throw error; }
      finally {
        let cleanupError;
        if (started && active && !active.closed) { try { await active.call('video-end', {}, { signal: operation.signal }); } catch (error) { handleFailure(error); cleanupError = error; } }
        if (originalTime !== undefined && video.readyState >= 1) { try { video.currentTime = originalTime; } catch { /* The caller may have unloaded the clip. */ } }
        operation.finish();
        if (cleanupError) throw cleanupError;
      }
    },
    close() { if (closed) return; closed = true; lifecycle.abort(); backend?.close(abortError()); backend = undefined; },
  };
}
