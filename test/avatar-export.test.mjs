import test from 'node:test';
import assert from 'node:assert/strict';
import { loadAvatar, prepareAvatar, inspectAvatarGLB, THREE, CORE_BONES } from '../avatar-renderer.js';
import { exportAvatarGLB } from '../avatar-export.js';
import { makeAvatarGLB } from './fixtures/make-avatar-fixtures.mjs';

// Node has Blob but no FileReader. The actual Three writer and GLB loader run unchanged.
globalThis.FileReader = class {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then(result => { this.result=result; this.onloadend?.(); });
  }
};
const file = buffer => new File([buffer],'character.glb',{type:'model/gltf-binary'});
const capture = root => {
  const result=[];
  root.traverse(node=>result.push({
    node,name:node.name,position:node.position.toArray(),quaternion:node.quaternion.toArray(),scale:node.scale.toArray(),
    matrix:node.matrix.toArray(),matrixWorld:node.matrixWorld.toArray(),matrixAutoUpdate:node.matrixAutoUpdate,
    matrixWorldAutoUpdate:node.matrixWorldAutoUpdate,matrixWorldNeedsUpdate:node.matrixWorldNeedsUpdate,
    material:node.material,morph:node.morphTargetInfluences?.slice(),
  }));
  return result;
};
function pose(avatar) {
  avatar.root.position.set(1.2,.3,-.4);avatar.root.rotation.y=1.3;
  avatar.bones.leftUpperArm.rotation.z=.8;avatar.bones.rightLowerLeg.rotation.x=-.5;
  avatar.root.updateMatrixWorld(true);
}
function assertRestored(root,before) { assert.deepEqual(capture(root),before); }

test('binary GLB round-trip retains a neutral skinned humanoid while the preview stays posed',async()=>{
  const avatar=await loadAvatar(file(makeAvatarGLB({mixamo:true})));pose(avatar);
  const before=capture(avatar.root),progress=[];
  try {
    const blob=await exportAvatarGLB(avatar,{onProgress:p=>progress.push(p.progress)});
    assert.equal(blob.type,'model/gltf-binary');assertRestored(avatar.root,before);
    assert.equal(progress.at(-1),1);assert.ok(progress.every((v,i)=>i===0||v>=progress[i-1]));
    const json=inspectAvatarGLB(await blob.arrayBuffer());
    assert.ok(json.skins.length>0);assert.ok(!json.buffers[0].uri);assert.equal(json.animations,undefined);
    for(const mesh of json.meshes)for(const primitive of mesh.primitives){
      assert.ok(Number.isInteger(primitive.attributes.JOINTS_0));
      assert.ok(Number.isInteger(primitive.attributes.WEIGHTS_0));
    }
    const loaded=await loadAvatar(file(blob));
    try {
      for(const name of CORE_BONES) {
        const actual=loaded.restPose.get(name).worldPosition,expected=avatar.restPose.get(name).worldPosition;
        assert.ok(actual.distanceTo(expected)<2e-6,`${name} changed neutral position`);
      }
      let sourceVertices=0,loadedVertices=0;
      avatar.root.traverse(n=>{if(n.isSkinnedMesh)sourceVertices+=n.geometry.attributes.position.count;});
      loaded.root.traverse(n=>{if(n.isSkinnedMesh){loadedVertices+=n.geometry.attributes.position.count;
        for(let i=0;i<n.geometry.attributes.skinWeight.count;i++)assert.ok(Math.abs(n.geometry.attributes.skinWeight.getX(i)-1)<1e-6);
      }});
      assert.equal(loadedVertices,sourceVertices);
    } finally {loaded.dispose();}
  } finally {avatar.dispose();}
});

test('VRM MToon exports portable standard materials and leaves original materials and names intact',async()=>{
  const avatar=await loadAvatar(file(makeAvatarGLB({vrm:true,mtoon:true})));pose(avatar);
  const before=capture(avatar.root);
  try {
    const blob=await exportAvatarGLB(avatar);assertRestored(avatar.root,before);
    const json=inspectAvatarGLB(await blob.arrayBuffer());
    assert.ok(json.materials.every(m=>m.pbrMetallicRoughness));
    assert.ok(!json.extensionsUsed?.includes('VRMC_materials_mtoon'));
    const loaded=await loadAvatar(file(blob));
    assert.equal(loaded.mapping.missing.length,0);loaded.dispose();
  } finally {avatar.dispose();}
});

test('source rest capture restores unmapped helpers and morph weights only for the exported file',async()=>{
  const base=await loadAvatar(file(makeAvatarGLB()));
  const helper=new THREE.Object3D();helper.name='unmappedHelper';helper.position.set(.01,.02,.03);base.bones.head.add(helper);
  let mesh;base.scene.traverse(n=>{if(n.isSkinnedMesh&&!mesh)mesh=n;});
  mesh.geometry.morphAttributes.position=[mesh.geometry.attributes.position.clone()];
  mesh.updateMorphTargets();mesh.morphTargetInfluences[0]=.2;
  const avatar=prepareAvatar({scene:base.scene,userData:{}},'Generated avatar');
  helper.position.set(4,5,6);mesh.morphTargetInfluences[0]=.8;pose(avatar);
  const before=capture(avatar.root);
  try {
    const blob=await exportAvatarGLB(avatar);assertRestored(avatar.root,before);
    const json=inspectAvatarGLB(await blob.arrayBuffer());
    assert.deepEqual(json.nodes.find(n=>n.name==='unmappedHelper').translation,[.01,.02,.03]);
    assert.deepEqual(json.meshes.find(m=>m.weights)?.weights,[.2]);
  } finally {avatar.dispose();}
});

test('cancelling before, during, and after hierarchy traversal restores the preview and allows retry',async()=>{
  const avatar=await loadAvatar(file(makeAvatarGLB()));pose(avatar);const before=capture(avatar.root);
  try {
    for(const threshold of [0,.2,.9]) {
      const abort=new AbortController();if(threshold===0)abort.abort();
      await assert.rejects(exportAvatarGLB(avatar,{signal:abort.signal,onProgress:p=>{if(p.progress>=threshold)abort.abort();}}),{name:'AbortError'});
      assertRestored(avatar.root,before);
    }
    assert.ok((await exportAvatarGLB(avatar)).size>1000);assertRestored(avatar.root,before);
  } finally {avatar.dispose();}
});

test('material failure restores all transforms and material references and does not poison retry',async()=>{
  const avatar=await loadAvatar(file(makeAvatarGLB()));pose(avatar);
  let mesh;avatar.root.traverse(n=>{if(n.isSkinnedMesh&&!mesh)mesh=n;});
  const material=mesh.material,shader=new THREE.ShaderMaterial();mesh.material=shader;
  const before=capture(avatar.root);
  try {
    await assert.rejects(exportAvatarGLB(avatar),{code:'AVATAR_EXPORT_MATERIAL'});assertRestored(avatar.root,before);
    mesh.material=material;assert.ok((await exportAvatarGLB(avatar)).size>1000);
  } finally {mesh.material=material;shader.dispose();avatar.dispose();}
});
