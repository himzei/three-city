import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * 절차적 아바타 (외부 에셋 없음). 원점 = 발바닥, 정면 = +z
 * update(dt, { speed, grounded, flying, vy })
 */
export function createAvatar({ jacket = '#ff7a2f', pants = '#26324a', skin = '#f1c7a5', hair = '#2b211c' } = {}) {
  const std = (color, rough = 0.7) => new THREE.MeshStandardMaterial({ color, roughness: rough });
  const M = { jacket: std(jacket, 0.6), pants: std(pants), skin: std(skin, 0.5), hair: std(hair, 0.9), shoe: std('#f4f4f4', 0.5), pack: std('#1f2a36') };
  const mesh = (geo, mat, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    return m;
  };

  const root = new THREE.Group();
  const body = new THREE.Group(); // 비행 시 기울이는 축 (허리 높이)
  body.position.y = 0.95;
  root.add(body);

  const hips = new THREE.Group();
  body.add(hips);

  // 몸통·머리
  hips.add(mesh(new THREE.CapsuleGeometry(0.19, 0.38, 6, 12), M.jacket, 0, 0.34, 0));
  hips.add(mesh(new THREE.BoxGeometry(0.28, 0.34, 0.14), M.pack, 0, 0.38, -0.2)); // 백팩: 뒤쪽 표시
  const head = new THREE.Group();
  head.position.y = 0.82;
  hips.add(head);
  head.add(mesh(new THREE.SphereGeometry(0.13, 20, 16), M.skin));
  const hairCap = mesh(new THREE.SphereGeometry(0.135, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), M.hair, 0, 0.015, -0.01);
  head.add(hairCap);
  const visor = mesh(new THREE.BoxGeometry(0.16, 0.035, 0.03), new THREE.MeshStandardMaterial({ color: '#111', roughness: 0.2, metalness: 0.6 }), 0, 0.01, 0.12);
  head.add(visor); // 선글라스: 정면 표시

  // 팔
  const limb = (r, len, mat) => {
    const pivot = new THREE.Group();
    pivot.add(mesh(new THREE.CapsuleGeometry(r, len, 4, 10), mat, 0, -len / 2 - r, 0));
    return pivot;
  };
  const armL = limb(0.055, 0.42, M.jacket), armR = limb(0.055, 0.42, M.jacket);
  armL.position.set(0.25, 0.6, 0);
  armR.position.set(-0.25, 0.6, 0);
  for (const a of [armL, armR]) a.add(mesh(new THREE.SphereGeometry(0.055, 10, 8), M.skin, 0, -0.56, 0));
  hips.add(armL, armR);

  // 다리
  const legL = limb(0.075, 0.68, M.pants), legR = limb(0.075, 0.68, M.pants);
  legL.position.set(0.1, 0.02, 0);
  legR.position.set(-0.1, 0.02, 0);
  for (const l of [legL, legR]) l.add(mesh(new THREE.BoxGeometry(0.12, 0.08, 0.24), M.shoe, 0, -0.9, 0.04));
  body.add(legL, legR);

  // 발밑 표시 링 (멀리서도 찾기 쉽게)
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.45, 0.6, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#33d6ff', transparent: true, opacity: 0.85, depthWrite: false }),
  );
  ring.position.y = 0.05;
  ring.renderOrder = 2;
  root.add(ring);

  // 멀리서 보이는 위치 표시 기둥
  const beacon = new THREE.Mesh(
    new THREE.CylinderGeometry(0.6, 0.6, 1, 12, 1, true).translate(0, 0.5, 0),
    new THREE.MeshBasicMaterial({ color: '#33d6ff', transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }),
  );
  root.add(beacon);

  let phase = 0;
  const lerp = THREE.MathUtils.lerp;
  const damp = (cur, target, k, dt) => lerp(cur, target, 1 - Math.exp(-k * dt));

  // ── GLB 아바타 (loadModel 후): 스킨 메시 + 애니메이션
  let glb = null;
  const STAND_H = 1.27; // 화면상 키 (m) — root 스케일(2/3)을 고려해 맞춤

  async function loadModel(url) {
    const gltf = await new GLTFLoader().loadAsync(url);
    const model = gltf.scene;
    model.traverse((o) => {
      if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; }
    });
    // 크기: 바인드 포즈 높이 → STAND_H (root 의 스케일만큼 보정)
    const box = new THREE.Box3().setFromObject(model);
    const h = box.max.y - box.min.y || 1.7;
    const holder = new THREE.Group(); // 기울기(비행·치임)용
    const s = STAND_H / h / (root.scale.y || 1);
    model.scale.setScalar(s);
    model.position.y = -box.min.y * s;
    holder.add(model);
    root.add(holder);

    // 제자리 애니메이션: 엉덩이(Hips) 수평 이동 제거
    for (const clip of gltf.animations) {
      for (const tr of clip.tracks) {
        if (!/Hips\.position$/.test(tr.name)) continue;
        const v = tr.values, x0 = v[0], z0 = v[2];
        for (let i = 0; i < v.length; i += 3) { v[i] = x0; v[i + 2] = z0; }
      }
    }
    const mixer = new THREE.AnimationMixer(model);
    const clip = (n) => gltf.animations.find((a) => a.name.toLowerCase() === n.toLowerCase());
    const actions = {};
    for (const n of ['Walk', 'RideMotorcycle', 'TakePhoto', 'RideBicycle', 'RideBus']) {
      const c = clip(n);
      if (c) actions[n] = mixer.clipAction(c);
    }
    let hips = null, footL = null, footR = null;
    model.traverse((o) => {
      if (!o.isBone) return;
      if (/Hips$/.test(o.name)) hips = o;
      if (/LeftFoot$/.test(o.name)) footL = o;
      if (/RightFoot$/.test(o.name)) footR = o;
    });
    // 서 있는 자세: 걷기 중 두 발이 가장 가까운 순간에 멈춤
    let idleT = 0;
    if (actions.Walk && footL && footR) {
      const w = actions.Walk;
      w.play();
      let best = Infinity;
      const a = new THREE.Vector3(), b = new THREE.Vector3();
      for (let t = 0; t < w.getClip().duration; t += 1 / 30) {
        mixer.setTime(t);
        model.updateMatrixWorld(true);
        footL.getWorldPosition(a); footR.getWorldPosition(b);
        const d = Math.hypot(a.x - b.x, a.z - b.z);
        if (d < best) { best = d; idleT = t; }
      }
      w.stop();
    }
    const idle = actions.Walk ? mixer.clipAction(actions.Walk.getClip().clone()) : null;
    if (idle) { idle.play(); idle.paused = true; idle.time = idleT; }
    // 오토바이 자세에서 엉덩이 위치 (안장에 맞추기용, root 기준 · 월드 단위)
    let sitHip = null;
    if (actions.RideMotorcycle && hips) {
      idle?.setEffectiveWeight(0);
      const r = actions.RideMotorcycle;
      r.reset().play();
      mixer.update(0);
      model.updateMatrixWorld(true);
      const v = hips.getWorldPosition(new THREE.Vector3());
      root.worldToLocal(v);
      sitHip = v.multiply(root.scale).applyAxisAngle(new THREE.Vector3(0, 1, 0), 0);
      r.stop();
      idle?.setEffectiveWeight(1);
    }
    body.visible = false; // 절차적 몸 숨김
    glb = { model, holder, mixer, actions, idle, cur: 'idle', sitHip, once: null };
    api._glb = glb; // 디버그
    mixer.addEventListener('finished', (e) => {
      if (glb.once && e.action === glb.once.action) {
        const done = glb.once.resolve;
        glb.once = null;
        glb.cur = '__once';
        glbPlay('idle', 0.35);
        done?.();
      }
    });
    api.sitHip = sitHip;
    api.isGlb = true;
    return glb;
  }

  /** 한 번만 재생하는 동작 (예: TakePhoto). 끝나면 Promise 완료 */
  function playOnce(name, fade = 0.3) {
    if (!glb?.actions[name]) return Promise.resolve(false);
    const a = glb.actions[name];
    const prev = glb.cur === 'idle' ? glb.idle : glb.actions[glb.cur];
    a.reset();
    a.setLoop(THREE.LoopOnce, 1);
    a.clampWhenFinished = true;
    a.enabled = true;
    a.setEffectiveWeight(1);
    a.play();
    if (prev && prev !== a) prev.crossFadeTo(a, fade, false);
    return new Promise((resolve) => { glb.once = { action: a, resolve }; glb.cur = name; });
  }

  function glbPlay(name, fade = 0.25) {
    const next = name === 'idle' ? glb.idle : glb.actions[name];
    if (!next || glb.cur === name) return;
    const prev = glb.cur === 'idle' ? glb.idle : glb.cur === '__once' ? glb.actions.TakePhoto : glb.actions[glb.cur];
    next.enabled = true;
    if (name !== 'idle') next.reset();
    next.setEffectiveWeight(1);
    next.play();
    if (prev) prev.crossFadeTo(next, fade, false);
    else next.fadeIn(fade);
    glb.cur = name;
  }

  function update(dt, { speed = 0, grounded = true, flying = false, vy = 0, camDist = 8, sit = false, hurt = false } = {}) {
    if (glb) {
      const moving = speed > 0.3 && grounded && !flying && !hurt && !sit;
      if (!glb.once) glbPlay(sit ? 'RideMotorcycle' : moving ? 'Walk' : 'idle');
      if (glb.actions.Walk) glb.actions.Walk.timeScale = THREE.MathUtils.clamp(speed / 1.3, 0.7, 3.5);
      // 비행: 앞으로 눕힘 · 치임: 뒤로 젖혀 흔들림
      let lean = 0, roll = 0;
      if (flying) lean = 0.2 + 1.15 * Math.min(speed / 20, 1);
      if (hurt) { lean = -0.9; roll = Math.sin(performance.now() / 80) * 0.4; }
      glb.holder.rotation.x = damp(glb.holder.rotation.x, lean, 8, dt);
      glb.holder.rotation.z = damp(glb.holder.rotation.z, roll, 8, dt);
      glb.mixer.update(dt);
      const farG = THREE.MathUtils.smoothstep(camDist, 25, 120);
      ring.scale.setScalar(1 + farG * Math.min(camDist / 15, 12));
      beacon.material.opacity = farG * 0.35;
      beacon.scale.set(1 + camDist / 60, Math.max(camDist * 0.6, 1), 1 + camDist / 60);
      ring.visible = grounded && !flying && !sit;
      return;
    }
    const moving = speed > 0.3;
    const runK = Math.min(speed / 6, 1); // 0 걷기 → 1 달리기
    // 보폭 주기: 빠를수록 빨라지되 상한
    phase += dt * (moving ? 5 + Math.min(speed, 30) * 0.55 : 0);
    const amp = moving ? 0.45 + 0.55 * runK : 0;
    const sw = Math.sin(phase) * amp;

    let tLegL = sw, tLegR = -sw, tArmL = -sw * 0.9, tArmR = sw * 0.9, tLean = runK * 0.22, tBob = Math.abs(Math.cos(phase)) * 0.06 * amp;
    let tArmSideL = 0.08, tArmSideR = -0.08, tLegSideL = 0, tLegSideR = 0;

    if (hurt) {
      // 차에 치임: 팔다리를 허우적거리며 뒤로 젖혀짐
      const w = Math.sin(performance.now() / 70);
      tLean = -0.7; tLegL = -0.6 + w * 0.3; tLegR = 0.3 - w * 0.3;
      tArmL = -2.2 + w * 0.5; tArmR = -1.6 - w * 0.5; tArmSideL = 0.7; tArmSideR = -0.7; tBob = 0;
    } else if (sit) {
      // 오토바이 탑승: 다리는 앞아래로 벌려 탱크를 감싸고, 팔은 앞으로 뻗어 핸들, 상체는 앞으로 숙임
      tLegL = tLegR = -0.85;
      tLegSideL = 0.28; tLegSideR = -0.28;
      tArmL = tArmR = -1.25;
      tArmSideL = -0.12; tArmSideR = 0.12;
      tLean = 0.38;
      tBob = 0;
    } else if (flying) {
      // 비행: 몸을 앞으로 눕히고 한 팔을 앞으로
      const f = Math.min(speed / 20, 1);
      tLean = 0.2 + 1.15 * f;
      tArmR = -2.9 * f; tArmL = 0.25; tArmSideL = 0.25;
      tLegL = 0.1 + Math.sin(phase * 0.3) * 0.05; tLegR = 0.25;
      tBob = Math.sin(performance.now() / 400) * 0.05;
    } else if (!grounded) {
      // 점프: 다리 접기, 팔 벌리기
      tLegL = -0.9; tLegR = 0.35; tArmL = -0.4; tArmR = -0.4; tArmSideL = 0.9; tArmSideR = -0.9;
      tLean = vy > 0 ? 0.1 : -0.05; tBob = 0;
    } else if (!moving) {
      tBob = Math.sin(performance.now() / 600) * 0.008; // 숨쉬기
    }

    const k = 14;
    legL.rotation.x = damp(legL.rotation.x, tLegL, k, dt);
    legR.rotation.x = damp(legR.rotation.x, tLegR, k, dt);
    armL.rotation.x = damp(armL.rotation.x, tArmL, k, dt);
    armR.rotation.x = damp(armR.rotation.x, tArmR, k, dt);
    legL.rotation.z = damp(legL.rotation.z, tLegSideL, k, dt);
    legR.rotation.z = damp(legR.rotation.z, tLegSideR, k, dt);
    armL.rotation.z = damp(armL.rotation.z, tArmSideL, k, dt);
    armR.rotation.z = damp(armR.rotation.z, tArmSideR, k, dt);
    body.rotation.x = damp(body.rotation.x, tLean, 8, dt);
    hips.position.y = damp(hips.position.y, tBob, 20, dt);

    // 링 · 표시 기둥: 카메라가 멀수록 크게/진하게
    const far = THREE.MathUtils.smoothstep(camDist, 25, 120);
    ring.scale.setScalar(1 + far * Math.min(camDist / 15, 12));
    beacon.material.opacity = far * 0.35;
    beacon.scale.set(1 + camDist / 60, Math.max(camDist * 0.6, 1), 1 + camDist / 60);
    ring.visible = grounded && !flying;
  }

  const api = { root, update, ring, beacon, loadModel, playOnce, sitHip: null, isGlb: false, get busy() { return !!glb?.once; }, get onceTime() { return glb?.once ? glb.once.action.time : -1; } };
  return api;
}
