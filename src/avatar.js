import * as THREE from 'three';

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

  function update(dt, { speed = 0, grounded = true, flying = false, vy = 0, camDist = 8 } = {}) {
    const moving = speed > 0.3;
    const runK = Math.min(speed / 6, 1); // 0 걷기 → 1 달리기
    // 보폭 주기: 빠를수록 빨라지되 상한
    phase += dt * (moving ? 5 + Math.min(speed, 30) * 0.55 : 0);
    const amp = moving ? 0.45 + 0.55 * runK : 0;
    const sw = Math.sin(phase) * amp;

    let tLegL = sw, tLegR = -sw, tArmL = -sw * 0.9, tArmR = sw * 0.9, tLean = runK * 0.22, tBob = Math.abs(Math.cos(phase)) * 0.06 * amp;
    let tArmSideL = 0.08, tArmSideR = -0.08;

    if (flying) {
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

  return { root, update, ring, beacon };
}
