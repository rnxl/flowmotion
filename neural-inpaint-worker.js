import {LAMA_MODEL,ORT_BASE,ORT_VERSION,loadNeuralModel} from './neural-model.js';
import {makeInpaintTensors,mergeInpaintOutput} from './neural-inpaint-data.js';

let ort,session,info,busy=false;
const sendProgress=(id,progress)=>self.postMessage({id,type:'progress',progress});
async function initialize(id,backend) {
  const started=performance.now();
  sendProgress(id,{phase:'neural-loading',progress:0,message:'Loading the local AI texture runtime…'});
  ort=await import(ORT_BASE+'ort.webgpu.min.mjs');
  ort.env.logLevel='warning';ort.env.wasm.numThreads=1;ort.env.wasm.proxy=false;
  // ORT 1.26's native WebGPU build uses asyncify, not the older JSEP assets.
  ort.env.wasm.wasmPaths={mjs:ORT_BASE+'ort-wasm-simd-threaded.asyncify.mjs',wasm:ORT_BASE+'ort-wasm-simd-threaded.asyncify.wasm'};
  const loaded=await loadNeuralModel({onProgress:p=>sendProgress(id,p)});
  let provider=backend==='wasm'?'wasm':'webgpu',fallbackReason,gpuError;
  if(provider==='webgpu'&&!navigator.gpu){if(backend==='webgpu')throw new Error('WebGPU is unavailable in this browser.');provider='wasm';fallbackReason='WebGPU is unavailable.';}
  sendProgress(id,{phase:'neural-loading',progress:.85,message:`Preparing AI texture generation (${provider==='webgpu'?'GPU':'CPU'})…`});
  try{session=await ort.InferenceSession.create(loaded.bytes,{executionProviders:[provider],graphOptimizationLevel:'all'});}
  catch(error){
    if(backend!=='auto'||provider!=='webgpu')throw error;
    gpuError=error?.message||String(error);
    console.warn('LaMa WebGPU initialization failed:',gpuError);
    provider='wasm';fallbackReason='GPU initialization failed; using local CPU inference.';
    sendProgress(id,{phase:'neural-loading',progress:.88,message:fallbackReason,gpuError});
    session=await ort.InferenceSession.create(loaded.bytes,{executionProviders:['wasm'],graphOptimizationLevel:'all'});
  }
  if(!session.inputNames.includes('image')||!session.inputNames.includes('mask')||!session.outputNames.includes('output'))throw new Error('The AI model has unexpected input or output names.');
  info={model:LAMA_MODEL.name,modelRevision:LAMA_MODEL.revision,modelSHA256:LAMA_MODEL.sha256,modelBytes:LAMA_MODEL.bytes,
    runtimeVersion:ORT_VERSION,backend:provider,cacheHit:loaded.cacheHit,cacheStored:loaded.cacheStored,
    initializationMs:Math.round(performance.now()-started),...(fallbackReason?{fallbackReason}:{}),...(gpuError?{gpuError}:{})};
  sendProgress(id,{phase:'neural-loading',progress:1,message:'AI texture model ready.',backend:provider});
  return info;
}

async function inpaint(id,input) {
  if(!session)throw new Error('The AI texture model is not loaded.');
  const started=performance.now(),prepared=makeInpaintTensors(input);
  if(!prepared.maskedPixels)return {pixels:new Uint8ClampedArray(input.pixels),inferenceMs:0};
  const image=new ort.Tensor('float32',prepared.image,[1,3,512,512]),mask=new ort.Tensor('float32',prepared.mask,[1,1,512,512]);
  let outputs;
  sendProgress(id,{phase:'neural-inpainting',progress:0,message:'Generating missing texture with LaMa…',backend:info.backend});
  try{
    outputs=await session.run({image,mask});
    const output=outputs.output;
    const pixels=mergeInpaintOutput(input,output.data,output.dims),inferenceMs=Math.round(performance.now()-started);
    sendProgress(id,{phase:'neural-inpainting',progress:1,message:'AI texture patch generated.',backend:info.backend,inferenceMs});
    return {pixels,inferenceMs};
  }finally{image.dispose();mask.dispose();for(const value of Object.values(outputs||{}))value.dispose();}
}
self.onmessage=async({data:{id,action,payload}})=>{
  if(busy){self.postMessage({id,type:'error',error:{message:'The AI texture engine is busy.',code:'NEURAL_BUSY'}});return;}
  busy=true;
  try{
    const result=action==='init'?await initialize(id,payload.backend):action==='inpaint'?await inpaint(id,payload):null;
    if(!result)throw new Error('Unknown AI texture operation.');
    self.postMessage({id,type:'result',result},result.pixels?[result.pixels.buffer]:[]);
  }catch(error){self.postMessage({id,type:'error',error:{message:error?.message||String(error),code:error?.code||'NEURAL_INFERENCE_FAILED'}});}
  finally{busy=false;}
};
