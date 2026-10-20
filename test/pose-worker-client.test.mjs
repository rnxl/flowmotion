import test from 'node:test';
import assert from 'node:assert/strict';
import { PoseWorkerClient } from '../pose-worker-client.js';

class FakeWorker {
  sent = []; terminated = 0;
  postMessage(message, transfer) { this.sent.push({ message, transfer }); }
  terminate() { this.terminated++; }
  reply(data) { this.onmessage({ data }); }
}

test('worker replies are matched to requests and transferred inputs are explicit', async () => {
  const worker = new FakeWorker(), client = new PoseWorkerClient(worker);
  const bitmap = {}, progress = [];
  const first = client.request('rig', { image: bitmap }, { transfer: [bitmap], onProgress: value => progress.push(value) });
  const second = client.request('video-end');
  assert.deepEqual(worker.sent[0].transfer, [bitmap]);
  worker.reply({ id: 1, progress: { phase: 'rigging', progress: .5 } });
  worker.reply({ id: 2, result: 'second' });
  worker.reply({ id: 1, result: { landmarks: [1, 2, 3] } });
  assert.deepEqual(await first, { landmarks: [1, 2, 3] });
  assert.equal(await second, 'second');
  assert.equal(progress[0].phase, 'rigging');
  assert.equal(client.pending.size, 0); client.close();
});

test('cancellation terminates inference immediately and rejects every pending request', async () => {
  const worker = new FakeWorker(), client = new PoseWorkerClient(worker), controller = new AbortController();
  const first = client.request('rig', {}, { signal: controller.signal });
  const second = client.request('video-frame');
  const results = Promise.allSettled([first, second]);
  controller.abort();
  for (const result of await results) { assert.equal(result.status, 'rejected'); assert.equal(result.reason.name, 'AbortError'); }
  assert.equal(worker.terminated, 1); assert.equal(client.closed, true); assert.equal(client.pending.size, 0);
  worker.reply({ id: 1, result: 'late frame' });
  assert.equal(client.pending.size, 0);
});

test('a runtime fatal error discards the worker instead of retrying inference', async () => {
  const worker = new FakeWorker(), client = new PoseWorkerClient(worker);
  const promise = client.request('video-frame');
  worker.reply({ id: 1, error: { message: 'WASM aborted', code: 'POSE_INFERENCE_FAILED', fatal: true } });
  await assert.rejects(promise, { code: 'POSE_INFERENCE_FAILED' });
  assert.equal(client.closed, true); assert.equal(worker.terminated, 1); assert.equal(worker.sent.length, 1);
});

test('an expected no-person result leaves the worker usable for the next image', async () => {
  const worker = new FakeWorker(), client = new PoseWorkerClient(worker);
  const absent = client.request('rig');
  worker.reply({ id: 1, error: { message: 'No person found', code: 'POSE_NOT_FOUND', fatal: false } });
  await assert.rejects(absent, { code: 'POSE_NOT_FOUND' });
  assert.equal(client.closed, false);
  const next = client.request('rig'); worker.reply({ id: 2, result: { landmarks: [] } });
  assert.deepEqual(await next, { landmarks: [] }); client.close();
});

test('a crashed or stalled worker cannot leave the UI waiting indefinitely', async () => {
  const firstWorker = new FakeWorker(), firstClient = new PoseWorkerClient(firstWorker);
  const first = firstClient.request('init');
  firstWorker.onerror({ preventDefault() {} });
  await assert.rejects(first, { code: 'POSE_WORKER_CRASH' });
  const worker = new FakeWorker(), client = new PoseWorkerClient(worker);
  await assert.rejects(client.request('rig', {}, { timeout: 5 }), { code: 'POSE_WORKER_TIMEOUT' });
  assert.equal(worker.terminated, 1); assert.equal(client.pending.size, 0);
});

test('already-cancelled requests send no frame and completed requests detach abort listeners', async () => {
  const worker = new FakeWorker(), client = new PoseWorkerClient(worker), cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(client.request('rig', {}, { signal: cancelled.signal }), { name: 'AbortError' });
  assert.equal(worker.sent.length, 0);
  const controller = new AbortController(), promise = client.request('rig', {}, { signal: controller.signal });
  worker.reply({ id: 1, result: true }); await promise;
  controller.abort(); assert.equal(client.closed, false); client.close();
});
