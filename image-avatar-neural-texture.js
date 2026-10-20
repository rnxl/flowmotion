import { sampleImageAvatarRegionSource, sampleImageAvatarCrownSource } from './image-avatar-geometry.js';

const SIZE = 512, COLUMNS = 4;
const clamp = (v, low = 0, high = 1) => Math.max(low, Math.min(high, v));
const check = signal => { if (signal?.aborted) throw new DOMException('Character creation cancelled.', 'AbortError'); };

function photo(atlas, point) {
  const width = atlas.width / 2, height = atlas.height;
  const x = clamp(point.x) * (width - 1), y = clamp(point.y) * (height - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(x0 + 1, width - 1), y1 = Math.min(y0 + 1, height - 1);
  const fx = x - x0, fy = y - y0;
  return [0,1,2].map(c => (atlas.pixels[(y0 * atlas.width + x0) * 4 + c] * (1-fx) + atlas.pixels[(y0 * atlas.width + x1) * 4 + c] * fx) * (1-fy)
    + (atlas.pixels[(y1 * atlas.width + x0) * 4 + c] * (1-fx) + atlas.pixels[(y1 * atlas.width + x1) * 4 + c] * fx) * fy);
}

/** Pack rear-surface charts together for one bounded 512px neural evaluation.
 * Side strips supply clothing context. The central rear is unknown, not a
 * mirrored front. Hair-only context keeps eyes and mouths off the rear head. */
export function prepareHiddenTextureInput(atlas, regions) {
  if (!atlas?.pixels || atlas.width % 2 || !regions?.length || regions.length > 16) throw new Error('Invalid hidden-surface atlas.');
  const pixels = new Uint8ClampedArray(SIZE * SIZE * 4), mask = new Uint8Array(SIZE * SIZE), rows = Math.ceil(regions.length / COLUMNS);
  const tileWidth = SIZE / COLUMNS, tileHeight = SIZE / rows;
  for (const region of regions) {
    if (region.texture?.layout !== 'rear-semicircle-v1') throw new Error('This character has no spatial rear-surface coordinates.');
    const col = region.tileIndex % COLUMNS, row = Math.floor(region.tileIndex / COLUMNS), padding = region.texture.padding;
    for (let y = Math.floor(row * tileHeight); y < Math.floor((row + 1) * tileHeight); y++) {
      for (let x = col * tileWidth; x < (col + 1) * tileWidth; x++) {
        const u = clamp(((x + .5 - col * tileWidth) / tileWidth - padding) / (1 - 2 * padding));
        const v = clamp(((y + .5 - row * tileHeight) / tileHeight - padding) / (1 - 2 * padding));
        let point = sampleImageAvatarRegionSource(region, u, v);
        if (region.name === 'head' && u > .035 && u < .965) {
          // Use observed crown/hair only, even when the front face is expressive.
          point = sampleImageAvatarCrownSource(region,u,v);
        }
        const color = photo(atlas, point), i = y * SIZE + x;
        pixels.set([...color,255],i * 4);
        // Keep a continuous observed boundary on all four sides of each chart.
        mask[i] = u > .16 && u < .84 && v > .07 && v < .93 ? 1 : 0;
      }
    }
  }
  // Opaque unused tiles avoid transparent/uninitialized input to the model.
  for (let i = 0; i < SIZE * SIZE; i++) pixels[i * 4 + 3] = 255;
  return { pixels, mask, width:SIZE, height:SIZE, regions, rows };
}

/** Commit generated pixels only to the hidden half. The source face is exact. */
export function applyHiddenTextureOutput(atlas, input, generated) {
  if (!(generated instanceof Uint8ClampedArray) || generated.length !== SIZE * SIZE * 4) throw new Error('The local model returned an invalid texture.');
  const pixels = atlas.pixels.slice(), width = atlas.width / 2;
  for (let y = 0; y < atlas.height; y++) for (let x = 0; x < width; x++) {
    const sx = Math.min(SIZE - 1, Math.floor((x + .5) / width * SIZE)), sy = Math.min(SIZE - 1, Math.floor((y + .5) / atlas.height * SIZE));
    const i = sy * SIZE + sx, to = (y * atlas.width + width + x) * 4;
    const col = Math.floor(sx / (SIZE / COLUMNS)), row = Math.floor(sy / (SIZE / input.rows));
    const region = input.regions.find(r => r.tileIndex === row * COLUMNS + col);
    if (!region) continue;
    const pad = region.texture.padding;
    const u = clamp(((sx + .5) / (SIZE / COLUMNS) - col - pad) / (1 - 2 * pad));
    const v = clamp(((sy + .5) / (SIZE / input.rows) - row - pad) / (1 - 2 * pad));
    const feather = input.mask[i] ? clamp(Math.min(u - .16,.84-u,v-.07,.93-v) / .045) : 0;
    for (let c = 0; c < 3; c++) pixels[to+c] = input.pixels[i*4+c] * (1-feather) + generated[i*4+c] * feather;
    pixels[to+3] = 255;
  }
  return {...atlas,pixels,hiddenTexture:'neural'};
}

export async function generateHiddenTexture(atlas, regions, {signal,onProgress,createInpainter} = {}) {
  check(signal);
  const input = prepareHiddenTextureInput(atlas, regions);
  const factory = createInpainter || (await import('./neural-inpaint.js')).createNeuralInpainter;
  let model;
  try {
    model = await factory({signal,onProgress});
    check(signal);
    onProgress?.({phase:'generating',progress:0,message:'Generating clothing, hair and skin detail for the sides and back…'});
    const output = await model.inpaint({...input,signal,onProgress});
    check(signal);
    const painted = applyHiddenTextureOutput(atlas,input,output);
    return {...painted,neuralModel:model.info};
  } finally { await model?.dispose(); }
}
