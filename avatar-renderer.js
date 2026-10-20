import * as THREE from './vendor/three/build/three.module.min.js';
import { GLTFLoader } from './vendor/three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from './vendor/three/addons/controls/OrbitControls.js';
import { VRMLoaderPlugin, VRMUtils } from './vendor/three-vrm/three-vrm.module.min.js';

export { THREE };
export const AVATAR_MAX_BYTES = 128 * 1024 * 1024;
export const HUMANOID_BONES = Object.freeze([
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'jaw', 'leftEye', 'rightEye',
  ...['left', 'right'].flatMap(side => ['Shoulder', 'UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot', 'Toes'].map(part => side + part)),
]);
export const CORE_BONES = Object.freeze(['hips', 'spine', 'head', ...['left', 'right'].flatMap(side => ['UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot'].map(part => side + part))]);

function failure(code, message, details) {
  return Object.assign(new Error(message), { code, ...details });
}
function abortError() { return new DOMException('Avatar loading was cancelled.', 'AbortError'); }
function checkSignal(signal) { if (signal?.aborted) throw abortError(); }
async function readUpload(file, signal) {
  if (!signal) return file.arrayBuffer();
  return new Promise((resolve,reject) => {
    const cancel = () => reject(abortError());
    signal.addEventListener('abort',cancel,{once:true});
    Promise.resolve().then(() => { checkSignal(signal); return file.arrayBuffer(); })
      .then(resolve,reject).finally(() => signal.removeEventListener('abort',cancel));
  });
}

function localURI(uri, kind) {
  if (typeof uri !== 'string') return false;
  return kind === 'image'
    ? /^data:image\/(?:png|jpeg|webp);base64,/i.test(uri)
    : /^data:application\/(?:octet-stream|gltf-buffer);base64,/i.test(uri);
}

/** Validate before handing untrusted upload bytes to a loader. No network resources are allowed. */
export function inspectAvatarGLB(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 20) throw failure('AVATAR_FORMAT', 'Choose a binary .glb or .vrm avatar.');
  if (buffer.byteLength > AVATAR_MAX_BYTES) throw failure('AVATAR_TOO_LARGE', 'This avatar exceeds the 128 MB upload limit.');
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== buffer.byteLength) {
    throw failure('AVATAR_FORMAT', 'The avatar is not a complete glTF 2.0 binary file.');
  }
  let json = null;
  for (let offset = 12; offset < buffer.byteLength;) {
    if (offset + 8 > buffer.byteLength) throw failure('AVATAR_FORMAT', 'The avatar contains a truncated data chunk.');
    const length = view.getUint32(offset, true), type = view.getUint32(offset + 4, true);
    if (length % 4 || offset + 8 + length > buffer.byteLength) throw failure('AVATAR_FORMAT', 'The avatar contains an invalid data chunk.');
    if (offset === 12 && type !== 0x4e4f534a) throw failure('AVATAR_FORMAT', 'The avatar is missing its scene description.');
    if (type === 0x4e4f534a) {
      if (json) throw failure('AVATAR_FORMAT', 'The avatar contains duplicate scene descriptions.');
      try { json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, offset + 8, length))); }
      catch { throw failure('AVATAR_FORMAT', 'The avatar scene description is invalid.'); }
    }
    offset += length + 8;
  }
  if (!json || String(json.asset?.version) !== '2.0') throw failure('AVATAR_FORMAT', 'Only glTF 2.0 avatars are supported.');
  const vertices = (json.meshes || []).flatMap(mesh => mesh.primitives || []).reduce((total,primitive) => total + (json.accessors?.[primitive.attributes?.POSITION]?.count || 0),0);
  if (!Number.isFinite(vertices) || vertices > 2_000_000 || (json.nodes?.length || 0) > 10_000 || (json.images?.length || 0) > 128 || (json.skins || []).some(skin => (skin.joints?.length || 0) > 512) || (json.accessors || []).some(item => !Number.isSafeInteger(item.count) || item.count < 0 || item.count > 6_000_000)) {
    throw failure('AVATAR_TOO_COMPLEX', 'This avatar is too complex for the browser. Export fewer than 2 million vertices, 128 textures, and 512 joints per skeleton.');
  }
  for (const item of json.buffers || []) if (item.uri !== undefined && !localURI(item.uri, 'buffer')) {
    throw failure('AVATAR_EXTERNAL_RESOURCE', 'Export a self-contained GLB or VRM with its textures and buffers embedded. External files are not loaded.');
  }
  for (const item of json.images || []) {
    if (item.uri !== undefined && !localURI(item.uri, 'image')) throw failure('AVATAR_EXTERNAL_RESOURCE', 'Avatar textures must be embedded PNG, JPEG, or WebP images.');
    if (item.mimeType && !['image/png', 'image/jpeg', 'image/webp'].includes(item.mimeType)) throw failure('AVATAR_TEXTURE_FORMAT', 'Use PNG, JPEG, or WebP textures in this avatar.');
  }
  const compression = ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_texture_basisu'];
  if ((json.extensionsUsed || []).some(name => compression.includes(name))) throw failure('AVATAR_COMPRESSION', 'Export an uncompressed GLB or VRM; Draco, Meshopt, and KTX2 compression are not supported.');
  return json;
}

function normalizedName(name) {
  return String(name || '').split(/[|:]/).at(-1).toLowerCase().replace(/^mixamorig\d*/, '').replace(/^j[_-]?bip[_-]?/, '').replace(/[^a-z0-9]/g, '');
}
const aliases = Object.fromEntries(HUMANOID_BONES.map(name => [name, [normalizedName(name)]]));
Object.assign(aliases, {
  hips: ['hips', 'hip', 'pelvis', 'chips'],
  spine: ['spine', 'spine0', 'spine01', 'cspine'],
  chest: ['chest', 'spine1', 'spine02', 'cchest'],
  upperChest: ['upperchest', 'spine2', 'spine03', 'cupperchest'],
  neck: ['neck', 'neck1', 'neck01', 'cneck'], head: ['head', 'chead'], jaw: ['jaw', 'cjaw'],
});
for (const side of ['left', 'right']) {
  const s = side[0];
  for (const [part, names] of Object.entries({Shoulder:['shoulder','clavicle'], UpperArm:['upperarm','arm'], LowerArm:['lowerarm','forearm'], Hand:['hand','wrist'], UpperLeg:['upperleg','upleg','thigh'], LowerLeg:['lowerleg','leg','calf','shin'], Foot:['foot','ankle'], Toes:['toes','toe','toebase'], Eye:['eye']})) {
    aliases[side + part] = [...new Set([side + part.toLowerCase(), ...names.flatMap(name => [side + name, s + name, name + s])])];
  }
}

/** Only actual skeleton joints participate in automatic GLB mapping. */
export function mapHumanoidBones(scene, vrm = null) {
  const bones = {}, ambiguous = [];
  const candidates = new Set();
  scene.traverse(node => { if (node.isSkinnedMesh) for (const bone of node.skeleton.bones) candidates.add(bone); });
  for (const name of HUMANOID_BONES) {
    const raw = vrm?.humanoid?.getRawBoneNode(name);
    if (raw) { bones[name] = raw; continue; }
    if (vrm) continue;
    const matches = [...candidates].filter(node => aliases[name]?.includes(normalizedName(node.name)));
    if (matches.length === 1) bones[name] = matches[0];
    else if (matches.length > 1) ambiguous.push(name);
  }
  const missing = CORE_BONES.filter(name => !bones[name]);
  return { bones, missing, ambiguous, jointNames: [...candidates].map(node => node.name) };
}

export function disposeAvatarScene(scene) {
  const geometries = new Set(), materials = new Set(), textures = new Set(), skeletons = new Set(), images = new Set();
  scene?.traverse(node => {
    if (node.geometry) geometries.add(node.geometry);
    if (node.skeleton) skeletons.add(node.skeleton);
    for (const material of (Array.isArray(node.material) ? node.material : [node.material])) {
      if (!material) continue;
      materials.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
      for (const uniform of Object.values(material.uniforms || {})) if (uniform?.value?.isTexture) textures.add(uniform.value);
    }
  });
  for (const texture of textures) { if (texture.source?.data) images.add(texture.source.data); texture.dispose(); }
  for (const image of images) image.close?.();
  for (const skeleton of skeletons) skeleton.dispose();
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  scene?.removeFromParent();
}

function descendant(child, ancestor) {
  for (let node = child?.parent; node; node = node.parent) if (node === ancestor) return true;
  return false;
}
function validateHierarchy(bones) {
  const links = [['spine','hips'],['head','spine']];
  for (const side of ['left','right']) links.push([side+'UpperArm','spine'],[side+'LowerArm',side+'UpperArm'],[side+'Hand',side+'LowerArm'],[side+'UpperLeg','hips'],[side+'LowerLeg',side+'UpperLeg'],[side+'Foot',side+'LowerLeg']);
  if (links.some(([child,parent]) => !descendant(bones[child],bones[parent]))) throw failure('AVATAR_RIG_HIERARCHY', 'The named joints do not form a supported humanoid skeleton. Export a standard VRM or Mixamo-style humanoid rig.');
}

export function prepareAvatar(gltf, name) {
  const scene = gltf.scene, vrm = gltf.userData?.vrm || null;
  let skinned = false;
  scene.traverse(node => { if (node.isSkinnedMesh) skinned = true; });
  if (!skinned) throw failure('AVATAR_NOT_RIGGED', 'This model has no skinned skeleton. Upload a rigged humanoid GLB or VRM.');
  if (vrm) {
    vrm.humanoid.autoUpdateHumanBones = false;
    VRMUtils.rotateVRM0(vrm);
    if (vrm.lookAt) vrm.lookAt.autoUpdate = false;
  }
  const mapping = mapHumanoidBones(scene, vrm), { bones } = mapping;
  if (mapping.missing.length || mapping.ambiguous.length) throw failure('AVATAR_MISSING_BONES', `The avatar's body joints could not be mapped: ${[...mapping.missing,...mapping.ambiguous].join(', ')}. Export a standard VRM or Mixamo-style rig.`, { mapping });
  validateHierarchy(bones);
  const root = new THREE.Group();
  root.name = 'FlowmotionAvatar';
  root.add(scene);
  root.updateMatrixWorld(true);
  // Generic GLB coordinates vary; the named left/right shoulders establish the forward axis.
  if (!vrm) {
    const across = bones.leftUpperArm.getWorldPosition(new THREE.Vector3()).sub(bones.rightUpperArm.getWorldPosition(new THREE.Vector3()));
    const up = bones.head.getWorldPosition(new THREE.Vector3()).sub(bones.hips.getWorldPosition(new THREE.Vector3()));
    if (up.lengthSq() < 1e-12 || across.lengthSq() < 1e-12) throw failure('AVATAR_DEGENERATE', 'The avatar joints have no usable body proportions.');
    root.quaternion.setFromUnitVectors(up.normalize(), new THREE.Vector3(0,1,0));
    across.applyQuaternion(root.quaternion);
    const yaw = Math.atan2(across.z, across.x);
    root.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0), yaw));
    root.updateMatrixWorld(true);
  }
  const box = new THREE.Box3().setFromObject(root, true), size = box.getSize(new THREE.Vector3());
  if (![size.x,size.y,size.z].every(Number.isFinite) || size.y < 1e-6) throw failure('AVATAR_DEGENERATE', 'The avatar does not contain a visible body mesh.');
  root.scale.setScalar(1.7 / size.y);
  root.updateMatrixWorld(true);
  box.setFromObject(root, true);
  const center = box.getCenter(new THREE.Vector3());
  root.position.set(-center.x, -box.min.y, -center.z);
  root.updateMatrixWorld(true);
  const restPose = new Map();
  for (const [key,bone] of Object.entries(bones)) restPose.set(key, {
    position: bone.position.clone(), quaternion: bone.quaternion.clone(), scale: bone.scale.clone(),
    worldPosition: bone.getWorldPosition(new THREE.Vector3()), worldQuaternion: bone.getWorldQuaternion(new THREE.Quaternion()),
  });
  const original = {position:root.position.clone(),quaternion:root.quaternion.clone(),scale:root.scale.clone()};
  const sourceRestPose = new Map();
  root.traverse(node => sourceRestPose.set(node, {
    position:node.position.clone(),quaternion:node.quaternion.clone(),scale:node.scale.clone(),
    matrix:node.matrix.clone(),matrixAutoUpdate:node.matrixAutoUpdate,
    morphTargetInfluences:node.morphTargetInfluences?.slice(),
  }));
  scene.traverse(node => {
    if (node.isSkinnedMesh) node.frustumCulled = false;
    if (node.isMesh) { node.castShadow = true; node.receiveShadow = true; }
    if (node.isLight) node.visible = false;
  });
  let disposed = false;
  return {
    root, scene, vrm, bones, restPose, rootRest: original, sourceRestPose, mapping, name: String(vrm?.meta?.name || name || 'Avatar'),
    height: 1.7,
    resetPose() {
      if (disposed) return;
      root.position.copy(original.position); root.quaternion.copy(original.quaternion); root.scale.copy(original.scale);
      for (const [key,rest] of restPose) { bones[key].position.copy(rest.position); bones[key].quaternion.copy(rest.quaternion); bones[key].scale.copy(rest.scale); }
      root.updateMatrixWorld(true);
      vrm?.springBoneManager?.reset();
    },
    // Spring simulation is deliberately disabled: seeking the same frame must produce the same pose.
    update() {
      if (disposed) return;
      vrm?.expressionManager?.update();
      for (const material of vrm?.materials || []) material.update?.(0);
      root.updateMatrixWorld(true);
    },
    dispose() {
      if (disposed) return;
      disposed = true; disposeAvatarScene(root);
      for (const other of gltf.scenes || []) if (other !== scene) disposeAvatarScene(other);
    },
  };
}

export async function loadAvatar(file, { signal } = {}) {
  checkSignal(signal);
  if (!file || typeof file.arrayBuffer !== 'function') throw failure('AVATAR_FORMAT', 'Choose a .glb or .vrm avatar file.');
  if (file.size > AVATAR_MAX_BYTES) throw failure('AVATAR_TOO_LARGE', 'This avatar exceeds the 128 MB upload limit.');
  const buffer = await readUpload(file, signal);
  checkSignal(signal);
  inspectAvatarGLB(buffer);
  const manager = new THREE.LoadingManager();
  // This also blocks unknown loader extensions from reaching HTTP or local-server URLs.
  manager.setURLModifier(url => {
    if (/^(?:blob:|data:)/i.test(url)) return url;
    throw failure('AVATAR_EXTERNAL_RESOURCE', 'This avatar requests an external resource. Export an embedded GLB or VRM.');
  });
  const loader = new GLTFLoader(manager);
  loader.register(parser => new VRMLoaderPlugin(parser, { autoUpdateHumanBones: false }));
  return new Promise((resolve,reject) => {
    let settled = false;
    const onAbort = () => { if (!settled) { settled = true; reject(abortError()); } };
    signal?.addEventListener('abort',onAbort,{once:true});
    const finish = () => signal?.removeEventListener('abort',onAbort);
    const onError = error => {
      finish();
      if (settled) return;
      settled = true;
      reject(error?.code ? error : failure('AVATAR_LOAD_FAILED', `The avatar could not be read: ${error?.message || 'invalid model data'}`));
    };
    try {
      loader.parse(buffer,'',gltf => {
        finish();
        const disposeLoaded = () => { for (const scene of new Set([gltf.scene,...(gltf.scenes || [])])) disposeAvatarScene(scene); };
        if (settled || signal?.aborted) { disposeLoaded(); if (!settled) reject(abortError()); return; }
        try { const avatar = prepareAvatar(gltf,file.name?.replace(/\.(glb|vrm)$/i,'')); settled = true; resolve(avatar); }
        catch (error) { disposeLoaded(); onError(error); }
      },onError);
    } catch (error) { onError(error); }
  });
}

export function createAvatarStage(canvas, { width = 720, height = 960 } = {}) {
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias:true, alpha:false, preserveDrawingBuffer:true, powerPreference:'high-performance' }); }
  catch { throw failure('AVATAR_WEBGL_UNAVAILABLE', 'This browser could not start WebGL 2. Enable hardware acceleration or try another browser.'); }
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35,1,0.01,100);
  const controls = new OrbitControls(camera,canvas);
  controls.enableDamping = false;
  controls.minDistance = 0.3; controls.maxDistance = 15;
  controls.maxPolarAngle = Math.PI * 0.49;
  const hemisphere = new THREE.HemisphereLight(0xeef4ff,0x6a6075,2.2);
  const key = new THREE.DirectionalLight(0xfff5e8,3.0); key.position.set(2,4,3);
  const fill = new THREE.DirectionalLight(0xb9ceff,1.2); fill.position.set(-3,2,-2);
  scene.add(hemisphere,key,fill);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(3,64),new THREE.MeshStandardMaterial({color:0x232632,roughness:1,metalness:0}));
  floor.rotation.x = -Math.PI/2; floor.position.y = -0.006; scene.add(floor);
  let avatar = null, disposed = false, view = 'front', distance = 3.6;
  let target = new THREE.Vector3(0,0.85,0);
  const directions = {front:new THREE.Vector3(0,0,1),side:new THREE.Vector3(1,0,0),back:new THREE.Vector3(0,0,-1)};
  function render(delta = 0) {
    if (disposed) return;
    avatar?.update(delta);
    renderer.render(scene,camera);
  }
  function setView(next) {
    if (!directions[next]) throw new RangeError('Choose front, side, or back view.');
    view = next; camera.position.copy(target).addScaledVector(directions[view],distance);
    controls.target.copy(target); controls.update(); render();
  }
  function fit() {
    if (avatar) {
      avatar.root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(avatar.root,true);
      const size = box.getSize(new THREE.Vector3()); target = box.getCenter(new THREE.Vector3());
      const vertical = THREE.MathUtils.degToRad(camera.fov)/2;
      const horizontal = Math.atan(Math.tan(vertical)*camera.aspect);
      distance = Math.max(size.y/(2*Math.tan(vertical)),Math.max(size.x,size.z)/(2*Math.tan(horizontal))) * 1.18 + Math.max(size.x,size.z)*0.5;
      camera.near = Math.max(0.01,distance/100); camera.far = Math.max(30,distance*20); camera.updateProjectionMatrix();
    }
    setView(view);
  }
  function resize(w,h) {
    if (![w,h].every(value => Number.isFinite(value) && value > 0 && value <= 8192)) throw new RangeError('The render size must be between 1 and 8192 pixels.');
    renderer.setSize(Math.round(w),Math.round(h),false); camera.aspect = w/h; camera.updateProjectionMatrix(); fit();
  }
  function setBackground(value) {
    const colors = {dark:0x141721,light:0xebeef4,green:0x00b140};
    if (!(value in colors)) throw new RangeError('Choose dark, light, or green background.');
    scene.background = new THREE.Color(colors[value]); floor.visible = value !== 'green';
    floor.material.color.set(value === 'light' ? 0xd5d9e2 : 0x232632); render();
  }
  controls.addEventListener('change',render);
  setBackground('dark'); resize(width,height);
  return {
    canvas, renderer, scene, camera, controls, render, resize, fit, setView, setBackground,
    setAvatar(next) { if (avatar) scene.remove(avatar.root); avatar = next || null; if (avatar) scene.add(avatar.root); fit(); },
    get avatar() { return avatar; },
    dispose({disposeAvatar = false} = {}) {
      if (disposed) return; disposed = true;
      controls.removeEventListener('change',render); controls.dispose();
      if (avatar) { scene.remove(avatar.root); if (disposeAvatar) avatar.dispose(); }
      floor.geometry.dispose(); floor.material.dispose(); renderer.dispose(); renderer.forceContextLoss(); avatar = null;
    },
  };
}
