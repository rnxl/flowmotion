import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3, Quaternion, Ray } from '../vendor/three/build/three.module.min.js';
import { buildImageAvatarGeometry, IMAGE_AVATAR_REGIONS } from '../image-avatar-geometry.js';
import { createAvatarMotion } from '../avatar-motion.js';

const near = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`);
export function sourceFixture({ width = 320, height = 512, fatArm = false, bentKnee = false } = {}) {
  const landmarks = Array.from({ length: 33 }, () => ({ x: .5, y: .16, z: 0, visibility: 1, presence: 1 }));
  const set = (index, x, y) => Object.assign(landmarks[index], { x, y });
  set(0, .5, .17); set(2, .535, .145); set(5, .465, .145); set(7, .575, .16); set(8, .425, .16); set(9, .525, .195); set(10, .475, .195);
  for (const [s, sign] of [[11, 1], [12, -1]]) {
    set(s, .5 + sign * .12, .31); set(s + 2, .5 + sign * .22, .42); set(s + 4, .5 + sign * .32, .50);
    for (const finger of [6, 8, 10]) set(s + finger, .5 + sign * (.36 + (finger - 8) * .005), .53);
    const hip = s + 12; set(hip, .5 + sign * .075, .53); set(hip + 2, .5 + sign * .09, .71); set(hip + 4, .5 + sign * .10, .90);
    set(hip + 6, .5 + sign * .10, .92); set(hip + 8, .5 + sign * .13, .94);
  }
  if (bentKnee) { set(25, .76, .56); set(27, .77, .90); set(29, .77, .92); set(31, .80, .94); }
  const data = new Float32Array(width * height);
  const ellipse = (x, y, cx, cy, rx, ry) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
  const capsule = (x, y, a, b, r) => {
    const px = (x - a.x) * width / height, py = y - a.y, dx = (b.x - a.x) * width / height, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - t * dx, py - t * dy) < r;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = (x + .5) / width, v = (y + .5) / height;
    let inside = ellipse(u, v, .5, .16, .085, .105) || (v > .24 && v < .33 && Math.abs(u - .5) < .038)
      || (v >= .30 && v <= .57 && Math.abs(u - .5) < .13 - (v - .30) * .12);
    for (const s of [11, 12]) {
      const hip = s + 12;
      inside ||= capsule(u, v, landmarks[s], landmarks[s + 2], fatArm && s === 11 ? .038 : .024)
        || capsule(u, v, landmarks[s + 2], landmarks[s + 4], .019)
        || capsule(u, v, landmarks[s + 4], landmarks[s + 8], .018)
        || capsule(u, v, landmarks[hip], landmarks[hip + 2], .032)
        || capsule(u, v, landmarks[hip + 2], landmarks[hip + 4], .025)
        || ellipse(u, v, landmarks[hip + 8].x, .937, .047, .024);
    }
    data[y * width + x] = inside ? 1 : 0;
  }
  return { landmarks, mask: { data, width, height }, width, height };
}
function meshOf(result) { return result.scene.children.find(child => child.isSkinnedMesh); }

test('a full-body mask produces a bounded real skinned volume with all humanoid joints', () => {
  const result = buildImageAvatarGeometry(sourceFixture()), mesh = meshOf(result), g = mesh.geometry;
  assert.ok(mesh.isSkinnedMesh); assert.equal(result.regions.length, 15); assert.equal(mesh.skeleton.bones.length, 19);
  assert.ok(g.attributes.position.count < 12000); assert.ok(g.boundingBox.max.z - g.boundingBox.min.z > .08);
  for (const key of ['position', 'normal', 'uv', 'skinWeight']) assert.ok([...g.attributes[key].array].every(Number.isFinite), key);
  for (let i = 0; i < g.attributes.position.count; i++) {
    near([0, 1, 2, 3].reduce((sum, j) => sum + g.attributes.skinWeight.array[i * 4 + j], 0), 1);
    assert.ok([...g.attributes.skinIndex.array.slice(i * 4, i * 4 + 4)].every(index => index < mesh.skeleton.bones.length));
    near(Math.hypot(g.attributes.normal.getX(i), g.attributes.normal.getY(i), g.attributes.normal.getZ(i)), 1, 1e-5);
  }
});

test('source proportions and source-pose skin bind remain exact', () => {
  const input = sourceFixture(), result = buildImageAvatarGeometry(input), mesh = meshOf(result), bones = Object.fromEntries(mesh.skeleton.bones.map(b => [b.name, b]));
  const a = bones.leftUpperArm.getWorldPosition(new Vector3()), b = bones.leftLowerArm.getWorldPosition(new Vector3());
  const p = input.landmarks[11], q = input.landmarks[13];
  near(a.distanceTo(b), Math.hypot((p.x - q.x) * input.width / input.height, p.y - q.y));
  const expected = new Vector3(), actual = new Vector3();
  mesh.skeleton.update();
  for (let i = 0; i < mesh.geometry.attributes.position.count; i += 23) {
    expected.fromBufferAttribute(mesh.geometry.attributes.position, i); mesh.getVertexPosition(i, actual); assert.ok(expected.distanceTo(actual) < 1e-6);
  }
});

test('each closed loft has positive winding, nonzero triangles and no geometric boundary edges', () => {
  const g = meshOf(buildImageAvatarGeometry(sourceFixture())).geometry, p = g.attributes.position, index = g.index.array;
  const point = i => new Vector3().fromBufferAttribute(p, i);
  const key = i => point(i).toArray().map(v => Math.round(v * 1e6)).join(',');
  for (const range of g.userData.regions) {
    const edges = new Map(); let volume = 0;
    for (let i = range.firstIndex; i < range.firstIndex + range.indexCount; i += 3) {
      const ids = [index[i], index[i + 1], index[i + 2]], [a, b, c] = ids.map(point);
      assert.ok(b.clone().sub(a).cross(c.clone().sub(a)).lengthSq() > 1e-16, `${range.name} degenerate triangle`);
      volume += a.dot(b.clone().cross(c)) / 6;
      for (let j = 0; j < 3; j++) { const pair = [key(ids[j]), key(ids[(j + 1) % 3])].sort().join('|'); edges.set(pair, (edges.get(pair) || 0) + 1); }
    }
    assert.ok(volume > 1e-7, `${range.name} inverted or flat`);
    assert.ok([...edges.values()].every(count => count === 2), `${range.name} open edge`);
  }
});

test('front vertices project exactly to source photo; hidden triangles never interpolate across atlas halves', () => {
  const input = sourceFixture(), result = buildImageAvatarGeometry(input), g = meshOf(result).geometry, uv = g.attributes.uv, p = g.attributes.position;
  for (let i = 0; i < uv.count; i++) if (uv.getX(i) <= .5) {
    near(uv.getX(i) * 2, p.getX(i) / (input.width / input.height) + .5);
    near(uv.getY(i), p.getY(i));
  }
  for (let i = 0; i < g.index.count; i += 3) {
    const values = [0, 1, 2].map(j => uv.getX(g.index.array[i + j]) > .5);
    assert.ok(values.every(Boolean) || values.every(v => !v));
  }
  for (const region of result.regions) {
    assert.equal(region.name, IMAGE_AVATAR_REGIONS[region.tileIndex]); assert.ok(region.samples.length > 0, region.name);
  }
  assert.ok(result.regions[0].samples.every(p => p.y < .145), 'back of head samples must exclude eyes and mouth');
});

test('changing one observed arm silhouette changes that region rather than substituting a stock body', () => {
  const plain = meshOf(buildImageAvatarGeometry(sourceFixture())).geometry, wider = meshOf(buildImageAvatarGeometry(sourceFixture({ fatArm: true }))).geometry;
  const range = plain.userData.regions.find(r => r.name === 'leftUpperArm');
  // Sample the middle of the upper arm, away from the overlapping shoulder cap.
  const middleDepth = geometry => geometry.attributes.position.getZ(range.firstVertex + 7 * 17 + 8);
  assert.ok(middleDepth(wider) > middleDepth(plain) * 1.25);
});

test('generated skeleton accepts deterministic 3D retargeting without changed lengths or NaN skinning', () => {
  const result = buildImageAvatarGeometry(sourceFixture()), mesh = meshOf(result), root = result.scene, bones = Object.fromEntries(mesh.skeleton.bones.map(b => [b.name, b]));
  const restPose = new Map(Object.entries(bones).map(([name, b]) => [name, { position: b.position.clone(), quaternion: b.quaternion.clone(), scale: b.scale.clone(), worldPosition: b.getWorldPosition(new Vector3()), worldQuaternion: b.getWorldQuaternion(new Quaternion()) }]));
  const pose = sourceFixture().landmarks.map(p => ({ x: (p.x - .5) * .625, y: p.y - .53, z: 0, visibility: 1, presence: 1 }));
  const avatar = { root, bones, restPose }, solver = createAvatarMotion(avatar, { frames: [{ time: 0, worldLandmarks: pose }], duration: 1 }, { grounding: false, rootMotion: false });
  solver.apply(0); mesh.skeleton.update();
  for (const [name, rest] of restPose) assert.deepEqual(bones[name].position.toArray(), rest.position.toArray());
  for (let i = 0; i < mesh.geometry.attributes.position.count; i += 23) assert.ok(mesh.getVertexPosition(i, new Vector3()).toArray().every(Number.isFinite));
});

test('a sharply bent source knee retains rounded coverage when straightened and turned in 3D', () => {
  const result = buildImageAvatarGeometry(sourceFixture({ bentKnee: true })), mesh = meshOf(result), root = result.scene;
  const bones = Object.fromEntries(mesh.skeleton.bones.map(b => [b.name, b]));
  const restPose = new Map(Object.entries(bones).map(([name, b]) => [name, { position: b.position.clone(), quaternion: b.quaternion.clone(), scale: b.scale.clone(), worldPosition: b.getWorldPosition(new Vector3()), worldQuaternion: b.getWorldQuaternion(new Quaternion()) }]));
  const standing = sourceFixture().landmarks;
  const frames = [0, Math.PI / 2].map((angle, time) => ({ time, worldLandmarks: standing.map(p => {
    const v = new Vector3((p.x - .5) * .625, .53 - p.y, 0).applyAxisAngle(new Vector3(0, 1, 0), angle);
    return { x: v.x, y: -v.y, z: -v.z, visibility: 1, presence: 1 };
  }) }));
  const solver = createAvatarMotion({ root, bones, restPose }, { frames, duration: 1 }, { grounding: false, rootMotion: false });
  const geometry = mesh.geometry, indices = geometry.index.array;
  const bridge = geometry.userData.regions.find(range => range.joint === 'leftLowerLeg');
  assert.ok(bridge); assert.equal(result.diagnostics.jointBridges, 4);
  const ray = new Ray(), hit = new Vector3(), a = new Vector3(), b = new Vector3(), c = new Vector3();
  for (const time of [0, .5, 1]) {
    solver.apply(time); mesh.skeleton.update();
    const center = bones.leftLowerLeg.getWorldPosition(new Vector3());
    // Twelve directions test an actual volume around the skeleton pivot,
    // including the knee's front and side rather than only image projection.
    for (let i = 0; i < 12; i++) {
      const angle = i / 12 * Math.PI * 2, direction = new Vector3(Math.cos(angle), .2, Math.sin(angle)).normalize();
      ray.origin.copy(center).addScaledVector(direction, .2); ray.direction.copy(direction).negate();
      let intersects = false;
      for (let j = bridge.firstIndex; j < bridge.firstIndex + bridge.indexCount; j += 3) {
        mesh.getVertexPosition(indices[j], a); mesh.getVertexPosition(indices[j + 1], b); mesh.getVertexPosition(indices[j + 2], c);
        if (ray.intersectTriangle(a, b, c, false, hit)) { intersects = true; break; }
      }
      assert.ok(intersects, `joint coverage missing at time ${time}, direction ${i}`);
    }
  }
  solver.apply(0); const first = bones.leftLowerLeg.getWorldPosition(new Vector3()); solver.apply(1); solver.apply(0);
  assert.ok(first.distanceTo(bones.leftLowerLeg.getWorldPosition(new Vector3())) < 1e-9);
});

test('portrait, uncertain limbs, empty/opaque masks and cancellation fail explicitly', () => {
  const input = sourceFixture();
  const weak = structuredClone(input); weak.landmarks[27].visibility = .1;
  assert.throws(() => buildImageAvatarGeometry(weak), /full-body/);
  const portrait = structuredClone(input); portrait.landmarks[27].y = .52;
  assert.throws(() => buildImageAvatarGeometry(portrait), /upright/);
  for (const fill of [0, 1]) { const invalid = structuredClone(input); invalid.mask.data.fill(fill); assert.throws(() => buildImageAvatarGeometry(invalid), /separated/); }
  const controller = new AbortController(); controller.abort(); assert.throws(() => buildImageAvatarGeometry({ ...input, signal: controller.signal }), { name: 'AbortError' });
});
