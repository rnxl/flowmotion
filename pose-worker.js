/* Classic worker entry: the vendored WASM loader needs importScripts().
 * Application modules still use dynamic ES imports; no library is modified. */
let processor;
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    const { id, action, payload = {} } = data;
    const progress = value => self.postMessage({ id, progress: value });
    try {
      let result;
      if (action === 'init') {
        const { createPoseProcessor } = await import('./pose-processor.js');
        processor = await createPoseProcessor({ delegate: payload.delegate, onProgress: progress });
        result = { delegate: processor.delegate, imageDelegate: processor.imageDelegate, videoDelegate: processor.videoDelegate, threading: 'worker' };
      } else {
        if (!processor) throw new Error('The pose worker has not initialized.');
        if (action === 'rig') result = await processor.rigImage(payload.image, payload.size, progress);
        else if (action === 'video-start') { await processor.beginVideo(); result = true; }
        else if (action === 'video-frame') result = processor.frame(payload.image, payload.time);
        else if (action === 'video-end') { processor.endVideo(); result = true; }
        else throw new Error('Unknown pose operation.');
      }
      const transfer = result?.mask?.data?.buffer ? [result.mask.data.buffer] : [];
      self.postMessage({ id, result }, transfer);
    } catch (error) {
      const expected = ['POSE_NOT_FOUND', 'POSE_INVALID_SEQUENCE'].includes(error.code);
      self.postMessage({ id, error: { name: error.name, message: error.message, code: error.code || 'POSE_INFERENCE_FAILED', fatal: action !== 'init' && !expected } });
    } finally { payload.image?.close?.(); }
  });
};
