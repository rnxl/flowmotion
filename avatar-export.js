import { GLTFExporter } from './vendor/three/addons/exporters/GLTFExporter.js';
import { MeshStandardMaterial } from './vendor/three/build/three.module.min.js';

const activeExports = new WeakSet();
const check = signal => { if (signal?.aborted) throw new DOMException('Avatar export was cancelled.', 'AbortError'); };
const error = (code,message) => Object.assign(new Error(message),{code});

function snapshot(node) {
  return {node,name:node.name,position:node.position.clone(),quaternion:node.quaternion.clone(),scale:node.scale.clone(),
    matrix:node.matrix.clone(),matrixWorld:node.matrixWorld.clone(),matrixAutoUpdate:node.matrixAutoUpdate,
    matrixWorldAutoUpdate:node.matrixWorldAutoUpdate,matrixWorldNeedsUpdate:node.matrixWorldNeedsUpdate,
    material:node.material,morphTargetInfluences:node.morphTargetInfluences?.slice()};
}
function transform(node, pose) {
  node.position.copy(pose.position);node.quaternion.copy(pose.quaternion);node.scale.copy(pose.scale);
  if (pose.matrix) node.matrix.copy(pose.matrix);
  if (pose.matrixAutoUpdate !== undefined) node.matrixAutoUpdate=pose.matrixAutoUpdate;
  if (pose.morphTargetInfluences && node.morphTargetInfluences) {
    for(let i=0;i<pose.morphTargetInfluences.length;i++)node.morphTargetInfluences[i]=pose.morphTargetInfluences[i];
  }
}

/** Download a self-contained, bind-pose GLB. The caller must pause playback until this settles. */
export async function exportAvatarGLB(avatar,{signal,onProgress}={}) {
  check(signal);
  if (!avatar?.root?.isObject3D || !(avatar.restPose instanceof Map) || typeof avatar.resetPose !== 'function') {
    throw error('AVATAR_EXPORT_INVALID','Create or load a rigged avatar before downloading its GLB.');
  }
  if (activeExports.has(avatar)) throw error('AVATAR_EXPORT_BUSY','This avatar is already being exported.');
  const nodes=[];avatar.root.traverse(node=>nodes.push(snapshot(node)));
  if (!nodes.some(({node})=>node.isSkinnedMesh)) throw error('AVATAR_EXPORT_INVALID','The avatar has no skinned mesh to export.');
  const replacements=new Map(),textures=new Map();
  activeExports.add(avatar);
  const progress=(phase,value,message)=>{check(signal);onProgress?.({phase,progress:value,message});check(signal);};
  try {
    progress('preparing',.02,'Preparing the avatar in its source pose…');
    for (const [node,pose] of avatar.sourceRestPose || []) transform(node,pose);
    avatar.resetPose();
    // VRM mappings can use arbitrary joint names. Standard names keep the GLB portable.
    for(const [name,bone] of Object.entries(avatar.bones || {}))bone.name=name;
    function portableMaterial(material) {
      if (!material?.isShaderMaterial) return material;
      if (!material.isMToonMaterial) throw error('AVATAR_EXPORT_MATERIAL','This avatar uses a custom shader that cannot be saved as a portable GLB.');
      if (replacements.has(material)) return replacements.get(material);
      // glTF's standard materials preserve base appearance, but not VRM-specific toon lighting.
      const converted=new MeshStandardMaterial({
        name:material.name,color:material.color,map:material.map,normalMap:material.normalMap,
        emissive:material.emissive,emissiveMap:material.emissiveMap,emissiveIntensity:material.emissiveIntensity,
        opacity:material.opacity,transparent:material.transparent,alphaTest:material.alphaTest,side:material.side,
        roughness:1,metalness:0,depthWrite:material.depthWrite,
      });
      if(material.normalScale)converted.normalScale.copy(material.normalScale);
      replacements.set(material,converted);return converted;
    }
    for(const {node} of nodes) {
      if(node.material)node.material=Array.isArray(node.material)?node.material.map(portableMaterial):portableMaterial(node.material);
      for(const material of (Array.isArray(node.material)?node.material:[node.material])) {
        if (!material) continue;
        for(const value of Object.values(material)) {
          if (!value?.isTexture || textures.has(value)) continue;
          if (value.isCompressedTexture) throw error('AVATAR_EXPORT_TEXTURE','Compressed GPU textures cannot be included in this download. Use a GLB with PNG or JPEG textures.');
          textures.set(value,value.userData);
          // Force a lossless embedded format, including textures originally uploaded as JPEG.
          value.userData={...value.userData,mimeType:'image/png'};
        }
      }
      node.updateMatrix();
    }
    avatar.root.updateMatrixWorld(true);
    progress('exporting',.12,'Embedding textures, geometry, and skeleton…');
    let completed=0;
    const exporter=new GLTFExporter();
    exporter.register(()=>({
      beforeParse(){check(signal);},
      writeNode(){completed++;progress('exporting',.12+.73*completed/nodes.length,'Embedding textures, geometry, and skeleton…');},
      writeMaterial(){check(signal);},
      afterParse(){progress('exporting',.9,'Packing the GLB download…');},
    }));
    // Do not race this promise against AbortSignal: the writer still borrows the neutral
    // hierarchy while pending. Restore only after it has stopped reading that hierarchy.
    const buffer=await exporter.parseAsync(avatar.root,{binary:true,trs:true,onlyVisible:false,animations:[],includeCustomExtensions:false,maxTextureSize:2048});
    check(signal);
    if (!(buffer instanceof ArrayBuffer)) throw error('AVATAR_EXPORT_FAILED','The avatar exporter did not produce a binary GLB.');
    const blob=new Blob([buffer],{type:'model/gltf-binary'});
    progress('complete',1,'Avatar GLB is ready.');
    return blob;
  } finally {
    for(const pose of nodes) {
      const {node}=pose;transform(node,pose);node.name=pose.name;
      if(pose.material!==undefined)node.material=pose.material;
      node.matrixWorldAutoUpdate=pose.matrixWorldAutoUpdate;
    }
    for(const [texture,userData] of textures)texture.userData=userData;
    for(const material of replacements.values())material.dispose();
    avatar.root.updateMatrixWorld(true);
    for(const pose of nodes) {
      pose.node.matrix.copy(pose.matrix);pose.node.matrixWorld.copy(pose.matrixWorld);
      pose.node.matrixWorldNeedsUpdate=pose.matrixWorldNeedsUpdate;
    }
    activeExports.delete(avatar);
  }
}
