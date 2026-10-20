import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { VIDEO_ACCEPT, MAX_VIDEO_BYTES, isVideoFile, conversionArgs, importVideo } from '../video-import.js';

test('OS-missing or misleading MIME does not exclude common containers and HEVC elementary streams', () => {
  for (const name of ['clip.HEVC', 'clip.h265', 'clip.mov', 'clip.MKV', 'clip.avi', 'clip.ts', 'clip.m2ts', 'clip.mts', 'clip.wmv', 'clip.mpg', 'clip.mpeg', 'clip.m4v', 'clip.3gp', 'clip.ogv', 'clip.vob', 'clip.flv']) {
    assert.equal(isVideoFile({ name, type: 'application/octet-stream' }), true, name);
  }
  assert.equal(isVideoFile({ name: 'recording', type: 'video/x-custom' }), true);
  assert.equal(isVideoFile({ name: 'photo.png', type: 'image/png' }), false);
  assert.equal(isVideoFile({ name: 'audio.mp3', type: 'audio/mpeg' }), false);
  assert.match(VIDEO_ACCEPT, /\.hevc/);
});

test('invalid, oversized, and cancelled imports stop before touching browser APIs or loading a converter', async () => {
  await assert.rejects(importVideo({ name: 'file.mp4', size: 0 }), { code: 'EMPTY_VIDEO_FILE' });
  await assert.rejects(importVideo({ name: 'file.mkv', size: MAX_VIDEO_BYTES + 1 }), { code: 'VIDEO_FILE_TOO_LARGE' });
  await assert.rejects(importVideo({ name: 'file.txt', size: 1 }), { code: 'INVALID_VIDEO_FILE' });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(importVideo({ name: 'file.mp4', size: 1 }, { signal: controller.signal }), { name: 'AbortError' });
});

test('conversion bounds work and format handling uses demuxers rather than renaming bytes', () => {
  const args = conversionArgs('input.h265');
  assert.deepEqual(args.slice(args.indexOf('-f'), args.indexOf('-f') + 2), ['-f', 'hevc']);
  assert.equal(args[args.indexOf('-t') + 1], '10');
  assert.equal(args[args.indexOf('-c:v') + 1], 'libx264');
  assert.equal(args[args.indexOf('-pix_fmt') + 1], 'yuv420p');
  assert.match(args[args.indexOf('-vf') + 1], /1280.*720/);
  assert.ok(args.includes('-an'));
  assert.equal(conversionArgs('input.mov').includes('-f'), false);
});

test('vendored single-thread WASM chunks reconstruct upstream bytes and fit browser upload limits', async () => {
  const base = new URL('../vendor/ffmpeg/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('wasm-manifest.json', base), 'utf8'));
  const hash = createHash('sha256'); let bytes = 0;
  for (const chunk of manifest.chunks) {
    const data = await readFile(new URL(chunk.file, base));
    assert.equal(data.length, chunk.bytes);
    assert.ok(data.length < 25 * 1024 * 1024);
    assert.equal(createHash('sha256').update(data).digest('hex'), chunk.sha256);
    hash.update(data); bytes += data.length;
  }
  assert.equal(bytes, manifest.bytes);
  assert.equal(hash.digest('hex'), manifest.sha256);
});
