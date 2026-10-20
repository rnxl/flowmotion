import { THREE, prepareAvatar, disposeAvatarScene } from './avatar-renderer.js';
import { buildImageAvatarGeometry } from './image-avatar-geometry.js';
import { buildAvatarAtlas } from './image-avatar-texture.js';

const check = signal => { if (signal?.aborted) throw new DOMException('Character creation cancelled.', 'AbortError'); };

/** Fit and skin a humanoid locally; optionally complete its hidden texture with
 * a learned inpainting model. Geometry remains a silhouette-based estimate. */
export async function createImageAvatar(image, { rig, name = 'Image character', hiddenTexture = 'simple', signal, onProgress } = {}) {
  check(signal);
  if (!['simple','neural'].includes(hiddenTexture)) throw new Error('Unknown hidden texture method.');
  const width = image?.naturalWidth || image?.width, height = image?.naturalHeight || image?.height;
  if (![width,height].every(n => Number.isFinite(n) && n > 0) || width * height > 40_000_000) throw new Error('Choose a character image with at most 40 megapixels.');
  const report = (progress,message) => onProgress?.({ phase:'building',progress,message });
  report(.05,'Fitting the body to the detected silhouette…');
  let built, avatar, texture;
  try {
    built = buildImageAvatarGeometry({ landmarks:rig?.landmarks,mask:rig?.mask,width,height,signal });
    check(signal);
    const scale = Math.min(1,1024 / Math.max(width,height));
    const source = document.createElement('canvas');source.width = Math.max(1,Math.round(width * scale));source.height = Math.max(1,Math.round(height * scale));
    const context = source.getContext('2d',{willReadFrequently:true});
    if (!context) throw new Error('This browser could not read the character image.');
    context.drawImage(image,0,0,source.width,source.height);
    report(.3,'Preserving the visible face and clothing…');
    let painted = await buildAvatarAtlas({pixels:context.getImageData(0,0,source.width,source.height).data,width:source.width,height:source.height,
      mask:rig.mask,regions:built.regions,signal,onProgress:progress=>report(.3 + progress * .5,'Estimating colors for the sides and back…')});
    if (hiddenTexture === 'neural') {
      const {generateHiddenTexture} = await import('./image-avatar-neural-texture.js');
      painted = await generateHiddenTexture(painted,built.regions,{signal,onProgress});
    }
    const atlas = document.createElement('canvas');atlas.width = painted.width;atlas.height = painted.height;
    const atlasContext = atlas.getContext('2d');
    if (!atlasContext) throw new Error('This browser could not create the character texture.');
    const imageData = atlasContext.createImageData(painted.width,painted.height);imageData.data.set(painted.pixels);atlasContext.putImageData(imageData,0,0);
    texture = new THREE.CanvasTexture(atlas);texture.colorSpace = THREE.SRGBColorSpace;texture.name = hiddenTexture === 'neural' ? 'Photo and locally generated hidden texture' : 'Photo and estimated hidden colors';
    texture.anisotropy = 2;
    const material = new THREE.MeshStandardMaterial({name:'Character surface',map:texture,roughness:1,metalness:0});
    const previousMaterials = new Set();
    built.scene.traverse(node=>{if(node.isMesh){for(const old of [].concat(node.material || []))previousMaterials.add(old);node.material=material;}});
    for(const old of previousMaterials)old.dispose?.();
    check(signal);report(.9,'Attaching the skeleton and skin weights…');
    avatar = prepareAvatar({scene:built.scene,userData:{}},name.replace(/\.[^.]+$/,''));
    avatar.diagnostics = {...built.diagnostics,method:'pose-and-silhouette volume fitting',textureWidth:painted.width,textureHeight:painted.height,
      hiddenTexture,hiddenSurfaces:hiddenTexture === 'neural' ? 'estimated shape and LaMa neural texture completion' : 'estimated shape and sampled colors',regionColors:painted.regionColors,neuralModel:painted.neuralModel};
    avatar.root.userData.generation = {method:'pose-and-silhouette volume fitting',hiddenTexture,hiddenSurfaces:avatar.diagnostics.hiddenSurfaces,neuralModel:painted.neuralModel};
    check(signal);report(1,'3D character ready. Review the estimated sides and back.');
    return avatar;
  } catch(error) {
    if(avatar)avatar.dispose();else if(built?.scene)disposeAvatarScene(built.scene);
    texture?.dispose();throw error;
  }
}
