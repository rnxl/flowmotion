/** A source-fitted, skinned volume from one frontal full-body silhouette.
 * This is an explicit geometric estimate, not neural reconstruction. Visible
 * surfaces retain source-image UVs; unseen surfaces use separate atlas tiles.
 * All measurements below are in a bounded copy of the source image plane. */
import { Group, Bone, Skeleton, SkinnedMesh, BufferGeometry, Float32BufferAttribute, Uint16BufferAttribute, MeshStandardMaterial } from './vendor/three/build/three.module.min.js';
import { deriveHeadGeometry } from './head-geometry.js';

export const IMAGE_AVATAR_REGIONS = Object.freeze(['head', 'neck', 'torso', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot']);
const clamp = (n, a = 0, b = 1) => Math.max(a, Math.min(b, n));
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const mul = (a, n) => ({ x: a.x * n, y: a.y * n });
const mix = (a, b, t) => add(mul(a, 1 - t), mul(b, t));
const length = a => Math.hypot(a.x, a.y);
const distance = (a, b) => length(sub(a, b));
const dot = (a, b) => a.x * b.x + a.y * b.y;
const unit = a => mul(a, 1 / Math.max(length(a), 1e-8));
const certainty = p => p && Number.isFinite(p.x) && Number.isFinite(p.y) ? Math.min(p.visibility ?? 1, p.presence ?? 1) : 0;
const error = message => Object.assign(new Error(message), { code: 'IMAGE_AVATAR_SOURCE_UNSUITABLE' });
function check(signal) { if (signal?.aborted) throw new DOMException('Character building was cancelled.', 'AbortError'); }
function segmentDistance(p, a, b) { const v = sub(b, a); return distance(p, mix(a, b, clamp(dot(sub(p, a), v) / Math.max(dot(v, v), 1e-8)))); }

export function buildImageAvatarGeometry({ landmarks, mask, width, height, signal } = {}) {
  check(signal);
  if (![width, height].every(n => Number.isFinite(n) && n > 0) || !Array.isArray(landmarks) || landmarks.length !== 33) throw error('Detect a clear, full-body person before building a 3D character.');
  const core = [0, 2, 5, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
  if (core.some(i => certainty(landmarks[i]) < .45 || landmarks[i].x < .01 || landmarks[i].x > .99 || landmarks[i].y < .01 || landmarks[i].y > .99)) throw error('Use a full-body photo with the face, both arms, knees and feet clearly visible inside the frame.');
  if (!mask || !Number.isInteger(mask.width) || !Number.isInteger(mask.height) || mask.width < 2 || mask.height < 2 || mask.data?.length !== mask.width * mask.height) throw error('A usable person mask is required. Detect the image again.');
  const divisor = mask.data instanceof Float32Array || mask.data instanceof Float64Array ? 1 : 255;
  let foreground = 0;
  for (const value of mask.data) { if (!Number.isFinite(value)) throw error('The person mask contains unreadable pixels. Detect the image again.'); if (value / divisor >= .4) foreground++; }
  if (foreground < mask.data.length * .015 || foreground > mask.data.length * .9) throw error('The person could not be separated from the background. Use a clear full-body photo.');
  const scale = Math.min(1, 768 / Math.max(width, height)), W = Math.max(2, Math.round(width * scale)), H = Math.max(2, Math.round(height * scale));
  const points = landmarks.map(p => ({ ...p, x: p.x * W, y: p.y * H }));
  const hips = mix(points[23], points[24], .5), shoulders = mix(points[11], points[12], .5);
  const torsoLength = distance(hips, shoulders), shoulderWidth = distance(points[11], points[12]);
  const hipWidth = distance(points[23], points[24]), bodyAxis = unit(sub(shoulders, hips));
  if (torsoLength < H * .12 || shoulderWidth < H * .07 || hipWidth < shoulderWidth * .25
    || points[0].y >= hips.y || Math.min(points[27].y, points[28].y) <= hips.y + torsoLength * .6) throw error('Use an upright, near-front full-body photo. Portraits, seated poses and severe side views cannot supply a usable body shape.');
  if (distance(points[2], points[5]) < shoulderWidth * .055) throw error('Use a photo with both eyes visible and the face turned toward the camera.');
  const segments = [
    ['leftUpperArm', 11, 13, 'leftArm'], ['leftLowerArm', 13, 15, 'leftArm'], ['rightUpperArm', 12, 14, 'rightArm'], ['rightLowerArm', 14, 16, 'rightArm'],
    ['leftUpperLeg', 23, 25, 'leftLeg'], ['leftLowerLeg', 25, 27, 'leftLeg'], ['rightUpperLeg', 24, 26, 'rightLeg'], ['rightLowerLeg', 26, 28, 'rightLeg'],
  ].map(([name, a, b, chain]) => ({ name, a: points[a], b: points[b], chain }));
  if (segments.some(s => distance(s.a, s.b) < torsoLength * .12)) throw error('A limb is too foreshortened to build reliably. Use a near-front photo with arms and legs visible.');

  function sample(x, y) {
    if (x < 0 || y < 0 || x >= W || y >= H) return 0;
    const mx = clamp(x / W * mask.width - .5, 0, mask.width - 1), my = clamp(y / H * mask.height - .5, 0, mask.height - 1);
    const x0 = Math.floor(mx), y0 = Math.floor(my), x1 = Math.min(x0 + 1, mask.width - 1), y1 = Math.min(y0 + 1, mask.height - 1), fx = mx - x0, fy = my - y0;
    return ((mask.data[y0 * mask.width + x0] * (1 - fx) + mask.data[y0 * mask.width + x1] * fx) * (1 - fy)
      + (mask.data[y1 * mask.width + x0] * (1 - fx) + mask.data[y1 * mask.width + x1] * fx) * fy) / divisor;
  }
  const pixels = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) pixels[(y * W + x) * 4 + 3] = Math.round(clamp(sample(x + .5, y + .5)) * 255);
  const head = deriveHeadGeometry(points, shoulderWidth, { pixels, width: W, height: H });
  if (!head || head.method !== 'alpha' || head.headHeight < H * .055 || head.headHeight > torsoLength * 1.35
    || Math.abs(dot(head.across, bodyAxis)) > .7) throw error('The head silhouette is unclear or strongly tilted. Use an upright photo with a clear face and hair outline.');

  const regions = IMAGE_AVATAR_REGIONS.map((name, tileIndex) => ({ name, tileIndex, samples: [] }));
  const regionByName = Object.fromEntries(regions.map(region => [region.name, region]));
  function samples(name, values) {
    regionByName[name].samples = values.filter(p => sample(p.x, p.y) >= .55).map(p => ({ x: clamp(p.x / W), y: clamp(p.y / H) }));
  }
  // The back of the head must never repeat eyes or mouth. Use only the upper
  // crown and hair-side areas, above the detected eyes.
  samples('head', [-.55, -.3, 0, .3, .55].flatMap(x => [-.68, -.48].map(y => add(head.center, add(mul(head.across, head.radiusX * x), mul(head.down, head.radiusY * y))))));
  samples('neck', [.25, .5, .75].map(t => mix(head.neckBase, head.neckTop, t)));
  samples('torso', [.25, .45, .65, .85].flatMap(t => [-.15, 0, .15].map(side => add(mix(hips, shoulders, t), mul(head.across, shoulderWidth * side)))));

  // Skeleton remains in the source pose. Skin bind matrices therefore preserve
  // all visible source lengths instead of forcing the photo into a stock rig.
  const scene = new Group(); scene.name = 'ImageAvatar';
  const bones = [], boneByName = {}, positions = {};
  const world = p => [(p.x / W - hips.x / W) * width / height, 1 - p.y / H, (p.z || 0) / H];
  function bone(name, parentName, p) {
    const b = new Bone(); b.name = name; const xyz = world(p), parentPosition = positions[parentName] || [0, 0, 0];
    b.position.set(...xyz.map((v, i) => v - parentPosition[i]));
    (boneByName[parentName] || scene).add(b); boneByName[name] = b; positions[name] = xyz; bones.push(b);
  }
  bone('hips', null, hips); bone('spine', 'hips', mix(hips, shoulders, .45)); bone('chest', 'spine', shoulders);
  const neckBase = mix(head.neckBase, head.neckTop, .35), headAnchor = mix(head.neckTop, head.center, .12);
  bone('neck', 'chest', neckBase); bone('head', 'neck', headAnchor);
  const terminalPoints = {};
  function terminal(start, references, fallbackDirection, maximum) {
    const reliable = references.filter(p => certainty(p) >= .4 && Number.isFinite(p.x));
    let target = reliable.length ? reliable.reduce((p, q) => add(p, q), { x: 0, y: 0 }) : add(start, fallbackDirection);
    if (reliable.length) target = mul(target, 1 / reliable.length);
    const direction = distance(start, target) > 1 ? unit(sub(target, start)) : unit(fallbackDirection);
    // Follow actual foreground to its endpoint, without inventing long fingers.
    let farthest = 0;
    for (let d = 0; d <= maximum; d += Math.max(.6, H / 900)) {
      const p = add(start, mul(direction, d));
      if (sample(p.x, p.y) < .4) { if (d > maximum * .12) break; } else farthest = d;
    }
    if (farthest < maximum * .12) throw error('A hand or foot is missing from the person mask. Use a clear full-body photo.');
    return add(start, mul(direction, farthest * .92));
  }
  for (const [side, shoulder, hip] of [['left', 11, 23], ['right', 12, 24]]) {
    bone(side + 'UpperArm', 'chest', points[shoulder]); bone(side + 'LowerArm', side + 'UpperArm', points[shoulder + 2]); bone(side + 'Hand', side + 'LowerArm', points[shoulder + 4]);
    bone(side + 'UpperLeg', 'hips', points[hip]); bone(side + 'LowerLeg', side + 'UpperLeg', points[hip + 2]); bone(side + 'Foot', side + 'LowerLeg', points[hip + 4]);
    const hand = terminal(points[shoulder + 4], [points[shoulder + 6], points[shoulder + 8], points[shoulder + 10]], sub(points[shoulder + 4], points[shoulder + 2]), distance(points[shoulder + 4], points[shoulder + 2]) * .65);
    const toe = terminal(points[hip + 4], [points[hip + 8]], sub(points[hip + 4], points[hip + 2]), torsoLength * .42);
    terminalPoints[side + 'Hand'] = hand; terminalPoints[side + 'Foot'] = toe;
    bone(side + 'Toes', side + 'Foot', mix(points[hip + 4], toe, .65));
  }
  const boneIndex = Object.fromEntries(bones.map((b, i) => [b.name, i]));
  const attributes = { position: [], normal: [], uv: [], skinIndex: [], skinWeight: [] }, indices = [], surfaceRanges = [];
  const hiddenUV = name => { const tile = regionByName[name].tileIndex, rows = Math.ceil(regions.length / 4); return [.5 + (tile % 4 + .5) / 8, 1 - (Math.floor(tile / 4) + .5) / rows]; };
  const weights = entries => {
    const list = entries.filter(([, w]) => w > 0).slice(0, 4), sum = list.reduce((a, [, w]) => a + w, 0);
    return [list.map(([name]) => boneIndex[name]), list.map(([, w]) => w / sum)];
  };
  function vertex(p, uv, influence) {
    const index = attributes.position.length / 3;
    attributes.position.push(...world(p)); attributes.uv.push(...uv);
    const [ids, values] = influence;
    for (let i = 0; i < 4; i++) { attributes.skinIndex.push(ids[i] ?? 0); attributes.skinWeight.push(values[i] ?? 0); }
    return index;
  }
  function ownership(p, part) {
    if (!part) return true;
    const own = segmentDistance(p, part.a, part.b);
    for (const other of segments) {
      if (other.chain === part.chain) continue;
      // Nearby attachment joints must overlap. Further away, a neighboring
      // limb cannot donate its silhouette width to this limb's cross section.
      if (distance(p, part.a) < shoulderWidth * .15 || distance(p, part.b) < shoulderWidth * .12) continue;
      if (segmentDistance(p, other.a, other.b) + H * .003 < own) return false;
    }
    if (part.chain.endsWith('Arm') && segmentDistance(p, hips, shoulders) + shoulderWidth * .04 < own) return false;
    return true;
  }
  function profile(a, b, count, limit, part, outline) {
    const axis = unit(sub(b, a)), across = { x: -axis.y, y: axis.x }, rows = [];
    let usable = 0;
    function polygonBounds(center) {
      const values = [];
      for (let i = 0; i < outline.length; i++) {
        const p = sub(outline[i], center), q = sub(outline[(i + 1) % outline.length], center), dy1 = dot(p, axis), dy2 = dot(q, axis);
        if ((dy1 <= 0 && dy2 > 0) || (dy2 <= 0 && dy1 > 0)) values.push(dot(mix(p, q, -dy1 / (dy2 - dy1)), across));
      }
      return values.length >= 2 ? { low: Math.min(...values), high: Math.max(...values) } : null;
    }
    for (let i = 0; i < count; i++) {
      check(signal);
      const t = i / (count - 1), center = mix(a, b, t), bounds = outline ? polygonBounds(center) : null;
      let low = 0, high = 0;
      if (bounds) { low = bounds.low; high = bounds.high; }
      else if (!outline) {
        const step = Math.max(.5, H / 900);
        for (const sign of [-1, 1]) {
          let extent = 0;
          const rowLimit = typeof limit === 'function' ? limit(t) : limit;
          for (let d = 0; d <= rowLimit; d += step) {
            const p = add(center, mul(across, sign * d));
            if (sample(p.x, p.y) < .4 || !ownership(p, part)) break;
            extent = d;
          }
          if (sign < 0) low = -extent; else high = extent;
        }
      }
      const valid = high - low > H * .008;
      if (valid) usable++;
      rows.push({ t, center, low, high, valid });
    }
    if (usable < count * .55) throw error('A body part is hidden, crossed, or missing from the mask. Use a photo with arms and legs separated.');
    for (let i = 0; i < count; i++) {
      if (rows[i].valid) continue;
      let nearest = null;
      for (let j = 0; j < count; j++) if (rows[j].valid && (!nearest || Math.abs(i - j) < nearest.distance)) nearest = { row: rows[j], distance: Math.abs(i - j) };
      rows[i].low = nearest.row.low; rows[i].high = nearest.row.high;
    }
    // Suppress single-mask-pixel notches while keeping the observed silhouette.
    const original = rows.map(row => ({ low: row.low, high: row.high }));
    for (let i = 1; i < rows.length - 1; i++) for (const key of ['low', 'high']) rows[i][key] = original[i][key] * .6 + (original[i - 1][key] + original[i + 1][key]) * .2;
    return { rows, axis, across };
  }
  function loft(name, a, b, { count = 14, limit = shoulderWidth * .3, depth = .8, influence, part, outline, joint } = {}) {
    const { rows, axis, across } = profile(a, b, count, limit, part, outline), half = 16;
    const firstTriangle = indices.length, firstVertex = attributes.position.length / 3;
    function ringPoint(row, theta) {
      const offset = (row.low + row.high) / 2, radius = Math.max(.5, (row.high - row.low) / 2);
      const p = add(row.center, mul(across, offset + radius * Math.cos(theta))), sine = Math.sin(theta), front = sine >= 0;
      const flatten = name === 'head' && front ? .55 : 1;
      p.z = Math.sign(sine) * Math.pow(Math.abs(sine), flatten) * radius * depth;
      if (name === 'head' && front) {
        const noseDistance = ((p.x - points[0].x) / (head.radiusX * .34)) ** 2 + ((p.y - points[0].y) / (head.radiusY * .2)) ** 2;
        p.z += Math.exp(-noseDistance * 2) * head.radiusX * .08 * Math.max(0, sine);
      }
      return p;
    }
    // Separate front/back vertex rows retain a clean UV discontinuity at the
    // silhouette. No triangle can blend a photograph with a hidden-color tile.
    for (const front of [true, false]) {
      const base = attributes.position.length / 3;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        for (let j = 0; j <= half; j++) {
          const theta = (front ? 0 : Math.PI) + j / half * Math.PI, p = ringPoint(row, theta);
          const uv = front ? [clamp(p.x / W) * .5, 1 - clamp(p.y / H)] : hiddenUV(name);
          vertex(p, uv, influence(row.t));
        }
      }
      for (let i = 0; i < rows.length - 1; i++) for (let j = 0; j < half; j++) {
        const a = base + i * (half + 1) + j, b = a + half + 1, c = a + 1, d = b + 1;
        indices.push(a, b, c, c, b, d);
      }
    }
    // Caps have independent vertices and outward winding. They are hidden by
    // adjoining volumes at shoulders/elbows/knees and retain finite normals.
    for (const end of [0, rows.length - 1]) {
      const row = rows[end], offset = (row.low + row.high) / 2, radius = Math.max(.5, (row.high - row.low) / 2), center = add(row.center, mul(across, offset));
      const c = vertex(center, hiddenUV(name), influence(row.t)), ring = [];
      for (let j = 0; j < half * 2; j++) {
        const theta = j / (half * 2) * Math.PI * 2;
        ring.push(vertex(ringPoint(row, theta), hiddenUV(name), influence(row.t)));
      }
      for (let j = 0; j < ring.length; j++) { const next = ring[(j + 1) % ring.length]; if (end === 0) indices.push(c, ring[j], next); else indices.push(c, next, ring[j]); }
    }
    surfaceRanges.push({ name, firstVertex, vertexCount: attributes.position.length / 3 - firstVertex, firstIndex: firstTriangle, indexCount: indices.length - firstTriangle, ...(joint ? { joint } : {}) });
    if (!regionByName[name].samples.length) samples(name, rows.filter((_, i) => i % 3 === 1).map(row => row.center));
    return { rows, axis, across };
  }
  const two = (a, b, t) => weights([[a, 1 - t], [b, t]]);
  function limbInfluence(name, parent, child) {
    return t => t < .18 ? two(parent, name, .5 + .5 * t / .18) : child && t > .82 ? two(name, child, .5 * (t - .82) / .18) : weights([[name, 1]]);
  }
  const contour = head.contour.map(p => add(head.center, add(mul(head.across, p.x), mul(head.down, p.y))));
  const top = add(head.center, mul(head.down, -head.radiusY * .97)), bottom = add(head.center, mul(head.down, head.radiusY * .97));
  loft('head', bottom, top, { count: 22, depth: .83, outline: contour, influence: () => weights([['head', 1]]) });
  // Extend underneath chin/shoulders so the neck has soft overlapping coverage
  // at both ends; it never stretches the nose down into a cylindrical bridge.
  const neckEnd = mix(head.neckTop, head.center, .25), neckStart = mix(head.neckBase, hips, .08);
  loft('neck', neckStart, neckEnd, { count: 10, limit: Math.min(head.headWidth * .28, shoulderWidth * .2), depth: .8,
    influence: t => t < .5 ? two('chest', 'neck', .5 + t) : two('neck', 'head', (t - .5)) });
  const torsoBottom = add(hips, mul(bodyAxis, -torsoLength * .12)), torsoTop = add(shoulders, mul(bodyAxis, torsoLength * .015));
  // Torso uses shoulder/hip bounds to avoid absorbing arms spread horizontally.
  loft('torso', torsoBottom, torsoTop, { count: 24, limit: shoulderWidth * .62, depth: .58,
    influence: t => t < .48 ? two('hips', 'spine', clamp(t / .48)) : two('spine', 'chest', clamp((t - .48) / .52)) });
  const limbProfiles = {};
  for (const segment of segments) {
    const isArm = segment.chain.endsWith('Arm'), side = segment.name.startsWith('left') ? 'left' : 'right';
    const upper = segment.name.includes('Upper'), parent = upper ? (isArm ? 'chest' : 'hips') : side + (isArm ? 'UpperArm' : 'UpperLeg');
    const child = side + (isArm ? (upper ? 'LowerArm' : 'Hand') : (upper ? 'LowerLeg' : 'Foot'));
    limbProfiles[segment.name] = loft(segment.name, segment.a, segment.b, { count: 15, limit: Math.min(shoulderWidth * (isArm ? .28 : .36), distance(segment.a, segment.b) * .65), depth: isArm ? .85 : .82,
      part: segment, influence: limbInfluence(segment.name, parent, child) });
  }
  // Source poses can have a ninety-degree elbow/knee. Two flat endpoint caps
  // do not stay covered when those bones straighten. A small mask-fitted round
  // bridge covers that joint from every view without lengthening either bone.
  // Both bind transforms agree at the pivot, so equal weights keep its center
  // fixed through the bend; surrounding surface points blend the rotations.
  for (const [side, arm, leg] of [['left', 13, 25], ['right', 14, 26]]) for (const [part, index] of [['Arm', arm], ['Leg', leg]]) {
    const upper = side + 'Upper' + part, lower = side + 'Lower' + part;
    const first = limbProfiles[upper], second = limbProfiles[lower];
    const end = first.rows.at(-2), start = second.rows[1];
    const radius = Math.min((end.high - end.low) / 2, (start.high - start.low) / 2) * 1.12;
    let axis = add(first.axis, second.axis);
    if (length(axis) < .2) axis = first.axis;
    axis = unit(axis);
    const center = points[index], extent = radius * .9;
    loft(lower, add(center, mul(axis, -extent)), add(center, mul(axis, extent)), {
      count: 11, depth: .94, joint: lower,
      limit: t => radius * Math.sqrt(.08 + .92 * (1 - (2 * t - 1) ** 2)),
      influence: () => two(upper, lower, .5),
    });
  }
  for (const [side, arm, leg] of [['left', 11, 23], ['right', 12, 24]]) {
    loft(side + 'Hand', points[arm + 4], terminalPoints[side + 'Hand'], { count: 9, limit: shoulderWidth * .18, depth: .6,
      influence: limbInfluence(side + 'Hand', side + 'LowerArm') });
    loft(side + 'Foot', points[leg + 4], terminalPoints[side + 'Foot'], { count: 10, limit: shoulderWidth * .22, depth: .75,
      influence: limbInfluence(side + 'Foot', side + 'LowerLeg', side + 'Toes') });
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(attributes.position, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(attributes.uv, 2));
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(attributes.skinIndex, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(attributes.skinWeight, 4));
  geometry.setIndex(indices); geometry.computeVertexNormals();
  // Average the two photograph/color seam normals, while leaving flat caps
  // independent. The geometry positions and weights already match exactly.
  const normal = geometry.attributes.normal, position = geometry.attributes.position;
  for (const range of surfaceRanges) {
    const ringVertices = range.vertexCount - 66, halfVertices = ringVertices / 2, count = halfVertices / 17;
    for (let row = 0; row < count; row++) for (const [frontJ, backJ] of [[0, 16], [16, 0]]) {
      const a = range.firstVertex + row * 17 + frontJ, b = range.firstVertex + halfVertices + row * 17 + backJ;
      const nx = normal.getX(a) + normal.getX(b), ny = normal.getY(a) + normal.getY(b), nz = normal.getZ(a) + normal.getZ(b), len = Math.hypot(nx, ny, nz) || 1;
      normal.setXYZ(a, nx / len, ny / len, nz / len); normal.setXYZ(b, nx / len, ny / len, nz / len);
    }
  }
  geometry.computeBoundingBox(); geometry.computeBoundingSphere();
  geometry.userData = { sourceProjection: 'front-left-half', regions: surfaceRanges, estimatedDepth: true };
  const material = new MeshStandardMaterial({ color: 0xffffff, roughness: .8, metalness: 0 });
  const mesh = new SkinnedMesh(geometry, material); mesh.name = 'ImageAvatarSurface'; mesh.frustumCulled = false;
  scene.add(mesh); scene.updateMatrixWorld(true); mesh.bind(new Skeleton(bones));
  const diagnostics = { method: 'silhouette-loft', estimatedSurfaces: true, generated: true,
    vertices: position.count, triangles: indices.length / 3, bones: bones.length, regions: regions.length, jointBridges: 4,
    sourceWidth: width, sourceHeight: height, workingWidth: W, workingHeight: H,
    warnings: ['Side and back shape and colors are estimated from one photo.', 'Best with a near-front full-body pose and separated arms and legs; loose clothing and hidden features are approximate.'] };
  scene.userData.imageAvatar = diagnostics;
  return { scene, regions, diagnostics };
}
