/** Native video decoding first; local single-thread conversion only if needed. */
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v', 'hevc', 'h265', '265', 'h264', '264', 'avc', 'ts', 'm2ts', 'mts', 'm2t', 'wmv', 'asf', 'mpg', 'mpeg', 'mpe', 'm2v', '3gp', '3g2', 'ogv', 'ogg', 'vob', 'flv', 'f4v', 'mxf', 'mjpeg', 'mjpg']);
export const VIDEO_ACCEPT = 'video/*,' + [...VIDEO_EXTENSIONS].map(extension => '.' + extension).join(',');
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
export const CONVERSION_SECONDS = 10;
const ASSETS = new URL('./vendor/ffmpeg/', import.meta.url);
let wasmBlobCache;

export function isVideoFile(file) {
  return Boolean(file && (/^video\//i.test(file.type || '') || VIDEO_EXTENSIONS.has(extensionOf(file.name))));
}

function extensionOf(name = '') { return String(name).split('.').pop().toLowerCase(); }
function abortError() { return new DOMException('Video import cancelled.', 'AbortError'); }
function checkSignal(signal) { if (signal?.aborted) throw abortError(); }
function codedError(message, code, cause) { const error = new Error(message, cause ? { cause } : undefined); error.code = code; return error; }
function report(callback, phase, progress, message) { callback?.({ phase, progress: Math.max(0, Math.min(1, progress)), message }); }

function resultFor(blob, metadata, converted, extras = {}) {
  const url = URL.createObjectURL(blob);
  let disposed = false;
  return { blob, url, ...metadata, converted, ...extras, dispose() { if (!disposed) { disposed = true; URL.revokeObjectURL(url); } } };
}

/** Check metadata AND draw an actually decoded frame, rather than trusting a MIME label. */
export function probeNativeVideo(blob, { signal, timeout = 8000 } = {}) {
  checkSignal(signal);
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(blob);
    let settled = false;
    let timer;
    video.preload = 'auto'; video.muted = true; video.playsInline = true;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      for (const event of ['loadedmetadata', 'loadeddata', 'canplay']) video.removeEventListener(event, check);
      video.removeEventListener('error', onError);
      video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url);
    };
    const finish = (error, metadata) => { if (settled) return; settled = true; cleanup(); error ? reject(error) : resolve(metadata); };
    const onAbort = () => finish(abortError());
    const onError = () => finish(codedError('This browser cannot decode the video directly.', 'NATIVE_DECODE_FAILED'));
    const check = () => {
      if (video.readyState < 1) return;
      if (!Number.isFinite(video.duration) || video.duration <= 0) {
        finish(codedError('This video needs its timing or container converted.', 'NATIVE_METADATA_INVALID')); return;
      }
      if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) return;
      try {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error('A video frame could not be read.');
        context.drawImage(video, 0, 0, 1, 1);
        context.getImageData(0, 0, 1, 1);
        finish(null, { duration: video.duration, width: video.videoWidth, height: video.videoHeight });
      } catch (error) { finish(codedError('This browser could not read a decoded video frame.', 'NATIVE_DECODE_FAILED', error)); }
    };
    for (const event of ['loadedmetadata', 'loadeddata', 'canplay']) video.addEventListener(event, check);
    video.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(codedError('The browser did not decode a video frame in time.', 'NATIVE_DECODE_TIMEOUT')), timeout);
    if (signal?.aborted) { onAbort(); return; }
    video.src = url; video.load();
  });
}

async function loadWasmBlob({ signal, onProgress }) {
  if (wasmBlobCache) return wasmBlobCache;
  const manifestResponse = await fetch(new URL('wasm-manifest.json', ASSETS), { signal });
  if (!manifestResponse.ok) throw new Error('The local video converter is missing its asset manifest.');
  const manifest = await manifestResponse.json();
  const parts = [];
  let loaded = 0;
  for (const chunk of manifest.chunks) {
    checkSignal(signal);
    if (!/^ffmpeg-core\.wasm\.\d{3}$/.test(chunk.file)) throw new Error('The video converter asset manifest is invalid.');
    const response = await fetch(new URL(chunk.file, ASSETS), { signal });
    if (!response.ok) throw new Error('The video converter could not load. Check the connection and try again.');
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength !== chunk.bytes) throw new Error('A video converter download is incomplete. Refresh and try again.');
    if (globalThis.crypto?.subtle) {
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
      if (hash !== chunk.sha256) throw new Error('A video converter asset failed its integrity check. Refresh and try again.');
    }
    parts.push(bytes); loaded += bytes.byteLength;
    report(onProgress, 'loading', loaded / manifest.bytes * .8, 'Loading the local video converter…');
  }
  checkSignal(signal);
  const blob = new Blob(parts, { type: 'application/wasm' });
  if (blob.size !== manifest.bytes) throw new Error('The video converter download is incomplete.');
  wasmBlobCache = blob;
  return blob;
}

/** Shared by importer and the browser codec QA page. Each session owns one worker. */
export async function createVideoConverter({ signal, onProgress } = {}) {
  checkSignal(signal);
  let ffmpeg, wasmUrl;
  let closed = false;
  const close = () => { if (closed) return; closed = true; signal?.removeEventListener('abort', onAbort); ffmpeg?.terminate(); if (wasmUrl) URL.revokeObjectURL(wasmUrl); };
  const onAbort = () => close();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    report(onProgress, 'loading', 0, 'Loading the local video converter…');
    const { FFmpeg } = await import('./vendor/ffmpeg/index.js');
    checkSignal(signal);
    const wasm = await loadWasmBlob({ signal, onProgress });
    checkSignal(signal);
    ffmpeg = new FFmpeg();
    wasmUrl = URL.createObjectURL(wasm);
    await ffmpeg.load({ coreURL: new URL('ffmpeg-core.js', ASSETS).href, wasmURL: wasmUrl }, { signal });
    checkSignal(signal);
    report(onProgress, 'loading', 1, 'Video converter ready.');
    return { ffmpeg, close };
  } catch (error) { close(); if (signal?.aborted) throw abortError(); throw codedError('The local video converter could not start. Refresh and try again in Chrome or Edge.', 'CONVERTER_LOAD_FAILED', error); }
}

export function conversionArgs(inputName, outputName = 'converted.mp4') {
  const extension = extensionOf(inputName);
  const demuxer = ['hevc', 'h265', '265'].includes(extension) ? ['-f', 'hevc'] : ['h264', '264', 'avc'].includes(extension) ? ['-f', 'h264'] : [];
  return ['-hide_banner', '-loglevel', 'info', '-fflags', '+genpts', ...demuxer, '-i', inputName,
    '-t', String(CONVERSION_SECONDS), '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=30",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p', '-threads', '1',
    '-movflags', '+faststart', outputName];
}

async function convertVideo(file, { signal, onProgress }) {
  const session = await createVideoConverter({ signal, onProgress });
  const { ffmpeg } = session;
  const extension = extensionOf(file.name);
  const inputName = 'input.' + (/^[a-z0-9]{1,12}$/.test(extension) ? extension : 'video');
  let originalDuration;
  const diagnostics = [];
  const onLog = ({ message }) => { diagnostics.push(message); if (diagnostics.length > 30) diagnostics.shift(); };
  const onTime = ({ time }) => report(onProgress, 'converting', (time / 1e6) / Math.min(CONVERSION_SECONDS, originalDuration || CONVERSION_SECONDS), 'Converting the first 10 seconds to a playable video…');
  ffmpeg.on('log', onLog); ffmpeg.on('progress', onTime);
  try {
    checkSignal(signal);
    report(onProgress, 'converting', 0, 'Reading the video for local conversion…');
    const input = new Uint8Array(await file.arrayBuffer());
    checkSignal(signal);
    await ffmpeg.writeFile(inputName, input, { signal });
    const probeCode = await ffmpeg.ffprobe(['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,codec_name,duration:format=duration', '-of', 'json', inputName, '-o', 'probe.json'], 20000, { signal });
    checkSignal(signal);
    if (probeCode === 0) {
      const probe = JSON.parse(await ffmpeg.readFile('probe.json', 'utf8', { signal }));
      if (!probe.streams?.length) throw codedError('This file does not contain a readable video stream.', 'NO_VIDEO_STREAM');
      const duration = Number(probe.format?.duration || probe.streams[0]?.duration);
      if (Number.isFinite(duration) && duration > 0) originalDuration = duration;
    }
    checkSignal(signal);
    report(onProgress, 'converting', 0, 'Converting the first 10 seconds to a playable video…');
    const code = await ffmpeg.exec(conversionArgs(inputName), 180000, { signal });
    checkSignal(signal);
    if (code !== 0) throw codedError('This video could not be converted. It may be damaged, encrypted, or use an unsupported codec. Try another copy or export it as H.264 MP4.', 'VIDEO_CONVERSION_FAILED');
    const bytes = await ffmpeg.readFile('converted.mp4', 'binary', { signal });
    if (!bytes.byteLength) throw codedError('The converter produced no video frames. Try another file.', 'VIDEO_CONVERSION_EMPTY');
    const blob = new Blob([bytes], { type: 'video/mp4' });
    checkSignal(signal);
    report(onProgress, 'verifying', 0, 'Checking the converted video…');
    const metadata = await probeNativeVideo(blob, { signal, timeout: 15000 });
    checkSignal(signal);
    report(onProgress, 'complete', 1, 'Video ready.');
    checkSignal(signal);
    return resultFor(blob, metadata, true, { originalDuration, originalName: file.name, timingAssumed: ['hevc', 'h265', '265', 'h264', '264', 'avc'].includes(extension), conversionLimit: CONVERSION_SECONDS });
  } catch (error) {
    if (signal?.aborted || error.name === 'AbortError') throw abortError();
    if (error.code === 'NO_VIDEO_STREAM' || error.code?.startsWith('VIDEO_CONVERSION')) throw error;
    const failure = codedError('This video could not be decoded or converted. Try another copy or export it as H.264 MP4.', 'VIDEO_CONVERSION_FAILED', error);
    failure.details = diagnostics.join('\n');
    throw failure;
  } finally { ffmpeg.off('log', onLog); ffmpeg.off('progress', onTime); session.close(); }
}

/**
 * Returns a playable original or converted Blob URL. The caller owns the result:
 * call result.dispose() (or revoke result.url) when replaced/removed. Converted
 * clips are silent, at most 10 seconds, and fit within 1280×720. Native clips are
 * retained in full. Conversion is entirely local and uses no threaded WASM.
 */
export async function importVideo(file, { signal, onProgress } = {}) {
  checkSignal(signal);
  if (!file || !isVideoFile(file)) throw codedError('Choose a video file.', 'INVALID_VIDEO_FILE');
  if (!file.size) throw codedError('This file is empty. Choose another video.', 'EMPTY_VIDEO_FILE');
  if (file.size > MAX_VIDEO_BYTES) throw codedError('Choose a video under 100 MB.', 'VIDEO_FILE_TOO_LARGE');
  report(onProgress, 'probing', 0, 'Checking browser video support…');
  try {
    const metadata = await probeNativeVideo(file, { signal });
    checkSignal(signal);
    report(onProgress, 'complete', 1, 'Video ready.');
    checkSignal(signal);
    return resultFor(file, metadata, false, { originalDuration: metadata.duration, originalName: file.name });
  } catch (error) { if (signal?.aborted || error.name === 'AbortError') throw abortError(); }
  return convertVideo(file, { signal, onProgress });
}
