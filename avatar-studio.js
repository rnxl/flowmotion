import { encodeCanvasMp4 } from './mp4-export.js';

const MAX_MODEL_BYTES = 50 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40_000_000;
const abortError = () => new DOMException('Cancelled', 'AbortError');
const checkSignal = signal => { if (signal?.aborted) throw abortError(); };

/** Owns the 3D source, live preview and MP4 renderer; the app owns motion tracking. */
export function createAvatarStudio({ engine, detectImage, onChange, onError, onProgress } = {}) {
  const $ = selector => document.querySelector(selector);
  const elements = {
    imageGroup: $('#image-source-group'), source: $('#avatar-source-group'), panel: $('#avatar-preview-panel'),
    input: $('#avatar-input'), drop: $('#avatar-drop'), choose: $('#avatar-choose'), change: $('#avatar-change'),
    remove: $('#avatar-remove'), idle: $('#avatar-idle'), file: $('#avatar-file'), name: $('#avatar-name'),
    status: $('#avatar-status'), cancelLoad: $('#avatar-cancel-load'), canvas: $('#avatar-canvas'),
    viewport: $('#avatar-viewport'), empty: $('#avatar-empty'), play: $('#avatar-play'),
    scrubber: $('#avatar-scrubber'), time: $('#avatar-time'), note: $('#avatar-preview-note'),
    background: $('#background'), backgroundHint: $('#background-hint'),
    photoGroup: $('#avatar-photo-group'), modelGroup: $('#avatar-model-group'), photoInput: $('#avatar-photo-input'),
    photoDrop: $('#avatar-photo-drop'), photoChoose: $('#avatar-photo-choose'), photoChange: $('#avatar-photo-change'),
    photoRemove: $('#avatar-photo-remove'), photoIdle: $('#avatar-photo-idle'), photoPreview: $('#avatar-photo-preview'),
    photoImage: $('#avatar-photo-image'), photoName: $('#avatar-photo-name'), rebuild: $('#avatar-rebuild'),
    neural: $('#avatar-neural'), neuralHint: $('#avatar-neural-hint'),
    download: $('#avatar-download'), progress: $('#avatar-build-progress'), emptyHint: $('#avatar-empty-hint'), tag: $('#avatar-preview-tag'),
    modes: [...document.querySelectorAll('input[name="character-mode"]')],
    sources: [...document.querySelectorAll('input[name="avatar-source"]')],
    views: [...document.querySelectorAll('[data-avatar-view]')],
  };
  if (Object.values(elements).some(value => value === null)) throw new Error('The 3D editor controls are missing.');

  let mode = 'image', sourceKind = 'image', avatar = null, stage = null, loading = false, busy = false, exporting = false, downloading = false;
  let disposed = false, contextLost = false, version = 0, loadController = null, exportController = null;
  let track = null, motion = null, previewTime = 0, playing = false, animationId = 0, lastTick = 0;
  let modules = null, loadedApi = null, imageModule = null, selectedView = 'front', visible = true, adjustingCamera = false;
  const slots = { image: null, model: null }, downloadUrls = new Map();
  const cleanups = [];
  const listen = (target, event, handler, options) => {
    target.addEventListener(event, handler, options);
    cleanups.push(() => target.removeEventListener(event, handler, options));
  };
  const isReady = () => Boolean(avatar && stage && !contextLost && !disposed);
  const locked = () => busy || exporting || downloading;
  const notify = (outputChanged = true) => { if (!disposed) onChange?.({ mode, sourceKind, ready: isReady(), loading, name: avatar?.name || '', outputChanged }); };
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
      .then(([renderer, motionModule]) => (loadedApi = { ...renderer, ...motionModule }))
      .catch(error => { modules = null; throw error; });
    return modules;
  }
  function updateControls() {
    const ready = isReady(), disabled = locked();
    for (const radio of elements.modes) { radio.checked = radio.value === mode; radio.disabled = disabled; }
    for (const radio of elements.sources) { radio.checked = radio.value === sourceKind; radio.disabled = disabled; }
    for (const control of [elements.input, elements.choose, elements.change, elements.remove]) control.disabled = disabled;
    for (const control of [elements.photoInput, elements.photoChoose, elements.photoChange, elements.photoRemove]) control.disabled = disabled;
    elements.rebuild.disabled = disabled || loading || !slots.image;
    elements.rebuild.hidden = !slots.image;
    elements.rebuild.textContent = elements.neural.checked ? 'Regenerate sides and back' : 'Rebuild with simple textures';
    elements.neural.disabled = disabled || loading;
    elements.neuralHint.textContent = elements.neural.checked ? 'Local AI texture completion · about 230 MB first download. Hidden details are estimates.' : 'Uses simple color estimates without downloading the texture model.';
    elements.download.disabled = !ready || disabled || loading;
    elements.cancelLoad.hidden = !loading;
    elements.cancelLoad.disabled = busy || exporting;
    elements.progress.hidden = !loading;
    elements.idle.hidden = Boolean(slots.model);
    elements.file.hidden = !slots.model;
    elements.change.hidden = !slots.model;
    elements.name.textContent = slots.model?.avatar.name || '';
    elements.photoIdle.hidden = Boolean(slots.image);
    elements.photoPreview.hidden = !slots.image;
    elements.photoChange.hidden = !slots.image;
    elements.photoName.textContent = slots.image?.file.name || '';
    elements.photoGroup.hidden = sourceKind !== 'image';
    elements.modelGroup.hidden = sourceKind !== 'model';
    elements.emptyHint.textContent = sourceKind === 'image' ? 'Add a full-body image to build a character.' : 'Add a rigged GLB or VRM file.';
    elements.tag.textContent = avatar && sourceKind === 'image' ? 'Estimated 3D' : 'Live view';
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
    if (downloading) {
      loadController?.abort();
      status('Cancelling model export…', 'loading');
      return;
    }
    version++;
    loadController?.abort();
    loadController = null;
    loading = false;
    if (message) status(avatar ? 'Loading cancelled. Your previous character is still available.' : 'Loading cancelled. Choose a 3D character to continue.', avatar ? 'ready' : '');
    updateControls();
    notify(false);
  }
  function sourceProgress(value, message) {
    const progress = typeof value === 'number' ? value : value?.progress;
    if (Number.isFinite(progress)) elements.progress.value = Math.max(0, Math.min(1, progress));
    else elements.progress.removeAttribute('value');
    if (value?.phase) elements.progress.dataset.phase = value.phase;
    const text = message || value?.message;
    if (text) { status(text, 'loading'); elements.progress.setAttribute('aria-valuetext', text); }
  }
  function readyMessage(kind = sourceKind) {
    if (!slots[kind]) return kind === 'image' ? 'Add an image to build a 3D character.' : 'Choose a rigged GLB or VRM character.';
    if (kind === 'model') return `${slots.model.avatar.name} · humanoid skeleton ready`;
    const method = slots.image.avatar.diagnostics?.hiddenTexture || slots.image.hiddenTexture;
    return method === 'neural' ? '3D character ready with AI-completed textures. Depth and hidden details remain estimates.' : '3D character ready with simple estimated textures.';
  }
  function releaseSlot(slot, keepUrl = null) {
    slot?.avatar.dispose();
    if (slot?.url && slot.url !== keepUrl) URL.revokeObjectURL(slot.url);
  }
  function commitAvatar(candidate, api, record, kind) {
    const nextMotion = track ? api.createAvatarMotion(candidate, track) : null;
    const renderer = ensureStage(api), previous = slots[kind], oldActive = avatar;
    pause();
    adjustingCamera = true;
    try {
      renderer.setAvatar(candidate);
      renderer.setBackground(elements.background.value === 'reference' ? 'dark' : elements.background.value);
      renderer.setView('front');
    } catch (error) {
      renderer.setAvatar(oldActive);
      throw error;
    } finally { adjustingCamera = false; }
    slots[kind] = { ...record, avatar: candidate };
    avatar = candidate; motion = nextMotion; previewTime = 0; selectedView = 'front';
    if (kind === 'image') elements.photoImage.src = record.url;
    releaseSlot(previous, record.url);
    renderPreview();
    status(readyMessage(kind), 'ready');
    elements.note.textContent = motion ? 'Play or scrub the tracked motion. The selected camera view is used for export.' : 'Animate to track your reference. You can then play or scrub the movement here.';
  }
  function selectSource(kind) {
    if (kind === sourceKind || locked()) { updateControls(); return; }
    if (!['image', 'model'].includes(kind)) return;
    const nextAvatar = slots[kind]?.avatar || null;
    let nextMotion;
    try { nextMotion = nextAvatar && track ? loadedApi.createAvatarMotion(nextAvatar, track) : null; }
    catch (error) { reportError(error); updateControls(); return; }
    cancelLoading(false); pause();
    sourceKind = kind;
    avatar = nextAvatar; motion = nextMotion;
    previewTime = 0; selectedView = 'front';
    try {
      if (avatar) {
        const renderer = ensureStage(loadedApi);
        renderer.setAvatar(avatar); renderer.setView('front'); renderPreview();
      } else stage?.setAvatar(null);
    } catch (error) {
      contextLost = true; reportError(error); updateControls(); notify(); return;
    }
    status(readyMessage(kind), avatar ? 'ready' : '');
    updateControls(); notify();
  }
  async function acceptFile(file) {
    if (!file || locked() || disposed || sourceKind !== 'model') return;
    if (!/\.(glb|vrm)$/i.test(file.name || '')) { reportError(new Error('Choose a rigged .glb or .vrm file.')); return; }
    if (file.size > MAX_MODEL_BYTES) { reportError(new Error('Choose a 3D character smaller than 50 MB.')); return; }
    const request = ++version;
    loadController?.abort();
    const controller = new AbortController();
    loadController = controller;
    loading = true;
    elements.progress.value = 0;
    status('Loading 3D character…', 'loading');
    updateControls(); notify();
    let candidate = null;
    const current = () => !disposed && request === version && !controller.signal.aborted;
    try {
      const api = await dependencies();
      if (!current()) return;
      candidate = await api.loadAvatar(file, { signal: controller.signal });
      if (!current()) return;
      commitAvatar(candidate, api, { file }, 'model'); candidate = null;
    } catch (error) {
      if (current()) reportError(error);
    } finally {
      candidate?.dispose();
      if (current()) { loading = false; loadController = null; updateControls(); notify(); }
    }
  }
  async function decodePhoto(file, signal) {
    checkSignal(signal);
    const url = URL.createObjectURL(file), image = new Image();
    try {
      await new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => finish(new Error('This image took too long to load. Choose another image.')), 15000);
        const abort = () => finish(abortError());
        function finish(error) {
          if (settled) return;
          settled = true; clearTimeout(timer);
          image.onload = image.onerror = null;
          signal?.removeEventListener('abort', abort);
          error ? reject(error) : resolve();
        }
        image.onload = () => finish();
        image.onerror = () => finish(new Error('The image could not be read. Choose a PNG, JPG or WebP file.'));
        signal?.addEventListener('abort', abort, { once: true });
        image.src = url;
        if (signal?.aborted) abort();
      });
      checkSignal(signal);
      if (!(image.naturalWidth > 0 && image.naturalHeight > 0)) throw new Error('This image has no readable dimensions.');
      if (image.naturalWidth * image.naturalHeight > MAX_IMAGE_PIXELS) throw new Error('Choose an image below 40 megapixels. Resize this image before building a 3D character.');
      return { image, url, file };
    } catch (error) { image.src = ''; URL.revokeObjectURL(url); throw error; }
  }
  async function buildPhoto(file, reuse = null) {
    if (!file || locked() || disposed || sourceKind !== 'image') return;
    if (!/\.(png|jpe?g|webp)$/i.test(file.name || '') || (file.type && !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))) {
      reportError(new Error('Choose a PNG, JPG or WebP character image.')); return;
    }
    if (file.size > MAX_IMAGE_BYTES) { reportError(new Error('Choose a character image smaller than 20 MB.')); return; }
    const request = ++version;
    const hiddenTexture = elements.neural.checked ? 'neural' : 'simple';
    const previousView = reuse && isReady() ? { camera: cameraSnapshot(), time: previewTime, selectedView } : null;
    loadController?.abort();
    const controller = new AbortController(); loadController = controller;
    loading = true; elements.progress.value = 0;
    status('Reading character image…', 'loading'); updateControls(); notify(false);
    const current = () => !disposed && request === version && !controller.signal.aborted;
    let record = null, candidate = null, committed = false;
    try {
      record = reuse || await decodePhoto(file, controller.signal);
      if (!current()) return;
      status(reuse?.rig ? 'Preparing the character’s joints…' : 'Detecting the character’s joints…', 'loading');
      const detect = detectImage || engine?.rigImage?.bind(engine);
      if (!detect) throw new Error('The image pose detector is unavailable. Reload this page and try again.');
      const rig = reuse?.rig || await detect(record.image, { signal: controller.signal, onProgress: value => {
        if (current()) sourceProgress({ ...value, progress: .1 + Math.max(0, Math.min(1, value?.progress || 0)) * .35 });
      } });
      if (!current()) return;
      const [api, builder] = await Promise.all([dependencies(), imageModule ??= import('./image-avatar.js').catch(error => { imageModule = null; throw error; })]);
      if (!current()) return;
      status('Creating 3D character…', 'loading');
      candidate = await builder.createImageAvatar(record.image, { rig, name: file.name.replace(/\.[^.]+$/, ''), hiddenTexture, signal: controller.signal,
        onProgress: value => { if (current()) sourceProgress(value); },
      });
      if (!current()) return;
      commitAvatar(candidate, api, { ...record, rig, hiddenTexture }, 'image'); candidate = null; committed = true;
      if (previousView) {
        adjustingCamera = true;
        try { restoreCamera(previousView.camera); selectedView = previousView.selectedView; renderPreview(previousView.time); }
        finally { adjustingCamera = false; }
      }
    } catch (error) {
      if (current()) reportError(error.code === 'POSE_NOT_FOUND' ? new Error('No full-body pose was found. Choose a clear, front-facing image with the arms and legs visible.') : error);
    } finally {
      candidate?.dispose();
      if (record && !reuse && !committed) URL.revokeObjectURL(record.url);
      if (current()) { loading = false; loadController = null; updateControls(); notify(committed); }
    }
  }
  async function downloadModel() {
    if (!isReady() || locked() || loading) return;
    const sourceAvatar = avatar, request = ++version, controller = new AbortController();
    loadController = controller; loading = true; downloading = true;
    pause(); elements.progress.value = 0;
    status('Preparing GLB download…', 'loading'); updateControls(); notify(false);
    try {
      const { exportAvatarGLB } = await import('./avatar-export.js');
      checkSignal(controller.signal);
      const blob = await exportAvatarGLB(sourceAvatar, { signal: controller.signal, onProgress: (value, message) => {
        if (!disposed && request === version && !controller.signal.aborted) sourceProgress(value, message);
      } });
      checkSignal(controller.signal);
      if (disposed || avatar !== sourceAvatar || request !== version) throw abortError();
      const url = URL.createObjectURL(blob), anchor = document.createElement('a');
      anchor.href = url; anchor.download = `${sourceAvatar.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || 'character'}.glb`;
      document.body.append(anchor); anchor.click(); anchor.remove();
      const timer = setTimeout(() => { URL.revokeObjectURL(url); downloadUrls.delete(url); }, 1000);
      downloadUrls.set(url, timer);
      status('Rigged GLB downloaded. The character remains ready to animate.', 'ready');
    } catch (error) {
      if (!disposed && request === version) {
        if (controller.signal.aborted || error.name === 'AbortError') status('GLB export cancelled. Your character is unchanged.', 'ready');
        else reportError(error);
      }
    } finally {
      if (!disposed && request === version) {
        loading = false; downloading = false; loadController = null;
        renderPreview(); updateControls(); notify(false);
      }
    }
  }
  function removeAvatar() {
    if (locked()) return;
    cancelLoading(false);
    pause();
    motion?.reset(); motion = null;
    stage?.setAvatar(null);
    releaseSlot(slots[sourceKind]); slots[sourceKind] = null; avatar = null;
    previewTime = 0;
    elements.input.value = '';
    if (sourceKind === 'image') { elements.photoInput.value = ''; elements.photoImage.removeAttribute('src'); }
    status(sourceKind === 'image' ? 'Add an image to build a 3D character.' : 'Choose a rigged GLB or VRM character.');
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
  for (const radio of elements.sources) listen(radio, 'change', () => { if (radio.checked) selectSource(radio.value); });
  for (const button of [elements.choose, elements.change]) listen(button, 'click', () => { if (!locked()) elements.input.click(); });
  listen(elements.input, 'change', () => { const file = elements.input.files?.[0]; elements.input.value = ''; void acceptFile(file); });
  listen(elements.remove, 'click', removeAvatar);
  for (const button of [elements.photoChoose, elements.photoChange]) listen(button, 'click', () => { if (!locked()) elements.photoInput.click(); });
  listen(elements.photoInput, 'change', () => { const file = elements.photoInput.files?.[0]; elements.photoInput.value = ''; void buildPhoto(file); });
  listen(elements.photoRemove, 'click', removeAvatar);
  listen(elements.rebuild, 'click', () => { if (!loading && slots.image) void buildPhoto(slots.image.file, slots.image); });
  listen(elements.neural, 'change', updateControls);
  listen(elements.download, 'click', () => { void downloadModel(); });
  listen(elements.cancelLoad, 'click', () => { if (!busy && !exporting) cancelLoading(); });
  for (const event of ['dragenter', 'dragover']) listen(elements.drop, event, e => { e.preventDefault(); if (!locked()) elements.drop.classList.add('dragging'); });
  for (const event of ['dragleave', 'drop']) listen(elements.drop, event, e => { e.preventDefault(); elements.drop.classList.remove('dragging'); });
  listen(elements.drop, 'drop', event => { if (!locked()) void acceptFile(event.dataTransfer?.files?.[0]); });
  for (const event of ['dragenter', 'dragover']) listen(elements.photoDrop, event, e => { e.preventDefault(); if (!locked()) elements.photoDrop.classList.add('dragging'); });
  for (const event of ['dragleave', 'drop']) listen(elements.photoDrop, event, e => { e.preventDefault(); elements.photoDrop.classList.remove('dragging'); });
  listen(elements.photoDrop, 'drop', event => { if (!locked()) void buildPhoto(event.dataTransfer?.files?.[0]); });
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
    get mode() { return mode; }, get sourceKind() { return sourceKind; }, get ready() { return isReady(); }, get loading() { return loading; },
    get name() { return avatar?.name || ''; },
    setBusy(value) { busy = Boolean(value); if (busy) pause(); updateControls(); },
    setTrack, exportVideo, resetMotion,
    dispose() {
      if (disposed) return;
      disposed = true; version++; loadController?.abort(); exportController?.abort();
      pause(); resizeObserver.disconnect(); visibilityObserver.disconnect();
      for (const cleanup of cleanups) cleanup();
      stage?.dispose(); releaseSlot(slots.image); releaseSlot(slots.model); slots.image = null; slots.model = null;
      for (const [url, timer] of downloadUrls) { clearTimeout(timer); URL.revokeObjectURL(url); }
      downloadUrls.clear();
      stage = null; avatar = null; motion = null; track = null;
    },
  };
}
