import {createPoseTracker} from './pose-tracker.js';
import {defaultRig, drawPuppet, interpolatePose, preparePuppet} from './puppet.js';
import {encodeCanvasMp4, seekVideoFrame} from './mp4-export.js';
import {createRetargeter} from './retarget.js';
export {defaultRig};

function report(callback, phase, progress, message) {
  callback?.({phase, progress: Math.max(0,Math.min(1,progress)), message});
}
function canvas(width,height) {
  const c = document.createElement('canvas'); c.width=width; c.height=height; return c;
}
function sourceSize(image) { return {width:image.naturalWidth || image.videoWidth || image.width, height:image.naturalHeight || image.videoHeight || image.height}; }
function normalizedRig(rig) { return Array.isArray(rig) ? {landmarks:rig} : rig; }

/** Bound temporary image/mask allocations while retaining their aspect ratio. */
export function boundedRasterSize(width,height,maxDimension=2048) {
  if(![width,height,maxDimension].every(value=>Number.isFinite(value)&&value>0))throw new Error('The character image has invalid dimensions.');
  const scale=Math.min(1,Math.min(2048,maxDimension)/Math.max(width,height));
  return {width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))};
}

/** Write feathered alpha directly into an existing RGBA buffer; avoid a second RGBA copy. */
export function writeMaskAlpha(mask,pixels,width,height) {
  if(!mask?.data || !Number.isInteger(mask.width) || !Number.isInteger(mask.height) || mask.width<1 || mask.height<1 || mask.data.length<mask.width*mask.height)throw new Error('The character mask is incomplete. Detect the character again.');
  if(pixels.length<width*height*4)throw new Error('The character mask buffer is too small.');
  const float=mask.data instanceof Float32Array || mask.data instanceof Float64Array;
  const divisor=float?1:255, source=mask.data, sourceWidth=mask.width, sourceHeight=mask.height;
  const alpha=value=>Math.round(Math.max(0,Math.min(1,(value/divisor-.25)/.5))*255);
  if(width===sourceWidth && height===sourceHeight) {
    for(let index=0;index<width*height;index++)pixels[index*4+3]=alpha(source[index]);
    return pixels;
  }
  // Sample at pixel centers, including non-square masks. This matches the
  // normalized image/mask coordinates when the bounded mask is drawn to scale.
  for(let y=0;y<height;y++) {
    const sy=Math.max(0,Math.min(sourceHeight-1,(y+.5)*sourceHeight/height-.5));
    const y0=Math.floor(sy),y1=Math.min(sourceHeight-1,y0+1),fy=sy-y0;
    for(let x=0;x<width;x++) {
      const sx=Math.max(0,Math.min(sourceWidth-1,(x+.5)*sourceWidth/width-.5));
      const x0=Math.floor(sx),x1=Math.min(sourceWidth-1,x0+1),fx=sx-x0;
      const upper=source[y0*sourceWidth+x0]*(1-fx)+source[y0*sourceWidth+x1]*fx;
      const lower=source[y1*sourceWidth+x0]*(1-fx)+source[y1*sourceWidth+x1]*fx;
      pixels[(y*width+x)*4+3]=alpha(upper*(1-fy)+lower*fy);
    }
  }
  return pixels;
}

/** Apply a bounded segmentation mask entirely on the user's device. */
export function prepareCutout(image, rig, {maxDimension=2048}={}) {
  const original=sourceSize(image),{width,height}=boundedRasterSize(original.width,original.height,maxDimension),c=canvas(width,height),ctx=c.getContext('2d');
  ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
  ctx.drawImage(image,0,0,width,height);
  const mask=rig?.mask;
  if (!mask?.data || !mask.width || !mask.height) return c;
  const maskSize=boundedRasterSize(mask.width,mask.height,maxDimension);
  const m=canvas(maskSize.width,maskSize.height), mx=m.getContext('2d'), pixels=mx.createImageData(maskSize.width,maskSize.height);
  writeMaskAlpha(mask,pixels.data,maskSize.width,maskSize.height);
  mx.putImageData(pixels,0,0);
  ctx.globalCompositeOperation='destination-in'; ctx.drawImage(m,0,0,width,height); ctx.globalCompositeOperation='source-over';
  return c;
}

function videoIdentity(video) {
  return {src:video.src||'',currentSrc:video.currentSrc||'',srcObject:video.srcObject||null,width:video.videoWidth,height:video.videoHeight,duration:video.duration};
}
function sameVideo(a,b) { return Object.keys(a).every(key=>Object.is(a[key],b[key])); }
function abortIfNeeded(signal) { if(signal?.aborted)throw new DOMException('Cancelled','AbortError'); }

function waitForVideoMetadata(video,signal) {
  abortIfNeeded(signal);
  if(video.readyState>=1)return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{clearTimeout(timer);video.removeEventListener('loadedmetadata',ready);video.removeEventListener('error',fail);signal?.removeEventListener('abort',abort);};
    const finish=error=>{cleanup();error?reject(error):resolve();};
    const ready=()=>{if(video.readyState>=1)finish();};
    const fail=()=>finish(new Error('The motion video could not be loaded by this browser.'));
    const abort=()=>finish(new DOMException('Cancelled','AbortError'));
    const timer=setTimeout(()=>finish(new Error('The motion video took too long to load. Try another clip.')),15000);
    video.addEventListener('loadedmetadata',ready);video.addEventListener('error',fail);signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted)abort();else if(video.error)fail();else ready();
  });
}

/** Cache only completed tracks. Each video retains at most three exact requests. */
export function createTrackingCache(trace) {
  let records=new WeakMap(),listeners=new AbortController(),epoch=0;
  return {
    async traceVideo(video,options={}) {
      abortIfNeeded(options.signal);
      // Establish a stable source identity before the cold inference pass;
      // a newly assigned URL may not have dimensions/currentSrc until this event.
      await waitForVideoMetadata(video,options.signal);
      let record=records.get(video);
      if(!record) {
        record={revision:0,entries:new Map()};records.set(video,record);
        const invalidate=()=>{record.revision++;record.entries.clear();};
        video.addEventListener('loadstart',invalidate,{signal:listeners.signal});
        video.addEventListener('emptied',invalidate,{signal:listeners.signal});
        video.addEventListener('error',invalidate,{signal:listeners.signal});
      }
      const before=videoIdentity(video),revision=record.revision,startEpoch=epoch;
      const duration=options.duration??5,fps=options.fps??12,key=`${duration}/${fps}`;
      // Future inference options must not accidentally reuse a differently
      // configured track. Stream sources can change without a new URL.
      const cacheable=options.cache!==false && !before.srcObject && before.width>0 && Number.isFinite(before.duration) && Object.keys(options).every(key=>['duration','fps','signal','onProgress','cache'].includes(key));
      const cached=cacheable&&record.entries.get(key);
      if(cached&&sameVideo(cached.identity,before)) {
        record.entries.delete(key);record.entries.set(key,cached);
        report(options.onProgress,'tracking',1,'Reusing tracked motion.');
        abortIfNeeded(options.signal);
        return {...cached.track,cacheHit:true};
      }
      const result=await trace(video,options);
      abortIfNeeded(options.signal);
      const after=videoIdentity(video);
      if(cacheable&&startEpoch===epoch&&revision===record.revision&&sameVideo(before,after)&&result?.frames?.length) {
        record.entries.delete(key);record.entries.set(key,{identity:after,track:result});
        while(record.entries.size>3)record.entries.delete(record.entries.keys().next().value);
      }
      return {...result,cacheHit:false};
    },
    clear() { epoch++;listeners.abort();listeners=new AbortController();records=new WeakMap(); },
  };
}

export function poseAt(track,time) {
  const frames=track.frames;
  if (!frames.length) throw new Error('No tracked poses are available.');
  if(time<=frames[0].time) return frames[0].landmarks;
  let low=0,high=frames.length-1;
  while(low+1<high) {const mid=(low+high)>>1; if(frames[mid].time<=time) low=mid; else high=mid;}
  if (time>=frames[high].time) return frames[high].landmarks;
  const fraction=(time-frames[low].time)/(frames[high].time-frames[low].time || 1);
  return interpolatePose(frames[low].landmarks,frames[high].landmarks,fraction);
}

function cover(ctx,source,width,height) {
  const s=sourceSize(source); if(!s.width||!s.height)return;
  const scale=Math.max(width/s.width,height/s.height),w=s.width*scale,h=s.height*scale;
  ctx.drawImage(source,(width-w)/2,(height-h)/2,w,h);
}

export function createMotionEngine({onProgress}={}) {
  let tracker, loading,generation=0;
  async function load() {
    if(tracker)return tracker;
    if(!loading) {
      const version=generation;
      const pending=createPoseTracker({onProgress}).then(value=>{
        if(version!==generation){value.close();throw new DOMException('Motion engine was closed','AbortError');}
        return tracker=value;
      }).catch(error=>{if(loading===pending)loading=null;throw error;});
      loading=pending;
    }
    return loading;
  }
  const trackCache=createTrackingCache(async(video,options)=>{const t=await load();abortIfNeeded(options.signal);return t.traceVideo(video,options);});
  async function rigImage(image,options={}) { const t=await load(); return t.rigImage(image,{...options,onProgress:options.onProgress||onProgress}); }
  async function traceVideo(video,options={}) { return trackCache.traceVideo(video,{...options,onProgress:options.onProgress||onProgress}); }
  function renderFrame(ctx,{image,rig,pose,width,height,background='dark',video,cutout,prepared,retargeter}) {
    ctx.clearRect(0,0,width,height);
    ctx.fillStyle=background==='green'?'#00ed72':background==='light'?'#ece9e6':'#17171f'; ctx.fillRect(0,0,width,height);
    if(background==='reference' && video?.readyState>=2)cover(ctx,video,width,height);
    drawPuppet(ctx,{image,cutout,rig:normalizedRig(rig).landmarks,pose,width,height,prepared,retargeter});
  }
  async function exportVideo({image,rig,video,track,width=854,height=480,fps=24,background='dark',onProgress:progress,signal}) {
    const cb=progress||onProgress;
    if(signal?.aborted)throw new DOMException('Export cancelled','AbortError');
    if (!track?.frames?.length) throw new Error('Track a reference video before exporting.');
    if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)throw new Error('Choose a valid output resolution.');
    width=Math.max(2,Math.round(width/2)*2);height=Math.max(2,Math.round(height/2)*2);
    const output=canvas(width,height),ctx=output.getContext('2d',{alpha:false}),cutout=prepareCutout(image,normalizedRig(rig),{maxDimension:Math.max(width,height)*2});
    const prepared=preparePuppet({image,rig:normalizedRig(rig).landmarks,cutout});
    const retargeter=createRetargeter({rig:normalizedRig(rig).landmarks,sourceWidth:cutout.width,sourceHeight:cutout.height,width,height,track});
    if(!ctx)throw new Error('This browser could not create a drawing canvas.');
    const duration=Math.min(track.duration,Number.isFinite(video.duration)?video.duration:track.duration);
    if(!(duration>0))throw new Error('The reference video has no usable duration.');
    const originalMuted=video.muted,originalTime=video.currentTime,originalRate=video.playbackRate,originalPaused=video.paused;
    try {
      video.pause();video.muted=true;video.playbackRate=1;
      const encoded=await encodeCanvasMp4({
        canvas:output,duration,fps,signal,bitrate:height>=720?5_000_000:3_000_000,
        onProgress:(fraction,message)=>report(cb,'exporting',fraction,message),
        renderFrame:async(time)=>{
          // Flat backgrounds need no source playback. A reference background is
          // decoded at each output timestamp, keeping it aligned with the pose.
          if(background==='reference')await seekVideoFrame(video,time,signal);
          renderFrame(ctx,{image,rig,pose:poseAt(track,time),width,height,background,video,cutout,prepared,retargeter});
        },
      });
      const result={...encoded,url:URL.createObjectURL(encoded.blob),width,height};
      report(cb,'complete',1,'Your MP4 animation is ready.');
      return result;
    } finally {
      video.pause();video.muted=originalMuted;video.playbackRate=originalRate;
      try { video.currentTime=Math.min(originalTime,Number.isFinite(video.duration)?video.duration:originalTime); } catch { /* The source may have been unloaded during cancellation. */ }
      if(!originalPaused)video.play().catch(()=>{});
    }
  }
  return {load,rigImage,traceVideo,renderFrame,exportVideo,clearTrackingCache(){trackCache.clear();},close(){generation++;trackCache.clear();tracker?.close();tracker=null;loading=null;}};
}
