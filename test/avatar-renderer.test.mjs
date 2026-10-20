import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadAvatar,inspectAvatarGLB,mapHumanoidBones,THREE,CORE_BONES } from '../avatar-renderer.js';
import { makeAvatarGLB } from './fixtures/make-avatar-fixtures.mjs';

const file=(buffer,name='avatar.glb')=>new File([buffer],name,{type:'model/gltf-binary'});
test('actual skinned Mixamo GLB loads, faces forward and normalizes to a floor-aligned 1.7m body',async()=>{
 const avatar=await loadAvatar(file(makeAvatarGLB({mixamo:true})));
 assert.equal(avatar.vrm,null);assert.equal(avatar.mapping.missing.length,0);
 for(const name of CORE_BONES) assert.ok(avatar.bones[name]?.isBone,name);
 const box=new THREE.Box3().setFromObject(avatar.root,true);
 assert.ok(Math.abs(box.min.y)<1e-7);assert.ok(Math.abs(box.max.y-1.7)<1e-6);
 const left=avatar.bones.leftUpperArm.getWorldPosition(new THREE.Vector3()),right=avatar.bones.rightUpperArm.getWorldPosition(new THREE.Vector3());
 assert.ok(left.x>right.x);assert.ok(Math.abs(left.z-right.z)<1e-7);
 avatar.dispose();avatar.dispose();
});
test('VRM1 plugin supplies raw humanoid joints without replacing applied poses during update',async()=>{
 const avatar=await loadAvatar(file(makeAvatarGLB({vrm:true}),'character.vrm'));
 assert.equal(avatar.vrm.meta.metaVersion,'1');assert.equal(avatar.name,'Flowmotion Test Avatar');
 assert.equal(avatar.vrm.humanoid.autoUpdateHumanBones,false);
 assert.equal(avatar.bones.head,avatar.vrm.humanoid.getRawBoneNode('head'));
 avatar.bones.leftUpperArm.rotation.z=.6;const before=avatar.bones.leftUpperArm.quaternion.clone();avatar.update(1/30);
 assert.ok(before.equals(avatar.bones.leftUpperArm.quaternion));avatar.dispose();
});
test('VRM0 applies the official 180 degree orientation correction once',async()=>{
 const avatar=await loadAvatar(file(makeAvatarGLB({vrm0:true}),'legacy.vrm'));
 assert.equal(avatar.vrm.meta.metaVersion,'0');assert.ok(Math.abs(avatar.scene.rotation.y-Math.PI)<1e-7);
 avatar.resetPose();assert.ok(Math.abs(avatar.scene.rotation.y-Math.PI)<1e-7);avatar.dispose();
});
test('VRM MToon materials load and refresh without advancing avatar physics',async()=>{
 const avatar=await loadAvatar(file(makeAvatarGLB({vrm:true,mtoon:true}),'toon.vrm'));
 assert.ok(avatar.vrm.materials.some(material=>material.isMToonMaterial));
 const pose=avatar.bones.head.quaternion.clone();avatar.update(1/30);avatar.update(1/30);
 assert.ok(avatar.bones.head.quaternion.equals(pose));avatar.dispose();
});
test('reset restores local bone and root transforms and preserves stored rest data',async()=>{
 const avatar=await loadAvatar(file(makeAvatarGLB()));
 const head=avatar.restPose.get('head'),original=head.worldPosition.clone();
 avatar.bones.head.position.x+=.4;avatar.bones.head.rotation.z=1;avatar.root.position.y=4;avatar.root.rotation.y=2;
 avatar.resetPose();assert.ok(avatar.bones.head.position.equals(head.position));assert.ok(avatar.bones.head.quaternion.equals(head.quaternion));
 assert.ok(avatar.root.position.equals(avatar.rootRest.position));assert.ok(avatar.bones.head.getWorldPosition(new THREE.Vector3()).distanceTo(original)<1e-7);avatar.dispose();
});
test('an unrigged mesh and a skeleton with unknown core names fail with actionable errors',async()=>{
 await assert.rejects(loadAvatar(file(makeAvatarGLB({rigged:false}))),{code:'AVATAR_NOT_RIGGED'});
 await assert.rejects(loadAvatar(file(makeAvatarGLB({missing:'leftHand'}))),error=>error.code==='AVATAR_MISSING_BONES'&&error.mapping.missing.includes('leftHand'));
});
test('external HTTPS, relative, blob, and SVG textures are blocked before loader fetch',async()=>{
 const oldFetch=globalThis.fetch;let calls=0;globalThis.fetch=()=>{calls++;throw new Error('Unexpected network request');};
 try {for(const uri of ['https://example.com/avatar.png','../secret.png','blob:unowned','data:image/svg+xml;base64,PHN2Zz4=']) await assert.rejects(loadAvatar(file(makeAvatarGLB({external:uri}))),{code:'AVATAR_EXTERNAL_RESOURCE'});assert.equal(calls,0);}
 finally {globalThis.fetch=oldFetch;}
});
test('truncated and mismatched binary lengths are rejected before parse',()=>{
 const buffer=makeAvatarGLB();assert.throws(()=>inspectAvatarGLB(buffer.slice(0,-1)),{code:'AVATAR_FORMAT'});
 new DataView(buffer).setUint32(12,0xffffffff,true);assert.throws(()=>inspectAvatarGLB(buffer),{code:'AVATAR_FORMAT'});
});
test('cancel before and during reading cannot produce an avatar',async()=>{
 const cancelled=new AbortController();cancelled.abort();await assert.rejects(loadAvatar(file(makeAvatarGLB()),{signal:cancelled.signal}),{name:'AbortError'});
 const pending=new AbortController();let release;const upload={arrayBuffer:()=>new Promise(resolve=>release=resolve)};
 const promise=loadAvatar(upload,{signal:pending.signal});await Promise.resolve();pending.abort();await assert.rejects(promise,{name:'AbortError'});release(makeAvatarGLB());
});
test('named non-skeleton objects do not masquerade as mapped humanoid joints',()=>{
 const scene=new THREE.Group();for(const name of CORE_BONES){const node=new THREE.Object3D();node.name=name;scene.add(node);}
 assert.deepEqual(mapHumanoidBones(scene).missing,CORE_BONES);
});
test('committed skinned browser fixtures remain valid embedded GLB and VRM files',async()=>{
 for(const name of ['avatar-humanoid.glb','avatar-humanoid.vrm','avatar-humanoid-mtoon.vrm']){
  const bytes=await readFile(new URL('./fixtures/'+name,import.meta.url));const buffer=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
  const json=inspectAvatarGLB(buffer);assert.equal(json.skins.length,1);assert.ok(json.meshes[0].primitives.length>10);
  const avatar=await loadAvatar(file(buffer,name));assert.equal(avatar.mapping.missing.length,0);avatar.dispose();
 }
});
