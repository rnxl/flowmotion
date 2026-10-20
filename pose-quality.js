/** Pure confidence, crop projection and temporal filtering helpers. */
const clamp = (value, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const valid = point => point && Number.isFinite(point.x) && Number.isFinite(point.y);
const NAMED_JOINTS = [[0, 'Face'], [2, 'Left eye'], [5, 'Right eye'], [7, 'Left ear'], [8, 'Right ear'], [11, 'Left shoulder'], [12, 'Right shoulder'], [13, 'Left elbow'], [14, 'Right elbow'], [15, 'Left wrist'], [16, 'Right wrist'], [23, 'Left hip'], [24, 'Right hip'], [25, 'Left knee'], [26, 'Right knee'], [27, 'Left ankle'], [28, 'Right ankle']];
const CORE = [11, 12, 23, 24];

/** Float32 mask rows need four-pixel alignment in the vendored WASM runtime. */
export function alignedInferenceSize(width, height) {
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) throw new Error('Image dimensions must be positive.');
  const alignedWidth = Math.max(4, Math.ceil(width / 4) * 4);
  return { width: alignedWidth, height: Math.max(1, Math.round(height * alignedWidth / width)) };
}

/** A failed GPU readback can look like a valid all-zero float mask. Never let
 * that silently erase a detected character when the mask becomes alpha. */
export function validateSegmentationMask(mask) {
  const invalid = () => Object.assign(new Error('The character cutout could not be read. Detect the character again or try a different image.'), { code: 'POSE_MASK_INVALID' });
  if (!mask || !Number.isInteger(mask.width) || !Number.isInteger(mask.height) || mask.width < 1 || mask.height < 1 || mask.data?.length !== mask.width * mask.height) throw invalid();
  let foreground = false;
  for (const value of mask.data) {
    if (!Number.isFinite(value)) throw invalid();
    // The renderer feathers from 0.25 to 0.75, so weaker masks are invisible.
    if (value > .25) foreground = true;
  }
  if (!foreground) throw invalid();
  return mask;
}

export function pointConfidence(point) {
  if (!valid(point)) return 0;
  const visibility = Number.isFinite(point.visibility) ? point.visibility : 0;
  const presence = Number.isFinite(point.presence) ? point.presence : 1;
  return clamp(Math.min(visibility, presence));
}

export function assessPose(landmarks) {
  const confidence = index => pointConfidence(landmarks?.[index]);
  const uncertainJoints = NAMED_JOINTS.map(([index, name]) => ({ index, name, confidence: confidence(index) }))
    .filter(joint => joint.confidence < .6 || !valid(landmarks?.[joint.index]) || landmarks[joint.index].x < 0 || landmarks[joint.index].x > 1 || landmarks[joint.index].y < 0 || landmarks[joint.index].y > 1);
  const coreConfidence = CORE.reduce((sum, index) => sum + confidence(index), 0) / CORE.length;
  const bodyConfidence = NAMED_JOINTS.reduce((sum, [index]) => sum + confidence(index), 0) / NAMED_JOINTS.length;
  const score = .35 * coreConfidence + .65 * bodyConfidence;
  const level = score < .55 || coreConfidence < .45 ? 'poor' : score >= .8 && uncertainJoints.length === 0 ? 'good' : 'review';
  const warnings = [];
  if (uncertainJoints.length) warnings.push(`Check ${uncertainJoints.slice(0, 4).map(joint => joint.name.toLowerCase()).join(', ')}${uncertainJoints.length > 4 ? ' and other marked joints' : ''}. These positions are uncertain or outside the image.`);
  if (level === 'poor') warnings.push('The body is not clear enough for a reliable automatic rig. Adjust the joints before animating.');
  return { score, coreConfidence, level, needsReview: level !== 'good', uncertainJoints, warnings, model: 'pose-landmarker-full' };
}

function paddedBounds(minX, minY, maxX, maxY) {
  const padX = Math.max(.035, (maxX - minX) * .18);
  const padY = Math.max(.035, (maxY - minY) * .12);
  const x = clamp(minX - padX), y = clamp(minY - padY);
  const right = clamp(maxX + padX), bottom = clamp(maxY + padY);
  const width = right - x, height = bottom - y;
  return width > .04 && height > .08 && width * height < .8 ? { x, y, width, height } : null;
}

/** Crop only when a detected torso anchors enough reliable body landmarks. */
export function cropFromPose(landmarks) {
  // Missing wrists/ankles could make a tighter crop cut off the actual body.
  if ([...CORE, 0, 15, 16, 27, 28].some(index => pointConfidence(landmarks?.[index]) < .5)) return null;
  const points = (landmarks || []).filter(point => pointConfidence(point) >= .45);
  if (points.length < 8) return null;
  return paddedBounds(Math.min(...points.map(p => p.x)), Math.min(...points.map(p => p.y)), Math.max(...points.map(p => p.x)), Math.max(...points.map(p => p.y)));
}

/** Find foreground bounds only when the source actually contains transparency. */
export function cropFromAlpha(rgba, width, height) {
  if (!rgba || rgba.length !== width * height * 4 || width < 1 || height < 1) return null;
  let minX = width, minY = height, maxX = -1, maxY = -1, transparent = 0, foreground = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const alpha = rgba[(y * width + x) * 4 + 3];
    if (alpha < 245) transparent++;
    if (alpha < 32) continue;
    foreground++; minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  if (transparent < width * height * .02 || foreground < Math.max(4, width * height * .005)) return null;
  return paddedBounds(minX / width, minY / height, (maxX + 1) / width, (maxY + 1) / height);
}

/** Restore crop-normalized landmarks, including x-scaled depth, to the source. */
export function projectLandmarks(landmarks, crop) {
  return landmarks.map(point => ({ ...point, x: crop.x + point.x * crop.width, y: crop.y + point.y * crop.height, z: Number.isFinite(point.z) ? point.z * crop.width : 0 }));
}

/** Project a crop mask back to full-frame coordinates. Outside the crop is 0. */
export function projectMask(mask, crop, width, height) {
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = ((x + .5) / width - crop.x) / crop.width;
    const v = ((y + .5) / height - crop.y) / crop.height;
    if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
    const sx = clamp(u * mask.width - .5, 0, mask.width - 1), sy = clamp(v * mask.height - .5, 0, mask.height - 1);
    const x0 = Math.floor(sx), y0 = Math.floor(sy), x1 = Math.min(x0 + 1, mask.width - 1), y1 = Math.min(y0 + 1, mask.height - 1);
    const tx = sx - x0, ty = sy - y0;
    data[y * width + x] = (mask.data[y0 * mask.width + x0] * (1 - tx) + mask.data[y0 * mask.width + x1] * tx) * (1 - ty)
      + (mask.data[y1 * mask.width + x0] * (1 - tx) + mask.data[y1 * mask.width + x1] * tx) * ty;
  }
  return { data, width, height };
}

/**
 * Light adaptive filtering on top of MediaPipe VIDEO tracking. Fast movement
 * gets less filtering; weak detections briefly hold an actual prior position.
 * No default skeleton or extrapolated motion is inserted for missing joints.
 */
export function createPoseSmoother({ minConfidence = .45, holdSeconds = .25 } = {}) {
  let previous, lastTime;
  let reliableTimes = [];
  return {
    reset() { previous = undefined; lastTime = undefined; reliableTimes = []; },
    update(landmarks, time) {
      if (!Array.isArray(landmarks) || landmarks.length !== 33 || !landmarks.every(valid) || !Number.isFinite(time)) return null;
      const restart = !previous || time <= lastTime || time - lastTime > .5;
      const dt = restart ? 0 : time - lastTime;
      if (restart) reliableTimes = [];
      const next = landmarks.map((point, index) => {
        const confidence = pointConfidence(point);
        if (confidence < minConfidence) {
          if (!restart && time - reliableTimes[index] <= holdSeconds) return { ...point, x: previous[index].x, y: previous[index].y, z: previous[index].z, held: true };
          return { ...point, held: false };
        }
        const wasReliable = !restart && time - reliableTimes[index] <= holdSeconds;
        reliableTimes[index] = time;
        if (!wasReliable) return { ...point, held: false };
        const speed = Math.hypot(point.x - previous[index].x, point.y - previous[index].y) / Math.max(dt, .001);
        const tau = .075 / (1 + speed * 8);
        const alpha = clamp(1 - Math.exp(-dt / tau), .25, .98);
        return { ...point, x: previous[index].x + (point.x - previous[index].x) * alpha, y: previous[index].y + (point.y - previous[index].y) * alpha,
          z: Number.isFinite(point.z) ? (Number.isFinite(previous[index].z) ? previous[index].z + (point.z - previous[index].z) * alpha : point.z) : 0, held: false };
      });
      previous = next; lastTime = time;
      return next;
    },
  };
}
