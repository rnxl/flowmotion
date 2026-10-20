import test from 'node:test';
import assert from 'node:assert/strict';
import { createFramePlan, encodeCanvasMp4, seekVideoFrame, verifyMp4Container, MP4_UNSUPPORTED } from '../mp4-export.js';
import { createMotionEngine,defaultRig } from '../engine.js';

test('24 FPS frames cover whole and fractional durations without a padded final frame', () => {
  for (const duration of [1, 3, .73, 1.001, 1 / 24, .001]) {
    const plan = createFramePlan(duration, 24);
    assert.equal(plan.frames.length, Math.ceil(duration * 24));
    assert.equal(plan.frames[0].time, 0);
    let end = 0;
    plan.frames.forEach((frame, index) => {
      assert.equal(frame.time, index / 24);
      assert.ok(frame.duration > 0 && frame.duration <= 1 / 24 + 1e-12);
      assert.ok(Math.abs(frame.time - end) < 1e-12, 'frames are contiguous');
      end = frame.time + frame.duration;
    });
    assert.equal(end, duration);
  }
});

test('invalid durations and frame rates are rejected before rendering', () => {
  for (const duration of [0, -1, NaN, Infinity, 3601]) assert.throws(() => createFramePlan(duration));
  for (const fps of [0, -1, NaN, Infinity, 61]) assert.throws(() => createFramePlan(1, fps));
});

class FakeVideo extends EventTarget {
  duration = 3;
  readyState = 2;
  seeking = false;
  value = .5;
  activeListeners = new Set();
  autoSeek = true;
  writes = 0;
  addEventListener(type, listener, options) { this.activeListeners.add(listener); super.addEventListener(type, listener, options); }
  removeEventListener(type, listener, options) { this.activeListeners.delete(listener); super.removeEventListener(type, listener, options); }
  get currentTime() { return this.value; }
  set currentTime(value) {
    this.writes++;
    this.value = value;
    this.seeking = true;
    if (this.autoSeek) queueMicrotask(() => { this.seeking = false; this.dispatchEvent(new Event('seeked')); });
  }
}

test('reference seeking waits for a decoded frame and removes its listeners', async () => {
  const video = new FakeVideo();
  await seekVideoFrame(video, 1 / 24);
  assert.equal(video.currentTime, 1 / 24);
  assert.equal(video.seeking, false);
  assert.equal(video.activeListeners.size, 0);
  await seekVideoFrame(video, 1 / 24);
  assert.equal(video.writes, 1, 'an already decoded frame needs no additional seek');
});

test('cancelling a pending seek releases listeners promptly', async () => {
  const video = new FakeVideo();
  video.autoSeek = false;
  const controller = new AbortController();
  const pending = seekVideoFrame(video, 1, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(video.activeListeners.size, 0);
});

test('a stalled or failed reference seek rejects and cleans up', async () => {
  const video = new FakeVideo();
  video.autoSeek = false;
  await assert.rejects(seekVideoFrame(video, 1, undefined, 5), /too long to seek/);
  assert.equal(video.activeListeners.size, 0);
  const failed = seekVideoFrame(video, 2);
  video.dispatchEvent(new Event('error'));
  await assert.rejects(failed, /could not be decoded/);
  assert.equal(video.activeListeners.size, 0);
});

test('WebM bytes are rejected even when their MIME type is video/mp4', async () => {
  const webm = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...new Array(20).fill(0)])], { type: 'video/mp4' });
  await assert.rejects(verifyMp4Container(webm), /valid MP4 container/);
  await assert.rejects(verifyMp4Container(new Blob([])), /empty MP4/);
  const ftyp = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109, ...new Array(12).fill(0)]);
  await verifyMp4Container(new Blob([ftyp], { type: 'video/mp4' }));
});

test('pre-cancelled and unsupported exports never call the frame renderer', async () => {
  let rendered = false;
  const options = { canvas: { width: 320, height: 240 }, duration: 1, renderFrame() { rendered = true; } };
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(encodeCanvasMp4({ ...options, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(rendered, false);
  assert.equal(typeof globalThis.VideoEncoder, 'undefined');
  await assert.rejects(encodeCanvasMp4(options), { message: MP4_UNSUPPORTED });
  assert.equal(rendered, false);
});

test('engine restores source state after MP4 capability failure', async (t) => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement() { return { width: 0, height: 0, getContext() { return { drawImage() {} }; } }; },
  } });
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
  });
  const video = { duration: 3, currentTime: .7, muted: false, playbackRate: 1.5, paused: false,
    pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); } };
  const engine = createMotionEngine();
  await assert.rejects(engine.exportVideo({ image: { width: 320, height: 240 }, rig: { landmarks: defaultRig() }, video,
    track: { duration: 1, frames: [{ time: 0, landmarks: defaultRig() }] } }), { message: MP4_UNSUPPORTED });
  assert.equal(video.currentTime, .7);
  assert.equal(video.muted, false);
  assert.equal(video.playbackRate, 1.5);
  assert.equal(video.paused, false);
});
