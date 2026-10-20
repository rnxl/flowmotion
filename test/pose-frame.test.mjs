import test from 'node:test';
import assert from 'node:assert/strict';
import { capturePoseFrame } from '../pose-frame.js';

const video = () => ({tagName:'VIDEO',videoWidth:1280,videoHeight:720,readyState:4,networkState:1,seeking:false,currentTime:0,paused:true,available:true});
const bitmap = () => ({closed:0,close(){this.closed++;}});
function environment(t,factory) {
  const previous={document:globalThis.document,createImageBitmap:globalThis.createImageBitmap};
  const canvases=[];
  globalThis.createImageBitmap=factory;
  globalThis.document={createElement(tag){
    assert.equal(tag,'canvas');
    const context={clearCount:0,drawCount:0,alpha:0,
      clearRect(){this.clearCount++;this.alpha=0;},
      drawImage(source){this.drawCount++;if(source.available!==false)this.alpha=255;},
      getImageData(){return {data:new Uint8ClampedArray([0,0,0,this.alpha])};},
    };
    const canvas={width:300,height:150,context,getContext:()=>context};canvases.push(canvas);return canvas;
  }};
  t.after(()=>{for(const[key,value]of Object.entries(previous)){if(value===undefined)delete globalThis[key];else globalThis[key]=value;}});
  return canvases;
}

test('ordinary capture uses one bounded bitmap without allocating a canvas or detaching the source',async t=>{
  const source=video(),image=bitmap();let calls=0;
  const canvases=environment(t,async(input,options)=>{calls++;assert.equal(input,source);assert.equal(options.resizeWidth,960);assert.equal(options.resizeHeight,540);return image;});
  const frame=await capturePoseFrame(source,960);
  assert.equal(frame.image,image);assert.equal(calls,1);assert.equal(canvases.length,0);assert.equal(image.closed,0);
});

test('a ready video decoder surface failure recovers through a reusable bounded canvas',async t=>{
  const source=video(),outputs=[];
  const canvases=environment(t,async input=>{if(input===source)throw new DOMException('Image source is not usable','InvalidStateError');const image=bitmap();outputs.push(image);return image;});
  const first=await capturePoseFrame(source,960),second=await capturePoseFrame(source,960,{canvas:first.canvas});
  assert.equal(canvases.length,1);assert.equal(first.canvas,second.canvas);assert.equal(first.canvas.width,960);assert.equal(first.canvas.height,540);
  assert.equal(first.canvas.context.clearCount,2);assert.equal(first.canvas.context.drawCount,2);assert.notEqual(first.image,second.image);
  assert.deepEqual(outputs.map(image=>image.closed),[0,0]);
});

test('security errors, seeking videos and undecoded sources do not bypass the original capture failure',async t=>{
  let kind='SecurityError';const source=video();
  const canvases=environment(t,async()=>{throw new DOMException('Capture rejected',kind);});
  await assert.rejects(capturePoseFrame(source,960),{name:'SecurityError'});
  kind='InvalidStateError';source.readyState=1;
  await assert.rejects(capturePoseFrame(source,960),error=>error.name===kind&&error.frameState.readyState===1);
  source.readyState=4;source.seeking=true;
  await assert.rejects(capturePoseFrame(source,960),error=>error.name===kind&&error.frameState.seeking);
  assert.equal(canvases.length,0);
});

test('a skipped canvas draw cannot reuse the previous opaque frame',async t=>{
  const source=video();let bitmapCount=0;
  environment(t,async input=>{if(input===source)throw new DOMException('Surface unavailable','InvalidStateError');bitmapCount++;return bitmap();});
  const first=await capturePoseFrame(source,960);source.available=false;source.currentTime=.5;
  await assert.rejects(capturePoseFrame(source,960,{canvas:first.canvas}),error=>error.name==='InvalidStateError'&&error.frameState.currentTime===.5&&error.frameState.attempts===4);
  assert.equal(bitmapCount,1);assert.equal(first.canvas.context.alpha,0);
  assert.equal(first.canvas.context.clearCount,5);
});

test('first-frame retries can recover after presentation without changing playback',async t=>{
  const source=video();source.available=false;let captures=0,presentations=0,cancelled=0;
  Object.defineProperty(source,'currentTime',{get:()=>0,set:()=>assert.fail('Capture must not seek')});
  source.play=source.pause=()=>assert.fail('Capture must not change playback');
  source.requestVideoFrameCallback=callback=>{presentations++;queueMicrotask(()=>{source.available=true;callback();});return 17;};
  source.cancelVideoFrameCallback=id=>{assert.equal(id,17);cancelled++;};
  const image=bitmap(),canvases=environment(t,async input=>{
    if(input===source){captures++;if(!source.available)throw new DOMException('No decoded surface','InvalidStateError');}
    return image;
  });
  assert.equal((await capturePoseFrame(source,960)).image,image);
  assert.equal(captures,2);assert.equal(presentations,1);assert.equal(cancelled,1);
  assert.equal(canvases.length,1);assert.equal(source.paused,true);
});

test('cancellation during a presentation wait removes the callback and stops retries',async t=>{
  const source=video(),abort=new AbortController();source.available=false;let captures=0,cancelled=0;
  source.requestVideoFrameCallback=()=>{queueMicrotask(()=>abort.abort());return 23;};
  source.cancelVideoFrameCallback=id=>{assert.equal(id,23);cancelled++;};
  environment(t,async()=>{captures++;throw new DOMException('No decoded surface','InvalidStateError');});
  await assert.rejects(capturePoseFrame(source,960,{signal:abort.signal}),{name:'AbortError'});
  assert.equal(captures,1);assert.equal(cancelled,1);
});

test('cancellation closes a bitmap that resolves after abort',async t=>{
  const source=video(),abort=new AbortController(),image=bitmap();let resolve;
  environment(t,()=>new Promise(done=>{resolve=done;}));
  const pending=capturePoseFrame(source,960,{signal:abort.signal});abort.abort();resolve(image);
  await assert.rejects(pending,{name:'AbortError'});assert.equal(image.closed,1);
});

test('compatibility browsers without createImageBitmap return a bounded canvas',async t=>{
  const source=video(),canvases=environment(t,undefined);
  const frame=await capturePoseFrame(source,960);
  assert.equal(frame.image,canvases[0]);assert.equal(frame.image.width,960);assert.equal(frame.image.height,540);
  assert.equal(frame.image.context.drawCount,1);
});
