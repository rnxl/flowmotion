// Frame-accurate H.264 MP4 export. Media and encoding stay in this browser.
// Mediabunny is vendored unchanged; see vendor/mediabunny/NOTICE.md.
let muxerModule;

export const MP4_UNSUPPORTED = 'This browser cannot encode H.264 MP4 at this size. Use a current Chrome, Edge, or Safari browser with video encoding enabled, or try a smaller resolution.';

function abortError() { return new DOMException('Export cancelled', 'AbortError'); }
function checkSignal(signal) { if (signal?.aborted) throw abortError(); }

function abortable(promise, signal) {
  if (!signal) return promise;
  checkSignal(signal);
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(abortError()); };
    const cleanup = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(
      (value) => { cleanup(); resolve(value); },
      (error) => { cleanup(); reject(error); },
    );
  });
}

/** Every full frame lasts 1/fps; the last frame ends at duration exactly. */
export function createFramePlan(duration, fps = 24) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 3600) throw new Error('Choose a video duration between 0 and 3600 seconds.');
  if (!Number.isFinite(fps) || fps < 1 || fps > 60) throw new Error('Video frame rate must be between 1 and 60.');
  const frameCount = Math.ceil(duration * fps);
  const frames = Array.from({ length: Math.max(1, frameCount) }, (_, index) => {
    const time = index / fps;
    return { time, duration: Math.min(duration, (index + 1) / fps) - time };
  });
  return { duration, fps, frames };
}

/** Seeks a paused video to a decoded frame, with bounded waits and cancellation. */
export function seekVideoFrame(video, time, signal, timeoutMs = 15000) {
  checkSignal(signal);
  if (!Number.isFinite(time) || time < 0) throw new Error('Invalid reference video time.');
  const target = Number.isFinite(video.duration) ? Math.min(time, Math.max(0, video.duration - 0.000001)) : time;
  const ready = () => !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - target) < 0.0001;
  if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let timer;
    let finished = false;
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('seeked', onReady);
      video.removeEventListener('loadeddata', onReady);
      video.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (error) => {
      if (finished) return;
      finished = true;
      cleanup();
      error ? reject(error) : resolve();
    };
    const onReady = () => { if (ready()) finish(); };
    const onError = () => finish(new Error('The reference video frame could not be decoded. Try another MP4 or WebM clip.'));
    const onAbort = () => finish(abortError());
    video.addEventListener('seeked', onReady);
    video.addEventListener('loadeddata', onReady);
    video.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(new Error('The reference video took too long to seek. Try a shorter clip.')), timeoutMs);
    try {
      video.currentTime = target;
      if (signal?.aborted) onAbort();
      else onReady();
    } catch (error) { finish(error); }
  });
}

/** Rejects empty output or a different container; changing a MIME type is not conversion. */
export async function verifyMp4Container(blob) {
  if (blob.size < 16) throw new Error('The browser produced an empty MP4. Please try again.');
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  if (String.fromCharCode(...bytes.subarray(4, 8)) !== 'ftyp') {
    throw new Error('The browser did not produce a valid MP4 container.');
  }
}

/**
 * renderFrame(time, index) must finish drawing this frame before it resolves.
 * Encoding is independent of playback speed and does not capture microphone/audio.
 * onProgress receives (fraction, message); progress 1 is reserved for finalized output.
 */
export async function encodeCanvasMp4({ canvas, duration, fps = 24, renderFrame, onProgress, signal, bitrate = 3_000_000 }) {
  checkSignal(signal);
  const plan = createFramePlan(duration, fps);
  if (!(canvas?.width > 0 && canvas?.height > 0) || canvas.width % 2 || canvas.height % 2) {
    throw new Error('MP4 export requires a canvas with positive, even pixel dimensions.');
  }
  if (typeof renderFrame !== 'function') throw new Error('MP4 export needs a frame renderer.');
  if (typeof globalThis.VideoEncoder !== 'function' || typeof globalThis.VideoFrame !== 'function') {
    throw new Error(MP4_UNSUPPORTED);
  }
  onProgress?.(0, 'Preparing MP4 export…');
  muxerModule ??= import('./vendor/mediabunny/mediabunny.min.mjs').catch((error) => { muxerModule = undefined; throw error; });
  const { Output, Mp4OutputFormat, BufferTarget, CanvasSource, Quality, canEncodeVideo } = await abortable(muxerModule, signal);
  const encoding = { codec: 'avc', quality: new Quality({ bitrate }), hardwareAcceleration: 'no-preference', keyFrameInterval: 2 };
  const supported = await abortable(canEncodeVideo('avc', { ...encoding, width: canvas.width, height: canvas.height, frameRate: fps }), signal);
  if (!supported) throw new Error(MP4_UNSUPPORTED);
  checkSignal(signal);

  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  let codec = 'avc';
  const source = new CanvasSource(canvas, { ...encoding, onEncoderConfig: (config) => { codec = config.codec; } });
  // A frameRate track hint snaps timestamps/durations to its grid. Omit it for
  // a fractional last frame so the file preserves the requested clip duration.
  const wholeFrames = Math.abs(duration * fps - Math.round(duration * fps)) < 1e-8;
  output.addVideoTrack(source, wholeFrames ? { frameRate: fps } : {});
  try {
    await abortable(output.start(), signal);
    for (let index = 0; index < plan.frames.length; index += 1) {
      checkSignal(signal);
      const frame = plan.frames[index];
      await renderFrame(frame.time, index);
      checkSignal(signal);
      // Await backpressure; the source snapshots the canvas before resolving.
      await abortable(source.add(frame.time, frame.duration, index === 0 ? { keyFrame: true } : undefined), signal);
      onProgress?.(0.94 * (index + 1) / plan.frames.length, `Encoding MP4: ${index + 1} of ${plan.frames.length} frames`);
      // Let the UI paint progress and deliver cancellation between render batches.
      if (index % 3 === 0) await abortable(new Promise((resolve) => setTimeout(resolve, 0)), signal);
    }
    checkSignal(signal);
    onProgress?.(0.97, 'Finishing your MP4…');
    await abortable(output.finalize(), signal);
    checkSignal(signal);
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    await verifyMp4Container(blob);
    checkSignal(signal);
    return { blob, mimeType: 'video/mp4', codec, duration, fps, frameCount: plan.frames.length, exportMethod: 'webcodecs' };
  } catch (error) {
    await output.cancel().catch(() => {});
    if (signal?.aborted) throw abortError();
    throw error;
  }
}
