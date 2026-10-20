/** Deterministic, length-preserving 3D retargeting of MediaPipe world poses.
 * MediaPipe xyz are hip-centered meters. The stage uses +Y up, +Z toward the
 * camera; x stays unchanged, y/z are negated. No image pixels become geometry. */
import { Vector3, Quaternion, Matrix4 } from './vendor/three/build/three.module.min.js';

const EPS = 1e-8;
const clamp = (n, a = 0, b = 1) => Math.max(a, Math.min(b, n));
const finite = p => p && [p.x, p.y, p.z].every(Number.isFinite);
const midpoint = (a, b) => a.clone().add(b).multiplyScalar(.5);
const median = values => { const a = values.filter(Number.isFinite).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : 0; };
const confidence = p => !finite(p) ? 0 : clamp(Number.isFinite(p.motionConfidence) ? p.motionConfidence : p.held ? 1 : Math.min(p.visibility ?? 0, p.presence ?? 1));
const strength = (pose, indices) => Math.min(...indices.map(i => confidence(pose?.[i])));
const point = p => new Vector3(p.x, -p.y, -p.z);
const depth = bone => { let n = 0; for (let p = bone.parent; p; p = p.parent) n++; return n; };

function basis(across, up) {
  if (across.lengthSq() < EPS || up.lengthSq() < EPS) return null;
  const y = up.clone().normalize(), x = across.clone().addScaledVector(y, -across.dot(y));
  if (x.lengthSq() < EPS) return null;
  x.normalize(); const z = new Vector3().crossVectors(x, y).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
}

function bodyFrames(pose) {
  if (strength(pose, [11, 12, 23, 24]) < .35) return null;
  const p = pose.map(value => finite(value) ? point(value) : null);
  const hips = midpoint(p[23], p[24]), shoulders = midpoint(p[11], p[12]);
  const up = shoulders.clone().sub(hips);
  const pelvis = basis(p[23].clone().sub(p[24]), up);
  const chest = basis(p[11].clone().sub(p[12]), up);
  return pelvis && chest ? { p, pelvis, chest, confidence: strength(pose, [11, 12, 23, 24]) } : null;
}

function imagePoint(p) { return p && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.min(p.visibility ?? 0, p.presence ?? 1) >= .45; }
function imageHip(frame) {
  const p = frame.landmarks;
  return imagePoint(p?.[23]) && imagePoint(p?.[24]) ? { x: (p[23].x + p[24].x) / 2, y: (p[23].y + p[24].y) / 2 } : null;
}
function imageFoot(frame, side) {
  const ids = side === 'left' ? [27, 29, 31] : [28, 30, 32];
  const points = ids.map(i => frame.landmarks?.[i]).filter(imagePoint);
  if (!points.length) return null;
  return { x: points.reduce((a, p) => a + p.x, 0) / points.length, y: Math.max(...points.map(p => p.y)) };
}

/** avatar: {root,bones,restPose,rootRest?,resetPose?}; track: {frames,duration}.
 * apply(time) has no accumulated playback state and is safe for random seeking.
 * Only bone rotations and the wrapper translation change; bind lengths, mesh,
 * skin weights, bone positions and scale remain the avatar's own. */
export function createAvatarMotion(avatar, track, { grounding = true, rootMotion = true, footLock = true } = {}) {
  const { root, bones, restPose } = avatar || {};
  if (!root || !bones || !(restPose instanceof Map)) throw new Error('Load a rigged humanoid avatar before applying motion.');
  const required = ['hips', 'spine', 'head', ...['left', 'right'].flatMap(s => ['UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot'].map(n => s + n))];
  if (required.some(name => !bones[name] || !restPose.get(name))) throw new Error('The avatar is missing required humanoid joints.');
  const frames = (track?.frames || []).filter(f => Number.isFinite(f.time) && f.worldLandmarks?.length === 33).slice().sort((a, b) => a.time - b.time);
  if (!frames.some(f => bodyFrames(f.worldLandmarks))) throw Object.assign(new Error('This clip has no usable 3D pose. Track the motion video again with a clearly visible person.'), { code: 'AVATAR_WORLD_POSE_MISSING' });
  const duration = Number.isFinite(track.duration) && track.duration > 0 ? track.duration : frames.at(-1).time;
  const rootRest = avatar.rootRest || { position: root.position.clone(), quaternion: root.quaternion.clone(), scale: root.scale.clone() };
  const names = Object.keys(bones).filter(name => restPose.has(name)).sort((a, b) => depth(bones[a]) - depth(bones[b]));
  const restPosition = name => restPose.get(name).worldPosition;
  const restQuaternion = name => restPose.get(name).worldQuaternion;
  const restHips = midpoint(restPosition('leftUpperLeg'), restPosition('rightUpperLeg'));
  const restShoulders = midpoint(restPosition('leftUpperArm'), restPosition('rightUpperArm'));
  const restUp = restShoulders.clone().sub(restHips), torsoLength = restUp.length();
  const restBody = basis(restPosition('leftUpperArm').clone().sub(restPosition('rightUpperArm')), restUp);
  if (!restBody || torsoLength < .001) throw new Error('The avatar has no usable torso proportions.');
  const inverseRestBody = restBody.clone().invert();
  const restFeet = ['leftFoot', 'rightFoot', 'leftToes', 'rightToes'].filter(n => bones[n] && restPose.has(n));
  const soleHeight = Math.min(...restFeet.map(n => restPosition(n).y));
  const aspect = (track.width || track.quality?.processingWidth || 1) / (track.height || track.quality?.processingHeight || 1);
  const imageTorso = median(frames.map(frame => {
    const p = frame.landmarks, h = imageHip(frame);
    return h && imagePoint(p?.[11]) && imagePoint(p?.[12]) ? Math.hypot(((p[11].x + p[12].x) / 2 - h.x) * aspect, (p[11].y + p[12].y) / 2 - h.y) : NaN;
  }));
  const imageScale = imageTorso > .015 ? torsoLength / imageTorso : 0;
  const firstHip = frames.map(imageHip).find(Boolean);
  const footSamples = frames.flatMap(f => ['left', 'right'].map(s => imageFoot(f, s)?.y)).filter(Number.isFinite).sort((a, b) => a - b);
  const imageFloor = footSamples.length ? footSamples[Math.floor((footSamples.length - 1) * .95)] : null;
  const diagnostics = { inputFrames: track?.frames?.length || 0, worldFrames: frames.length, heldFrames: 0, footLockFrames: 0,
    rootTranslation: imageScale ? 'image-space, torso-calibrated' : 'stationary',
    grounding: Boolean(grounding && imageScale && footSamples.length),
    warnings: ['Monocular depth and fully occluded turns are estimates. Finger motion and facial expressions are not tracked.'] };
  if (frames.length < (track?.frames?.length || 0)) diagnostics.warnings.push('Some frames have no world pose and are interpolated.');

  function reset() {
    root.position.copy(rootRest.position); root.quaternion.copy(rootRest.quaternion); root.scale.copy(rootRest.scale);
    for (const name of names) {
      const rest = restPose.get(name), bone = bones[name];
      bone.position.copy(rest.position); bone.quaternion.copy(rest.quaternion); bone.scale.copy(rest.scale);
    }
    root.updateMatrixWorld(true);
  }

  // Desired rotations are absolute world orientations. Resolve their actual
  // parent transforms in hierarchy order, including unmapped helper joints.
  const parentQ = new Quaternion();
  function applyWorld(rotations, translation) {
    reset(); root.position.add(translation); root.updateMatrixWorld(true);
    for (const name of names) {
      const q = rotations[name]; if (!q) continue;
      const bone = bones[name];
      if (bone.parent) { bone.parent.updateWorldMatrix(true, false); bone.parent.getWorldQuaternion(parentQ); }
      else parentQ.identity();
      bone.quaternion.copy(parentQ.invert().multiply(q));
      bone.updateWorldMatrix(false, false);
    }
    root.updateMatrixWorld(true);
  }

  let previous, previousRoot = new Vector3(), previousFrame;
  const contacts = { left: null, right: null }, snapshots = [];
  const worldAt = name => bones[name].getWorldPosition(new Vector3());
  for (const frame of frames) {
    const pose = frame.worldLandmarks, body = bodyFrames(pose), q = {};
    const torsoConfidence = body?.confidence || 0;
    if (!body) diagnostics.heldFrames++;
    const choose = (name, desired, certainty = 1) => {
      const old = previous?.[name] || restQuaternion(name);
      // Unobserved coordinates never enter a rotation. Intermediate certainty
      // gradually approaches the observation, rather than snapping on recovery.
      const amount = clamp((certainty - .35) / .4);
      q[name] = desired && amount > 0 ? old.clone().slerp(desired, amount) : old.clone();
      return q[name];
    };
    const pelvisDelta = body ? body.pelvis.clone().multiply(inverseRestBody) : (previous?.hips || restQuaternion('hips')).clone().multiply(restQuaternion('hips').clone().invert());
    const chestDelta = body ? body.chest.clone().multiply(inverseRestBody) : pelvisDelta.clone();
    for (const [name, fraction] of [['hips', 0], ['spine', .45], ['chest', .8], ['upperChest', 1]]) {
      if (!bones[name]) continue;
      const delta = pelvisDelta.clone().slerp(chestDelta, fraction);
      choose(name, delta.multiply(restQuaternion(name)), torsoConfidence);
    }
    for (const name of ['leftShoulder', 'rightShoulder']) if (bones[name]) choose(name, chestDelta.clone().multiply(restQuaternion(name)), torsoConfidence);

    function limb(name, child, a, b, baseDelta) {
      const c = strength(pose, [a, b]);
      if (c < .35) { choose(name, null, 0); return q[name].clone().multiply(restQuaternion(name).clone().invert()); }
      const restDirection = restPosition(child).clone().sub(restPosition(name)).applyQuaternion(baseDelta);
      const target = point(pose[b]).sub(point(pose[a]));
      if (restDirection.lengthSq() < EPS || target.lengthSq() < EPS) { choose(name, null, 0); return baseDelta; }
      const swing = new Quaternion().setFromUnitVectors(restDirection.normalize(), target.normalize());
      choose(name, swing.multiply(baseDelta).multiply(restQuaternion(name)), c);
      return q[name].clone().multiply(restQuaternion(name).clone().invert());
    }
    for (const [side, arm, leg] of [['left', 11, 23], ['right', 12, 24]]) {
      const upperArm = limb(side + 'UpperArm', side + 'LowerArm', arm, arm + 2, chestDelta);
      const lowerArm = limb(side + 'LowerArm', side + 'Hand', arm + 2, arm + 4, upperArm);
      choose(side + 'Hand', lowerArm.clone().multiply(restQuaternion(side + 'Hand')), strength(pose, [arm + 2, arm + 4]));
      const upperLeg = limb(side + 'UpperLeg', side + 'LowerLeg', leg, leg + 2, pelvisDelta);
      const lowerLeg = limb(side + 'LowerLeg', side + 'Foot', leg + 2, leg + 4, upperLeg);
      const foot = side + 'Foot', toes = side + 'Toes';
      if (bones[toes]) limb(foot, toes, leg + 4, leg + 8, lowerLeg);
      else choose(foot, pelvisDelta.clone().multiply(restQuaternion(foot)), strength(pose, [leg + 4, leg + 8]));
    }

    let headDelta = chestDelta.clone(), faceConfidence = 0;
    const faceIds = [2, 5, 9, 10];
    if (strength(pose, faceIds) >= .45) {
      const p = pose.map(value => finite(value) ? point(value) : null);
      const across = strength(pose, [7, 8]) >= .5 ? p[7].clone().sub(p[8]) : p[2].clone().sub(p[5]);
      const face = basis(across, midpoint(p[2], p[5]).sub(midpoint(p[9], p[10])));
      if (face) {
        headDelta = face.multiply(inverseRestBody); faceConfidence = strength(pose, faceIds);
        const angle = chestDelta.angleTo(headDelta), limit = Math.PI * .42;
        if (angle > limit) headDelta = chestDelta.clone().slerp(headDelta, limit / angle);
      }
    }
    if (bones.neck) choose('neck', chestDelta.clone().slerp(headDelta, .35).multiply(restQuaternion('neck')), Math.max(faceConfidence, torsoConfidence));
    choose('head', headDelta.clone().multiply(restQuaternion('head')), Math.max(faceConfidence, torsoConfidence));

    let translation = new Vector3(), hip = imageHip(frame);
    if (rootMotion && imageScale && hip && firstHip) {
      translation.set((hip.x - firstHip.x) * aspect * imageScale, -(hip.y - firstHip.y) * imageScale, 0);
      if (previousFrame) {
        const alpha = 1 - Math.exp(-(frame.time - previousFrame.time) / .055);
        translation = previousRoot.clone().lerp(translation, clamp(alpha));
      }
    } else if (previousFrame && !hip) translation.copy(previousRoot);
    applyWorld(q, translation);
    if (diagnostics.grounding) {
      const visibleFeet = ['left', 'right'].map(s => imageFoot(frame, s)).filter(Boolean);
      const lift = visibleFeet.length ? clamp((imageFloor - Math.max(...visibleFeet.map(p => p.y))) * imageScale, 0, torsoLength * 2) : 0;
      const lowest = Math.min(...restFeet.map(n => worldAt(n).y));
      translation.y += soleHeight + lift - lowest;
      applyWorld(q, translation);
      // Lock slow, visible planted feet by correcting wrapper translation.
      // No IK stretch or fabricated foot positions are introduced. With two
      // contacts the mean correction distributes residual tracking error.
      const corrections = [];
      for (const side of ['left', 'right']) {
        const image = imageFoot(frame, side), before = previousFrame && imageFoot(previousFrame, side);
        const dt = previousFrame ? frame.time - previousFrame.time : 0;
        const speed = image && before && dt > 0 ? Math.hypot((image.x - before.x) * aspect, image.y - before.y) / dt / Math.max(imageTorso, .01) : Infinity;
        const planted = footLock && image && Math.abs(imageFloor - image.y) < imageTorso * .12 && speed < .35 && strength(pose, side === 'left' ? [25, 27] : [26, 28]) > .6;
        if (!planted) { contacts[side] = null; continue; }
        const current = worldAt(side + 'Foot');
        if (!contacts[side]) contacts[side] = current.clone();
        corrections.push(contacts[side].clone().sub(current));
      }
      if (corrections.length) {
        const correction = corrections.reduce((a, p) => a.add(p), new Vector3()).multiplyScalar(1 / corrections.length);
        // Large differences indicate a new step or ambiguous contact. Release
        // that anchor instead of dragging the whole character across the scene.
        if (Math.hypot(correction.x, correction.z) < torsoLength * .35) { translation.x += correction.x; translation.z += correction.z; diagnostics.footLockFrames++; }
        else { contacts.left = null; contacts.right = null; }
      }
    }
    snapshots.push({ time: frame.time, rotations: q, translation });
    previous = q; previousRoot = translation.clone(); previousFrame = frame;
  }
  reset();
  const interpolated = {}, translation = new Vector3();
  function apply(time) {
    if (!Number.isFinite(time)) throw new Error('Choose a finite animation time.');
    let low = 0, high = snapshots.length - 1;
    if (time <= snapshots[0].time) high = 0;
    else if (time >= snapshots[high].time) low = high;
    else while (low + 1 < high) { const mid = (low + high) >> 1; if (snapshots[mid].time <= time) low = mid; else high = mid; }
    const a = snapshots[low], b = snapshots[high], t = low === high ? 0 : clamp((time - a.time) / (b.time - a.time || 1));
    for (const name of Object.keys(a.rotations)) (interpolated[name] ||= new Quaternion()).copy(a.rotations[name]).slerp(b.rotations[name], t);
    translation.copy(a.translation).lerp(b.translation, t);
    applyWorld(interpolated, translation);
    return avatar;
  }
  return { duration, apply, reset, diagnostics };
}
