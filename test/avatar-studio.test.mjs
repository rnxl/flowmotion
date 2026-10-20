import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Exercise the controller with deterministic loaders and a small DOM. Actual
// WebGL pixels and MP4 encoding are covered by the browser QA and encoder tests.
const source = (await readFile(new URL('../avatar-studio.js', import.meta.url), 'utf8'))
  .replace("import { encodeCanvasMp4 } from './mp4-export.js';", 'const encodeCanvasMp4 = (...args) => globalThis.__avatarTest.encode(...args);')
  .replace("import('./avatar-renderer.js')", 'Promise.resolve(globalThis.__avatarTest.renderer)')
  .replace("import('./avatar-motion.js')", 'Promise.resolve(globalThis.__avatarTest.motion)')
  .replace("import('./image-avatar.js')", 'Promise.resolve(globalThis.__avatarTest.builder)')
  .replace("import('./avatar-export.js')", 'Promise.resolve(globalThis.__avatarTest.exporter)');
const { createAvatarStudio } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; }
class Element extends EventTarget {
  constructor() {
    super(); this.value=''; this.textContent=''; this.hidden=false; this.disabled=false; this.checked=false;
    this.dataset={}; this.files=[]; this.width=640; this.height=480; this.attributes={};
    this.classList={ add() {}, remove() {} };
  }
  setAttribute(key,value) { this.attributes[key]=value; }
  removeAttribute(key) { delete this.attributes[key]; if(key==='src')this.src=''; }
  querySelector() { return this.option; }
  getBoundingClientRect() { return { width:640, height:480 }; }
  getContext() { return { drawImage() {} }; }
  click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
  remove() {}
}
function vector(x=0,y=0,z=0) { return {x,y,z,clone(){return vector(this.x,this.y,this.z);},copy(other){Object.assign(this,{x:other.x,y:other.y,z:other.z});return this;}}; }
function avatar(name) { return { name, disposed:false, dispose(){this.disposed=true;} }; }
function harness() {
  const ids=['image-source-group','avatar-source-group','avatar-preview-panel','avatar-input','avatar-drop','avatar-choose','avatar-change','avatar-remove','avatar-idle','avatar-file','avatar-name','avatar-status','avatar-cancel-load','avatar-canvas','avatar-viewport','avatar-empty','avatar-play','avatar-scrubber','avatar-time','avatar-preview-note','background','background-hint','avatar-photo-group','avatar-model-group','avatar-photo-input','avatar-photo-drop','avatar-photo-choose','avatar-photo-change','avatar-photo-remove','avatar-photo-idle','avatar-photo-preview','avatar-photo-image','avatar-photo-name','avatar-rebuild','avatar-neural','avatar-neural-hint','avatar-download','avatar-build-progress','avatar-empty-hint','avatar-preview-tag'];
  const elements=Object.fromEntries(ids.map(id=>[id,new Element()]));
  elements.background.value='dark'; elements.background.option=new Element();
  elements['avatar-neural'].checked=true;
  const modes=['image','avatar'].map(value=>Object.assign(new Element(),{value}));
  const sources=['image','model'].map(value=>Object.assign(new Element(),{value}));
  const views=['front','side','back','orbit'].map(value=>{const element=new Element();element.dataset.avatarView=value;return element;});
  const document=Object.assign(new EventTarget(),{hidden:false,body:{append(){}},querySelector:selector=>elements[selector.slice(1)],querySelectorAll:selector=>selector.includes('character-mode')?modes:selector.includes('avatar-source')?sources:views,createElement:()=>new Element()});
  const old={};
  for(const key of ['document','Image','ResizeObserver','IntersectionObserver','requestAnimationFrame','cancelAnimationFrame','__avatarTest']) old[key]=globalThis[key];
  const frames=new Map(); let nextFrame=0;
  Object.assign(globalThis,{document,Image:class{
    naturalWidth=800;naturalHeight=1200;
    set src(value){this._src=value;if(value)queueMicrotask(()=>this.onload?.());}get src(){return this._src;}
  },ResizeObserver:class{observe(){}disconnect(){}},IntersectionObserver:class{observe(){}disconnect(){}},requestAnimationFrame:callback=>{frames.set(++nextFrame,callback);return nextFrame;},cancelAnimationFrame:id=>frames.delete(id)});
  const requests=[], builds=[], detections=[], poses=[], errors=[], changes=[];
  let stage;
  const api={
    renderer:{
      loadAvatar(file,{signal}) { const pending=deferred();requests.push({file,signal,...pending});return pending.promise; },
      createAvatarStage(canvas) {
        const camera={position:vector(1,2,3),quaternion:vector(),zoom:1,near:.1,far:100,updateProjectionMatrix(){}};
        const controls=Object.assign(new EventTarget(),{target:vector(),enabled:true,update(){}});
        return stage={canvas,camera,controls,fitDistance:5,render(){},setAvatar(value){this.avatar=value;},setBackground(value){this.background=value;},setView(value){this.view=value;},resize(w,h){canvas.width=w;canvas.height=h;camera.position.copy(vector(0,0,this.fitDistance));controls.target.copy(vector());},dispose(){this.disposed=true;}};
      },
    },
    motion:{createAvatarMotion(model,track){return {duration:track.duration,apply:time=>poses.push({model:model.name,time}),reset(){}};}},
    builder:{createImageAvatar(image,options){const pending=deferred();builds.push({image,options,...pending});return pending.promise;}},
    exporter:{async exportAvatarGLB(){return new Blob(['glb'],{type:'model/gltf-binary'});}},
    async detect(image,options){detections.push({image,options});return {landmarks:[]};},
    async encode({renderFrame,signal}) { for(const time of [0,.5,1]) { if(signal.aborted) throw new DOMException('Cancelled','AbortError');await renderFrame(time); } return {blob:new Blob(['test'],{type:'video/mp4'}),mimeType:'video/mp4',duration:1.5,fps:24}; },
  };
  globalThis.__avatarTest=api;
  const controller=createAvatarStudio({detectImage:(...args)=>api.detect(...args),onChange:change=>changes.push(change),onError:error=>errors.push(error)});
  const emit=(id,type)=>elements[id].dispatchEvent(new Event(type));
  const chooseMode=value=>{for(const radio of modes)radio.checked=radio.value===value;modes.find(radio=>radio.value===value).dispatchEvent(new Event('change'));};
  const chooseSource=value=>{for(const radio of sources)radio.checked=radio.value===value;sources.find(radio=>radio.value===value).dispatchEvent(new Event('change'));};
  const upload=name=>{chooseSource('model');elements['avatar-input'].files=[{name,size:1}];emit('avatar-input','change');};
  const uploadPhoto=name=>{chooseSource('image');const file=new Blob(['photo'],{type:'image/png'});file.name=name;elements['avatar-photo-input'].files=[file];emit('avatar-photo-input','change');};
  return {controller,elements,modes,sources,views,requests,builds,detections,poses,errors,changes,api,frames,get stage(){return stage;},emit,chooseMode,chooseSource,upload,uploadPhoto,
    cleanup(){controller.dispose();for(const [key,value]of Object.entries(old)){if(value===undefined)delete globalThis[key];else globalThis[key]=value;}}};
}

test('only the latest loaded avatar commits; failed replacement retains the current character', async()=>{
  const h=harness();
  try {
    assert.equal(h.changes.length,0,'startup notification must be deferred');
    h.chooseMode('avatar');h.upload('first.vrm');await flush();
    h.upload('second.vrm');await flush();
    assert.equal(h.requests[0].signal.aborted,true);
    const first=avatar('First'),second=avatar('Second');
    h.requests[1].resolve(second);await flush();
    h.requests[0].resolve(first);await flush();
    assert.equal(h.controller.name,'Second');assert.equal(first.disposed,true);assert.equal(h.controller.ready,true);
    h.upload('broken.glb');await flush();h.requests[2].reject(new Error('Invalid skeleton'));await flush();
    assert.equal(h.controller.name,'Second');assert.equal(h.controller.ready,true);assert.equal(h.controller.loading,false);
    assert.equal(second.disposed,false);assert.match(h.errors.at(-1).message,/skeleton/);
  } finally {h.cleanup();}
});

test('cancelling a replacement keeps the old model and disposes late success',async()=>{
  const h=harness();
  try{
    h.chooseMode('avatar');h.upload('original.vrm');await flush();const original=avatar('Original');h.requests[0].resolve(original);await flush();
    h.upload('next.glb');await flush();h.emit('avatar-cancel-load','click');
    assert.equal(h.controller.loading,false);assert.equal(h.controller.ready,true);assert.equal(h.requests[1].signal.aborted,true);
    const late=avatar('Late');h.requests[1].resolve(late);await flush();assert.equal(late.disposed,true);assert.equal(h.controller.name,'Original');
    h.controller.setBusy(true);h.chooseMode('image');h.upload('blocked.glb');await flush();
    assert.equal(h.controller.mode,'avatar');assert.equal(h.requests.length,2);
  }finally{h.cleanup();}
});

test('scrubbing and export are deterministic; export restores camera, size and preview time',async()=>{
  const h=harness();let result;
  try{
    h.chooseMode('avatar');h.upload('person.glb');await flush();h.requests[0].resolve(avatar('Person'));await flush();
    const track={duration:1.5,frames:[{}]};await h.controller.setTrack(track);
    h.elements['avatar-scrubber'].value='0.75';h.emit('avatar-scrubber','input');
    assert.equal(h.poses.at(-1).time,.75);
    h.stage.camera.position.copy(vector(2,3,4));const previousChanges=h.changes.length;
    const encode=h.api.encode;let exportPosition;
    h.api.encode=async options=>{exportPosition=h.stage.camera.position.clone();return encode(options);};
    result=await h.controller.exportVideo({track,width:480,height:720,background:'light'});
    assert.equal(result.mimeType,'video/mp4');assert.equal(result.width,480);assert.equal(result.height,720);
    assert.equal(h.elements['avatar-canvas'].width,640);assert.equal(h.elements['avatar-canvas'].height,480);
    assert.equal(h.stage.camera.position.x,2);assert.equal(h.stage.camera.position.y,3);assert.equal(h.stage.camera.position.z,4);
    assert.deepEqual([exportPosition.x,exportPosition.y,exportPosition.z],[2,3,4],'portrait export does not shrink a character that already fits');
    assert.equal(h.elements['avatar-scrubber'].value,'0.75');assert.equal(h.poses.at(-1).time,.75);
    assert.equal(h.changes.length,previousChanges,'preview/export must not reset the app output through onChange');
    assert.equal(h.frames.size,0);
  }finally{if(result?.url)URL.revokeObjectURL(result.url);h.cleanup();}
});

test('export backs away only by the geometry fit distance and preserves the chosen view direction',async()=>{
  const h=harness();let result;
  try{
    h.chooseMode('avatar');h.upload('person.glb');await flush();h.requests[0].resolve(avatar('Person'));await flush();
    h.stage.camera.position.copy(vector(2,3,4));h.stage.fitDistance=10;
    const encode=h.api.encode;let exportPosition;
    h.api.encode=async options=>{exportPosition=h.stage.camera.position.clone();return encode(options);};
    result=await h.controller.exportVideo({track:{duration:1.5,frames:[{}]},width:480,height:720});
    assert.ok(Math.abs(Math.hypot(exportPosition.x,exportPosition.y,exportPosition.z)-10)<1e-10);
    assert.ok(Math.abs(exportPosition.x/exportPosition.z-.5)<1e-10);
    assert.ok(Math.abs(exportPosition.y/exportPosition.z-.75)<1e-10);
    assert.deepEqual([h.stage.camera.position.x,h.stage.camera.position.y,h.stage.camera.position.z],[2,3,4]);
  }finally{if(result?.url)URL.revokeObjectURL(result.url);h.cleanup();}
});

test('aborted export restores the preview and a disposed loader cannot commit',async()=>{
  const h=harness();
  try{
    h.chooseMode('avatar');h.upload('person.glb');await flush();h.requests[0].resolve(avatar('Person'));await flush();
    const hold=deferred();h.api.encode=async({signal})=>{await hold.promise;if(signal.aborted)throw new DOMException('Cancelled','AbortError');throw new Error('Unexpected success');};
    const abort=new AbortController();const pending=h.controller.exportVideo({track:{duration:1.5,frames:[{}]},width:480,height:720,signal:abort.signal});await flush();
    assert.equal(h.elements['avatar-play'].disabled,true);assert.equal(h.elements['avatar-input'].disabled,true);
    abort.abort();hold.resolve();await assert.rejects(pending,{name:'AbortError'});
    assert.equal(h.elements['avatar-canvas'].width,640);assert.equal(h.elements['avatar-input'].disabled,false);
    h.upload('late.vrm');await flush();h.controller.dispose();const late=avatar('Late');h.requests[1].resolve(late);await flush();assert.equal(late.disposed,true);
  }finally{h.cleanup();}
});

test('3D image is the default source; photo and model slots retain their own successful characters',async()=>{
  const h=harness();
  try{
    h.chooseMode('avatar');assert.equal(h.controller.sourceKind,'image');assert.equal(h.controller.ready,false);
    h.uploadPhoto('person.png');await flush();
    assert.equal(h.detections.length,1);assert.equal(h.builds.length,1);assert.equal(h.controller.loading,true);
    const generated=avatar('From photo');h.builds[0].resolve(generated);await flush();
    assert.equal(h.controller.ready,true);assert.equal(h.elements['avatar-photo-name'].textContent,'person.png');
    assert.equal(h.elements['avatar-preview-tag'].textContent,'Estimated 3D');
    h.chooseSource('model');assert.equal(h.controller.ready,false);assert.equal(h.stage.avatar,null);
    h.upload('existing.glb');await flush();const existing=avatar('Existing');h.requests[0].resolve(existing);await flush();
    h.chooseSource('image');assert.equal(h.controller.name,'From photo');assert.equal(h.stage.avatar,generated);
    assert.equal(existing.disposed,false);assert.equal(generated.disposed,false);
    h.emit('avatar-photo-remove','click');assert.equal(generated.disposed,true);assert.equal(h.controller.ready,false);
    h.chooseSource('model');assert.equal(h.controller.name,'Existing');assert.equal(h.controller.ready,true);
  }finally{h.cleanup();}
});

test('late photo builds cannot replace newer images; failed builds leave the prior thumbnail and model paired',async()=>{
  const h=harness();
  try{
    h.chooseMode('avatar');h.uploadPhoto('first.png');await flush();
    h.uploadPhoto('second.png');await flush();assert.equal(h.builds[0].options.signal.aborted,true);
    const second=avatar('Second');h.builds[1].resolve(second);await flush();
    const first=avatar('First');h.builds[0].resolve(first);await flush();
    assert.equal(first.disposed,true);assert.equal(h.controller.name,'Second');
    h.uploadPhoto('third.png');await flush();h.builds[2].reject(new Error('Overlapping limbs'));await flush();
    assert.equal(h.controller.name,'Second');assert.equal(h.elements['avatar-photo-name'].textContent,'second.png');
    assert.equal(h.controller.ready,true);assert.equal(h.controller.loading,false);assert.equal(second.disposed,false);
    const url=h.elements['avatar-photo-image'].src;
    h.emit('avatar-rebuild','click');await flush();assert.equal(h.detections.length,3,'regeneration reuses this image’s detected joints');
    h.builds[3].resolve(avatar('Rebuilt'));await flush();
    assert.equal(h.controller.name,'Rebuilt');assert.equal(h.elements['avatar-photo-image'].src,url);
    assert.equal(second.disposed,true);
  }finally{h.cleanup();}
});

test('switching source aborts detection before a stale photo can reach the builder',async()=>{
  const h=harness();
  try{
    const detection=deferred();let detectorSignal;
    h.api.detect=(image,{signal})=>{detectorSignal=signal;return detection.promise;};
    h.chooseMode('avatar');h.uploadPhoto('person.png');await flush();
    h.chooseSource('model');assert.equal(detectorSignal.aborted,true);assert.equal(h.controller.loading,false);
    detection.resolve({landmarks:[]});await flush();
    assert.equal(h.builds.length,0);assert.equal(h.controller.sourceKind,'model');assert.equal(h.controller.ready,false);
  }finally{h.cleanup();}
});

test('GLB cancellation holds the readiness lock until the exporter has restored the character',async()=>{
  const h=harness();
  try{
    h.chooseMode('avatar');h.upload('existing.glb');await flush();h.requests[0].resolve(avatar('Existing'));await flush();
    const hold=deferred();let exportSignal;
    h.api.exporter.exportAvatarGLB=async(model,{signal})=>{exportSignal=signal;await hold.promise;throw new DOMException('Cancelled','AbortError');};
    h.emit('avatar-download','click');await flush();
    assert.equal(h.controller.loading,true);assert.equal(h.elements['avatar-input'].disabled,true);assert.equal(h.elements['avatar-cancel-load'].disabled,false);
    h.chooseSource('image');assert.equal(h.controller.sourceKind,'model');
    h.emit('avatar-cancel-load','click');assert.equal(exportSignal.aborted,true);
    assert.equal(h.controller.loading,true,'the current PNG export step may still be unwinding');
    hold.resolve();await flush();
    assert.equal(h.controller.loading,false);assert.equal(h.elements['avatar-input'].disabled,false);assert.equal(h.controller.ready,true);
  }finally{h.cleanup();}
});

test('GLB download updates readiness without invalidating the completed video output',async()=>{
  const h=harness();
  try{
    h.chooseMode('avatar');h.upload('existing.glb');await flush();h.requests[0].resolve(avatar('Existing'));await flush();
    const before=h.changes.length;
    h.emit('avatar-download','click');await flush();
    const notifications=h.changes.slice(before);
    assert.equal(notifications.length,2);
    assert.deepEqual(notifications.map(change=>change.loading),[true,false]);
    assert.ok(notifications.every(change=>change.outputChanged===false));
    assert.equal(h.controller.ready,true);
  }finally{h.cleanup();}
});

test('neural completion is requested explicitly and reports model download progress by phase',async()=>{
  const h=harness();
  try{
    h.chooseMode('avatar');h.uploadPhoto('person.png');await flush();
    assert.equal(h.builds[0].options.hiddenTexture,'neural');
    assert.equal(h.elements['avatar-neural'].disabled,true);
    h.builds[0].options.onProgress({phase:'download',progress:.6,message:'Downloading texture model: 125 of 208 MB'});
    assert.equal(h.elements['avatar-build-progress'].value,.6);
    assert.equal(h.elements['avatar-build-progress'].dataset.phase,'download');
    assert.match(h.elements['avatar-status'].textContent,/125 of 208 MB/);
    h.builds[0].resolve(Object.assign(avatar('Neural'),{diagnostics:{hiddenTexture:'neural'}}));await flush();
    assert.match(h.elements['avatar-status'].textContent,/AI-completed textures/);
    h.elements['avatar-neural'].checked=false;h.emit('avatar-neural','change');
    assert.match(h.elements['avatar-status'].textContent,/AI-completed textures/,'changing a setting does not relabel the completed character');
    assert.match(h.elements['avatar-neural-hint'].textContent,/without downloading/);
  }finally{h.cleanup();}
});

test('failed neural regeneration preserves the character and completed output without trying a simple fallback',async()=>{
  const h=harness();
  try{
    h.chooseMode('avatar');h.elements['avatar-neural'].checked=false;h.uploadPhoto('person.png');await flush();
    const original=avatar('Original');h.builds[0].resolve(original);await flush();
    const before=h.changes.length;
    h.elements['avatar-neural'].checked=true;h.emit('avatar-rebuild','click');await flush();
    assert.equal(h.builds[1].options.hiddenTexture,'neural');
    assert.equal(h.detections.length,1);
    assert.equal(h.builds[1].options.rig,h.builds[0].options.rig);
    h.builds[1].reject(new Error('The texture model could not run on this device.'));await flush();
    assert.equal(h.builds.length,2,'there must not be a fallback build');
    assert.equal(h.controller.name,'Original');assert.equal(original.disposed,false);
    assert.ok(h.changes.slice(before).every(change=>change.outputChanged===false));
    assert.equal(h.controller.loading,false);assert.equal(h.controller.ready,true);
  }finally{h.cleanup();}
});

test('successful regeneration invalidates the video only after commit and keeps the current camera and pose',async()=>{
  const h=harness();
  try{
    h.chooseMode('avatar');h.uploadPhoto('person.png');await flush();h.builds[0].resolve(avatar('Original'));await flush();
    await h.controller.setTrack({duration:1.5,frames:[{}]});
    h.elements['avatar-scrubber'].value='.75';h.emit('avatar-scrubber','input');
    h.stage.camera.position.copy(vector(2,3,4));
    const before=h.changes.length;
    h.elements['avatar-neural'].checked=false;h.emit('avatar-rebuild','click');await flush();
    assert.equal(h.changes.at(-1).outputChanged,false);
    assert.equal(h.builds[1].options.hiddenTexture,'simple');
    h.builds[1].resolve(Object.assign(avatar('Rebuilt'),{diagnostics:{hiddenTexture:'simple'}}));await flush();
    assert.deepEqual(h.changes.slice(before).map(change=>change.outputChanged),[false,true]);
    assert.deepEqual([h.stage.camera.position.x,h.stage.camera.position.y,h.stage.camera.position.z],[2,3,4]);
    assert.equal(h.elements['avatar-scrubber'].value,'0.75');assert.equal(h.poses.at(-1).time,.75);
    assert.match(h.elements['avatar-status'].textContent,/simple estimated textures/);
  }finally{h.cleanup();}
});
