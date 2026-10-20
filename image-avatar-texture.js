/** Source texture and color estimates for surfaces a single image cannot show. */
const check = signal => { if (signal?.aborted) throw new DOMException('Character creation cancelled.', 'AbortError'); };
const pause = () => new Promise(resolve => setTimeout(resolve, 0));
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

export async function buildAvatarAtlas({ pixels, width, height, mask, regions, signal, onProgress } = {}) {
  check(signal);
  if (![width,height].every(n => Number.isInteger(n) && n > 0 && n <= 1024)
    || !pixels || pixels.length !== width * height * 4) throw new Error('The character texture has invalid dimensions.');
  if (!mask?.data || !Number.isInteger(mask.width) || !Number.isInteger(mask.height)
    || mask.width < 1 || mask.height < 1 || mask.data.length !== mask.width * mask.height) throw new Error('A complete person mask is required to create the character.');
  if (!Array.isArray(regions) || regions.length < 1 || regions.length > 64) throw new Error('The character has no usable texture regions.');
  const total = width * height, foreground = new Uint8Array(total), nearest = new Int32Array(total);
  nearest.fill(-1);
  const queue = new Int32Array(total), divisor = mask.data instanceof Float32Array || mask.data instanceof Float64Array ? 1 : 255;
  let end = 0;
  for (let y = 0; y < height; y++) {
    const my = Math.min(mask.height - 1, Math.floor((y + .5) * mask.height / height));
    for (let x = 0; x < width; x++) {
      const i = y * width + x, mx = Math.min(mask.width - 1, Math.floor((x + .5) * mask.width / width));
      const probability = mask.data[my * mask.width + mx] / divisor;
      if (Number.isFinite(probability) && probability >= .5 && pixels[i * 4 + 3] >= 128) {
        foreground[i] = 1; nearest[i] = i; queue[end++] = i;
      }
    }
    if (y % 128 === 127) { await pause(); check(signal); }
  }
  const foregroundPixels = end;
  if (foregroundPixels < Math.max(8, total * .005)) throw new Error('The person mask is empty. Choose a clearer full-body image.');
  // Extend only foreground colors into the UV margin. Background pixels never
  // become clothing and transparent edges do not leave holes in the 3D surface.
  const visit = (next, source) => { if (nearest[next] === -1) { nearest[next] = source; queue[end++] = next; } };
  for (let start = 0; start < end; start++) {
    const i = queue[start], x = i % width, seed = nearest[i];
    if (x) visit(i - 1, seed);
    if (x + 1 < width) visit(i + 1, seed);
    if (i >= width) visit(i - width, seed);
    if (i + width < total) visit(i + width, seed);
    if (start % 65536 === 65535) { await pause(); check(signal); }
  }
  const atlasWidth = width * 2, atlas = new Uint8ClampedArray(atlasWidth * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = nearest[y * width + x] * 4, to = (y * atlasWidth + x) * 4;
      atlas[to] = pixels[from]; atlas[to + 1] = pixels[from + 1]; atlas[to + 2] = pixels[from + 2]; atlas[to + 3] = 255;
    }
  }
  const rows = Math.ceil(regions.length / 4), regionColors = [];
  for (let index = 0; index < regions.length; index++) {
    check(signal);
    const region = regions[index], channels = [[],[],[]], points = region.samples || region.samplePoints || [];
    for (const point of points) {
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
      const cx = clamp(Math.round(point.x * (width - 1)),0,width - 1), cy = clamp(Math.round(point.y * (height - 1)),0,height - 1);
      const radius = Math.max(1, Math.round(Math.min(width,height) / 150));
      for (let y = Math.max(0,cy - radius); y <= Math.min(height - 1,cy + radius); y++) {
        for (let x = Math.max(0,cx - radius); x <= Math.min(width - 1,cx + radius); x++) {
          const i = y * width + x;
          if (!foreground[i]) continue;
          for (let channel = 0; channel < 3; channel++) channels[channel].push(pixels[i * 4 + channel]);
        }
      }
    }
    if (!channels[0].length) {
      const point = points.find(p => Number.isFinite(p?.x) && Number.isFinite(p?.y));
      if (!point) throw new Error(`Missing texture samples for ${region.name}.`);
      const i = nearest[clamp(Math.round(point.y * (height - 1)),0,height - 1) * width + clamp(Math.round(point.x * (width - 1)),0,width - 1)];
      for (let channel = 0; channel < 3; channel++) channels[channel].push(pixels[i * 4 + channel]);
    }
    const color = channels.map(values => values.sort((a,b) => a - b)[Math.floor(values.length / 2)]);
    regionColors.push({ name: region.name, color });
    const tile = region.tileIndex ?? index, col = tile % 4, row = Math.floor(tile / 4);
    if (!Number.isInteger(tile) || tile < 0 || tile >= regions.length) throw new Error('The character texture tile is invalid.');
    const left = width + Math.floor(col * width / 4), right = width + Math.floor((col + 1) * width / 4);
    const top = Math.floor(row * height / rows), bottom = Math.floor((row + 1) * height / rows);
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const offset = (y * atlasWidth + x) * 4;
      atlas[offset] = color[0]; atlas[offset + 1] = color[1]; atlas[offset + 2] = color[2]; atlas[offset + 3] = 255;
    }
    onProgress?.((index + 1) / regions.length);
    await pause();
  }
  check(signal);
  return { pixels: atlas, width: atlasWidth, height, foregroundPixels, regionColors };
}
