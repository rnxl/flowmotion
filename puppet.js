/**
 * Canvas 2D texture mapping for an articulated character cutout.
 * Landmark indices follow MediaPipe's 33-point pose layout; x/y are normalized.
 */
import { createRetargeter } from './retarget.js';
import { deriveHeadGeometry } from './head-geometry.js';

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
const visiblePoint = point => validPoint(point) && (point.held || !Number.isFinite(point.visibility) || point.visibility > .05);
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
  const motionConfidence = point => {
    if (!validPoint(point)) return 0;
    if (Number.isFinite(point.motionConfidence)) return Math.max(0,Math.min(1,point.motionConfidence));
    if (point.held) return 1;
    return Math.min(Number.isFinite(point.visibility)?point.visibility:1,Number.isFinite(point.presence)?point.presence:1);
  };
  return DEFAULT_LANDMARKS.map((fallback, index) => {
    const fromPoint=validPoint(from?.[index])?from[index]:null,toPoint=validPoint(to?.[index])?to[index]:null;
    const start=fromPoint||toPoint||fallback,end=toPoint||fromPoint||fallback;
    const startConfidence=motionConfidence(fromPoint),endConfidence=motionConfidence(toPoint);
    // A low-confidence observation after a hold expires is not a destination.
    // Keep the usable coordinates and fade their influence instead of tracing
    // the bad endpoint while an inherited held flag makes it look reliable.
    const coordinateStart=startConfidence>=.35?start:endConfidence>=.35?end:start;
    const coordinateEnd=endConfidence>=.35?end:startConfidence>=.35?start:end;
    const confidence = name => {
      const a=fromPoint?(Number.isFinite(fromPoint[name])?fromPoint[name]:1):0,b=toPoint?(Number.isFinite(toPoint[name])?toPoint[name]:1):0;
      return a+(b-a)*t;
    };
    return {
      x: coordinateStart.x + (coordinateEnd.x - coordinateStart.x) * t,
      y: coordinateStart.y + (coordinateEnd.y - coordinateStart.y) * t,
      z: (Number.isFinite(coordinateStart.z) ? coordinateStart.z : 0) + ((Number.isFinite(coordinateEnd.z) ? coordinateEnd.z : 0) - (Number.isFinite(coordinateStart.z) ? coordinateStart.z : 0)) * t,
      visibility: confidence('visibility'),presence: confidence('presence'),
      held: t===0?Boolean(fromPoint?.held):t===1?Boolean(toPoint?.held):Boolean(fromPoint?.held||toPoint?.held),
      motionConfidence:startConfidence+(endConfidence-startConfidence)*t,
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

const mapPoint = (matrix, point) => ({x:matrix.a*point.x+matrix.c*point.y+matrix.e,y:matrix.b*point.x+matrix.d*point.y+matrix.f});

/** The face is one rigid texture: never scale its width and height separately. */
export function rigidHeadTransform(source, target, scale) {
  if (!validPoint(source?.[0]) || !validPoint(target?.[0]) || !(scale > 0)) return null;
  const pairs = [[7,8],[2,5],[1,4],[3,6],[9,10]];
  const pair = pairs.filter(([a,b])=>validPoint(source[a])&&validPoint(source[b])&&validPoint(target[a])&&validPoint(target[b]))
    .sort(([a,b],[c,d])=>distance(source[c],source[d])-distance(source[a],source[b]))[0];
  let angle=0;
  if (pair) {
    const u=subtract(source[pair[0]],source[pair[1]]),v=subtract(target[pair[0]],target[pair[1]]);
    if(Math.hypot(u.x,u.y)>EPSILON&&Math.hypot(v.x,v.y)>EPSILON)angle=Math.atan2(u.x*v.y-u.y*v.x,u.x*v.x+u.y*v.y);
  }
  const a=Math.cos(angle)*scale,b=Math.sin(angle)*scale,c=-b,d=a;
  return {a,b,c,d,e:target[0].x-a*source[0].x-c*source[0].y,f:target[0].y-b*source[0].x-d*source[0].y};
}

function headContour(head) {
  const local=head.contour?.length>=3?head.contour:Array.from({length:40},(_,i)=>({x:Math.cos(i*Math.PI/20)*head.radiusX,y:Math.sin(i*Math.PI/20)*head.radiusY}));
  const cos=Math.cos(head.angle),sin=Math.sin(head.angle);
  return local.map(p=>({x:head.center.x+p.x*cos-p.y*sin,y:head.center.y+p.x*sin+p.y*cos}));
}

function drawHead(ctx,image,head,matrix,sourceWidth,sourceHeight) {
  if(!head||!matrix)return false;
  const outline=headContour(head).map(point=>mapPoint(matrix,point));
  ctx.save();ctx.beginPath();ctx.moveTo(outline[0].x,outline[0].y);
  outline.slice(1).forEach(point=>ctx.lineTo(point.x,point.y));ctx.closePath();ctx.clip();
  const drawn=texture(ctx,image,matrix,sourceWidth,sourceHeight);ctx.restore();return drawn;
}

function drawNeck(ctx,image,asset,target,headMatrix,scale) {
  const head=asset.head;if(!head||!headMatrix||head.neckVisible===false)return false;
  const sourceBase=head.neckBase,sourceTop=head.neckTop;
  const torsoMatrix=transformPreparedBone(asset.torsoBasis,midpoint(target[23],target[24]),midpoint(target[11],target[12]),scale);
  if(!torsoMatrix)return false;
  const base=mapPoint(torsoMatrix,sourceBase),top=mapPoint(headMatrix,sourceTop);
  const matrix=boneTransform(sourceBase,sourceTop,base,top,scale);
  if(!matrix)return false;
  const axis=subtract(top,base),length=Math.hypot(axis.x,axis.y);
  const normal={x:-axis.y/length,y:axis.x/length};
  // A short tapered bridge ends at the jaw. Small overlaps hide the join;
  // unlike a shoulder-to-nose capsule it cannot duplicate the lower face.
  const bottomRadius=head.neckBaseWidth*scale/2,topRadius=head.neckTopWidth*scale/2;
  const bottom=add(base,multiply(axis,-.08)),upper=add(top,multiply(axis,.08));
  const leftBottom=add(bottom,multiply(normal,bottomRadius)),rightBottom=subtract(bottom,multiply(normal,bottomRadius));
  const leftTop=add(upper,multiply(normal,topRadius)),rightTop=subtract(upper,multiply(normal,topRadius));
  ctx.save();ctx.beginPath();ctx.moveTo(leftBottom.x,leftBottom.y);
  const leftMid=add(midpoint(base,top),multiply(normal,Math.min(bottomRadius,topRadius)*.92));
  const rightMid=subtract(midpoint(base,top),multiply(normal,Math.min(bottomRadius,topRadius)*.92));
  ctx.quadraticCurveTo(leftMid.x,leftMid.y,leftTop.x,leftTop.y);ctx.lineTo(rightTop.x,rightTop.y);
  ctx.quadraticCurveTo(rightMid.x,rightMid.y,rightBottom.x,rightBottom.y);ctx.closePath();ctx.clip();
  const drawn=texture(ctx,image,matrix,asset.sourceWidth,asset.sourceHeight);ctx.restore();return drawn;
}

/** Snapshot source geometry once. Prepare again after editing the rig or texture. */
export function preparePuppet({ image, rig, cutout } = {}) {
  const sourceImage = cutout && typeof cutout === 'object' ? cutout : image;
  const sourceWidth = sourceImage?.naturalWidth || sourceImage?.videoWidth || sourceImage?.width;
  const sourceHeight = sourceImage?.naturalHeight || sourceImage?.videoHeight || sourceImage?.height;
  if (!sourceImage || ![sourceWidth, sourceHeight].every(value => Number.isFinite(value) && value > 0)) return null;
  const sourceNormalized = DEFAULT_LANDMARKS.map((point, index) => ({ ...(validPoint(rig?.[index]) ? rig[index] : point) }));
  const source = sourceNormalized.map(point => ({ ...point,x: point.x * sourceWidth, y: point.y * sourceHeight }));
  const sourceShoulderWidth = Math.max(1, distance(source[11], source[12]));
  const sourceNeck = midpoint(source[11], source[12]);
  const sourceTorso = distance(sourceNeck, midpoint(source[23], source[24]));
  if(sourceTorso<EPSILON)return null;
  const sourceQuad = torsoQuad(source);
  let pixels;
  // Read the prepared cutout once. Head/neck fitting is cached with geometry,
  // not repeated for every animation frame. Opaque images use pose estimates.
  try { pixels=sourceImage.getContext?.('2d')?.getImageData(0,0,sourceWidth,sourceHeight).data; } catch { /* A cross-origin texture can still use landmark geometry. */ }
  const bones = definitions => definitions.map(([start, end, radius]) => ({ start, end, sourceRadius: sourceShoulderWidth * radius, basis: prepareBone(source[start], source[end]) }));
  return {
    sourceImage, sourceWidth, sourceHeight, sourceNormalized, source, sourceShoulderWidth, sourceTorso,
    legs: bones(LEG_BONES), arms: bones(ARM_BONES),
    triangles: TORSO_TRIANGLES.map(indices => prepareTriangle(indices.map(index => sourceQuad[index]))),
    torsoBasis: prepareBone(midpoint(source[23],source[24]),sourceNeck),
    head: deriveHeadGeometry(source,sourceShoulderWidth,{pixels,width:sourceWidth,height:sourceHeight}),
  };
}

/**
 * Draw textured body parts into an existing canvas without clearing it.
 * `cutout`, if provided as an image/canvas, replaces `image` as the texture.
 * Masked images and transparent PNGs give the cleanest edges. Opaque sources
 * use rounded clips so no rectangular patches of background follow the limbs.
 * Driver angles and root motion are transferred onto the source proportions.
 */
export function drawPuppet(ctx, { image, rig, pose, width, height, cutout, prepared, retargeter } = {}) {
  const asset = prepared || preparePuppet({ image, rig, cutout });
  if (!ctx || !asset || ![width, height].every(value => Number.isFinite(value) && value > 0)) return { drawn: false, segmentsDrawn: 0, bounds: poseBounds([]) };
  const { sourceImage, sourceWidth, sourceHeight, sourceNormalized } = asset;
  const motion=retargeter||createRetargeter({rig:sourceNormalized,sourceWidth,sourceHeight,width,height,pose:pose||sourceNormalized});
  const targetNormalized = motion.retarget(pose||sourceNormalized);
  const target = targetNormalized.map(point => ({ x: point.x * width, y: point.y * height }));
  const scale=motion.scale;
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

  const headMatrix=rigidHeadTransform(asset.source,target,scale);
  if(drawNeck(ctx,sourceImage,asset,target,headMatrix,scale))segmentsDrawn++;
  if(drawHead(ctx,sourceImage,asset.head,headMatrix,sourceWidth,sourceHeight))segmentsDrawn++;
  ctx.restore();
  return { drawn: segmentsDrawn > 0, segmentsDrawn, bounds: poseBounds(targetNormalized) };
}
