import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareHiddenTextureInput,applyHiddenTextureOutput,generateHiddenTexture} from '../image-avatar-neural-texture.js';

function fixture() {
  const width=256,height=128,pixels=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)pixels.set([x<128?20+x:99,40+y,100,255],(y*width+x)*4);
  const regions=Array.from({length:4},(_,i)=>({name:i?'torso'+i:'head',tileIndex:i,samples:[{x:.1,y:.05},{x:.2,y:.05}],texture:{layout:'rear-semicircle-v1',padding:.04,
    crownPatch:i?undefined:{topLeft:{x:.1,y:.05},topRight:{x:.2,y:.05},bottomLeft:{x:.1,y:.05},bottomRight:{x:.2,y:.05}},sourceRows:[
    {v:0,center:{x:.5,y:.1},negativeEdge:{x:.2,y:.1},positiveEdge:{x:.8,y:.1}},
    {v:1,center:{x:.5,y:.9},negativeEdge:{x:.2,y:.9},positiveEdge:{x:.8,y:.9}},
  ]}}));
  return{atlas:{width,height,pixels},regions};
}
test('neural input keeps separate known boundaries and excludes the face from head context',()=>{
  const{atlas,regions}=fixture(),input=prepareHiddenTextureInput(atlas,regions);
  assert.equal(input.pixels.length,512*512*4);assert.equal(input.mask.length,512*512);
  assert(input.mask.includes(1)&&input.mask.includes(0));
  for(let y=0;y<512;y++)for(let x=0;x<512;x++){
    const i=y*512+x;
    if(x%128<20||x%128>107)assert.equal(input.mask[i],0,'Chart boundary must stay observed');
    if(x>10&&x<117)assert(input.pixels[i*4+1]<50,'Face pixels became rear hair context');
  }
});
test('tilted crown context cannot sample facial pixels inside its axis-aligned bounds',()=>{
  const{atlas,regions}=fixture(),head=regions[0];
  const crownPatch={
    topLeft:{x:.30,y:.10},topRight:{x:.70,y:.34},
    bottomLeft:{x:.24,y:.20},bottomRight:{x:.64,y:.44},
  };
  head.samples=Object.values(crownPatch);
  head.texture.crownPatch=crownPatch;
  // Crown points lie above this tilted eye line. The lower-left corner of
  // their axis-aligned bounding box crosses it and would supply face pixels.
  const face=(x,y)=>y-.6*x>.08,photoWidth=atlas.width/2;
  for(let y=0;y<atlas.height;y++)for(let x=0;x<photoWidth;x++){
    const color=face(x/(photoWidth-1),y/(atlas.height-1))?[255,0,0,255]:[0,180,70,255];
    atlas.pixels.set(color,(y*atlas.width+x)*4);
  }
  assert(head.samples.every(point=>!face(point.x,point.y)));
  assert(face(.24,.44),'The regression fixture must expose the bounding-box leak');
  const input=prepareHiddenTextureInput(atlas,regions);
  let checked=0;
  for(let y=0;y<512;y++)for(let x=0;x<128;x++){
    const u=((x+.5)/128-.04)/.92;
    if(u<=.04||u>=.96)continue; // Only the narrow silhouette seam is exempt.
    assert.equal(input.pixels[(y*512+x)*4],0,`Facial context leaked at head chart (${x},${y})`);
    checked++;
  }
  assert(checked>50000);
});
test('neural output changes the rear interior while preserving every front pixel and known seam',()=>{
  const{atlas,regions}=fixture(),input=prepareHiddenTextureInput(atlas,regions),generated=input.pixels.slice(),before=atlas.pixels.slice();
  for(let i=0;i<input.mask.length;i++)if(input.mask[i])generated.set([230,10,40,255],i*4);
  const result=applyHiddenTextureOutput(atlas,input,generated);
  assert.deepEqual(atlas.pixels,before);
  for(let y=0;y<atlas.height;y++)for(let x=0;x<128;x++)assert.deepEqual(result.pixels.slice((y*256+x)*4,(y*256+x)*4+4),atlas.pixels.slice((y*256+x)*4,(y*256+x)*4+4));
  assert.equal(result.pixels[(64*256+144)*4],230,'Generated center missing');
  assert.equal(result.hiddenTexture,'neural');
  assert.throws(()=>applyHiddenTextureOutput(atlas,input,new Uint8ClampedArray(4)),/invalid texture/);
});
test('generation rejects inference failure and releases the model without returning sampled colors',async()=>{
  const{atlas,regions}=fixture();let released=0;
  await assert.rejects(generateHiddenTexture(atlas,regions,{createInpainter:async()=>({inpaint:async()=>{throw new Error('GPU lost');},dispose:()=>released++})}),/GPU lost/);
  assert.equal(released,1);
  const abort=new AbortController();
  await assert.rejects(generateHiddenTexture(atlas,regions,{signal:abort.signal,createInpainter:async()=>({inpaint:async()=>{abort.abort();return new Uint8ClampedArray(512*512*4);},dispose:()=>released++})}),{name:'AbortError'});
  assert.equal(released,2);
});
