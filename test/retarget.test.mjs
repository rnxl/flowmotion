import test from 'node:test';
import assert from 'node:assert/strict';
import { createRetargeter } from '../retarget.js';
// Independent rest-pose fixture keeps geometry tests separate from rendering.
const POINTS = [
  [.50,.145],[.518,.130],[.530,.130],[.542,.134],[.482,.130],[.470,.130],[.458,.134],[.555,.147],[.445,.147],[.520,.172],[.480,.172],
  [.610,.260],[.390,.260],[.660,.410],[.340,.410],[.700,.550],[.300,.550],[.713,.575],[.287,.575],[.710,.585],[.290,.585],[.692,.568],[.308,.568],
  [.565,.530],[.435,.530],[.575,.730],[.425,.730],[.585,.915],[.415,.915],[.578,.940],[.422,.940],[.625,.955],[.375,.955],
];
const defaultRig = () => POINTS.map(([x,y])=>({x,y,z:0,visibility:1}));

const pixels = (points, width = 400, height = 800) => points.map(point => ({ ...point, x: point.x * width, y: point.y * height }));
const normalized = (points, width = 400, height = 800) => points.map(point => ({ ...point, x: point.x / width, y: point.y / height }));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const near = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-8, `${message || 'values differ'}: ${a} versus ${b}`);
const make = (options = {}) => createRetargeter({ rig: defaultRig(), sourceWidth: 400, sourceHeight: 800, width: 400, height: 800, ...options });
const transformed = (points, { scale = 1, rotation = 0, dx = 0, dy = 0 } = {}) => normalized(pixels(points).map(point => ({
  ...point, x: scale * (point.x * Math.cos(rotation) - point.y * Math.sin(rotation)) + dx,
  y: scale * (point.x * Math.sin(rotation) + point.y * Math.cos(rotation)) + dy,
})));
const bones = [[11,13],[13,15],[12,14],[14,16],[23,25],[25,27],[24,26],[26,28],[15,19],[16,20],[27,31],[28,32]];

test('source identity preserves every landmark, including an asymmetrical rig', () => {
  const source = defaultRig();source[13].x += .09;source[0].x += .02;source[7].y -= .015;
  const model = make({ rig: { landmarks: source }, pose: source });
  const result = model.retarget(source);
  near(model.scale, 1);
  source.forEach((point, index) => { near(result[index].x, point.x);near(result[index].y, point.y); });
});

test('a rigid source transform is reproduced without changing proportions', () => {
  const rig = defaultRig(), pose = transformed(rig, { scale: .7, rotation: .3, dx: 130, dy: 40 });
  const model = make({ rig, pose }), result = model.retarget(pose);
  near(model.scale, .7);
  result.forEach((point, index) => { near(point.x, pose[index].x);near(point.y, pose[index].y); });
});

test('long driving limbs and a large face change directions, not source lengths', () => {
  const rig = defaultRig(), motion = pixels(rig);
  motion[13] = { ...motion[13], x: 390, y: 180 };motion[15] = { ...motion[15], x: 700, y: 270 };
  motion[25] = { ...motion[25], x: 350, y: 700 };motion[27] = { ...motion[27], x: 410, y: 1200 };
  for(let index=0;index<=10;index++){motion[index].x=200+(motion[index].x-200)*3;motion[index].y=20+(motion[index].y-100)*3;}
  const pose = normalized(motion), model = make({ pose }), result = pixels(model.retarget(pose)), source = pixels(rig);
  for(const [a,b] of bones)near(distance(result[a],result[b]),distance(source[a],source[b])*model.scale,`bone ${a}-${b}`);
  for(const [a,b] of [[7,8],[2,5],[0,7],[9,10],[11,12],[23,24]])near(distance(result[a],result[b]),distance(source[a],source[b])*model.scale,`rigid part ${a}-${b}`);
  const outputDirection=Math.atan2(result[13].y-result[11].y,result[13].x-result[11].x);
  near(outputDirection,Math.atan2(motion[13].y-motion[11].y,motion[13].x-motion[11].x));
});

test('median track calibration is fixed despite outlier and changing torso detections', () => {
  const rig=defaultRig(), poses=[.9,1,1.1,1,8].map(scale=>transformed(rig,{scale}));
  const model=make({track:{frames:poses.map(landmarks=>({landmarks}))}});
  near(model.scale,1);assert.equal(model.calibration.method,'median-torso');assert.equal(model.calibration.sampleCount,5);
  const source=pixels(rig),expectedTorso=distance(middle(source[11],source[12]),middle(source[23],source[24]));
  for(const pose of poses){const result=pixels(model.retarget(pose));near(distance(middle(result[11],result[12]),middle(result[23],result[24])),expectedTorso);}
});

test('torso lean and hip translation follow the clip while squat bone lengths stay fixed', () => {
  const rig=defaultRig(), motion=pixels(rig),shift={x:35,y:100};
  motion.forEach(point=>{point.x+=shift.x;point.y+=shift.y;});
  motion[11].x+=45;motion[12].x+=45;motion[11].y+=30;motion[12].y+=30;
  motion[25].x+=65;motion[25].y-=45;motion[26].x-=65;motion[26].y-=45;
  const pose=normalized(motion),model=make({track:{frames:[{landmarks:rig},{landmarks:rig},{landmarks:pose}]}}),result=pixels(model.retarget(pose)),source=pixels(rig);
  const outputHip=middle(result[23],result[24]),drivingHip=middle(motion[23],motion[24]);near(outputHip.x,drivingHip.x);near(outputHip.y,drivingHip.y);
  const outputShoulders=middle(result[11],result[12]),drivingShoulders=middle(motion[11],motion[12]);
  near(Math.atan2(outputShoulders.y-outputHip.y,outputShoulders.x-outputHip.x),Math.atan2(drivingShoulders.y-drivingHip.y,drivingShoulders.x-drivingHip.x));
  for(const [a,b] of bones)near(distance(result[a],result[b]),distance(source[a],source[b]));
});

test('pixel coordinates preserve physical proportions across different aspect ratios', () => {
  const rig=defaultRig(),motion=normalized(pixels(rig).map(p=>({...p,x:p.x*.6+250,y:p.y*.6+50})),1000,600);
  const model=make({width:1000,height:600,pose:motion}),result=pixels(model.retarget(motion),1000,600),source=pixels(rig);
  near(model.scale,.6);
  for(const [a,b] of [...bones,[7,8],[11,12]])near(distance(result[a],result[b]),distance(source[a],source[b])*.6);
});

test('collapsed or reversed ear axes retain a rigid face and do not flip it upside down', () => {
  const rig=defaultRig(),model=make({pose:rig}),source=pixels(rig);
  for(const mode of ['reversed','collapsed','invisible']){
    const pose=structuredClone(rig);
    if(mode==='reversed')[pose[7],pose[8]]=[pose[8],pose[7]];
    if(mode==='collapsed')for(const index of [7,8,2,5])pose[index]={...pose[0]};
    if(mode==='invisible')for(const index of [7,8,2,5])pose[index].visibility=0;
    const result=pixels(model.retarget(pose));
    assert.ok(result[7].x>result[8].x,mode);assert.ok(result[0].y<middle(result[11],result[12]).y,mode);
    near(distance(result[7],result[8]),distance(source[7],source[8]),mode);
  }
});

test('head and neck form one rigid group; relative roll is bounded even with bad face points', () => {
  const rig=defaultRig(),model=make({pose:rig}),source=pixels(rig),sourceNeck=middle(source[11],source[12]);
  const pose=structuredClone(rig);
  for(const index of [7,8,2,5]){const p=source[index],x=p.x-200,y=p.y-150;pose[index]={...pose[index],x:(200-y)/400,y:(150+x)/800};}
  const result=pixels(model.retarget(pose)),neck=middle(result[11],result[12]);
  const roll=Math.atan2(result[7].y-result[8].y,result[7].x-result[8].x);
  assert.ok(Math.abs(roll)<=Math.PI*75/180+1e-8);
  for(let index=0;index<=10;index++)near(distance(result[index],neck),distance(source[index],sourceNeck));
  for(let index=1;index<=10;index++)near(distance(result[index],result[0]),distance(source[index],source[0]));
});

test('upside-down body motion rotates the preserved head with its torso', () => {
  const rig=defaultRig(),pose=transformed(rig,{rotation:Math.PI,dx:400,dy:800}),model=make({pose});
  const result=model.retarget(pose);result.forEach((p,index)=>{near(p.x,pose[index].x);near(p.y,pose[index].y);});
});

test('missing and low-confidence motion joints fall back to finite source geometry', () => {
  const rig=defaultRig(),model=make({pose:rig}),pose=structuredClone(rig);
  pose[0]=null;pose[13]={x:NaN,y:Infinity};pose[15]=undefined;pose[23].visibility=0;pose[24]=null;pose[7].visibility=0;pose[8]=null;
  for(const candidate of [pose,[],null]){
    const result=model.retarget(candidate);assert.equal(result.length,33);assert.ok(result.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)&&Number.isFinite(p.z)));
    const output=pixels(result),source=pixels(rig);for(const [a,b] of bones)near(distance(output[a],output[b]),distance(source[a],source[b]));
  }
});

test('calibration ignores invalid/uncertain frames and supports explicit preview and fit fallback', () => {
  const rig=defaultRig(),bad=rig.map(p=>({...p,visibility:0}));
  const model=make({track:{frames:[{landmarks:bad},{landmarks:[]},{landmarks:transformed(rig,{scale:.8})}]}});
  near(model.scale,.8);assert.equal(model.calibration.sampleCount,1);
  assert.equal(make({pose:rig}).calibration.method,'single-pose');
  const fallback=make({width:800,height:800});near(fallback.scale,1);assert.equal(fallback.calibration.method,'source-fit');
  assert.throws(()=>make({sourceWidth:0}),/dimensions/);assert.throws(()=>make({rig:[]}),/33 finite/);
  const collapsed=rig.map(p=>({...p,x:.5,y:.5}));assert.throws(()=>make({rig:collapsed}),/torso/);
});

test('retargeting is stateless, snapshots calibration, and never mutates its inputs', () => {
  const rig=defaultRig(),pose=transformed(rig,{rotation:.1,dx:30}),track={frames:[{landmarks:pose}]};
  const before=JSON.stringify({rig,pose,track}),model=make({rig,track}),first=model.retarget(pose);
  model.retarget(transformed(rig,{rotation:-.6}));assert.deepEqual(model.retarget(pose),first);assert.equal(JSON.stringify({rig,pose,track}),before);
  rig[0].x+=.3;track.frames.length=0;assert.deepEqual(model.retarget(pose),first);
});

function faceRoll(model, pose) {
  const result=pixels(model.retarget(pose));
  return Math.atan2(result[7].y-result[8].y,result[7].x-result[8].x);
}
function earPose(span, radians, visibility=1) {
  const pose=defaultRig();for(const index of [2,5])pose[index].visibility=0;
  for(const [index,sign] of [[7,1],[8,-1]])pose[index]={x:(200+sign*Math.cos(radians)*span/2)/400,y:(118+sign*Math.sin(radians)*span/2)/800,visibility};
  return pose;
}
test('head roll changes continuously across ear-span and confidence thresholds', () => {
  const model=make({pose:defaultRig()}),sixty=Math.PI/3;
  for(const [before,after] of [
    [earPose(12.959,sixty),earPose(12.961,sixty)],
    [earPose(44,sixty,.3499),earPose(44,sixty,.3501)],
  ])assert.ok(Math.abs(faceRoll(model,after)-faceRoll(model,before))<.001,'A tiny observation change must not cause a large head turn');
  const before=defaultRig(),after=defaultRig();
  for(const pose of [before,after]){for(const index of [7,8,2,5])pose[index].visibility=0;pose[0].x=.67;}
  before[0].visibility=.3499;after[0].visibility=.3501;
  assert.ok(Math.abs(faceRoll(model,after)-faceRoll(model,before))<.001,'Nose visibility fades continuously too');
});

test('an ear-axis sign ambiguity cannot jump between the opposite head-roll limits', () => {
  const model=make({pose:defaultRig()});
  const before=faceRoll(model,earPose(44,89.999*Math.PI/180)),after=faceRoll(model,earPose(44,90.001*Math.PI/180));
  assert.ok(Math.abs(before-after)<.001);
  assert.ok(Math.abs(before)<.001&&Math.abs(after)<.001,'Ambiguous axes fall back to the stable neck cue');
});

test('body rotation across the ±pi boundary leaves adjacent head positions continuous', () => {
  const rig=defaultRig(),before=transformed(rig,{rotation:Math.PI-.00001,dx:400,dy:800}),after=transformed(rig,{rotation:Math.PI+.00001,dx:400,dy:800});
  const model=make({pose:before}),a=pixels(model.retarget(before)),b=pixels(model.retarget(after));
  for(let index=0;index<=10;index++)assert.ok(distance(a[index],b[index])<.01);
});

test('weak source face landmarks retain exact identity instead of accumulating a tilt bias', () => {
  const rig=defaultRig();for(let index=0;index<=10;index++){rig[index].x+=.01*index;rig[index].visibility=.3;}
  const model=make({rig,pose:rig}),result=model.retarget(rig);
  rig.forEach((point,index)=>{near(result[index].x,point.x);near(result[index].y,point.y);});
});
