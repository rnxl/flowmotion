import { alignedInferenceSize } from './pose-quality.js';

const check = signal => { if (signal?.aborted) throw new DOMException('Motion tracking was cancelled.', 'AbortError'); };
const frameState = video => ({ readyState:video.readyState,networkState:video.networkState,seeking:video.seeking,
  currentTime:video.currentTime,paused:video.paused,width:video.videoWidth,height:video.videoHeight });
const retryable = (source,error) => error.name === 'InvalidStateError' && source.tagName === 'VIDEO' && source.readyState >= 2 && !source.seeking;

function frameOpportunity(video, milliseconds, signal) {
  check(signal);
  return new Promise((resolve,reject)=>{
    let timer,callback,animation,finished=false;
    const finish=error=>{
      if(finished)return;finished=true;
      clearTimeout(timer);
      if(callback!==undefined)video.cancelVideoFrameCallback?.(callback);
      if(animation!==undefined)globalThis.cancelAnimationFrame?.(animation);
      signal?.removeEventListener('abort',abort);
      error?reject(error):resolve();
    };
    const abort=()=>finish(new DOMException('Motion tracking was cancelled.','AbortError'));
    signal?.addEventListener('abort',abort,{once:true});
    timer=setTimeout(()=>finish(),milliseconds);
    if(typeof video.requestVideoFrameCallback==='function')callback=video.requestVideoFrameCallback(()=>finish());
    else if(typeof requestAnimationFrame==='function')animation=requestAnimationFrame(()=>{animation=requestAnimationFrame(()=>finish());});
    if(signal?.aborted)abort();
  });
}

export function poseSourceSize(image) {
  const width = image.naturalWidth || image.videoWidth || image.width;
  const height = image.naturalHeight || image.videoHeight || image.height;
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) throw new Error('This file has no readable image dimensions.');
  return { width, height };
}

/** Copy a bounded inference frame without transferring the caller's media source. */
export async function capturePoseFrame(source, maxEdge, { signal, canvas } = {}) {
  check(signal);
  const original = poseSourceSize(source), scale = Math.min(1, maxEdge / Math.max(original.width, original.height));
  const size = alignedInferenceSize(original.width * scale, original.height * scale);
  const bitmapAvailable = typeof createImageBitmap === 'function';
  const retryDelays=[40,80,160];
  for(let attempt=0;attempt<=retryDelays.length;attempt++) {
    let image;
    try {
      check(signal);
      if (bitmapAvailable) {
        try {
          image = await createImageBitmap(source, { resizeWidth:size.width, resizeHeight:size.height, resizeQuality:'medium' });
        } catch (error) {
          check(signal);
          // A ready paused decoder surface can fail before its first presentation.
          if (!retryable(source,error)) throw error;
        }
      }
      if (!image) {
        check(signal);
        canvas ||= document.createElement('canvas');
        if (canvas.width !== size.width) canvas.width=size.width;
        if (canvas.height !== size.height) canvas.height=size.height;
        const context=canvas.getContext('2d',{willReadFrequently:true});
        if (!context) throw new Error('This browser could not copy the video frame.');
        context.clearRect(0,0,size.width,size.height);
        context.drawImage(source,0,0,size.width,size.height);
        if (source.tagName === 'VIDEO') {
          // drawImage can silently skip an unavailable frame. Do not submit an
          // empty canvas or reuse pixels left by the previous capture.
          const pixels=context.getImageData(0,0,size.width,size.height).data;
          let drawn=false;
          for(let i=3;i<pixels.length;i+=4)if(pixels[i]>0){drawn=true;break;}
          if (!drawn) throw new DOMException('The video frame is not available yet. Try playing the clip briefly, then animate again.','InvalidStateError');
        }
        image=bitmapAvailable ? await createImageBitmap(canvas) : canvas;
      }
      check(signal);
      return { image, size, canvas };
    } catch(error) {
      image?.close?.();
      check(signal);
      if(source.tagName==='VIDEO'&&error.name==='InvalidStateError')error.frameState={...frameState(source),attempts:attempt+1};
      if(!retryable(source,error)||attempt===retryDelays.length)throw error;
      // Wait at most 280 ms in total. Requesting presentation never changes time,
      // playback, or visibility; a perpetually unavailable frame still fails.
      await frameOpportunity(source,retryDelays[attempt],signal);
    }
  }
}
