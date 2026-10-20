/** Source-only head and neck geometry. Coordinates are source image pixels. */
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const finite = point => point && Number.isFinite(point.x) && Number.isFinite(point.y);
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
const subtract = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const multiply = (point, scale) => ({ x: point.x * scale, y: point.y * scale });
const midpoint = (a, b) => multiply(add(a, b), .5);
const length = point => Math.hypot(point.x, point.y);
const confidence = point => finite(point) ? Math.min(point.visibility ?? 1, point.presence ?? 1) : 0;

function faceAxis(points, nose, shoulders, shoulderWidth) {
  const neck = subtract(shoulders, nose), neckLength = length(neck);
  const down = neckLength > 1e-6 ? multiply(neck, 1 / neckLength) : { x: 0, y: 1 };
  let axis = { x: 0, y: 0 }, weight = 0;
  for (const [left, right, minimum] of [[7, 8, .12], [2, 5, .06]]) {
    if (Math.min(confidence(points[left]), confidence(points[right])) < .4) continue;
    let span = subtract(points[left], points[right]);
    const spanLength = length(span);
    if (spanLength < shoulderWidth * minimum) continue;
    span = multiply(span, 1 / spanLength);
    if (-span.y * down.x + span.x * down.y < 0) span = multiply(span, -1);
    const importance = Math.min(1, spanLength / (shoulderWidth * .3));
    axis = add(axis, multiply(span, importance)); weight += importance;
  }
  return weight && length(axis) > 1e-6 ? multiply(axis, 1 / length(axis)) : { x: down.y, y: -down.x };
}

/** Read one contiguous foreground run nearest the expected face/neck center. */
function alphaRun(sample, y, expectedX, left, right, step) {
  let start, best;
  const consider = end => {
    if (start === undefined) return;
    const distance = expectedX < start ? start - expectedX : expectedX > end ? expectedX - end : 0;
    if (!best || distance < best.distance) best = { left: start - step * .5, right: end + step * .5, distance };
    start = undefined;
  };
  for (let x = left; x <= right + step * .1; x += step) {
    if (sample(x, y)) { if (start === undefined) start = x; }
    else consider(x - step);
  }
  consider(right);
  return best;
}

function alphaOutline({ pixels, width, height }, geometry) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || pixels?.length !== width * height * 4) return null;
  const { toWorld, centerX, halfWidth, top, chinY, mouthY, faceSpan, neckY, shoulderWidth } = geometry;
  const originalHeight = chinY - top;
  // Profile landmarks describe the visible face rather than the full skull.
  // Leave bounded room for the back of the head and hair in that case.
  const searchHalfWidth = Math.max(halfWidth * 2.2, shoulderWidth * .6);
  const left = centerX - searchHalfWidth, right = centerX + searchHalfWidth;
  const searchTop = top - originalHeight * .4;
  const searchBottom = Math.max(chinY, Math.min(neckY * .84, mouthY + faceSpan * 1.5, chinY + originalHeight * .35));
  const step = Math.max(.75, originalHeight / 48), horizontalStep = Math.max(.75, halfWidth / 65);
  const sample = (x, y) => {
    const point = toWorld({ x, y }), px = Math.round(point.x), py = Math.round(point.y);
    return px >= 0 && py >= 0 && px < width && py < height && pixels[(py * width + px) * 4 + 3] >= 32;
  };
  const rows = [];
  for (let y = searchTop; y <= searchBottom; y += step) {
    const run = alphaRun(sample, y, centerX, left, right, horizontalStep);
    if (run && run.distance <= halfWidth * .45) rows.push({ ...run, y, width: run.right - run.left });
  }
  if (rows.length < 8 || rows[0].y <= searchTop + step || rows.at(-1).y - rows[0].y < originalHeight * .5) return null;
  // An opaque image or a hand/arm merging into the search boundary is not a
  // trustworthy head silhouette. Keep the conservative landmark fallback.
  const faceRows = rows.filter(row => row.y <= chinY);
  const edgeRows = faceRows.filter(row => row.left <= left + horizontalStep || row.right >= right - horizontalStep);
  if (edgeRows.length > faceRows.length * .15) return null;
  const widest = Math.max(...faceRows.map(row => row.width));
  if (!Number.isFinite(widest) || widest < halfWidth || widest > halfWidth * 4.4) return null;
  const lowerRows = rows.filter(row => row.y >= mouthY + faceSpan * .5 && row.width >= shoulderWidth * .09);
  const widths = lowerRows.map(row => row.width).sort((a, b) => a - b);
  const narrow = widths[Math.floor(widths.length * .2)];
  // A profile beard/jaw can reach lower than sparse mouth landmarks suggest.
  // If no exposed narrow neck exists, retain that bounded lower head region;
  // the neck width below is still limited anatomically rather than using torso.
  let bottom = Math.min(searchBottom, chinY + faceSpan * .4);
  if (narrow && narrow < widest * .65) {
    const jaw = lowerRows.find((row, index) => row.width <= narrow * 1.3 && lowerRows[index + 1]?.width <= narrow * 1.3 && lowerRows[index + 2]?.width <= narrow * 1.3);
    if (jaw) bottom = clamp(jaw.y, mouthY + faceSpan * .4, searchBottom);
  }
  const shoulderJoin = rows.find(row => row.y > chinY && (row.left <= left + horizontalStep || row.right >= right - horizontalStep || row.width > widest * 1.2));
  if (shoulderJoin) bottom = Math.min(bottom, shoulderJoin.y - step * .4);
  const lastFace = faceRows.at(-1);
  // A raised shoulder may join the lower head silhouette. The lower jaw can
  // narrow, but cannot flare outward into new shoulder pixels below the face.
  const headRows = rows.filter(row => row.y <= bottom).map(row => row.y <= chinY ? row : {
    ...row, left: Math.max(row.left, lastFace.left - shoulderWidth * .025), right: Math.min(row.right, lastFace.right + shoulderWidth * .015),
  });
  if (headRows.length < 6) return null;
  const pad = Math.max(1, shoulderWidth * .012);
  const minX = Math.min(...headRows.map(row => row.left)) - pad, maxX = Math.max(...headRows.map(row => row.right)) + pad;
  const minY = headRows[0].y - step * .6, maxY = bottom;
  const jaw = headRows.at(-1);
  return {
    minX, maxX, minY, maxY, neckLeft: jaw.left, neckRight: jaw.right, neckWidth: narrow,
    outline: [
      { x: (headRows[0].left + headRows[0].right) / 2, y: minY },
      ...headRows.map(row => ({ x: row.right + pad, y: row.y })),
      { x: headRows.at(-1).right + pad, y: maxY },
      { x: headRows.at(-1).left - pad, y: maxY },
      ...headRows.slice().reverse().map(row => ({ x: row.left - pad, y: row.y })),
    ],
  };
}

/**
 * Derive and cache shape once for the source character. The renderer should
 * move this shape rigidly, preserving its aspect ratio in every target pose.
 * `contour` is local to `center` and rotated into source space by `angle`.
 * All anchors are absolute source pixels; neck widths are full widths.
 */
export function deriveHeadGeometry(points, shoulderWidth, rgba = {}) {
  if (![0, 11, 12].every(index => finite(points?.[index]))) return null;
  const nose = { x: points[0].x, y: points[0].y }, neckBase = midpoint(points[11], points[12]);
  const measuredShoulderWidth = length(subtract(points[11], points[12]));
  const size = Number.isFinite(shoulderWidth) && shoulderWidth > 0 ? shoulderWidth : measuredShoulderWidth;
  if (!(size > 1e-6)) return null;
  const across = faceAxis(points, nose, neckBase, size), down = { x: -across.y, y: across.x };
  const toLocal = point => { const offset = subtract(point, nose); return { x: offset.x * across.x + offset.y * across.y, y: offset.x * down.x + offset.y * down.y }; };
  const toWorld = point => add(nose, add(multiply(across, point.x), multiply(down, point.y)));
  const pair = (a, b) => Math.min(confidence(points[a]), confidence(points[b])) >= .35 ? [toLocal(points[a]), toLocal(points[b])] : null;
  const eyes = pair(2, 5), ears = pair(7, 8), mouth = pair(9, 10);
  const eyeCenter = eyes ? midpoint(...eyes) : { x: 0, y: -size * .12 };
  const mouthCenter = mouth ? midpoint(...mouth) : { x: 0, y: size * .17 };
  const faceSpan = clamp(mouthCenter.y - eyeCenter.y, size * .08, size * .7);
  const eyeWidth = eyes ? length(subtract(...eyes)) : 0, earWidth = ears ? length(subtract(...ears)) : 0;
  const halfWidth = clamp(Math.max(earWidth * .64, eyeWidth * 1.2, size * .24), size * .18, size * 1.25);
  const earCenter = ears ? midpoint(...ears) : eyeCenter;
  let centerX = clamp(earCenter.x * .7 + eyeCenter.x * .3, -halfWidth * .75, halfWidth * .75);
  const neckY = toLocal(neckBase).y;
  // Never let the neck sample the nose, mouth, or upper face. A short visible
  // neck may have almost no length; the renderer can omit a collapsed bridge.
  const chinLimit = Math.max(mouthCenter.y + faceSpan * .35, Math.min(neckY * .82, size * 1.15));
  const chinY = Math.min(mouthCenter.y + faceSpan * .6, chinLimit);
  const top = Math.min(eyeCenter.y - faceSpan * 1.35, chinY - halfWidth * 1.5);
  const alpha = alphaOutline(rgba, { toWorld, centerX, halfWidth, top, chinY, mouthY: mouthCenter.y, faceSpan, neckY, shoulderWidth: size });
  let minX = centerX - halfWidth, maxX = centerX + halfWidth, minY = top, maxY = chinY, outline;
  if (alpha) ({ minX, maxX, minY, maxY, outline } = alpha);
  centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2, radiusX = (maxX - minX) / 2, radiusY = (maxY - minY) / 2;
  const headWidth = radiusX * 2, headHeight = radiusY * 2;
  if (!outline) outline = Array.from({ length: 40 }, (_, index) => {
    const angle = Math.PI * 2 * index / 40;
    return { x: centerX + Math.cos(angle) * radiusX, y: centerY + Math.sin(angle) * radiusY };
  });
  // The fallback ellipse ends at its center axis. Attaching to the nose or
  // mouth's horizontal position would leave a gap on a profile photograph.
  const chin = toWorld({ x: alpha ? clamp(mouthCenter.x, minX, maxX) : centerX, y: maxY });
  const neckTopWidth = clamp(alpha?.neckWidth || size * .22, size * .10, Math.min(size * .34, headWidth * .45));
  const neckBaseWidth = clamp(neckTopWidth * 1.16, size * .12, Math.min(size * .42, headWidth * .55));
  // In profile the front chin is not where the neck attaches. Project the
  // shoulder center into the lower head, limited to its actual alpha width.
  const halfNeck = alpha ? Math.min(neckTopWidth / 2, (alpha.neckRight - alpha.neckLeft) / 2) : 0;
  const neckX = alpha ? clamp(toLocal(neckBase).x, alpha.neckLeft + halfNeck, alpha.neckRight - halfNeck) : centerX;
  const neckTop = toWorld({ x: neckX, y: maxY });
  const neckOffset = subtract(neckBase, neckTop), neckLength = neckOffset.x * down.x + neckOffset.y * down.y;
  return {
    center: toWorld({ x: centerX, y: centerY }), radiusX, radiusY, angle: Math.atan2(across.y, across.x),
    nose, chin, neckTop, neckBase, neckTopWidth, neckBaseWidth, neckWidth: neckTopWidth,
    headWidth, headHeight, across, down, neckLength, neckVisible: neckLength > size * .02, method: alpha ? 'alpha' : 'landmarks',
    contour: outline.map(point => ({ x: point.x - centerX, y: point.y - centerY })),
  };
}
