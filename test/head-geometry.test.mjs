import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { deriveHeadGeometry } from '../head-geometry.js';
import { defaultRig } from '../puppet.js';

const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
const fixture = () => {
  const points = defaultRig().map(point => ({ ...point, x: point.x * 400, y: point.y * 400 }));
  for (const [index, x, y] of [[0, 200, 130], [2, 215, 116], [5, 185, 116], [7, 238, 132], [8, 162, 132], [9, 210, 150], [10, 190, 150], [11, 250, 240], [12, 150, 240]]) points[index] = { x, y, visibility: 1 };
  return points;
};
const alphaFixture = (opaque = false) => {
  const width = 400, height = 400, pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const head = ((x - 200) / 60) ** 2 + ((y - 115) / 65) ** 2 <= 1;
    const neck = x >= 184 && x <= 216 && y >= 170 && y <= 245;
    const torso = x >= 145 && x <= 255 && y >= 240;
    if (opaque || head || neck || torso) pixels[(y * width + x) * 4 + 3] = 255;
  }
  return { pixels, width, height };
};

test('head geometry keeps source proportions and places the neck below the mouth', () => {
  const points = fixture(), geometry = deriveHeadGeometry(points, 100);
  assert.equal(geometry.method, 'landmarks');
  assert.ok(geometry.chin.y > points[9].y);
  assert.ok(geometry.neckTop.y > points[0].y);
  assert.ok(geometry.neckTop.y < geometry.neckBase.y);
  assert.ok(geometry.neckTopWidth < geometry.headWidth);
  assert.ok(geometry.neckBaseWidth >= geometry.neckTopWidth);
  near(geometry.headWidth, geometry.radiusX * 2); near(geometry.headHeight, geometry.radiusY * 2);
  assert.deepEqual(geometry.nose, { x: 200, y: 130 });
  assert.ok(geometry.contour.every(point => Number.isFinite(point.x) && Number.isFinite(point.y)));
});

test('rotating a source rotates anchors without changing head or neck proportions', () => {
  const points = fixture(), first = deriveHeadGeometry(points, 100), angle = .6;
  const rotate = point => ({ ...point, x: Math.cos(angle) * point.x - Math.sin(angle) * point.y, y: Math.sin(angle) * point.x + Math.cos(angle) * point.y });
  const rolled = deriveHeadGeometry(points.map(rotate), 100);
  near(rolled.angle, angle); near(rolled.radiusX, first.radiusX); near(rolled.radiusY, first.radiusY);
  near(rolled.neckTopWidth, first.neckTopWidth);
  for (const key of ['center', 'chin', 'neckBase', 'neckTop']) {
    near(rolled[key].x, rotate(first[key]).x); near(rolled[key].y, rotate(first[key]).y);
  }
});

test('reversed or collapsed face pairs do not flip the source upside down', () => {
  const points = fixture();
  [points[7], points[8]] = [points[8], points[7]];
  [points[2], points[5]] = [points[5], points[2]];
  near(deriveHeadGeometry(points, 100).angle, 0);
  for (const index of [2, 5, 7, 8]) points[index] = { x: 200, y: 125, visibility: .1 };
  const collapsed = deriveHeadGeometry(points, 100);
  near(collapsed.angle, 0); assert.ok(collapsed.headWidth > 0 && collapsed.headHeight > 0);
});

test('profile face center follows source ears and eyes instead of centering on the nose', () => {
  const points = fixture();
  for (const index of [2, 5, 7, 8]) points[index].x -= 24;
  const geometry = deriveHeadGeometry(points, 100);
  assert.ok(geometry.center.x < geometry.nose.x - 10);
  assert.ok(geometry.chin.y > points[9].y);
  near(geometry.chin.x, geometry.center.x);
});

test('a head touching the shoulders does not invent an inverted neck strip', () => {
  const points = fixture();
  points[11].y = points[12].y = 158;
  const geometry = deriveHeadGeometry(points, 100);
  assert.equal(geometry.neckVisible, false);
  assert.ok(geometry.chin.y > points[9].y, 'the neck must never move above the mouth to fit');
});

test('alpha contour preserves a wider hair silhouette and finds the narrow neck', () => {
  const points = fixture(), landmarks = deriveHeadGeometry(points, 100), geometry = deriveHeadGeometry(points, 100, alphaFixture());
  assert.equal(geometry.method, 'alpha');
  assert.ok(geometry.headWidth > landmarks.headWidth);
  assert.ok(geometry.headWidth >= 119 && geometry.headWidth < 128);
  assert.ok(geometry.center.y - geometry.radiusY < 53);
  assert.ok(geometry.chin.y >= 173 && geometry.chin.y <= 185);
  assert.ok(geometry.neckTopWidth >= 30 && geometry.neckTopWidth <= 36);
  assert.ok(geometry.contour.length > 40);
});

test('opaque, empty, or malformed alpha never invents a frame-sized head', () => {
  const points = fixture(), expected = deriveHeadGeometry(points, 100);
  for (const mask of [alphaFixture(true), { pixels: new Uint8ClampedArray(400 * 400 * 4), width: 400, height: 400 }, { pixels: [], width: 400, height: 400 }]) {
    const geometry = deriveHeadGeometry(points, 100, mask);
    assert.equal(geometry.method, 'landmarks');
    near(geometry.headWidth, expected.headWidth); near(geometry.headHeight, expected.headHeight);
  }
});

test('separate foreground beside the head does not expand the connected contour', () => {
  const mask = alphaFixture();
  for (let y = 70; y < 145; y++) for (let x = 270; x < 285; x++) mask.pixels[(y * mask.width + x) * 4 + 3] = 255;
  const geometry = deriveHeadGeometry(fixture(), 100, mask);
  assert.equal(geometry.method, 'alpha');
  assert.ok(geometry.headWidth < 128);
});

test('real profile alpha retains hair without absorbing the shoulder and attaches behind the chin', () => {
  const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/head-profile-alpha.json', import.meta.url), 'utf8'));
  const { width, height, points, runs } = fixture;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (const [y, ...segments] of runs) for (let segment = 0; segment < segments.length; segment += 2) {
    for (let x = segments[segment]; x < segments[segment + 1]; x++) pixels[(y * width + x) * 4 + 3] = 255;
  }
  const shoulderWidth = Math.hypot(points[11].x - points[12].x, points[11].y - points[12].y);
  const geometry = deriveHeadGeometry(points, shoulderWidth, { pixels, width, height });
  assert.equal(geometry.method, 'alpha');
  assert.ok(geometry.headWidth > 64 && geometry.headWidth < 70, 'retain full skull, not the adjoining shoulder');
  assert.ok(geometry.headHeight > 65 && geometry.headHeight < 73, 'retain hair and lower jaw');
  assert.ok(geometry.neckTop.x > geometry.chin.x + 20, 'profile neck attaches behind the front chin');
  assert.ok(Math.abs(geometry.neckTop.x - geometry.neckBase.x) < 3, 'neck rises from the collar naturally');
  assert.ok(geometry.neckTopWidth >= 27 && geometry.neckTopWidth <= 33);
  assert.ok(geometry.neckVisible && geometry.neckLength > 10 && geometry.neckLength < 20);
});

test('missing critical anchors return null; missing face details use bounded geometry', () => {
  assert.equal(deriveHeadGeometry([], 100), null);
  const points = fixture();
  for (const index of [2, 5, 7, 8, 9, 10]) points[index] = { x: NaN, y: 0 };
  const geometry = deriveHeadGeometry(points, 100);
  assert.ok(geometry && geometry.contour.every(point => Number.isFinite(point.x) && Number.isFinite(point.y)));
  assert.equal(deriveHeadGeometry(points, NaN)?.headWidth > 0, true);
});
