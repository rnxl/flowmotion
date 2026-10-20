import {createPoseTracker} from './pose-tracker.js';
import {defaultRig, drawPuppet, interpolatePose} from './puppet.js';
import {encodeCanvasMp4, seekVideoFrame} from './mp4-export.js';
export {defaultRig};

function report(callback, phase, progress, message) {
  callback?.({phase, progress: Math.max(0,Math.min(1,progress)), message});
}
function canvas(width,height) {
  const c = document.createElement('canvas'); c.width=width; c.height=height; return c;
}
function sourceSize(image) { return {width:image.naturalWidth || image.videoWidth || image.width, height:image.naturalHeight || image.videoHeight || image.height}; }
function normalizedRig(rig) { return Array.isArray(rig) ? {landmarks:rig} : rig; }

/** Apply the optional pose segmentation mask entirely on the user's device. */
export function prepareCutout(image, rig) {
  const {width,height}=sourceSize(image), c=canvas(width,height), ctx=c.getContext('2d');
  ctx.drawImage(image,0,0,width,height);
  const mask=rig?.mask;
  if (!mask?.data || !mask.width || !mask.height) return c;
  const m=canvas(mask.width,mask.height), mx=m.getContext('2d'), pixels=mx.createImageData(mask.width,mask.height);
  const float = mask.data instanceof Float32Array || mask.data instanceof Float64Array;
  for (let i=0;i<mask.data.length;i++) {
    const confidence=float ? mask.data[i] : mask.data[i]/255;
    // A small feather removes uncertain background without jagged mask edges.
    pixels.data[i*4+3]=Math.round(Math.max(0,Math.min(1,(confidence-.25)/.5))*255);
  }
  mx.putImageData(pixels,0,0);
  ctx.globalCompositeOperation='destination-in'; ctx.drawImage(m,0,0,width,height); ctx.globalCompositeOperation='source-over';
  return c;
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
  let tracker, loading;
  async function load() {
    if(tracker)return tracker;
    if(!loading) loading=createPoseTracker({onProgress}).then(value=>(tracker=value)).catch(error=>{loading=null;throw error;});
    return loading;
  }
  async function rigImage(image,options={}) { const t=await load(); return t.rigImage(image,{...options,onProgress:options.onProgress||onProgress}); }
  async function traceVideo(video,options={}) { const t=await load(); return t.traceVideo(video,{...options,onProgress:options.onProgress||onProgress}); }
  function renderFrame(ctx,{image,rig,pose,width,height,background='dark',video,cutout}) {
    ctx.clearRect(0,0,width,height);
    ctx.fillStyle=background==='green'?'#00ed72':background==='light'?'#ece9e6':'#17171f'; ctx.fillRect(0,0,width,height);
    if(background==='reference' && video?.readyState>=2)cover(ctx,video,width,height);
    drawPuppet(ctx,{image,cutout,rig:normalizedRig(rig).landmarks,pose,width,height});
  }
  async function exportVideo({image,rig,video,track,width=854,height=480,fps=24,background='dark',onProgress:progress,signal}) {
    const cb=progress||onProgress;
    if(signal?.aborted)throw new DOMException('Export cancelled','AbortError');
    if (!track?.frames?.length) throw new Error('Track a reference video before exporting.');
    if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)throw new Error('Choose a valid output resolution.');
    width=Math.max(2,Math.round(width/2)*2);height=Math.max(2,Math.round(height/2)*2);
    const output=canvas(width,height),ctx=output.getContext('2d',{alpha:false}),cutout=prepareCutout(image,normalizedRig(rig));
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
          renderFrame(ctx,{image,rig,pose:poseAt(track,time),width,height,background,video,cutout});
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
  return {load,rigImage,traceVideo,renderFrame,exportVideo,close(){tracker?.close();tracker=null;loading=null;}};
}
