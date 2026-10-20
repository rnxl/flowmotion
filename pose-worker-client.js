/** Small request channel, independently testable without loading MediaPipe. */
export class PoseWorkerClient {
  constructor(worker) {
    this.worker = worker; this.pending = new Map(); this.sequence = 0; this.closed = false;
    worker.onmessage = ({ data }) => {
      const pending = this.pending.get(data.id);
      if (!pending) return;
      if (data.progress) { pending.onProgress?.(data.progress); return; }
      if (data.error) {
        const error = new Error(data.error.message); error.name = data.error.name || 'Error'; error.code = data.error.code;
        if (data.error.fatal) { this.close(error); return; }
        this.settle(data.id, error);
      } else this.settle(data.id, null, data.result);
    };
    worker.onerror = event => { event.preventDefault?.(); const error = new Error('The background pose engine stopped. Try again to restart it.'); error.code = 'POSE_WORKER_CRASH'; this.close(error); };
    worker.onmessageerror = () => { const error = new Error('The background pose engine could not read a frame.'); error.code = 'POSE_WORKER_CRASH'; this.close(error); };
  }
  settle(id, error, result) {
    const pending = this.pending.get(id); if (!pending) return;
    this.pending.delete(id); clearTimeout(pending.timer);
    pending.signal?.removeEventListener('abort', pending.abort);
    error ? pending.reject(error) : pending.resolve(result);
  }
  request(action, payload = {}, { signal, onProgress, transfer = [], timeout = 60000 } = {}) {
    if (this.closed) return Promise.reject(Object.assign(new Error('The background pose engine is closed.'), { code: 'POSE_WORKER_CLOSED' }));
    if (signal?.aborted) return Promise.reject(new DOMException('Motion tracking was cancelled.', 'AbortError'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const abort = () => this.close(new DOMException('Motion tracking was cancelled.', 'AbortError'));
      const timer = setTimeout(() => this.close(Object.assign(new Error('The background pose engine did not respond. Try again to restart it.'), { code: 'POSE_WORKER_TIMEOUT' })), timeout);
      this.pending.set(id, { resolve, reject, signal, abort, onProgress, timer });
      signal?.addEventListener('abort', abort, { once: true });
      try { this.worker.postMessage({ id, action, payload }, transfer); }
      catch (error) { this.settle(id, error); }
    });
  }
  close(error = new DOMException('Motion tracking was cancelled.', 'AbortError')) {
    if (this.closed) return; this.closed = true; this.worker.terminate();
    for (const id of [...this.pending.keys()]) this.settle(id, error);
  }
}
