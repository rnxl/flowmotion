import test from 'node:test';
import assert from 'node:assert/strict';
import { Bone, Group, Vector3, Quaternion } from '../vendor/three/build/three.module.min.js';
import { createAvatarMotion } from '../avatar-motion.js';
import { createWorldPoseSmoother } from '../pose-processor.js';

const near = (a, b, epsilon = 1e-6) => assert.ok(Math.abs(a - b) < epsilon, `${a} != ${b}`);
function fixture({ armScale = 1, rotatedBind = false } = {}) {
  const root = new Group(), bones = {};
  function bone(name, parent, xyz) { const b = new Bone(); b.name = name; b.position.set(...xyz); parent.add(b); bones[name] = b; return b; }
  const hips = bone('hips', root, [0, 1, 0]);
  const spine = bone('spine', hips, [0, .2, 0]), chest = bone('chest', spine, [0, .3, 0]);
  const neck = bone('neck', chest, [0, .15, 0]); bone('head', neck, [0, .1, 0]);
  for (const [side, sign] of [['left', 1], ['right', -1]]) {
    const arm = bone(side + 'UpperArm', chest, [sign * .2, 0, 0]);
    const elbow = bone(side + 'LowerArm', arm, [sign * .3 * armScale, 0, 0]);
    bone(side + 'Hand', elbow, [sign * .25 * armScale, 0, 0]);
    const leg = bone(side + 'UpperLeg', hips, [sign * .1, 0, 0]);
    const knee = bone(side + 'LowerLeg', leg, [0, -.4, 0]);
    const foot = bone(side + 'Foot', knee, [0, -.4, 0]); bone(side + 'Toes', foot, [0, -.05, .15]);
    if (rotatedBind) {
      // Real rigs frequently orient their bone axes differently from their
      // visible limb direction. Compensate child positions to preserve geometry.
      const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), .5);
      arm.quaternion.copy(q); elbow.position.applyQuaternion(q.clone().invert());
      elbow.quaternion.copy(q.clone().invert());
    }
  }
  root.updateMatrixWorld(true);
  const restPose = new Map(Object.entries(bones).map(([n, b]) => [n, { position: b.position.clone(), quaternion: b.quaternion.clone(), scale: b.scale.clone(),
    worldPosition: b.getWorldPosition(new Vector3()), worldQuaternion: b.getWorldQuaternion(new Quaternion()) }]));
  return { root, bones, restPose, rootRest: { position: root.position.clone(), quaternion: root.quaternion.clone(), scale: root.scale.clone() } };
}

function pose(angle = 0) {
  const p = Array.from({ length: 33 }, () => new Vector3(0, .7, .06));
  const set = (i, x, y, z = 0) => p[i].set(x, y, z);
  set(0, 0, .75, .12); set(2, .04, .78, .06); set(5, -.04, .78, .06);
  set(7, .08, .75); set(8, -.08, .75); set(9, .03, .7, .07); set(10, -.03, .7, .07);
  for (const [base, sign] of [[11, 1], [12, -1]]) {
    set(base, sign * .2, .5); set(base + 2, sign * .5, .5); set(base + 4, sign * .75, .5);
    const hip = base + 12;
    set(hip, sign * .1, 0); set(hip + 2, sign * .1, -.4); set(hip + 4, sign * .1, -.8);
    set(hip + 6, sign * .1, -.83, -.05); set(hip + 8, sign * .1, -.85, .15);
  }
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), angle);
  const points = p.map(v => v.applyQuaternion(q));
  return {
    worldLandmarks: points.map(v => ({ x: v.x, y: -v.y, z: -v.z, visibility: 1, presence: 1 })),
    landmarks: points.map(v => ({ x: .5 + v.x * .35, y: .52 - v.y * .35, z: -v.z, visibility: 1, presence: 1 })),
  };
}
const world = (avatar, name) => avatar.bones[name].getWorldPosition(new Vector3());
const direction = (avatar, a, b) => world(avatar, b).sub(world(avatar, a)).normalize();
const snapshot = avatar => Object.entries(avatar.bones).map(([name, b]) => [name, b.position.toArray(), b.quaternion.toArray(), b.scale.toArray()]);

test('full 3D turns at 0/90/180/270/360 retain anatomical handedness and bone directions', () => {
  const avatar = fixture();
  const frames = [0, 1, 2, 3, 4].map(i => ({ time: i, ...pose(i * Math.PI / 2) }));
  const solver = createAvatarMotion(avatar, { frames, duration: 4, width: 1, height: 1 }, { grounding: false, rootMotion: false });
  for (let i = 0; i <= 4; i++) {
    solver.apply(i);
    const expected = new Vector3(1, 0, 0).applyAxisAngle(new Vector3(0, 1, 0), i * Math.PI / 2);
    assert.ok(direction(avatar, 'rightUpperArm', 'leftUpperArm').distanceTo(expected) < 1e-6);
    assert.ok(direction(avatar, 'leftUpperArm', 'leftLowerArm').distanceTo(expected) < 1e-6);
    assert.ok(direction(avatar, 'rightUpperArm', 'rightLowerArm').distanceTo(expected.clone().negate()) < 1e-6);
  }
  solver.apply(2.5);
  const halfway = new Vector3(1, 0, 0).applyAxisAngle(new Vector3(0, 1, 0), Math.PI * 1.25);
  assert.ok(direction(avatar, 'leftUpperArm', 'leftLowerArm').distanceTo(halfway) < 1e-6);
});

test('retargeting preserves different avatar proportions, bind rotations and all local lengths/scales', () => {
  const avatar = fixture({ armScale: 1.5, rotatedBind: true }), bent = pose(Math.PI / 2);
  bent.worldLandmarks[15] = { ...bent.worldLandmarks[15], x: 0, y: -.25, z: .5 };
  const solver = createAvatarMotion(avatar, { frames: [{ time: 0, ...bent }], duration: 1 }, { grounding: false, rootMotion: false });
  solver.apply(0);
  for (const [name, rest] of avatar.restPose) {
    assert.deepEqual(avatar.bones[name].position.toArray(), rest.position.toArray());
    assert.deepEqual(avatar.bones[name].scale.toArray(), rest.scale.toArray());
  }
  near(world(avatar, 'leftUpperArm').distanceTo(world(avatar, 'leftLowerArm')), .45);
  near(world(avatar, 'leftLowerArm').distanceTo(world(avatar, 'leftHand')), .375);
  const expected = new Vector3(0, -.25, 0).normalize();
  assert.ok(direction(avatar, 'leftLowerArm', 'leftHand').distanceTo(expected) < 1e-6);
});

test('random scrubbing and repeated export frames reproduce identical transforms', () => {
  const avatar = fixture(), frames = [0, 1, 2].map(i => ({ time: i, ...pose(i * .6) }));
  const solver = createAvatarMotion(avatar, { frames, duration: 2 });
  solver.apply(.75); const first = snapshot(avatar), root = avatar.root.position.toArray();
  solver.apply(2); solver.apply(.1); solver.apply(.75);
  assert.deepEqual(snapshot(avatar), first); assert.deepEqual(avatar.root.position.toArray(), root);
  solver.reset();
  for (const [name, rest] of avatar.restPose) assert.deepEqual(avatar.bones[name].quaternion.toArray(), rest.quaternion.toArray());
});

test('untrusted or malformed joints hold the last observation without following garbage coordinates', () => {
  const avatar = fixture(), good = pose(.8), weak = pose(-2);
  weak.worldLandmarks = weak.worldLandmarks.map(p => ({ ...p, x: 100, visibility: .01 }));
  const solver = createAvatarMotion(avatar, { frames: [{ time: 0, ...good }, { time: 1, ...weak }], duration: 1 }, { grounding: false, rootMotion: false });
  solver.apply(0); const first = snapshot(avatar); solver.apply(1);
  assert.deepEqual(snapshot(avatar), first); assert.equal(solver.diagnostics.heldFrames, 1);
  assert.throws(() => solver.apply(NaN), /finite/);
});

test('image hip travel follows the clip, while grounding keeps planted feet at their source sole height', () => {
  const avatar = fixture(), first = pose(), second = pose();
  second.landmarks.forEach(p => { p.x += .2; });
  const solver = createAvatarMotion(avatar, { frames: [{ time: 0, ...first }, { time: 1, ...second }], duration: 1, width: 1, height: 1 }, { footLock: false });
  solver.apply(1);
  assert.ok(avatar.root.position.x > .55 && avatar.root.position.x < .58);
  const feet = ['leftFoot', 'rightFoot', 'leftToes', 'rightToes'];
  near(Math.min(...feet.map(n => world(avatar, n).y)), Math.min(...feet.map(n => avatar.restPose.get(n).worldPosition.y)));
});

test('old 2D-only tracks fail clearly instead of inventing a 3D skeleton', () => {
  assert.throws(() => createAvatarMotion(fixture(), { frames: [{ time: 0, landmarks: pose().landmarks }], duration: 1 }), { code: 'AVATAR_WORLD_POSE_MISSING' });
});

test('grounding preserves an observed jump rather than pinning every frame to the floor', () => {
  const avatar = fixture(), standing = pose(), airborne = pose();
  airborne.landmarks.forEach(p => { p.y -= .15; });
  const solver = createAvatarMotion(avatar, { frames: [{ time: 0, ...standing }, { time: .5, ...airborne }, { time: 1, ...standing }], duration: 1 });
  solver.apply(0); const restHeight = world(avatar, 'leftToes').y;
  solver.apply(.5); near(world(avatar, 'leftToes').y - restHeight, .15 / .35);
  solver.apply(1); near(world(avatar, 'leftToes').y, restHeight);
});

test('quiet planted feet resist small depth jitter without stretching either leg', () => {
  const avatar = fixture(), standing = pose(), jitter = pose();
  for (const i of [27, 28, 29, 30, 31, 32]) jitter.worldLandmarks[i].z -= .02;
  const solver = createAvatarMotion(avatar, { frames: [{ time: 0, ...standing }, { time: .1, ...standing }, { time: .2, ...jitter }], duration: .3 });
  solver.apply(.1); const planted = world(avatar, 'leftFoot');
  solver.apply(.2); const moved = world(avatar, 'leftFoot');
  near(planted.x, moved.x); near(planted.z, moved.z);
  near(world(avatar, 'leftUpperLeg').distanceTo(world(avatar, 'leftLowerLeg')), .4);
  near(world(avatar, 'leftLowerLeg').distanceTo(world(avatar, 'leftFoot')), .4);
  assert.ok(solver.diagnostics.footLockFrames >= 2);
});

test('confidence recovery is finite across missing frames, collapsed axes and pi wraparound', () => {
  const avatar = fixture(), first = pose(Math.PI - .01), last = pose(-Math.PI + .01), collapsed = pose();
  collapsed.worldLandmarks[11] = { ...collapsed.worldLandmarks[12] };
  const solver = createAvatarMotion(avatar, { frames: [{ time: 0, ...first }, { time: .1, landmarks: pose().landmarks }, { time: .2, ...collapsed }, { time: .3, ...last }], duration: .4 }, { grounding: false });
  solver.apply(.299); const a = avatar.bones.hips.getWorldQuaternion(new Quaternion());
  solver.apply(.3); const b = avatar.bones.hips.getWorldQuaternion(new Quaternion());
  assert.ok(a.angleTo(b) < .001);
  assert.equal(solver.diagnostics.worldFrames, 3); assert.equal(solver.diagnostics.heldFrames, 1);
  for (const bone of Object.values(avatar.bones)) assert.ok(bone.quaternion.toArray().every(Number.isFinite));
});

test('world smoothing filters depth in meters, holds occlusions, and resets per clip', () => {
  const filter = createWorldPoseSmoother(), first = pose().worldLandmarks;
  filter.update(first, 0);
  const changed = first.map(p => ({ ...p, z: p.z + .01 }));
  const smoothed = filter.update(changed, 1 / 24);
  assert.ok(smoothed[15].z > first[15].z && smoothed[15].z < changed[15].z);
  const hidden = first.map(p => ({ ...p, z: 100, visibility: .01 }));
  const held = filter.update(hidden, .1); near(held[15].z, smoothed[15].z); assert.equal(held[15].held, true);
  const expired = filter.update(hidden, .5); near(expired[15].z, smoothed[15].z); assert.equal(expired[15].held, false); assert.ok(expired[15].motionConfidence < 1);
  filter.reset(); near(filter.update(changed, 0)[15].z, changed[15].z);
  assert.equal(filter.update(null, 1), null);
});
