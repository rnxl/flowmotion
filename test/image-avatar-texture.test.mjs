import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAvatarAtlas} from '../image-avatar-texture.js';

function fixture(){
  const width=16,height=16,pixels=new Uint8ClampedArray(width*height*4),data=new Float32Array(width*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=y*width+x,person=x>=4&&x<=11&&y>=2&&y<=13;
    pixels.set(person?[20+y,60,120,255]:[255,0,255,255],i*4);data[i]=person?1:0;
  }
  return{width,height,pixels,mask:{width,height,data},regions:[{name:'head',tileIndex:0,samples:[{x:.5,y:.2}]},{name:'body',tileIndex:1,samples:[{x:.5,y:.6}]}]};
}
test('the atlas preserves source details and extends only foreground colors into UV margins',async()=>{
  const input=fixture(),before=input.pixels.slice(),mask=input.mask.data.slice();
  const atlas=await buildAvatarAtlas(input);
  assert.equal(atlas.width,input.width*2);assert.equal(atlas.height,input.height);assert.equal(atlas.foregroundPixels,96);
  for(let y=0;y<input.height;y++)for(let x=0;x<input.width;x++){
    const i=(y*atlas.width+x)*4;assert.notEqual(atlas.pixels[i],255,'Background magenta leaked into the model');assert.equal(atlas.pixels[i+3],255);
    if(input.mask.data[y*input.width+x])assert.deepEqual(atlas.pixels.slice(i,i+4),input.pixels.slice((y*input.width+x)*4,(y*input.width+x)*4+4));
  }
  assert.deepEqual(input.pixels,before);assert.deepEqual(input.mask.data,mask);
});
test('hidden-region tiles contain sampled color, never a mirrored face or background',async()=>{
  const input=fixture(),atlas=await buildAvatarAtlas(input);
  for(let i=0;i<input.regions.length;i++){
    const x=input.width+Math.floor((i+.5)*input.width/4),y=Math.floor(input.height/2),offset=(y*atlas.width+x)*4;
    assert.deepEqual([...atlas.pixels.slice(offset,offset+3)],atlas.regionColors[i].color);
    assert.equal(atlas.pixels[offset+1],60);assert.equal(atlas.pixels[offset+2],120);
  }
});
test('transparent source pixels cannot become foreground despite a confident mask',async()=>{
  const input=fixture();input.pixels[4*(3*16+5)+3]=0;const atlas=await buildAvatarAtlas(input);
  assert.equal(atlas.foregroundPixels,95);
});
test('empty masks, oversized allocations and cancellation fail clearly',async()=>{
  const empty=fixture();empty.mask.data.fill(0);await assert.rejects(buildAvatarAtlas(empty),/mask is empty/);
  await assert.rejects(buildAvatarAtlas({...fixture(),width:4096}),/dimensions/);
  const abort=new AbortController();abort.abort();await assert.rejects(buildAvatarAtlas({...fixture(),signal:abort.signal}),{name:'AbortError'});
  const cancel=new AbortController();await assert.rejects(buildAvatarAtlas({...fixture(),signal:cancel.signal,onProgress:()=>cancel.abort()}),{name:'AbortError'});
});
