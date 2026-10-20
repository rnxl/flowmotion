import {createPoseTracker} from './pose-tracker.js';
import {defaultRig, drawPuppet, interpolatePose} from './puppet.js';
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
  async function rigImage(image) { const t=await load(); return t.rigImage(image); }
  async function traceVideo(video,options={}) { const t=await load(); return t.traceVideo(video,{...options,onProgress:options.onProgress||onProgress}); }
  function renderFrame(ctx,{image,rig,pose,width,height,background='dark',video,cutout}) {
    ctx.clearRect(0,0,width,height);
    ctx.fillStyle=background==='green'?'#00ed72':background==='light'?'#ece9e6':'#17171f'; ctx.fillRect(0,0,width,height);
    if(background==='reference' && video?.readyState>=2)cover(ctx,video,width,height);
    drawPuppet(ctx,{image,cutout,rig:normalizedRig(rig).landmarks,pose,width,height});
  }
  async function exportVideo({image,rig,video,track,width=854,height=480,background='dark',onProgress:progress,signal}) {
    const cb=progress||onProgress;
    if(!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) throw new Error('This browser cannot export canvas video. Use a current Chrome or Edge browser.');
    if (!track?.frames?.length) throw new Error('Track a reference video before exporting.');
    const mimeType=['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm','video/mp4'].find(t=>MediaRecorder.isTypeSupported(t));
    if(!mimeType)throw new Error('Your browser has no supported video encoder. Try Chrome or Edge.');
    width=Math.max(2,Math.round(width/2)*2);height=Math.max(2,Math.round(height/2)*2);
    const output=canvas(width,height),ctx=output.getContext('2d',{alpha:false}),cutout=prepareCutout(image,normalizedRig(rig));
    const duration=Math.min(track.duration,Number.isFinite(video.duration)?video.duration:track.duration);
    if(!(duration>0))throw new Error('The reference video has no usable duration.');
    const originalMuted=video.muted,originalTime=video.currentTime,originalRate=video.playbackRate;
    let stream,recorder,timer,visibilityHandler,abortHandler;
    const chunks=[];
    const restore=()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',visibilityHandler);signal?.removeEventListener('abort',abortHandler);stream?.getTracks().forEach(t=>t.stop());video.pause();video.muted=originalMuted;video.playbackRate=originalRate;video.currentTime=Math.min(originalTime,video.duration||0);};
    try {
      report(cb,'exporting',0,'Rendering your animation. Keep this tab open.');
      video.pause();video.muted=true;video.playbackRate=1;
      if(video.currentTime!==0)await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(new Error('The video could not seek to its start.')),10000);video.addEventListener('seeked',()=>{clearTimeout(timeout);resolve();},{once:true});video.currentTime=0;});
      renderFrame(ctx,{image,rig,pose:poseAt(track,0),width,height,background,video,cutout});
      stream=output.captureStream(24);
      recorder=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:height>=720?5_000_000:3_000_000});
      return await new Promise((resolve,reject)=>{
        let finished=false,errorValue;
        const stop=(error)=>{if(finished)return;finished=true;errorValue=error;clearTimeout(timer);video.pause();if(recorder.state!=='inactive')recorder.stop();else{restore();reject(error||new Error('Video recording did not start.'));}};
        visibilityHandler=()=>{if(document.hidden)stop(new Error('Export paused because this tab was hidden. Keep the app visible and try again.'));};
        abortHandler=()=>stop(new DOMException('Export cancelled','AbortError'));
        document.addEventListener('visibilitychange',visibilityHandler);signal?.addEventListener('abort',abortHandler,{once:true});
        recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
        recorder.onerror=e=>stop(e.error||new Error('The browser could not encode this video.'));
        recorder.onstop=()=>{
          restore();
          if(errorValue){reject(errorValue);return;}
          const blob=new Blob(chunks,{type:mimeType});
          if(!blob.size){reject(new Error('The browser produced an empty video. Please try again.'));return;}
          report(cb,'complete',1,'Your animation is ready.');resolve({blob,url:URL.createObjectURL(blob),mimeType,width,height,duration});
        };
        if(signal?.aborted){restore();reject(new DOMException('Export cancelled','AbortError'));return;}
        recorder.start(250);
        let lastMediaTime=0,lastProgressAt=performance.now();
        const render=()=>{
          if(finished)return;
          const time=Math.min(video.currentTime,duration);
          if(time>lastMediaTime+.001){lastMediaTime=time;lastProgressAt=performance.now();}
          if(performance.now()-lastProgressAt>10000){stop(new Error('Video playback stalled. Try a shorter MP4 or WebM clip.'));return;}
          renderFrame(ctx,{image,rig,pose:poseAt(track,time),width,height,background,video,cutout});
          report(cb,'exporting',time/duration,'Rendering your animation. Keep this tab open.');
          if(time>=duration || (video.ended && time>.1)){stop();return;}
          timer=setTimeout(render,1000/24);
        };
        video.play().then(render).catch(error=>stop(new Error('The reference video could not play: '+error.message)));
      });
    } catch(error){restore();throw error;}
  }
  return {load,rigImage,traceVideo,renderFrame,exportVideo,close(){tracker?.close();tracker=null;loading=null;}};
}
