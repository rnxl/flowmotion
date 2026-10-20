/**
 * Retarget normalized MediaPipe motion onto a character's visible 2D skeleton.
 * All length and angle calculations use pixels, so differing image/video aspect
 * ratios never stretch the character. No inference, drawing, or mutable history.
 */
const EPSILON = 1e-7;
const MAX_HEAD_ROLL = Math.PI * 75 / 180;
const CORE = [11, 12, 23, 24];
const CHAINS = [[11, 13, 15], [12, 14, 16], [23, 25, 27], [24, 26, 28]];
const DETAILS = [[15, 19, [17, 19, 21]], [16, 20, [18, 20, 22]], [27, 31, [29, 31]], [28, 32, [30, 32]]];
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const smoothstep = value => { const t = clamp(value, 0, 1); return t * t * (3 - 2 * t); };
const valid = point => point && Number.isFinite(point.x) && Number.isFinite(point.y);
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const multiply = (point, scale) => ({ x: point.x * scale, y: point.y * scale });
const midpoint = (a, b) => multiply(add(a, b), .5);
const length = point => Math.hypot(point.x, point.y);
const angle = point => Math.atan2(point.y, point.x);
const wrap = value => Math.atan2(Math.sin(value), Math.cos(value));
const rotate = (point, radians) => ({ x: point.x * Math.cos(radians) - point.y * Math.sin(radians), y: point.x * Math.sin(radians) + point.y * Math.cos(radians) });
function confidence(point) {
  if (!valid(point)) return 0;
  // Interpolation can retain a held position while fading its influence. Its
  // explicit confidence takes precedence over the descriptive held flag.
  if (Number.isFinite(point.motionConfidence)) return clamp(point.motionConfidence,0,1);
  if (point.held) return 1;
  return Math.min(Number.isFinite(point.visibility) ? point.visibility : 1, Number.isFinite(point.presence) ? point.presence : 1);
}
const reliable = point => valid(point) && confidence(point) >= .35;
function pixelPoints(points, width, height) {
  return Array.from({ length: 33 }, (_, index) => {
    const point = points?.[index];
    if (!valid(point)) return null;
    const pixel = { ...point, x: point.x * width, y: point.y * height };
    return valid(pixel) ? pixel : null;
  });
}
function center(points, a, b) {
  return reliable(points[a]) && reliable(points[b]) ? midpoint(points[a], points[b]) : null;
}
function torso(points) {
  if (!CORE.every(index => reliable(points[index]))) return null;
  const root = midpoint(points[23], points[24]);
  const shoulders = midpoint(points[11], points[12]);
  const axis = sub(shoulders, root), size = length(axis);
  return size > EPSILON && Number.isFinite(size) ? { root, shoulders, axis, size } : null;
}
function median(values) {
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
function directionRotation(sourceA, sourceB, targetA, targetB, fallback) {
  if (!valid(targetA) || !valid(targetB)) return fallback;
  const influence=smoothstep((Math.min(confidence(targetA),confidence(targetB))-.35)/.25);
  if (!influence) return fallback;
  const from = sub(sourceB, sourceA), to = sub(targetB, targetA);
  if (!(length(from)>EPSILON&&length(to)>EPSILON)) return fallback;
  const observed=wrap(angle(to)-angle(from));
  return fallback+wrap(observed-fallback)*influence;
}

/** Blend changes from the source face, rather than absolute face axes. This
 * preserves the source's own tilt and stays continuous as visibility or a
 * profile's ear span crosses a threshold. Every cue fades instead of snapping. */
function headRoll(source, motion, sourceNeck, motionNeck, targetTorso, bodyRotation) {
  let x = 0, y = 0, strongest = 0;
  const addCue = (radians, strength, importance) => {
    strongest = Math.max(strongest, strength);
    x += Math.cos(radians) * strength * importance;
    y += Math.sin(radians) * strength * importance;
  };
  const confidenceWeight = (...points) => smoothstep((Math.min(...points.map(confidence)) - .2) / .4);
  if (valid(motion[0]) && motionNeck) {
    const from = sub(source[0], sourceNeck), to = sub(motion[0], motionNeck);
    if (length(from) > EPSILON && length(to) > EPSILON) {
      const relative = wrap(angle(to) - angle(from) - bodyRotation);
      // A nose crossing below its neck is ambiguous. Fade before the ±pi
      // boundary; a genuinely inverted torso is already in bodyRotation.
      const strength = confidenceWeight(motion[0], motion[11], motion[12])
        * smoothstep(length(to) / (targetTorso * .08))
        * smoothstep((1 + Math.cos(relative)) / .5);
      addCue(relative, strength, .35);
    }
  }
  for (const [left, right, minimum, importance] of [[7, 8, .06, 1], [2, 5, .035, .75]]) {
    if (!valid(motion[left]) || !valid(motion[right])) continue;
    const from = sub(source[left], source[right]), to = sub(motion[left], motion[right]);
    if (length(from) < EPSILON || length(to) < EPSILON) continue;
    const delta = angle(to) - angle(from) - bodyRotation;
    // Face pairs are unoriented axes: reversing left/right cannot flip the
    // face. Near a perpendicular axis either sign is ambiguous, so fade its
    // influence to zero before that branch changes sign.
    const relative = Math.atan2(Math.sin(2 * delta), Math.cos(2 * delta)) / 2;
    const strength = confidenceWeight(motion[left], motion[right])
      * smoothstep(length(to) / (targetTorso * minimum) - 1)
      * smoothstep(Math.abs(Math.cos(relative)) / .5);
    addCue(relative, strength, importance);
  }
  x += 1 - strongest; // Missing face cues preserve the source's rest tilt.
  return Math.hypot(x, y) > EPSILON ? clamp(Math.atan2(y, x), -MAX_HEAD_ROLL, MAX_HEAD_ROLL) : 0;
}

/**
 * rig: 33 normalized source points, or {landmarks}; all source x/y must be finite.
 * sourceWidth/sourceHeight: dimensions of the character texture in pixels.
 * width/height: dimensions of the output in pixels.
 * track: {frames:[{landmarks}]} used only to calibrate one median torso scale.
 * pose: optional normalized motion pose for single-frame preview calibration.
 *
 * retarget(pose) returns a new normalized landmark array. It is deterministic
 * for a given pose and does not modify or retain input objects. Missing motion
 * joints use the character's rest direction relative to the current torso.
 */
export function createRetargeter({ rig, sourceWidth, sourceHeight, width, height, track, pose } = {}) {
  if (![sourceWidth, sourceHeight, width, height].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error('Retargeting needs positive source and output dimensions.');
  }
  const normalized = Array.isArray(rig) ? rig : rig?.landmarks;
  if (normalized?.length !== 33 || !normalized.every(valid)) throw new Error('Retargeting needs 33 finite character landmarks.');
  const source = pixelPoints(normalized, sourceWidth, sourceHeight);
  if (source.some(point => !point)) throw new Error('The character landmarks exceed the usable coordinate range.');
  // Source confidence affects detection review, not its edited rest skeleton.
  const sourceCore = source.map(point => ({ ...point, visibility: 1, presence: 1 }));
  const sourceBody = torso(sourceCore);
  if (!sourceBody) throw new Error('The character shoulders and hips must define a torso.');
  const sampleBodies = [];
  for (const frame of track?.frames || []) {
    const body = torso(pixelPoints(frame.landmarks, width, height));
    if (body) sampleBodies.push(body);
  }
  const previewBody = torso(pixelPoints(pose, width, height));
  const sampleLengths = sampleBodies.map(body => body.size);
  const targetLength = sampleLengths.length ? median(sampleLengths) : previewBody?.size;
  const fitScale = Math.min(width / sourceWidth, height / sourceHeight);
  const scale = targetLength ? targetLength / sourceBody.size : fitScale;
  if (!(Number.isFinite(scale) && scale > 0)) throw new Error('The motion has an invalid body scale.');
  const reference = sampleBodies[0] || previewBody;
  const referenceRotation = reference ? wrap(angle(reference.axis) - angle(sourceBody.axis)) : 0;
  const fallbackRoot = reference?.root || {
    x: (width - sourceWidth * scale) / 2 + sourceBody.root.x * scale,
    y: (height - sourceHeight * scale) / 2 + sourceBody.root.y * scale,
  };
  const sourceNeckVector = sub(source[0], sourceBody.shoulders);
  const calibration = Object.freeze({
    method: sampleLengths.length ? 'median-torso' : previewBody ? 'single-pose' : 'source-fit',
    sampleCount: sampleLengths.length || (previewBody ? 1 : 0),
    sourceTorsoLength: sourceBody.size, targetTorsoLength: sourceBody.size * scale,
  });

  function retarget(motionPose) {
    const motion = pixelPoints(motionPose, width, height), body = torso(motion);
    const bodyRotation = body ? wrap(angle(body.axis) - angle(sourceBody.axis)) : referenceRotation;
    const rigidOffset = point => multiply(rotate(sub(point, sourceBody.root), bodyRotation), scale);
    let root = center(motion, 23, 24);
    if (!root) {
      const hip = [23, 24].find(index => reliable(motion[index]));
      if (hip !== undefined) root = sub(motion[hip], rigidOffset(source[hip]));
      else {
        const shoulders = center(motion, 11, 12);
        root = shoulders ? sub(shoulders, rigidOffset(sourceBody.shoulders)) : fallbackRoot;
      }
    }
    // One rigid torso preserves shoulder width, hip width, torso length, and
    // their relative offsets. Shoulder detections cannot shear the source body.
    const target = source.map(point => add(root, rigidOffset(point)));
    const rotations = new Map();
    for (const chain of CHAINS) {
      let previousRotation = bodyRotation;
      for (let index = 1; index < chain.length; index++) {
        const start = chain[index - 1], end = chain[index];
        const rotation = directionRotation(source[start], source[end], motion[start], motion[end], previousRotation);
        target[end] = add(target[start], multiply(rotate(sub(source[end], source[start]), rotation), scale));
        rotations.set(end, rotation); previousRotation = rotation;
      }
    }
    // Fingers and heel/toe landmarks are rigid local groups, avoiding changes
    // to the character's hand or foot shape when a detail is occluded.
    for (const [anchor, directionPoint, members] of DETAILS) {
      const rotation = directionRotation(source[anchor], source[directionPoint], motion[anchor], motion[directionPoint], rotations.get(anchor) ?? bodyRotation);
      for (const index of members) target[index] = add(target[anchor], multiply(rotate(sub(source[index], source[anchor]), rotation), scale));
    }
    const shoulders = midpoint(target[11], target[12]);
    const motionShoulders = valid(motion[11]) && valid(motion[12]) ? midpoint(motion[11], motion[12]) : null;
    const headRotation = bodyRotation + headRoll(source, motion, sourceBody.shoulders, motionShoulders, body?.size || calibration.targetTorsoLength, bodyRotation);
    // Rotate the complete source neck-to-face group together. The face remains
    // rigid and its placement cannot stretch to the driving actor's head size.
    for (let index = 0; index <= 10; index++) {
      const offset = add(sourceNeckVector, sub(source[index], source[0]));
      target[index] = add(shoulders, multiply(rotate(offset, headRotation), scale));
    }
    return target.map((point, index) => ({
      ...source[index], x: point.x / width, y: point.y / height,
      z: Number.isFinite(source[index].z) ? source[index].z * sourceWidth * scale / width : 0,
    }));
  }
  return Object.freeze({ scale, calibration, retarget });
}
