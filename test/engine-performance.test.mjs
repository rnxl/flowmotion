import test from 'node:test';
import assert from 'node:assert/strict';
import { boundedRasterSize, writeMaskAlpha, prepareCutout, createTrackingCache } from '../engine.js';
import { defaultRig, preparePuppet, drawPuppet } from '../puppet.js';

class ReferenceVideo extends EventTarget {
  src = 'blob:first'; currentSrc = 'blob:first'; srcObject = null;
  duration = 5; videoWidth = 640; videoHeight = 480; readyState = 2;
}
function makeTrack(video, options) {
  return { frames: [{ time: 0, landmarks: defaultRig() }], duration: Math.min(options.duration ?? 5, video.duration), fps: options.fps ?? 12 };
}

test('only identical completed tracking requests are reused, with independent provenance', async () => {
  let calls = 0;
  const cache = createTrackingCache(async (video, options) => { calls++; return makeTrack(video, options); });
  const video = new ReferenceVideo();
  const original = await cache.traceVideo(video, { duration: 3, fps: 12 });
  const progress = [];
  const repeated = await cache.traceVideo(video, { duration: 3, fps: 12, onProgress: value => progress.push(value) });
  assert.equal(calls, 1);
  assert.equal(original.cacheHit, false);
  assert.equal(repeated.cacheHit, true);
  assert.notEqual(original, repeated);
  assert.equal(original.frames, repeated.frames);
  assert.deepEqual(progress.map(value => [value.phase, value.progress]), [['tracking', 1]]);
  assert.equal((await cache.traceVideo(video, { duration: 2, fps: 12 })).cacheHit, false);
  assert.equal((await cache.traceVideo(video, { duration: 3, fps: 10 })).cacheHit, false);
  assert.equal(calls, 3);
  cache.clear();
});

test('changing a URL, dimensions, or reloading the same URL invalidates tracking', async () => {
  let calls = 0;
  const cache = createTrackingCache(async (video, options) => { calls++; return makeTrack(video, options); });
  const video = new ReferenceVideo();
  await cache.traceVideo(video);
  video.src = video.currentSrc = 'blob:second';
  assert.equal((await cache.traceVideo(video)).cacheHit, false);
  video.videoWidth = 1280;
  assert.equal((await cache.traceVideo(video)).cacheHit, false);
  video.dispatchEvent(new Event('loadstart'));
  assert.equal((await cache.traceVideo(video)).cacheHit, false);
  cache.clear();
  assert.equal((await cache.traceVideo(video)).cacheHit, false);
  assert.equal(calls, 5);
  cache.clear();
});

test('a newly assigned clip can reuse its first completed track after metadata loads', async () => {
  let calls = 0;
  const cache = createTrackingCache(async (video, options) => { calls++; return makeTrack(video, options); });
  const video = new ReferenceVideo();video.readyState = 0;video.currentSrc = '';
  const pending = cache.traceVideo(video);
  video.dispatchEvent(new Event('loadstart'));
  video.readyState = 1;video.currentSrc = video.src;video.dispatchEvent(new Event('loadedmetadata'));
  assert.equal((await pending).cacheHit, false);
  assert.equal((await cache.traceVideo(video)).cacheHit, true);
  assert.equal(calls, 1);
  cache.clear();
});

test('cancelled, failed, and source-changed runs never populate the cache', async () => {
  let release, calls = 0;
  const cache = createTrackingCache(async (video, options) => {
    calls++;
    if(calls===1)await new Promise(resolve=>{release=resolve;});
    if(calls===3)throw new Error('decoder failed');
    return makeTrack(video,options);
  });
  const video = new ReferenceVideo(), controller = new AbortController();
  const pending = cache.traceVideo(video, { signal: controller.signal });
  await Promise.resolve();
  controller.abort();release();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal((await cache.traceVideo(video)).cacheHit, false);
  cache.clear();
  await assert.rejects(cache.traceVideo(video), /decoder failed/);
  assert.equal((await cache.traceVideo(video)).cacheHit, false);
  cache.clear();
  const changing = createTrackingCache(async (source, options) => { source.dispatchEvent(new Event('emptied'));return makeTrack(source, options); });
  assert.equal((await changing.traceVideo(video)).cacheHit, false);
  assert.equal((await changing.traceVideo(video)).cacheHit, false);
  changing.clear();
});

test('cache is bounded and skips streams, opt-outs, unknown options, and pre-aborted hits', async () => {
  let calls=0;
  const cache=createTrackingCache(async(video,options)=>{calls++;return makeTrack(video,options);});
  const video=new ReferenceVideo();
  for(const duration of [1,2,3,4])await cache.traceVideo(video,{duration});
  assert.equal((await cache.traceVideo(video,{duration:1})).cacheHit,false,'least recently used request was evicted');
  assert.equal((await cache.traceVideo(video,{duration:4})).cacheHit,true);
  const before=calls;
  await cache.traceVideo(video,{duration:4,cache:false});
  await cache.traceVideo(video,{duration:4,model:'future-model'});
  video.srcObject={};
  await cache.traceVideo(video,{duration:4});
  assert.equal(calls,before+3);
  video.srcObject=null;
  const controller=new AbortController();controller.abort();
  await assert.rejects(cache.traceVideo(video,{duration:4,signal:controller.signal}),{name:'AbortError'});
  assert.equal(calls,before+3);
  cache.clear();
});

test('large photos and masks are bounded without upscaling small sources', () => {
  assert.deepEqual(boundedRasterSize(8000,6000),{width:2048,height:1536});
  assert.deepEqual(boundedRasterSize(6000,8000,1440),{width:1080,height:1440});
  assert.deepEqual(boundedRasterSize(400,200),{width:400,height:200});
  assert.deepEqual(boundedRasterSize(9000,1),{width:2048,height:1});
  assert.throws(()=>boundedRasterSize(NaN,10));
});

test('mask feathering resamples pixel centers and preserves RGBA channel alignment', () => {
  const pixels=new Uint8ClampedArray(5*4).fill(17);
  writeMaskAlpha({data:new Float32Array([0,.25,.5,.75,1]),width:5,height:1},pixels,5,1);
  assert.deepEqual([pixels[3],pixels[7],pixels[11],pixels[15],pixels[19]],[0,0,128,255,255]);
  assert.ok(pixels.filter((_,index)=>index%4!==3).every(value=>value===17));
  const downsampled=new Uint8ClampedArray(4);
  writeMaskAlpha({data:new Float32Array([0,1,1,0]),width:2,height:2},downsampled,1,1);
  assert.equal(downsampled[3],128,'the central pixel averages all four source pixels');
  const upsampled=new Uint8ClampedArray(16);
  writeMaskAlpha({data:new Float32Array([.25,.75]),width:2,height:1},upsampled,4,1);
  assert.deepEqual([upsampled[3],upsampled[7],upsampled[11],upsampled[15]],[0,64,191,255]);
  assert.throws(()=>writeMaskAlpha({data:[],width:2,height:2},downsampled,1,1),/incomplete/);
});

test('cutout construction never allocates an RGBA canvas above the bound', t => {
  const previous=Object.getOwnPropertyDescriptor(globalThis,'document'),sizes=[];
  Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement(){
    const canvas={width:0,height:0,getContext(){return {
      drawImage(){sizes.push([canvas.width,canvas.height]);},
      createImageData(width,height){sizes.push([width,height]);return {data:new Uint8ClampedArray(width*height*4)};},
      putImageData(){},
    };}};return canvas;
  }}});
  t.after(()=>previous?Object.defineProperty(globalThis,'document',previous):delete globalThis.document);
  const result=prepareCutout({width:8000,height:6000},{mask:{data:new Float32Array(4096*2),width:4096,height:2}});
  assert.deepEqual([result.width,result.height],[2048,1536]);
  assert.ok(sizes.every(([width,height])=>width<=2048&&height<=2048));
});

function probe() {
  const commands=[],ctx={};
  for(const name of ['save','restore','beginPath','closePath','moveTo','lineTo','quadraticCurveTo','arc','ellipse','clip','transform','translate','rotate','scale','drawImage'])ctx[name]=(...args)=>commands.push([name,...args]);
  return {ctx,commands};
}

test('prepared source geometry produces identical canvas commands across varied poses', () => {
  const image={width:400,height:800},rig=defaultRig(),prepared=preparePuppet({image,rig});
  for(const phase of [0,.4,1.7,3]) {
    const pose=defaultRig().map((point,index)=>({...point,x:point.x+.1*Math.sin(phase+index),y:point.y+.04*Math.cos(phase+index)}));
    const fresh=probe(),cached=probe();
    const expected=drawPuppet(fresh.ctx,{image,rig,pose,width:720,height:1280});
    const actual=drawPuppet(cached.ctx,{prepared,pose,width:720,height:1280});
    assert.deepEqual(actual,expected);
    assert.deepEqual(cached.commands,fresh.commands);
  }
});

test('prepared geometry snapshots a rig and rebuilds explicitly after edits', () => {
  const image={width:400,height:800},rig=defaultRig(),prepared=preparePuppet({image,rig});
  const before=probe();drawPuppet(before.ctx,{prepared,width:400,height:800});
  rig[15].x+=.3;rig[0].y+=.1;
  const unchanged=probe();drawPuppet(unchanged.ctx,{prepared,width:400,height:800});
  assert.deepEqual(unchanged.commands,before.commands);
  const rebuilt=probe();drawPuppet(rebuilt.ctx,{prepared:preparePuppet({image,rig}),width:400,height:800});
  assert.notDeepEqual(rebuilt.commands,before.commands);
});
