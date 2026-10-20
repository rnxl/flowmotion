// Original procedural test assets. No external model, texture, or animation content.
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import * as THREE from '../../vendor/three/build/three.module.min.js';

export const JOINTS = [
 ['hips',null,[0,1,0]],['spine','hips',[0,1.2,0]],['chest','spine',[0,1.4,0]],['upperChest','chest',[0,1.46,0]],['neck','upperChest',[0,1.59,0]],['head','neck',[0,1.74,0]],
 ...['left','right'].flatMap(side => {const s=side==='left'?1:-1;return [
  [side+'Shoulder','upperChest',[s*.2,1.46,0]], [side+'UpperArm',side+'Shoulder',[s*.3,1.46,0]], [side+'LowerArm',side+'UpperArm',[s*.57,1.46,0]], [side+'Hand',side+'LowerArm',[s*.81,1.46,0]],
  [side+'UpperLeg','hips',[s*.13,.94,0]], [side+'LowerLeg',side+'UpperLeg',[s*.13,.5,0]], [side+'Foot',side+'LowerLeg',[s*.13,.09,.025]], [side+'Toes',side+'Foot',[s*.13,.07,.14]],
 ];}),
];

export function makeAvatarGLB({vrm=false,vrm0=false,mtoon=false,mixamo=false,external=null,missing=null,rigged=true}={}) {
 const chunks=[],bufferViews=[],accessors=[];
 let byteLength=0;
 function accessor(array,type,componentType,min,max) {
  const pad=(4-byteLength%4)%4; if(pad){chunks.push(new Uint8Array(pad));byteLength+=pad;}
  const bytes=new Uint8Array(array.buffer,array.byteOffset,array.byteLength);
  const view=bufferViews.push({buffer:0,byteOffset:byteLength,byteLength:bytes.length})-1;
  chunks.push(bytes);byteLength+=bytes.length;
  const widths={SCALAR:1,VEC3:3,VEC4:4,MAT4:16};
  return accessors.push({bufferView:view,componentType,count:array.length/widths[type],type,...(min?{min,max}:{})})-1;
 }
 const index=Object.fromEntries(JOINTS.map(([name],i)=>[name,i]));
 const mixamoNames={hips:'Hips',spine:'Spine',chest:'Spine1',upperChest:'Spine2',neck:'Neck',head:'Head'};
 for(const side of ['left','right']) for(const [part,out] of Object.entries({Shoulder:'Shoulder',UpperArm:'Arm',LowerArm:'ForeArm',Hand:'Hand',UpperLeg:'UpLeg',LowerLeg:'Leg',Foot:'Foot',Toes:'ToeBase'})) mixamoNames[side+part]=side[0].toUpperCase()+side.slice(1)+out;
 const nodes=JOINTS.map(([name,parent,position])=>({
  name:name===missing?'UnmappedJoint':mixamo?'mixamorig:'+mixamoNames[name]:name,
  translation:position.map((v,i)=>v-(parent?JOINTS[index[parent]][2][i]:0)),
  children:JOINTS.map(([n,p],i)=>p===name?i:-1).filter(i=>i>=0),
 }));
 const materials=[
  {pbrMetallicRoughness:{baseColorFactor:[.11,.36,.72,1],metallicFactor:0,roughnessFactor:.8}},
  {pbrMetallicRoughness:{baseColorFactor:[.92,.62,.42,1],metallicFactor:0,roughnessFactor:.8}},
  {pbrMetallicRoughness:{baseColorFactor:[.018,.024,.035,1],metallicFactor:0,roughnessFactor:.8}},
  {pbrMetallicRoughness:{baseColorFactor:[.95,.73,.12,1],metallicFactor:0,roughnessFactor:.8}},
 ];
 const primitives=[];
 function box(bone,center,size,material) {
  const geometry=new THREE.BoxGeometry(...size);geometry.translate(...center);
  const position=geometry.attributes.position.array,normal=geometry.attributes.normal.array,count=position.length/3;
  const joints=new Uint16Array(count*4),weights=new Float32Array(count*4);
  for(let i=0;i<count;i++){joints[i*4]=index[bone];weights[i*4]=1;}
  const bounds=new THREE.Box3().setFromBufferAttribute(geometry.attributes.position);
  primitives.push({attributes:{POSITION:accessor(position,'VEC3',5126,bounds.min.toArray(),bounds.max.toArray()),NORMAL:accessor(normal,'VEC3',5126),...(rigged?{JOINTS_0:accessor(joints,'VEC4',5123),WEIGHTS_0:accessor(weights,'VEC4',5126)}:{})},indices:accessor(geometry.index.array,'SCALAR',5123),material});
  geometry.dispose();
 }
 box('hips',[0,.99,0],[.35,.2,.23],0);box('spine',[0,1.2,0],[.33,.25,.22],0);box('chest',[0,1.42,0],[.47,.22,.24],0);
 box('neck',[0,1.59,0],[.11,.16,.13],1);box('head',[0,1.77,0],[.26,.3,.24],1);
 box('head',[.065,1.81,.125],[.035,.035,.015],2);box('head',[-.065,1.81,.125],[.035,.035,.015],2);
 box('head',[0,1.76,.15],[.04,.055,.055],1);box('head',[0,1.69,.125],[.08,.015,.015],2);
 box('chest',[0,1.42,.125],[.18,.13,.015],3);box('head',[0,1.79,-.125],[.25,.25,.02],2);
 for(const side of ['left','right']){const s=side==='left'?1:-1;
  box(side+'UpperArm',[s*.42,1.46,0],[.26,.14,.16],0);box(side+'LowerArm',[s*.69,1.46,0],[.24,.12,.13],1);box(side+'Hand',[s*.87,1.46,0],[.12,.1,.14],1);
  box(side+'UpperLeg',[s*.13,.73,0],[.16,.42,.2],0);box(side+'LowerLeg',[s*.13,.3,0],[.14,.4,.16],0);box(side+'Foot',[s*.13,.065,.08],[.17,.13,.3],2);
 }
 const inverse=new Float32Array(JOINTS.length*16);
 JOINTS.forEach(([, ,p],i)=>inverse.set(new THREE.Matrix4().makeTranslation(-p[0],-p[1],-p[2]).elements,i*16));
 const inverseIndex=accessor(inverse,'MAT4',5126);
 nodes.push({name:'Body',mesh:0,...(rigged?{skin:0}:{})});
 const json={asset:{version:'2.0',generator:'Flowmotion procedural test fixture'},scene:0,scenes:[{nodes:[0,nodes.length-1]}],nodes,meshes:[{primitives}],materials,buffers:[{byteLength}],bufferViews,accessors,...(rigged?{skins:[{inverseBindMatrices:inverseIndex,joints:JOINTS.map((_,i)=>i),skeleton:0}]}:{})};
 if(external) json.images=[{uri:external}];
 if(vrm){json.extensionsUsed=['VRMC_vrm'];json.extensions={VRMC_vrm:{specVersion:'1.0',meta:{name:'Flowmotion Test Avatar',version:'1',authors:['Flowmotion'],licenseUrl:'https://vrm.dev/licenses/1.0/',otherLicenseUrl:'https://creativecommons.org/publicdomain/zero/1.0/',avatarPermission:'everyone',allowExcessivelyViolentUsage:false,allowExcessivelySexualUsage:false,commercialUsage:'corporation',allowPoliticalOrReligiousUsage:false,allowAntisocialOrHateUsage:false,creditNotation:'unnecessary',allowRedistribution:true,modification:'allowModificationRedistribution'},humanoid:{humanBones:Object.fromEntries(JOINTS.map(([name],i)=>[name,{node:i}]))}}};}
 if(vrm0){json.extensionsUsed=['VRM'];json.extensions={VRM:{specVersion:'0.0',exporterVersion:'Flowmotion fixture',meta:{title:'Flowmotion VRM0 Test Avatar',version:'1',author:'Flowmotion',allowedUserName:'Everyone',violentUssageName:'Disallow',sexualUssageName:'Disallow',commercialUssageName:'Allow',licenseName:'CC0'},humanoid:{humanBones:JOINTS.map(([bone],node)=>({bone,node,useDefaultValues:true}))}}};}
 if(mtoon){json.extensionsUsed.push('VRMC_materials_mtoon');materials[0].extensions={VRMC_materials_mtoon:{specVersion:'1.0',shadeColorFactor:[.06,.16,.3],giEqualizationFactor:.9}};}
 const jsonRaw=new TextEncoder().encode(JSON.stringify(json)),jsonSize=Math.ceil(jsonRaw.length/4)*4,binSize=Math.ceil(byteLength/4)*4;
 const output=new ArrayBuffer(12+8+jsonSize+8+binSize),view=new DataView(output),bytes=new Uint8Array(output);
 view.setUint32(0,0x46546c67,true);view.setUint32(4,2,true);view.setUint32(8,output.byteLength,true);
 view.setUint32(12,jsonSize,true);view.setUint32(16,0x4e4f534a,true);bytes.fill(32,20,20+jsonSize);bytes.set(jsonRaw,20);
 view.setUint32(20+jsonSize,binSize,true);view.setUint32(24+jsonSize,0x004e4942,true);
 let offset=28+jsonSize;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 return output;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
 for(const [name,options] of [['avatar-humanoid.glb',{mixamo:true}],['avatar-humanoid.vrm',{vrm:true}],['avatar-humanoid-mtoon.vrm',{vrm:true,mtoon:true}]]){
  const data=makeAvatarGLB(options);await writeFile(new URL(name,import.meta.url),new Uint8Array(data));console.log(name,data.byteLength);
 }
}
