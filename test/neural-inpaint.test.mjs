import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {makeInpaintTensors,mergeInpaintOutput,validateInpaintInput} from '../neural-inpaint-data.js';
import {LAMA_MODEL,ORT_BASE,ORT_VERSION,loadNeuralModel,verifyModelBytes} from '../neural-model.js';
import {createNeuralInpainter} from '../neural-inpaint.js';
const area=512*512;
const input=()=>({width:512,height:512,pixels:new Uint8ClampedArray(area*4).fill(35),mask:new Uint8Array(area)});

test('LaMa inputs are planar RGB zero-to-one with binary missing-region mask',()=>{
  const patch=input();patch.pixels.set([255,128,0,99],4);patch.mask[1]=1;
  const tensors=makeInpaintTensors(patch);
  assert.equal(tensors.image[1],1);assert.ok(Math.abs(tensors.image[area+1]-128/255)<1e-7);
  assert.equal(tensors.image[area*2+1],0);assert.equal(tensors.mask[1],1);assert.equal(tensors.maskedPixels,1);
});
test('model output uses published zero-to-255 scale, preserves visible pixels and fills missing alpha',()=>{
  const patch=input();patch.mask[1]=1;const output=new Float32Array(area*3).fill(.5);
  output[1]=.4;output[area+1]=128.4;output[area*2+1]=254.8;
  const result=mergeInpaintOutput(patch,output,[1,3,512,512]);
  assert.deepEqual([...result.slice(0,8)],[35,35,35,35,0,128,255,255]);
  assert.equal(patch.pixels[7],35);
});
test('invalid dimensions, masks, completely missing input and nonfinite predictions fail clearly',()=>{
  const patch=input();
  assert.throws(()=>validateInpaintInput({...patch,width:256}),{code:'NEURAL_INPUT_INVALID'});
  patch.mask[0]=255;assert.throws(()=>validateInpaintInput(patch),{code:'NEURAL_INPUT_INVALID'});
  patch.mask.fill(1);assert.throws(()=>validateInpaintInput(patch),{code:'NEURAL_INPUT_INVALID'});
  patch.mask.fill(0);patch.mask[0]=1;
  const output=new Float32Array(area*3);output[area+2]=NaN;
  assert.throws(()=>mergeInpaintOutput(patch,output,[1,3,512,512]),{code:'NEURAL_OUTPUT_INVALID'});
});

async function smallModel(){
  const bytes=new Uint8Array([1,2,3,4,5,6,7,8]);
  const sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
  return {bytes,model:{url:'https://model.test/pinned.onnx',bytes:bytes.length,sha256}};
}
test('model integrity checks exact byte length and digest',async()=>{
  const {bytes,model}=await smallModel();await verifyModelBytes(bytes,model);
  await assert.rejects(verifyModelBytes(bytes.slice(1),model),{code:'NEURAL_MODEL_INTEGRITY'});
  const changed=bytes.slice();changed[0]^=1;await assert.rejects(verifyModelBytes(changed,model),{code:'NEURAL_MODEL_INTEGRITY'});
});
test('verified cached model avoids network; corrupt cache is removed and repaired from verified download',async()=>{
  const {bytes,model}=await smallModel();let stored=bytes,fetches=0,deletes=0,puts=0;
  const cache={match:async()=>new Response(stored),delete:async()=>{deletes++;},put:async(_key,response)=>{puts++;stored=new Uint8Array(await response.arrayBuffer());}};
  const options={model,cacheStorage:{open:async()=>cache},fetchImpl:async()=>{fetches++;return new Response(bytes);}};
  assert.equal((await loadNeuralModel(options)).cacheHit,true);assert.equal(fetches,0);
  stored=bytes.slice();stored[0]=55;
  const repaired=await loadNeuralModel(options);assert.equal(repaired.cacheHit,false);assert.equal(repaired.cacheStored,true);
  assert.equal(fetches,1);assert.equal(deletes,1);assert.equal(puts,1);assert.deepEqual(stored,bytes);
});
test('failed integrity is never cached and storage denial does not prevent verified inference',async()=>{
  const {bytes,model}=await smallModel();let puts=0;
  const cacheStorage={open:async()=>({match:async()=>undefined,put:async()=>{puts++;throw new Error('Quota');}})};
  await assert.rejects(loadNeuralModel({model,cacheStorage,fetchImpl:async()=>new Response(new Uint8Array(bytes.length))}),{code:'NEURAL_MODEL_INTEGRITY'});
  assert.equal(puts,0);
  const result=await loadNeuralModel({model,cacheStorage,fetchImpl:async()=>new Response(bytes)});
  assert.equal(result.cacheStored,false);assert.deepEqual(result.bytes,bytes);
});
test('unreadable cache is replaced and oversized network streams are cancelled',async()=>{
  const {bytes,model}=await smallModel();let deletes=0,cancelled=false;
  const cacheStorage={open:async()=>({match:async()=>({arrayBuffer:async()=>{throw new Error('Cache read failure');}}),delete:async()=>{deletes++;},put:async()=>{}})};
  const recovered=await loadNeuralModel({model,cacheStorage,fetchImpl:async()=>new Response(bytes)});
  assert.deepEqual(recovered.bytes,bytes);assert.equal(deletes,1);
  const stream=new ReadableStream({start(controller){controller.enqueue(new Uint8Array(bytes.length+1));},cancel(){cancelled=true;}});
  await assert.rejects(loadNeuralModel({model,cacheStorage:null,fetchImpl:async()=>new Response(stream)}),{code:'NEURAL_MODEL_INTEGRITY'});
  assert.equal(cancelled,true);
});
test('pinned native WebGPU runtime uses its matching asyncify loader and wasm asset',async()=>{
  const manifest=JSON.parse(await readFile(new URL('../vendor/neural/manifest.json',import.meta.url),'utf8'));
  const worker=await readFile(new URL('../neural-inpaint-worker.js',import.meta.url),'utf8');
  assert.equal(manifest.runtimeVersion,ORT_VERSION);
  const files=manifest.runtimeAssets.map(asset=>asset.file);
  assert.deepEqual(files,['ort.webgpu.min.mjs','ort-wasm-simd-threaded.asyncify.mjs','ort-wasm-simd-threaded.asyncify.wasm']);
  for(const asset of manifest.runtimeAssets){
    assert.equal(asset.url,ORT_BASE+asset.file);assert.match(asset.sha256,/^[a-f0-9]{64}$/);assert.ok(asset.bytes>0);
    assert.ok(worker.includes("ORT_BASE+'"+asset.file+"'"),`Worker loads the recorded ${asset.file}`);
  }
  assert.doesNotMatch(worker,/ort-wasm[^'"]*\.jsep/);
  assert.equal(manifest.model.url,LAMA_MODEL.url);assert.equal(manifest.model.sha256,LAMA_MODEL.sha256);assert.equal(manifest.model.bytes,LAMA_MODEL.bytes);
  for(const file of manifest.licenseFiles){
    const content=await readFile(new URL('../vendor/neural/'+file.file,import.meta.url));
    const actual=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',content)),value=>value.toString(16).padStart(2,'0')).join('');
    assert.equal(actual,file.sha256,`${file.file} is recorded accurately`);
  }
});

function mockWorker(t,{holdInit=false,holdInference=false}={}){
  const original=globalThis.Worker,workers=[];
  globalThis.Worker=class {
    constructor(url,options){assert.match(url.pathname,/neural-inpaint-worker.js$/);assert.equal(options.type,'module');this.messages=[];this.terminated=0;workers.push(this);}
    postMessage(message,transfer){this.messages.push({message,transfer});if(message.action==='init'&&!holdInit)queueMicrotask(()=>this.onmessage({data:{id:message.id,type:'result',result:{backend:'webgpu'}}}));else if(message.action==='inpaint'&&!holdInference)queueMicrotask(()=>this.onmessage({data:{id:message.id,type:'result',result:{pixels:message.payload.pixels,inferenceMs:10}}}));}
    terminate(){this.terminated++;}
  };
  t.after(()=>{if(original===undefined)delete globalThis.Worker;else globalThis.Worker=original;});
  return workers;
}
test('one neural worker/session serves multiple patches without transferring caller buffers',async t=>{
  const workers=mockWorker(t),painter=await createNeuralInpainter();const patch=input();patch.mask[0]=1;
  try{
    const first=await painter.inpaint(patch),second=await painter.inpaint(patch);
    assert.equal(workers.length,1);assert.equal(workers[0].messages.length,3);assert.notEqual(first,patch.pixels);assert.notEqual(first,second);
    const sent=workers[0].messages[1];assert.notEqual(sent.transfer[0],patch.pixels.buffer);assert.notEqual(sent.transfer[1],patch.mask.buffer);
    assert.equal(patch.pixels.length,area*4);assert.equal(painter.info.lastInferenceMs,10);
  }finally{painter.dispose();}
  assert.equal(workers[0].terminated,1);
});
test('cancelling initialization or inference terminates the worker immediately',async t=>{
  const workers=mockWorker(t,{holdInit:true}),abort=new AbortController();
  const pending=createNeuralInpainter({signal:abort.signal});abort.abort();
  await assert.rejects(pending,{name:'AbortError'});assert.equal(workers[0].terminated,1);
});
test('pending inference rejects on cancellation and does not accept concurrent patches',async t=>{
  const workers=mockWorker(t,{holdInference:true}),painter=await createNeuralInpainter(),abort=new AbortController(),patch=input();patch.mask[0]=1;
  const pending=painter.inpaint({...patch,signal:abort.signal});
  await assert.rejects(painter.inpaint(patch),{code:'NEURAL_BUSY'});abort.abort();
  await assert.rejects(pending,{name:'AbortError'});assert.equal(workers[0].terminated,1);assert.equal(painter.closed,true);
});
