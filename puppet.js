/**
 * Canvas 2D texture mapping for an articulated character cutout.
 * Landmark indices follow MediaPipe's 33-point pose layout; x/y are normalized.
 */

const EPSILON = 1e-7;
const DEFAULT_POINTS = [
  [.50, .145], [.518, .130], [.530, .130], [.542, .134],
  [.482, .130], [.470, .130], [.458, .134], [.555, .147],
  [.445, .147], [.520, .172], [.480, .172], [.610, .260],
  [.390, .260], [.660, .410], [.340, .410], [.700, .550],
  [.300, .550], [.713, .575], [.287, .575], [.710, .585],
  [.290, .585], [.692, .568], [.308, .568], [.565, .530],
  [.435, .530], [.575, .730], [.425, .730], [.585, .915],
  [.415, .915], [.578, .940], [.422, .940], [.625, .955],
  [.375, .955],
];
const DEFAULT_LANDMARKS = DEFAULT_POINTS.map(([x, y]) => Object.freeze({ x, y, z: 0, visibility: 1 }));
const LEG_BONES = [[23, 25, .22], [24, 26, .22], [25, 27, .16], [26, 28, .16], [27, 31, .13], [28, 32, .13]];
const ARM_BONES = [[11, 13, .16], [12, 14, .16], [13, 15, .13], [14, 16, .13], [15, 19, .105], [16, 20, .105]];
const TORSO_TRIANGLES = [[0, 1, 2], [0, 2, 3]];

/** Return independent, editable full-body source landmarks. */
export function defaultRig() {
  return DEFAULT_LANDMARKS.map(point => ({ ...point }));
}

const validPoint = point => point && Number.isFinite(point.x) && Number.isFinite(point.y);
const visiblePoint = point => validPoint(point) && (!Number.isFinite(point.visibility) || point.visibility > .05);
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const midpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const multiply = (a, factor) => ({ x: a.x * factor, y: a.y * factor });
const subtract = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });

/** Invisible and malformed points do not enlarge the returned bounds. */
export function poseBounds(landmarks) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const point of Array.isArray(landmarks) ? landmarks : []) {
    if (!visiblePoint(point)) continue;
    minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
  }
  if (minX === Infinity) return { x: 0, y: 0, minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0, centerX: 0, centerY: 0 };
  return { x: minX, y: minY, minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY, centerX: (minX + maxX) / 2, centerY: (minY + maxY) / 2 };
}

/** Smooth tracked coordinates, holding the last good point during occlusion. */
export function interpolatePose(from, to, amount = .5) {
  const t = Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : .5;
  return DEFAULT_LANDMARKS.map((fallback, index) => {
    const start = validPoint(from?.[index]) ? from[index] : visiblePoint(to?.[index]) ? to[index] : fallback;
    const end = visiblePoint(to?.[index]) ? to[index] : start;
    return {
      x: start.x + (end.x - start.x) * t,
      y: start.y + (end.y - start.y) * t,
      z: (Number.isFinite(start.z) ? start.z : 0) + ((Number.isFinite(end.z) ? end.z : 0) - (Number.isFinite(start.z) ? start.z : 0)) * t,
      visibility: Number.isFinite(end.visibility) ? end.visibility : 1,
    };
  });
}

/**
 * Canvas affine matrix mapping a source bone's endpoints onto a target bone.
 * perpendicularScale optionally controls thickness independently of length.
 * Degenerate inputs return null rather than producing nonfinite transforms.
 */
export function boneTransform(sourceA, sourceB, targetA, targetB, perpendicularScale) {
  return transformPreparedBone(prepareBone(sourceA, sourceB), targetA, targetB, perpendicularScale);
}

function prepareBone(sourceA, sourceB) {
  if (!validPoint(sourceA) || !validPoint(sourceB)) return null;
  const sourceLength = distance(sourceA, sourceB);
  if (sourceLength < EPSILON) return null;
  const sourceU = multiply(subtract(sourceB, sourceA), 1 / sourceLength);
  return { sourceA, sourceLength, sourceU, sourceV: { x: -sourceU.y, y: sourceU.x } };
}

function transformPreparedBone(bone, targetA, targetB, perpendicularScale) {
  if (!bone || !validPoint(targetA) || !validPoint(targetB)) return null;
  const targetLength = distance(targetA, targetB);
  if (targetLength < EPSILON) return null;
  const { sourceA, sourceLength, sourceU, sourceV } = bone;
  const targetU = multiply(subtract(targetB, targetA), 1 / targetLength);
  const targetV = { x: -targetU.y, y: targetU.x };
  const along = targetLength / sourceLength;
  const across = Number.isFinite(perpendicularScale) && perpendicularScale > 0 ? perpendicularScale : along;
  const a = targetU.x * along * sourceU.x + targetV.x * across * sourceV.x;
  const b = targetU.y * along * sourceU.x + targetV.y * across * sourceV.x;
  const c = targetU.x * along * sourceU.y + targetV.x * across * sourceV.y;
  const d = targetU.y * along * sourceU.y + targetV.y * across * sourceV.y;
  return { a, b, c, d, e: targetA.x - a * sourceA.x - c * sourceA.y, f: targetA.y - b * sourceA.x - d * sourceA.y };
}

/** Map three image coordinates onto a target triangle. */
export function triangleTransform(source, target) {
  return transformPreparedTriangle(prepareTriangle(source), target);
}

function prepareTriangle(source) {
  if (source?.length !== 3 || !source.every(validPoint)) return null;
  const [p, q, r] = source;
  const determinant = (q.x - p.x) * (r.y - p.y) - (r.x - p.x) * (q.y - p.y);
  if (Math.abs(determinant) < EPSILON) return null;
  return { p, qx: q.x - p.x, qy: q.y - p.y, rx: r.x - p.x, ry: r.y - p.y, determinant };
}

function transformPreparedTriangle(source, target) {
  if (!source || target?.length !== 3 || !target.every(validPoint)) return null;
  const { p, qx, qy, rx, ry, determinant } = source;
  const [u, v, w] = target;
  const targetDeterminant = (v.x - u.x) * (w.y - u.y) - (w.x - u.x) * (v.y - u.y);
  if (Math.abs(targetDeterminant) < EPSILON) return null;
  const a = ((v.x - u.x) * ry - (w.x - u.x) * qy) / determinant;
  const c = ((w.x - u.x) * qx - (v.x - u.x) * rx) / determinant;
  const b = ((v.y - u.y) * ry - (w.y - u.y) * qy) / determinant;
  const d = ((w.y - u.y) * qx - (v.y - u.y) * rx) / determinant;
  return { a, b, c, d, e: u.x - a * p.x - c * p.y, f: u.y - b * p.x - d * p.y };
}

function texture(ctx, image, matrix, sourceWidth, sourceHeight) {
  if (!matrix || !Number.isFinite(matrix.a) || !Number.isFinite(matrix.b) || !Number.isFinite(matrix.c) || !Number.isFinite(matrix.d) || !Number.isFinite(matrix.e) || !Number.isFinite(matrix.f)) return false;
  ctx.transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f);
  ctx.drawImage(image, 0, 0, sourceWidth, sourceHeight);
  return true;
}

function drawTriangle(ctx, image, source, target, sourceWidth, sourceHeight) {
  const matrix = transformPreparedTriangle(source, target);
  if (!matrix) return false;
  // Half a pixel of overlap avoids transparent seams on the torso diagonal.
  const center = multiply(target.reduce(add, { x: 0, y: 0 }), 1 / 3);
  const expanded = target.map(point => {
    const offset = subtract(point, center);
    return add(point, multiply(offset, .45 / Math.max(1, Math.hypot(offset.x, offset.y))));
  });
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(expanded[0].x, expanded[0].y);
  ctx.lineTo(expanded[1].x, expanded[1].y);
  ctx.lineTo(expanded[2].x, expanded[2].y);
  ctx.closePath();
  ctx.clip();
  const drawn = texture(ctx, image, matrix, sourceWidth, sourceHeight);
  ctx.restore();
  return drawn;
}

function capsulePath(ctx, a, b, radius) {
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  ctx.beginPath();
  ctx.arc(a.x, a.y, radius, angle + Math.PI / 2, angle + Math.PI * 1.5);
  ctx.arc(b.x, b.y, radius, angle - Math.PI / 2, angle + Math.PI / 2);
  ctx.closePath();
}

function drawBone(ctx, image, bone, target, scale, sourceWidth, sourceHeight) {
  const { start, end, sourceRadius } = bone;
  const matrix = transformPreparedBone(bone.basis, target[start], target[end], scale);
  if (!matrix || !Number.isFinite(sourceRadius) || sourceRadius <= 0) return false;
  ctx.save();
  capsulePath(ctx, target[start], target[end], Math.max(.5, sourceRadius * scale));
  ctx.clip();
  const drawn = texture(ctx, image, matrix, sourceWidth, sourceHeight);
  ctx.restore();
  return drawn;
}

function torsoQuad(points) {
  const shoulderVector = subtract(points[11], points[12]);
  const hipVector = subtract(points[23], points[24]);
  return [
    add(points[11], multiply(shoulderVector, .10)),
    subtract(points[12], multiply(shoulderVector, .10)),
    subtract(points[24], multiply(hipVector, .18)),
    add(points[23], multiply(hipVector, .18)),
  ];
}

function headGeometry(points, shoulderWidth) {
  const shoulderCenter = midpoint(points[11], points[12]);
  const center = add(points[0], multiply(subtract(points[0], shoulderCenter), .10));
  const earWidth = distance(points[7], points[8]);
  const radiusX = Math.max(shoulderWidth * .27, Math.min(earWidth * .80, shoulderWidth * .45));
  const radiusY = Math.max(radiusX * 1.30, distance(points[0], shoulderCenter) * .58);
  let angle = Math.atan2(points[7].y - points[8].y, points[7].x - points[8].x);
  // Ear landmark order reverses when the person turns their back. Resolve that
  // 180-degree ambiguity with the neck direction rather than flipping the face
  // upside down. A real upside-down pose still follows the inverted neck.
  const neckDirection = subtract(shoulderCenter, points[0]);
  if (-Math.sin(angle) * neckDirection.x + Math.cos(angle) * neckDirection.y < 0) angle += Math.PI;
  angle = Math.atan2(Math.sin(angle), Math.cos(angle));
  return { center, radiusX, radiusY, angle };
}

function drawHead(ctx, image, from, target, targetShoulderWidth, sourceWidth, sourceHeight) {
  const to = headGeometry(target, targetShoulderWidth);
  if (![from.radiusX, from.radiusY, to.radiusX, to.radiusY].every(value => value > EPSILON && Number.isFinite(value))) return false;
  ctx.save();
  ctx.translate(to.center.x, to.center.y);
  ctx.rotate(to.angle);
  ctx.beginPath();
  ctx.ellipse(0, 0, to.radiusX, to.radiusY, 0, 0, Math.PI * 2);
  ctx.clip();
  ctx.scale(to.radiusX / from.radiusX, to.radiusY / from.radiusY);
  ctx.rotate(-from.angle);
  ctx.translate(-from.center.x, -from.center.y);
  ctx.drawImage(image, 0, 0, sourceWidth, sourceHeight);
  ctx.restore();
  return true;
}

/** Snapshot source geometry once. Prepare again after editing the rig or texture. */
export function preparePuppet({ image, rig, cutout } = {}) {
  const sourceImage = cutout && typeof cutout === 'object' ? cutout : image;
  const sourceWidth = sourceImage?.naturalWidth || sourceImage?.videoWidth || sourceImage?.width;
  const sourceHeight = sourceImage?.naturalHeight || sourceImage?.videoHeight || sourceImage?.height;
  if (!sourceImage || ![sourceWidth, sourceHeight].every(value => Number.isFinite(value) && value > 0)) return null;
  const sourceNormalized = DEFAULT_LANDMARKS.map((point, index) => ({ ...(validPoint(rig?.[index]) ? rig[index] : point) }));
  const source = sourceNormalized.map(point => ({ x: point.x * sourceWidth, y: point.y * sourceHeight }));
  const sourceShoulderWidth = Math.max(1, distance(source[11], source[12]));
  const sourceNeck = midpoint(source[11], source[12]);
  const sourceTorso = distance(sourceNeck, midpoint(source[23], source[24]));
  const sourceQuad = torsoQuad(source);
  const bones = definitions => definitions.map(([start, end, radius]) => ({ start, end, sourceRadius: sourceShoulderWidth * radius, basis: prepareBone(source[start], source[end]) }));
  return {
    sourceImage, sourceWidth, sourceHeight, sourceNormalized, sourceShoulderWidth, sourceTorso,
    legs: bones(LEG_BONES), arms: bones(ARM_BONES),
    triangles: TORSO_TRIANGLES.map(indices => prepareTriangle(indices.map(index => sourceQuad[index]))),
    neck: { start: 0, end: 1, sourceRadius: sourceShoulderWidth * .12, basis: prepareBone(sourceNeck, source[0]) },
    head: headGeometry(source, sourceShoulderWidth),
  };
}

/**
 * Draw textured body parts into an existing canvas without clearing it.
 * `cutout`, if provided as an image/canvas, replaces `image` as the texture.
 * Masked images and transparent PNGs give the cleanest edges. Opaque sources
 * use rounded clips so no rectangular patches of background follow the limbs.
 * Target x/y are used directly: lateral movement in the motion clip is retained.
 */
export function drawPuppet(ctx, { image, rig, pose, width, height, cutout, prepared } = {}) {
  const asset = prepared || preparePuppet({ image, rig, cutout });
  if (!ctx || !asset || ![width, height].every(value => Number.isFinite(value) && value > 0)) return { drawn: false, segmentsDrawn: 0, bounds: poseBounds([]) };
  const { sourceImage, sourceWidth, sourceHeight, sourceNormalized, sourceShoulderWidth, sourceTorso } = asset;
  const targetNormalized = sourceNormalized.map((point, index) => validPoint(pose?.[index]) ? pose[index] : point);
  const target = targetNormalized.map(point => ({ x: point.x * width, y: point.y * height }));
  const targetShoulderWidth = Math.max(1, distance(target[11], target[12]));
  const targetTorso = distance(midpoint(target[11], target[12]), midpoint(target[23], target[24]));
  // Torso length remains stable when the person turns and shoulder width shrinks.
  const bodyScale = targetTorso > EPSILON && sourceTorso > EPSILON ? targetTorso / sourceTorso : targetShoulderWidth / sourceShoulderWidth;
  const scale = Math.max(.02, Math.min(100, bodyScale));
  let segmentsDrawn = 0;
  const bone = definition => { if (drawBone(ctx, sourceImage, definition, target, scale, sourceWidth, sourceHeight)) segmentsDrawn++; };
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // Legs are covered by the torso at the hip; rounded ends overlap at joints.
  asset.legs.forEach(bone);
  const targetQuad = torsoQuad(target);
  for (let index = 0; index < TORSO_TRIANGLES.length; index++) {
    if (drawTriangle(ctx, sourceImage, asset.triangles[index], TORSO_TRIANGLES[index].map(vertex => targetQuad[vertex]), sourceWidth, sourceHeight)) segmentsDrawn++;
  }
  asset.arms.forEach(bone);

  // A neck texture bridges the head ellipse and the shoulder edge.
  const targetNeck = midpoint(target[11], target[12]);
  const neckTarget = [targetNeck, target[0]];
  if (drawBone(ctx, sourceImage, asset.neck, neckTarget, scale, sourceWidth, sourceHeight)) segmentsDrawn++;
  if (drawHead(ctx, sourceImage, asset.head, target, targetShoulderWidth, sourceWidth, sourceHeight)) segmentsDrawn++;
  ctx.restore();
  return { drawn: segmentsDrawn > 0, segmentsDrawn, bounds: poseBounds(targetNormalized) };
}
