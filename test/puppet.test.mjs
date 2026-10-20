import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultRig, poseBounds, interpolatePose, boneTransform, triangleTransform, drawPuppet, rigidHeadTransform } from '../puppet.js';
import {createRetargeter} from '../retarget.js';

const apply = (matrix, point) => ({ x: matrix.a * point.x + matrix.c * point.y + matrix.e, y: matrix.b * point.x + matrix.d * point.y + matrix.f });
function near(actual, expected, tolerance = 1e-8) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} should be near ${expected}`);
}
function nearPoint(actual, expected) { near(actual.x, expected.x); near(actual.y, expected.y); }

// An instrumented Canvas context catches invalid geometry, unclipped image
// patches, and leaking transforms without adding a native canvas dependency.
function canvasProbe() {
  let clipped = false;
  const stack = [];
  const result = { draws: [], transforms: [], rotations: [], clips: 0, depth: () => stack.length };
  const finite = values => values.forEach(value => assert.equal(Number.isFinite(value), true, `Canvas received ${value}`));
  const ctx = {
    save() { stack.push(clipped); },
    restore() { assert.ok(stack.length > 0, 'restore has a matching save'); clipped = stack.pop(); },
    beginPath() {}, closePath() {},
    moveTo(...args) { finite(args); }, lineTo(...args) { finite(args); },
    quadraticCurveTo(...args) { finite(args); },
    arc(...args) { finite(args); assert.ok(args[2] > 0); },
    ellipse(...args) { finite(args); assert.ok(args[2] > 0 && args[3] > 0); },
    clip() { clipped = true; result.clips++; },
    transform(...args) { finite(args); result.transforms.push(args); },
    translate(...args) { finite(args); }, rotate(...args) { finite(args); result.rotations.push(args[0]); }, scale(...args) { finite(args); },
    drawImage(image, ...args) { finite(args); assert.ok(clipped, 'every texture is clipped to the body part'); result.draws.push({ image, args }); },
  };
  return { ctx, result };
}

test('default rig provides independent finite MediaPipe landmarks and a complete body', () => {
  const rig = defaultRig();
  assert.equal(rig.length, 33);
  for (const point of rig) {
    assert.ok(Number.isFinite(point.x) && point.x >= 0 && point.x <= 1);
    assert.ok(Number.isFinite(point.y) && point.y >= 0 && point.y <= 1);
    assert.equal(point.visibility, 1);
  }
  assert.ok(rig[0].y < rig[11].y && rig[11].y < rig[23].y && rig[23].y < rig[27].y);
  const untouched = defaultRig()[0].x;
  rig[0].x = 999;
  assert.equal(defaultRig()[0].x, untouched);
});

test('bounds ignore invalid and invisible landmarks but preserve off-screen movement', () => {
  const bounds = poseBounds([
    { x: -.1, y: .2 }, { x: .7, y: 1.2, visibility: 1 },
    { x: 99, y: 99, visibility: 0 }, { x: NaN, y: .1 }, null,
  ]);
  near(bounds.minX, -.1); near(bounds.minY, .2);
  near(bounds.width, .8); near(bounds.height, 1);
  near(bounds.centerX, .3); near(bounds.centerY, .7);
  assert.equal(poseBounds([]).width, 0);
  assert.equal(poseBounds(undefined).height, 0);
});

test('interpolation smooths motion and retains last known positions during occlusion', () => {
  const from = defaultRig();
  const to = defaultRig().map(point => ({ ...point, x: point.x + .2, y: point.y + .1, z: .4 }));
  const blended = interpolatePose(from, to, .25);
  near(blended[11].x, from[11].x + .05);
  near(blended[11].y, from[11].y + .025);
  near(blended[11].z, .1);
  to[15] = { x: NaN, y: Infinity };
  to[16] = { x: 5, y: 5, visibility: 0 };
  nearPoint(interpolatePose(from, to, .9)[15], from[15]);
  nearPoint(interpolatePose(from, to, .9)[16], from[16]);
  nearPoint(interpolatePose(from, to, -1)[0], from[0]);
  nearPoint(interpolatePose(from, to, 99)[0], to[0]);
  assert.equal(interpolatePose(null, null).length, 33);
});

test('bone transform maps both endpoints through rotation, translation and scale', () => {
  const sourceA = { x: 3, y: 5 }, sourceB = { x: 3, y: 15 };
  const targetA = { x: -7, y: 12 }, targetB = { x: 13, y: 12 };
  const matrix = boneTransform(sourceA, sourceB, targetA, targetB);
  nearPoint(apply(matrix, sourceA), targetA);
  nearPoint(apply(matrix, sourceB), targetB);
  nearPoint(apply(matrix, { x: 5, y: 10 }), { x: 3, y: 8 });
});

test('held occluded joints stay in their tracked pose between sampled frames', () => {
  const rig=defaultRig(),pose=defaultRig();
  pose[13]={x:.75,y:.3,visibility:.01,presence:.2,held:true};
  pose[15]={x:.75,y:.15,visibility:.01,presence:.2,held:true};
  const retargeter=createRetargeter({rig,sourceWidth:400,sourceHeight:800,width:400,height:800,pose});
  for(const t of [0,.25,.5,.75,1]){
    const blended=interpolatePose(pose,pose,t),target=retargeter.retarget(blended);
    assert.equal(blended[15].held,true);near(blended[15].presence,.2);
    assert.ok(target[15].y<target[13].y,'the held forearm stays raised instead of snapping to the rest pose');
  }
});

test('an expired hold fades to rest without trusting the unreliable endpoint or snapping', () => {
  const rig=defaultRig(),held=defaultRig(),lost=defaultRig();
  held[13]={x:.75,y:.3,visibility:.1,presence:.2,held:true};
  held[15]={x:.75,y:.15,visibility:.1,presence:.2,held:true};
  lost[13]={x:.1,y:.8,visibility:.1,presence:.2,held:false};
  lost[15]={x:.1,y:.95,visibility:.1,presence:.2,held:false};
  const retargeter=createRetargeter({rig,sourceWidth:400,sourceHeight:800,width:400,height:800,pose:held});
  const distance=(a,b)=>Math.hypot((a.x-b.x)*400,(a.y-b.y)*800);
  let previous;
  for(let index=0;index<=1000;index++){
    const t=index/1000,blended=interpolatePose(held,lost,t),target=retargeter.retarget(blended);
    nearPoint(blended[15],held[15]);
    near(blended[15].motionConfidence,1-.9*t);
    if(previous)assert.ok(distance(previous[15],target[15])<3,'trust fades continuously across the interval');
    previous=target;
  }
  const adjacent=retargeter.retarget(interpolatePose(held,lost,.999)),endpoint=retargeter.retarget(lost);
  for(const index of [13,15])assert.ok(distance(adjacent[index],endpoint[index])<.01,'raw next-frame endpoint cannot move the snap later');
  const beforeRecovery=retargeter.retarget(interpolatePose(lost,held,.001)),untrusted=retargeter.retarget(lost);
  for(const index of [13,15])assert.ok(distance(beforeRecovery[index],untrusted[index])<.01,'recovery also starts continuously');
});

test('invisible or missing observations decay held confidence instead of extending a hold', () => {
  const held=defaultRig(),invisible=defaultRig();
  held[15]={x:.8,y:.2,visibility:0,presence:.1,held:true};
  for(const endpoint of [{x:9,y:9,visibility:0,presence:0,held:false},null]){
    invisible[15]=endpoint;
    const mid=interpolatePose(held,invisible,.5),end=interpolatePose(held,invisible,1);
    nearPoint(mid[15],held[15]);near(mid[15].motionConfidence,.5);
    near(end[15].motionConfidence,0);assert.equal(end[15].held,false);
  }
});

test('bone thickness can remain stable while the limb stretches', () => {
  const matrix = boneTransform({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 8 }, { x: 25, y: 8 }, .5);
  nearPoint(apply(matrix, { x: 10, y: 0 }), { x: 25, y: 8 });
  nearPoint(apply(matrix, { x: 0, y: 4 }), { x: 5, y: 10 });
});

test('zero-length bones and collapsed triangles safely return null', () => {
  const a = { x: 2, y: 2 }, b = { x: 3, y: 4 };
  assert.equal(boneTransform(a, a, a, b), null);
  assert.equal(boneTransform(a, b, a, a), null);
  assert.equal(boneTransform(a, b, { x: NaN, y: 0 }, b), null);
  assert.equal(triangleTransform([a, a, b], [a, b, { x: 5, y: 1 }]), null);
  assert.equal(triangleTransform([a, b, { x: 5, y: 1 }], [a, a, a]), null);
});

test('triangle mapping hits every vertex, including mirrored torso geometry', () => {
  const source = [{ x: 2, y: 4 }, { x: 9, y: 3 }, { x: 5, y: 12 }];
  for (const target of [
    [{ x: 80, y: 50 }, { x: 20, y: 45 }, { x: 35, y: 150 }],
    [{ x: -8, y: 1 }, { x: 15, y: 11 }, { x: 5, y: 2 }],
  ]) {
    const matrix = triangleTransform(source, target);
    source.forEach((point, index) => nearPoint(apply(matrix, point), target[index]));
  }
});

test('adjacent torso triangles map their shared edge identically', () => {
  const source = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 80, y: 200 }, { x: 10, y: 200 }];
  const target = [{ x: 30, y: 20 }, { x: 140, y: 40 }, { x: 100, y: 210 }, { x: 40, y: 190 }];
  const first = triangleTransform([source[0], source[1], source[2]], [target[0], target[1], target[2]]);
  const second = triangleTransform([source[0], source[2], source[3]], [target[0], target[2], target[3]]);
  for (const t of [0, .1, .5, .9, 1]) {
    const point = { x: source[0].x + (source[2].x - source[0].x) * t, y: source[0].y + (source[2].y - source[0].y) * t };
    nearPoint(apply(first, point), apply(second, point));
  }
});

test('drawPuppet draws clipped source textures and leaves canvas state balanced', () => {
  const { ctx, result } = canvasProbe();
  const image = { width: 400, height: 800 };
  const pose = defaultRig();
  pose[13] = { ...pose[13], x: .8, y: .2 };
  pose[15] = { ...pose[15], x: .8, y: .05 };
  const rendered = drawPuppet(ctx, { image, rig: defaultRig(), pose, width: 720, height: 1280 });
  assert.equal(rendered.drawn, true);
  assert.ok(result.draws.length >= 12, 'the body is made from multiple textured parts');
  assert.equal(rendered.segmentsDrawn, result.draws.length);
  assert.ok(result.draws.every(draw => draw.image === image));
  assert.equal(result.depth(), 0);
});

test('drawing preserves movement and supports a whole-image foreground cutout', () => {
  const image = { naturalWidth: 600, naturalHeight: 900 };
  const cutout = { width: 600, height: 900 };
  const pose = defaultRig().map(point => ({ ...point, x: point.x + .15 }));
  const { ctx, result } = canvasProbe();
  const rendered = drawPuppet(ctx, { image, cutout, rig: defaultRig(), pose, width: 600, height: 900 });
  near(rendered.bounds.centerX, poseBounds(defaultRig()).centerX + .15);
  assert.ok(result.draws.every(draw => draw.image === cutout));
  assert.equal(result.depth(), 0);
});

test('turning away does not rotate the textured head upside down', () => {
  const image = { width: 400, height: 800 };
  const pose = defaultRig();
  [pose[7], pose[8]] = [pose[8], pose[7]];
  const { ctx, result } = canvasProbe();
  drawPuppet(ctx, { image, rig: defaultRig(), pose, width: 400, height: 800 });
  const [a,b,c,d]=result.transforms.at(-1);
  assert.ok(a>0&&d>0,'the face stays upright when ear order reverses');
  near(b,0);near(c,0);near(a,d);
});

test('rigid head mapping preserves face aspect and distances through a roll', () => {
  const source=defaultRig().map(p=>({x:p.x*400,y:p.y*800}));
  const angle=.6,scale=1.7,cos=Math.cos(angle),sin=Math.sin(angle);
  const target=source.map(p=>({x:scale*(p.x*cos-p.y*sin)+70,y:scale*(p.x*sin+p.y*cos)-20}));
  const matrix=rigidHeadTransform(source,target,scale);
  near(Math.hypot(matrix.a,matrix.b),scale);near(Math.hypot(matrix.c,matrix.d),scale);
  near(matrix.a*matrix.c+matrix.b*matrix.d,0);
  for(const i of [0,2,5,7,8,9,10])nearPoint(apply(matrix,source[i]),target[i]);
});

test('incomplete and coincident landmarks never send NaN geometry to Canvas', () => {
  const image = { width: 400, height: 800 };
  const malformed = [{ x: NaN, y: Infinity }, null];
  const identical = defaultRig().map(() => ({ x: .5, y: .5, visibility: 1 }));
  for (const [rig, pose] of [[malformed, malformed], [identical, identical], [defaultRig(), []]]) {
    const { ctx, result } = canvasProbe();
    drawPuppet(ctx, { image, rig, pose, width: 400, height: 800 });
    assert.equal(result.depth(), 0);
  }
  const { ctx, result } = canvasProbe();
  assert.equal(drawPuppet(ctx, { image, width: 0, height: 800 }).drawn, false);
  assert.equal(result.draws.length, 0);
});
