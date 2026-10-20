import { encodeCanvasMp4 } from './mp4-export.js';

const MAX_MODEL_BYTES = 50 * 1024 * 1024;
const abortError = () => new DOMException('Cancelled', 'AbortError');
const checkSignal = signal => { if (signal?.aborted) throw abortError(); };

/** Owns the 3D source, live preview and MP4 renderer; the app owns motion tracking. */
export function createAvatarStudio({ engine, onChange, onError, onProgress } = {}) {
  const $ = selector => document.querySelector(selector);
  const elements = {
    imageGroup: $('#image-source-group'), source: $('#avatar-source-group'), panel: $('#avatar-preview-panel'),
    input: $('#avatar-input'), drop: $('#avatar-drop'), choose: $('#avatar-choose'), change: $('#avatar-change'),
    remove: $('#avatar-remove'), idle: $('#avatar-idle'), file: $('#avatar-file'), name: $('#avatar-name'),
    status: $('#avatar-status'), cancelLoad: $('#avatar-cancel-load'), canvas: $('#avatar-canvas'),
    viewport: $('#avatar-viewport'), empty: $('#avatar-empty'), play: $('#avatar-play'),
    scrubber: $('#avatar-scrubber'), time: $('#avatar-time'), note: $('#avatar-preview-note'),
    background: $('#background'), backgroundHint: $('#background-hint'),
    modes: [...document.querySelectorAll('input[name="character-mode"]')],
    views: [...document.querySelectorAll('[data-avatar-view]')],
  };
  if (Object.values(elements).some(value => value === null)) throw new Error('The 3D editor controls are missing.');

  let mode = 'image', avatar = null, stage = null, loading = false, busy = false, exporting = false;
  let disposed = false, contextLost = false, version = 0, loadController = null, exportController = null;
  let track = null, motion = null, previewTime = 0, playing = false, animationId = 0, lastTick = 0;
  let modules = null, selectedView = 'front', visible = true, adjustingCamera = false;
  const cleanups = [];
  const listen = (target, event, handler, options) => {
    target.addEventListener(event, handler, options);
    cleanups.push(() => target.removeEventListener(event, handler, options));
  };
  const isReady = () => Boolean(avatar && stage && !contextLost && !disposed);
  const locked = () => busy || exporting;
  const notify = () => { if (!disposed) onChange?.({ mode, ready: isReady(), loading, name: avatar?.name || '' }); };
  function status(message, kind = '') {
    elements.status.textContent = message;
    elements.status.dataset.state = kind;
  }
  function reportError(error) {
    if (disposed || error?.name === 'AbortError') return;
    status(error.message || 'The 3D character could not be loaded.', 'error');
    onError?.(error);
  }
  async function dependencies() {
    modules ??= Promise.all([import('./avatar-renderer.js'), import('./avatar-motion.js')])
      .then(([renderer, motionModule]) => ({ ...renderer, ...motionModule }))
      .catch(error => { modules = null; throw error; });
    return modules;
  }
  function updateControls() {
    const ready = isReady(), disabled = locked();
    for (const radio of elements.modes) { radio.checked = radio.value === mode; radio.disabled = disabled; }
    for (const control of [elements.input, elements.choose, elements.change, elements.remove]) control.disabled = disabled;
    elements.cancelLoad.hidden = !loading;
    elements.cancelLoad.disabled = disabled;
    elements.idle.hidden = Boolean(avatar);
    elements.file.hidden = !avatar;
    elements.change.hidden = !avatar;
    elements.name.textContent = avatar?.name || '';
    elements.empty.hidden = ready;
    for (const button of elements.views) {
      button.disabled = !ready || disabled;
      button.setAttribute('aria-pressed', String(button.dataset.avatarView === selectedView));
    }
    elements.play.disabled = !ready || !motion || disabled;
    elements.scrubber.disabled = !ready || !motion || disabled;
    elements.play.textContent = playing ? 'Pause' : 'Play';
    elements.play.setAttribute('aria-label', playing ? 'Pause tracked motion' : 'Play tracked motion');
    elements.scrubber.max = String(motion?.duration || 1);
    elements.scrubber.value = String(previewTime);
    elements.time.textContent = `${previewTime.toFixed(1)} / ${(motion?.duration || 0).toFixed(1)} s`;
    if (stage) stage.controls.enabled = ready && mode === 'avatar' && !disabled;
  }
  function pause() {
    playing = false;
    cancelAnimationFrame(animationId);
    animationId = 0;
    lastTick = 0;
    updateControls();
  }
  function renderPreview(time = previewTime) {
    if (!isReady() || exporting) return;
    previewTime = Math.max(0, Math.min(Number(time) || 0, motion?.duration || 0));
    motion?.apply(previewTime);
    stage.render();
    updateControls();
  }
  function tick(now) {
    animationId = 0;
    if (!playing || !visible || document.hidden || mode !== 'avatar' || locked() || disposed) { pause(); return; }
    if (lastTick) previewTime += Math.min((now - lastTick) / 1000, 0.1);
    lastTick = now;
    if (previewTime >= motion.duration) previewTime %= motion.duration;
    try { renderPreview(); }
    catch (error) { pause(); reportError(error); return; }
    animationId = requestAnimationFrame(tick);
  }
  function cameraSnapshot() {
    return { position: stage.camera.position.clone(), quaternion: stage.camera.quaternion.clone(),
      target: stage.controls.target.clone(), zoom: stage.camera.zoom, near: stage.camera.near, far: stage.camera.far };
  }
  function restoreCamera(snapshot, distanceScale = 1) {
    stage.camera.position.copy(snapshot.position);
    if (distanceScale !== 1) {
      for (const axis of ['x', 'y', 'z']) {
        stage.camera.position[axis] = snapshot.target[axis] + (snapshot.position[axis] - snapshot.target[axis]) * distanceScale;
      }
    }
    stage.camera.quaternion.copy(snapshot.quaternion);
    stage.camera.zoom = snapshot.zoom;
    stage.camera.near = snapshot.near;
    stage.camera.far = snapshot.far;
    stage.camera.updateProjectionMatrix();
    stage.controls.target.copy(snapshot.target);
    stage.controls.update();
  }
  function resizePreview() {
    if (!stage || disposed || contextLost || exporting || mode !== 'avatar') return;
    const box = elements.viewport.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return;
    const width = Math.min(1440, Math.round(box.width)), height = Math.min(1440, Math.round(box.height));
    if (elements.canvas.width === width && elements.canvas.height === height) return;
    const snapshot = avatar ? cameraSnapshot() : null;
    adjustingCamera = true;
    try { stage.resize(width, height); if (snapshot) restoreCamera(snapshot); stage.render(); }
    finally { adjustingCamera = false; }
  }
  function ensureStage(api) {
    if (stage && !contextLost) return stage;
    if (stage) {
      const previousCanvas = elements.canvas;
      previousCanvas.removeEventListener('webglcontextlost', onContextLost);
      stage.dispose(); stage = null;
      // A deliberately lost context can remain lost after renderer disposal.
      // A fresh canvas lets the user reload without refreshing the whole app.
      const replacement = previousCanvas.cloneNode(false);
      previousCanvas.replaceWith(replacement);
      elements.canvas = replacement;
      listen(replacement, 'webglcontextlost', onContextLost);
    }
    const box = elements.viewport.getBoundingClientRect();
    stage = api.createAvatarStage(elements.canvas, { width: Math.max(2, Math.round(box.width || 640)), height: Math.max(2, Math.round(box.height || 480)) });
    contextLost = false;
    stage.controls.addEventListener('start', () => {
      if (adjustingCamera || locked()) return;
      selectedView = 'orbit';
      updateControls();
    });
    return stage;
  }
  function updateMode() {
    elements.imageGroup.hidden = mode === 'avatar';
    elements.source.hidden = mode !== 'avatar';
    elements.panel.hidden = mode !== 'avatar';
    const reference = elements.background.querySelector('option[value="reference"]');
    if (reference) reference.disabled = mode === 'avatar';
    if (mode === 'avatar' && elements.background.value === 'reference') elements.background.value = 'dark';
    elements.backgroundHint.textContent = mode === 'avatar' ? 'Silent MP4 · H.264 · uses the selected camera view' : 'Silent MP4 · H.264';
    if (mode !== 'avatar') pause();
    updateControls();
    if (mode === 'avatar') { resizePreview(); renderPreview(); }
  }
  function cancelLoading(message = true) {
    version++;
    loadController?.abort();
    loadController = null;
    loading = false;
    if (message) status(avatar ? 'Loading cancelled. Your previous character is still available.' : 'Loading cancelled. Choose a 3D character to continue.', avatar ? 'ready' : '');
    updateControls();
    notify();
  }
  async function acceptFile(file) {
    if (!file || locked() || disposed) return;
    if (!/\.(glb|vrm)$/i.test(file.name || '')) { reportError(new Error('Choose a rigged .glb or .vrm file.')); return; }
    if (file.size > MAX_MODEL_BYTES) { reportError(new Error('Choose a 3D character smaller than 50 MB.')); return; }
    const request = ++version;
    loadController?.abort();
    const controller = new AbortController();
    loadController = controller;
    loading = true;
    status('Loading 3D character…', 'loading');
    updateControls(); notify();
    let candidate = null;
    const current = () => !disposed && request === version && !controller.signal.aborted;
    try {
      const api = await dependencies();
      if (!current()) return;
      candidate = await api.loadAvatar(file, { signal: controller.signal });
      if (!current()) return;
      const nextMotion = track ? api.createAvatarMotion(candidate, track) : null;
      const renderer = ensureStage(api);
      const previous = avatar;
      pause();
      adjustingCamera = true;
      try {
        renderer.setAvatar(candidate);
        renderer.setBackground(elements.background.value === 'reference' ? 'dark' : elements.background.value);
        renderer.setView('front');
      } catch (error) {
        renderer.setAvatar(previous);
        throw error;
      } finally { adjustingCamera = false; }
      avatar = candidate; candidate = null;
      motion = nextMotion; previewTime = 0;
      selectedView = 'front';
      previous?.dispose();
      renderPreview();
      status(`${avatar.name} · humanoid skeleton ready`, 'ready');
      elements.note.textContent = motion ? 'Play or scrub the tracked motion. The selected camera view is used for export.' : 'Animate to track your reference. You can then play or scrub the movement here.';
    } catch (error) {
      if (current()) reportError(error);
    } finally {
      candidate?.dispose();
      if (current()) { loading = false; loadController = null; updateControls(); notify(); }
    }
  }
  function removeAvatar() {
    if (locked()) return;
    cancelLoading(false);
    pause();
    motion?.reset(); motion = null;
    stage?.setAvatar(null);
    avatar?.dispose(); avatar = null;
    previewTime = 0;
    elements.input.value = '';
    status('Choose a rigged GLB or VRM character.');
    updateControls(); notify();
  }
  async function setTrack(nextTrack) {
    if (disposed) throw abortError();
    if (exporting) throw new Error('Wait for the current export to finish before replacing motion.');
    if (!nextTrack?.frames?.length) throw new Error('Track a motion reference before previewing it.');
    const currentAvatar = avatar;
    if (!currentAvatar) throw new Error('Load a 3D character before previewing motion.');
    const api = await dependencies();
    if (disposed || currentAvatar !== avatar) throw abortError();
    const nextMotion = api.createAvatarMotion(avatar, nextTrack);
    pause();
    track = nextTrack; motion = nextMotion; previewTime = 0;
    elements.note.textContent = 'Play or scrub the tracked motion. The selected camera view is used for export.';
    renderPreview();
  }
  function resetMotion() {
    if (exporting || disposed) return;
    pause();
    motion?.reset();
    motion = null; track = null; previewTime = 0;
    stage?.render();
    elements.note.textContent = 'Animate to track your reference. You can then play or scrub the movement here.';
    updateControls();
  }
  async function exportVideo({ video, track: nextTrack, width, height, fps = 24, background = 'dark', onProgress: progress, signal } = {}) {
    checkSignal(signal);
    if (!isReady() || loading) throw new Error('Load a 3D character before exporting.');
    if (exporting) throw new Error('A 3D export is already in progress.');
    if (!['dark', 'light', 'green'].includes(background)) throw new Error('Choose a flat background for 3D character mode.');
    if (![width, height].every(value => Number.isFinite(value) && value > 0 && value <= 8192)) throw new Error('Choose a valid output resolution.');
    const savedTime = nextTrack === track ? previewTime : 0;
    await setTrack(nextTrack);
    if (savedTime) renderPreview(savedTime);
    checkSignal(signal);
    const duration = Math.min(motion.duration, Number.isFinite(video?.duration) ? video.duration : motion.duration);
    if (!(duration > 0)) throw new Error('The motion reference has no usable duration.');
    width = Math.max(2, Math.round(width / 2) * 2);
    height = Math.max(2, Math.round(height / 2) * 2);
    const output = document.createElement('canvas'); output.width = width; output.height = height;
    const ctx = output.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('This browser could not create an export canvas.');
    const camera = cameraSnapshot(), oldWidth = elements.canvas.width, oldHeight = elements.canvas.height;
    const controller = new AbortController();
    exportController = controller;
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const report = (fraction, message) => (progress || onProgress)?.({ phase: 'exporting', progress: fraction, message });
    pause(); exporting = true; updateControls();
    try {
      checkSignal(signal);
      adjustingCamera = true;
      stage.resize(width, height);
      // resize() fits the actual character at the output aspect ratio. Use
      // that distance only when needed, preserving the user's view direction
      // without treating empty space in a wide preview as character width.
      const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      const fittedDistance = distance(stage.camera.position, stage.controls.target);
      const savedDistance = distance(camera.position, camera.target);
      const distanceScale = savedDistance > 0 ? Math.max(1, fittedDistance / savedDistance) : 1;
      restoreCamera(camera, distanceScale);
      stage.setBackground(background);
      adjustingCamera = false;
      const encoded = await encodeCanvasMp4({ canvas: output, duration, fps, signal: controller.signal,
        bitrate: height >= 720 ? 5_000_000 : 3_000_000, onProgress: report,
        renderFrame(time) {
          checkSignal(controller.signal);
          if (contextLost || disposed) throw new Error('The 3D renderer became unavailable. Reload the character and try again.');
          motion.apply(time);
          stage.render();
          ctx.drawImage(elements.canvas, 0, 0, width, height);
        },
      });
      checkSignal(controller.signal);
      const result = { ...encoded, url: URL.createObjectURL(encoded.blob), width, height };
      (progress || onProgress)?.({ phase: 'complete', progress: 1, message: 'Your MP4 animation is ready.' });
      return result;
    } catch (error) {
      if (contextLost && !signal?.aborted) throw new Error('The 3D graphics context was lost during export. Reload the character and try again.');
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
      exportController = null;
      exporting = false;
      adjustingCamera = true;
      try {
        if (!disposed && stage && !contextLost) {
          stage.resize(oldWidth, oldHeight);
          restoreCamera(camera);
          stage.setBackground(elements.background.value === 'reference' ? 'dark' : elements.background.value);
          previewTime = savedTime;
          motion?.apply(savedTime);
          stage.render();
        }
      } finally { adjustingCamera = false; updateControls(); }
    }
  }

  for (const radio of elements.modes) listen(radio, 'change', () => {
    if (locked()) { updateControls(); return; }
    if (!radio.checked || radio.value === mode) return;
    mode = radio.value;
    if (mode === 'image' && loading) cancelLoading(false);
    updateMode(); notify();
  });
  for (const button of [elements.choose, elements.change]) listen(button, 'click', () => { if (!locked()) elements.input.click(); });
  listen(elements.input, 'change', () => { const file = elements.input.files?.[0]; elements.input.value = ''; void acceptFile(file); });
  listen(elements.remove, 'click', removeAvatar);
  listen(elements.cancelLoad, 'click', () => { if (!locked()) cancelLoading(); });
  for (const event of ['dragenter', 'dragover']) listen(elements.drop, event, e => { e.preventDefault(); if (!locked()) elements.drop.classList.add('dragging'); });
  for (const event of ['dragleave', 'drop']) listen(elements.drop, event, e => { e.preventDefault(); elements.drop.classList.remove('dragging'); });
  listen(elements.drop, 'drop', event => { if (!locked()) void acceptFile(event.dataTransfer?.files?.[0]); });
  for (const button of elements.views) listen(button, 'click', () => {
    if (!isReady() || locked()) return;
    selectedView = button.dataset.avatarView;
    if (selectedView !== 'orbit') { adjustingCamera = true; try { stage.setView(selectedView); } finally { adjustingCamera = false; } }
    updateControls();
  });
  listen(elements.play, 'click', () => {
    if (playing) { pause(); return; }
    if (!motion || !isReady() || locked()) return;
    playing = true; lastTick = 0; updateControls(); animationId = requestAnimationFrame(tick);
  });
  listen(elements.scrubber, 'input', () => { if (!locked()) { const time = Number(elements.scrubber.value); pause(); renderPreview(time); } });
  listen(elements.background, 'change', () => {
    if (mode === 'avatar' && stage && !locked()) stage.setBackground(elements.background.value === 'reference' ? 'dark' : elements.background.value);
  });
  listen(document, 'visibilitychange', () => { if (document.hidden) pause(); });
  function onContextLost(event) {
    event.preventDefault();
    if (disposed) return;
    contextLost = true; exportController?.abort(); pause();
    reportError(new Error('The 3D graphics context was lost. Reload the character to continue.')); notify();
  }
  listen(elements.canvas, 'webglcontextlost', onContextLost);
  const resizeObserver = new ResizeObserver(resizePreview);
  resizeObserver.observe(elements.viewport);
  const visibilityObserver = new IntersectionObserver(entries => {
    visible = entries[0]?.isIntersecting ?? true;
    if (!visible) pause();
  });
  visibilityObserver.observe(elements.viewport);
  updateMode();
  // The app may assign the returned controller before its first readiness callback.
  queueMicrotask(notify);
  return {
    get mode() { return mode; }, get ready() { return isReady(); }, get loading() { return loading; },
    get name() { return avatar?.name || ''; },
    setBusy(value) { busy = Boolean(value); if (busy) pause(); updateControls(); },
    setTrack, exportVideo, resetMotion,
    dispose() {
      if (disposed) return;
      disposed = true; version++; loadController?.abort(); exportController?.abort();
      pause(); resizeObserver.disconnect(); visibilityObserver.disconnect();
      for (const cleanup of cleanups) cleanup();
      stage?.dispose(); avatar?.dispose(); stage = null; avatar = null; motion = null; track = null;
    },
  };
}
