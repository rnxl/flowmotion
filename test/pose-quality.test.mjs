import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultRig } from '../puppet.js';
import { pointConfidence, assessPose, cropFromPose, cropFromAlpha, projectLandmarks, projectMask, createPoseSmoother, alignedInferenceSize, validateSegmentationMask } from '../pose-quality.js';

const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
const pose = (x = 0) => defaultRig().map(point => ({ ...point, x: point.x + x, visibility: 1, presence: 1 }));

test('empty GPU readback and invisible masks cannot silently erase a character', () => {
  for (const data of [new Float32Array(12), new Float32Array(12).fill(.25)]) {
    assert.throws(() => validateSegmentationMask({ width: 4, height: 3, data }), { code: 'POSE_MASK_INVALID' });
  }
  const valid = { width: 4, height: 3, data: new Float32Array([0, 0, 0, 0, 0, .6, .9, 0, 0, 0, 0, 0]) };
  assert.equal(validateSegmentationMask(valid), valid);
});

test('mask validation rejects nonfinite or incomplete pixels even when foreground exists', () => {
  for (const value of [NaN, Infinity, -Infinity]) {
    assert.throws(() => validateSegmentationMask({ width: 2, height: 1, data: new Float32Array([1, value]) }), { code: 'POSE_MASK_INVALID' });
  }
  for (const mask of [null, { width: 2, height: 2, data: new Float32Array([1, 1, 1]) }, { width: 0, height: 1, data: new Float32Array() }]) {
    assert.throws(() => validateSegmentationMask(mask), { code: 'POSE_MASK_INVALID' });
  }
});

test('all inference widths align float mask rows, including fractional crop sizes', () => {
  for (const [width, height] of [[640, 480], [641, 853], [397.14, 713.7], [1783, 1120], [1, 4]]) {
    const size = alignedInferenceSize(width, height);
    assert.equal(size.width % 4, 0);
    assert.ok(size.width >= width && size.width < width + 4);
    assert.ok(Math.abs(size.height - height * size.width / width) <= .5);
  }
  assert.deepEqual(alignedInferenceSize(640, 480), { width: 640, height: 480 });
  assert.throws(() => alignedInferenceSize(0, 400));
});

test('confidence respects both presence and visibility, and rejects malformed points', () => {
  near(pointConfidence({ x: .5, y: .5, visibility: .9, presence: .2 }), .2);
  assert.equal(pointConfidence({ x: NaN, y: .5, visibility: 1 }), 0);
  assert.equal(pointConfidence({ x: .5, y: .5 }), 0);
});

test('quality flags actual uncertain body/face joints without changing coordinates', () => {
  const rig = pose();
  assert.equal(assessPose(rig).level, 'good');
  rig[2].visibility = .2; rig[15].presence = .3;
  const before = structuredClone(rig);
  const quality = assessPose(rig);
  assert.equal(quality.needsReview, true);
  assert.ok(quality.uncertainJoints.some(joint => joint.index === 2 && joint.name === 'Left eye'));
  assert.ok(quality.uncertainJoints.some(joint => joint.index === 15));
  assert.deepEqual(rig, before);
  for (const index of [11, 12, 23, 24]) rig[index].visibility = .1;
  assert.equal(assessPose(rig).level, 'poor');
});

test('out-of-frame joints are marked for review even with high model confidence', () => {
  const rig = pose(); rig[27].y = 1.2;
  assert.equal(assessPose(rig).needsReview, true);
  assert.ok(assessPose(rig).uncertainJoints.some(joint => joint.index === 27));
});

test('subject crop keeps reliable extremities and refuses crops with uncertain feet', () => {
  const small = pose().map(point => ({ ...point, x: .3 + point.x * .3, y: .2 + point.y * .4 }));
  const crop = cropFromPose(small);
  assert.ok(crop && crop.width * crop.height < .5);
  for (const point of small) {
    assert.ok(point.x >= crop.x && point.x <= crop.x + crop.width);
    assert.ok(point.y >= crop.y && point.y <= crop.y + crop.height);
  }
  small[27].visibility = .1;
  assert.equal(cropFromPose(small), null);
});

test('alpha crop distinguishes a padded cutout from an opaque image or empty image', () => {
  const width = 20, height = 30, pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 8; y < 24; y++) for (let x = 7; x < 13; x++) pixels[(y * width + x) * 4 + 3] = 255;
  const crop = cropFromAlpha(pixels, width, height);
  assert.ok(crop && crop.x < 7 / width && crop.y < 8 / height);
  assert.ok(crop.x + crop.width > 13 / width && crop.y + crop.height > 24 / height);
  assert.equal(cropFromAlpha(new Uint8ClampedArray(width * height * 4).fill(255), width, height), null);
  assert.equal(cropFromAlpha(new Uint8ClampedArray(width * height * 4), width, height), null);
});

test('crop projection maps landmarks and x-scaled depth to the original image', () => {
  const crop = { x: .2, y: .1, width: .4, height: .8 };
  const [point] = projectLandmarks([{ x: .25, y: .75, z: -.5, visibility: .3, presence: .8 }], crop);
  near(point.x, .3); near(point.y, .7); near(point.z, -.2);
  near(point.visibility, .3); near(point.presence, .8);
});

test('mask projection preserves alignment on a non-square full frame and zeros outside crop', () => {
  const projected = projectMask({ width: 2, height: 2, data: new Float32Array([1, 0, 1, 0]) }, { x: .25, y: .25, width: .5, height: .5 }, 8, 4);
  assert.equal(projected.width, 8); assert.equal(projected.height, 4);
  for (let x = 0; x < 8; x++) { assert.equal(projected.data[x], 0); assert.equal(projected.data[24 + x], 0); }
  assert.equal(projected.data[8 + 1], 0); assert.equal(projected.data[8 + 6], 0);
  near(projected.data[8 + 2], 1); near(projected.data[8 + 3], .75);
  near(projected.data[8 + 4], .25); near(projected.data[8 + 5], 0);
});

test('temporal filter reduces small jitter while retaining fast movement', () => {
  const filter = createPoseSmoother();
  filter.update(pose(), 0);
  const jitter = filter.update(pose(.005), 1 / 24);
  assert.ok(jitter[0].x > .5 && jitter[0].x < .505);
  const moved = filter.update(pose(.2), 2 / 24);
  assert.ok(moved[0].x > .68, 'large deliberate movement should not lag significantly');
});

test('brief low-confidence points hold the previous observation without boosting certainty', () => {
  const filter = createPoseSmoother();
  const first = pose(); filter.update(first, 0);
  const hidden = pose(); hidden[15] = { ...hidden[15], x: .01, y: .01, visibility: .1, presence: .2 };
  const held = filter.update(hidden, .1);
  near(held[15].x, first[15].x); near(held[15].y, first[15].y);
  assert.equal(held[15].held, true); near(held[15].visibility, .1);
  const expired = filter.update(hidden, .4);
  near(expired[15].x, .01); assert.equal(expired[15].held, false);
});

test('missing or malformed poses never manufacture a fallback skeleton', () => {
  const filter = createPoseSmoother();
  assert.equal(filter.update(null, 0), null);
  const malformed = pose(); malformed[0].x = NaN;
  assert.equal(filter.update(malformed, 0), null);
  const weak = pose().map(point => ({ ...point, visibility: .1 }));
  assert.deepEqual(filter.update(weak, 0).map(point => point.x), weak.map(point => point.x));
});

test('new clips and timestamp resets cannot inherit positions from prior tracking', () => {
  const filter = createPoseSmoother();
  filter.update(pose(), 5);
  const reset = filter.update(pose(.2), 0);
  near(reset[0].x, .7);
  filter.reset();
  near(filter.update(pose(-.2), 0)[0].x, .3);
});
