import {validateInpaintInput} from './neural-inpaint-data.js';
const aborted=()=>new DOMException('AI texture generation was cancelled.','AbortError');
const failure=(message,code)=>Object.assign(new Error(message),{code});

/** One cancellable worker/session per generation. Uploaded pixels never leave this worker. */
export async function createNeuralInpainter({signal,onProgress,backend='auto'}={}) {
  if(signal?.aborted)throw aborted();
  if(!['auto','webgpu','wasm'].includes(backend))throw new Error('Choose auto, webgpu, or wasm for AI texture generation.');
  if(typeof Worker!=='function')throw failure('This browser cannot run the local AI texture worker.','NEURAL_UNSUPPORTED');
  const worker=new Worker(new URL('./neural-inpaint-worker.js',import.meta.url),{type:'module'});
  let closed=false,sequence=0,busy=false,info;
  const pending=new Map();
  function dispose(reason=failure('The AI texture session was closed.','NEURAL_CLOSED')){
    if(closed)return;closed=true;worker.terminate();signal?.removeEventListener('abort',abort);
    for(const request of pending.values()){request.cleanup();request.reject(reason);}pending.clear();
  }
  const abort=()=>dispose(aborted());signal?.addEventListener('abort',abort,{once:true});
  worker.onerror=event=>{event.preventDefault?.();dispose(failure(event.message||'The AI texture worker stopped unexpectedly.','NEURAL_WORKER_FAILED'));};
  worker.onmessageerror=()=>dispose(failure('The AI texture worker returned unreadable data.','NEURAL_WORKER_FAILED'));
  worker.onmessage=({data})=>{
    const request=pending.get(data.id);if(!request)return;
    if(data.type==='progress'){try{request.onProgress?.(data.progress);}catch(error){dispose(error);}return;}
    pending.delete(data.id);request.cleanup();
    if(data.type==='error')request.reject(failure(data.error.message,data.error.code));else request.resolve(data.result);
  };
  function request(action,payload,{operationSignal,progress=onProgress,transfer=[]}={}){
    if(closed)return Promise.reject(failure('The AI texture session was closed.','NEURAL_CLOSED'));
    if(operationSignal?.aborted){dispose(aborted());return Promise.reject(aborted());}
    const id=++sequence;
    return new Promise((resolve,reject)=>{
      const cancel=()=>dispose(aborted()),timer=setTimeout(()=>dispose(failure('AI texture processing timed out. Try again or use a smaller generation batch.','NEURAL_TIMEOUT')),action==='init'?600000:180000);
      const cleanup=()=>{clearTimeout(timer);operationSignal?.removeEventListener('abort',cancel);};
      pending.set(id,{resolve,reject,cleanup,onProgress:progress});operationSignal?.addEventListener('abort',cancel,{once:true});
      try{worker.postMessage({id,action,payload},transfer);}catch(error){dispose(error);}
    });
  }
  try{info=await request('init',{backend});if(signal?.aborted)throw aborted();}
  catch(error){dispose(error);throw error;}
  return {
    info,
    get closed(){return closed;},
    async inpaint(input){
      if(closed)throw failure('The AI texture session was closed.','NEURAL_CLOSED');
      if(busy)throw failure('The AI texture engine is already generating a patch.','NEURAL_BUSY');
      validateInpaintInput(input);
      if(input.signal?.aborted)throw aborted();
      busy=true;
      try{
        // Copy before transfer; callers retain their source pixels and masks.
        const pixels=new Uint8ClampedArray(input.pixels),mask=new Uint8Array(input.mask);
        const result=await request('inpaint',{pixels,mask,width:input.width,height:input.height},
          {operationSignal:input.signal,progress:input.onProgress||onProgress,transfer:[pixels.buffer,mask.buffer]});
        info.lastInferenceMs=result.inferenceMs;
        return result.pixels;
      }catch(error){dispose(error);throw error;}
      finally{busy=false;}
    },
    dispose,
  };
}
