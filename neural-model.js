export const LAMA_MODEL=Object.freeze({
  name:'LaMa',
  revision:'c3c0c9e468934d62e79c329e35d82dd09ff8c444',
  url:'https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e468934d62e79c329e35d82dd09ff8c444/lama_fp32.onnx',
  bytes:208044816,
  sha256:'1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6',
});
export const ORT_VERSION='1.26.0';
export const ORT_BASE=`https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const failure=message=>Object.assign(new Error(message),{code:'NEURAL_MODEL_INTEGRITY'});

export async function verifyModelBytes(bytes,model=LAMA_MODEL) {
  if(bytes.byteLength!==model.bytes)throw failure('The AI model download is incomplete. Try again.');
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
  if(hash!==model.sha256)throw failure('The AI model failed its integrity check. Try downloading it again.');
}

export async function loadNeuralModel({onProgress,model=LAMA_MODEL,cacheStorage=globalThis.caches,fetchImpl=globalThis.fetch}={}) {
  const report=(progress,message,extra={})=>onProgress?.({phase:'neural-loading',progress,message,...extra});
  let cache;
  try{cache=await cacheStorage?.open('flowmotion-neural-models-v1');}catch{/* Private browsing can disable persistent storage. */}
  const cached=await cache?.match(model.url).catch(()=>undefined);
  if(cached){
    report(.05,'Checking the cached AI texture model…');
    try{const bytes=new Uint8Array(await cached.arrayBuffer());await verifyModelBytes(bytes,model);return {bytes,cacheHit:true,cacheStored:true};}
    catch{await cache.delete(model.url).catch(()=>{});}
  }
  report(0,'Downloading the AI texture model (208 MB)…',{downloadedBytes:0,totalBytes:model.bytes});
  const response=await fetchImpl(model.url,{credentials:'omit',cache:'no-store'});
  if(!response.ok)throw Object.assign(new Error(`The AI model download failed (HTTP ${response.status}).`),{code:'NEURAL_MODEL_DOWNLOAD'});
  let bytes;
  if(response.body?.getReader){
    bytes=new Uint8Array(model.bytes);const reader=response.body.getReader();let offset=0,last=0;
    try{
      while(true){const{value,done}=await reader.read();if(done)break;
        if(offset+value.byteLength>bytes.length)throw failure('The AI model download has an unexpected size.');
        bytes.set(value,offset);offset+=value.byteLength;
        if(performance.now()-last>100||offset===model.bytes){last=performance.now();report(offset/model.bytes*.75,`Downloading AI texture model: ${Math.round(offset/model.bytes*100)}%`,{downloadedBytes:offset,totalBytes:model.bytes});}
      }
      if(offset!==model.bytes)throw failure('The AI model download is incomplete. Try again.');
    }catch(error){await reader.cancel().catch(()=>{});throw error;}
    finally{reader.releaseLock();}
  }else bytes=new Uint8Array(await response.arrayBuffer());
  report(.78,'Verifying the AI texture model…');
  await verifyModelBytes(bytes,model);
  let cacheStored=false;
  if(cache){try{await cache.put(model.url,new Response(bytes,{headers:{'Content-Type':'application/octet-stream','Content-Length':String(model.bytes)}}));cacheStored=true;}catch{/* Inference remains usable when the cache quota is full. */}}
  return {bytes,cacheHit:false,cacheStored};
}
