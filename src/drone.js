import * as THREE from 'three';
import { resolve, Shake } from './physics.js';

/**
 * 쿼드콥터 드론 (외부 에셋 없음)
 *
 * 조작 (조종기 모드2 배치)
 *  - 오른쪽 스틱: W/S 전진·후진, A/D 좌·우 이동
 *  - 왼쪽 스틱  : ↑/↓ (또는 Space/C) 상승·하강, ←/→ (또는 Q/E) 기수 회전
 *  - Shift 고속 · V 카메라(추적/FPV) · 마우스 드래그 짐벌/시점 · 휠 거리
 */
export const DRONE = {
  speed: 30, // m/s (108 km/h)
  boost: 138.9, // Shift (500 km/h)
  climb: 16,
  climbBoost: 60,
  yawRate: 1.5, // rad/s
  maxAGL: 600,
};

function createDroneModel() {
  const root = new THREE.Group();
  const tilt = new THREE.Group(); // 기체 기울기 (피치·롤)
  root.add(tilt);
  const std = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.2, ...o });
  const add = (parent, geo, mat, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const dark = std('#2b2f36'), grey = std('#8a9099'), black = std('#111', { roughness: 0.3 });

  // 몸체 (정면 = -z)
  add(tilt, new THREE.BoxGeometry(0.22, 0.09, 0.36), dark);
  add(tilt, new THREE.BoxGeometry(0.16, 0.05, 0.22), grey, 0, 0.065, 0.02); // 배터리
  // 짐벌 카메라
  const gimbal = new THREE.Group();
  gimbal.position.set(0, -0.07, -0.17);
  tilt.add(gimbal);
  add(gimbal, new THREE.SphereGeometry(0.045, 16, 12), black);
  add(gimbal, new THREE.CylinderGeometry(0.02, 0.02, 0.02, 12).rotateX(Math.PI / 2), std('#334', { metalness: 0.8, roughness: 0.1 }), 0, 0, -0.045);

  // 팔 · 모터 · 프로펠러 (X 배치)
  const props = [];
  const arms = [[0.22, -0.2, 1], [-0.22, -0.2, -1], [0.22, 0.2, -1], [-0.22, 0.2, 1]];
  for (const [x, z, dir] of arms) {
    const len = Math.hypot(x, z);
    const arm = add(tilt, new THREE.BoxGeometry(0.03, 0.025, len), dark, x / 2, 0, z / 2);
    arm.rotation.y = Math.atan2(x, z);
    add(tilt, new THREE.CylinderGeometry(0.028, 0.032, 0.05, 14), grey, x, 0.02, z);
    const prop = new THREE.Group();
    prop.position.set(x, 0.055, z);
    prop.userData.dir = dir;
    add(prop, new THREE.BoxGeometry(0.3, 0.004, 0.025), black);
    // 회전 원판 (빠르게 돌 때 잔상)
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(0.15, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#cfd6df', transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide }),
    );
    prop.add(disc);
    tilt.add(prop);
    props.push(prop);
  }
  // 항법등: 왼쪽 빨강, 오른쪽 초록, 뒤 흰색 점멸
  const led = (color, x, z) => add(tilt, new THREE.SphereGeometry(0.014, 8, 6), new THREE.MeshBasicMaterial({ color }), x, -0.01, z);
  led('#ff3030', -0.24, -0.2);
  led('#30ff60', 0.24, -0.2);
  const strobe = led('#ffffff', 0, 0.19);

  // 크기: 실제 중형 드론보다 약간 크게 (멀리서도 보이게)
  root.scale.setScalar(2.2);
  return { root, tilt, props, gimbal, strobe };
}

export class Drone {
  constructor({ scene, camera, dom, heightAt, probe }) {
    this.camera = camera;
    this.heightAt = heightAt;
    this.probe = probe;
    this.model = createDroneModel();
    this.model.root.visible = false;
    scene.add(this.model.root);

    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.yaw = 0; // 기수 방향 (0 = 북쪽, 시계방향 +)
    this.camMode = 'chase'; // chase | fpv
    this.gimbalPitch = -0.25; // FPV 짐벌 각
    this.chasePitch = 0.28; // 추적 카메라 고도각
    this.chaseYaw = 0; // 추적 카메라 좌우 오프셋
    this.chaseDist = 7;
    this.keys = new Set();
    this.tumble = 0; // 충돌로 균형을 잃은 시간 (추락 · 회전)
    this.spin = 0;
    this.shake = new Shake();
    this.impacts = 0;
    this.contact = null; // 외부에서 주입: 건물 벽 (x, z, y, r)
    this.carHit = null; // 차량 (x, y, z, r)
    this.onCarHit = null;
    this.active = false;
    this.camPos = new THREE.Vector3();

    addEventListener('keydown', (e) => {
      if (!this.active || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
      this.keys.add(e.code);
      if (e.code === 'KeyV' && !e.repeat) this.toggleCam();
      if (/^(Space|Arrow)/.test(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());

    let drag = null;
    dom.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      drag = { x: e.clientX, y: e.clientY };
    });
    addEventListener('pointerup', () => (drag = null));
    dom.addEventListener('pointermove', (e) => {
      if (!this.active || !drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag = { x: e.clientX, y: e.clientY };
      if (this.camMode === 'fpv') {
        this.gimbalPitch = THREE.MathUtils.clamp(this.gimbalPitch - dy * 0.004, -Math.PI / 2, 0.35);
      } else {
        this.chaseYaw -= dx * 0.005;
        this.chasePitch = THREE.MathUtils.clamp(this.chasePitch + dy * 0.004, -0.3, 1.45);
      }
    });
    dom.addEventListener('wheel', (e) => {
      if (!this.active) return;
      e.preventDefault();
      if (this.camMode === 'fpv') {
        this.camera.fov = THREE.MathUtils.clamp(this.camera.fov * (1 + e.deltaY * 0.001), 15, 90); // 줌
        this.camera.updateProjectionMatrix();
      } else {
        this.chaseDist = THREE.MathUtils.clamp(this.chaseDist * (1 + e.deltaY * 0.0012), 2, 300);
      }
    }, { passive: false });
  }

  spawn(target, yaw, alt = 40) {
    const ground = this.probe(target.x, target.z, 1e6).floor;
    this.pos.set(target.x, ground + alt, target.z);
    this.vel.set(0, 0, 0);
    this.yaw = yaw;
    this.chaseYaw = 0;
    this.camPos.set(target.x, ground + alt + 5, target.z);
    this.model.root.visible = this.camMode !== 'fpv';
    this.setFov();
  }

  toggleCam() {
    this.camMode = this.camMode === 'chase' ? 'fpv' : 'chase';
    this.model.root.visible = this.camMode !== 'fpv';
    this.setFov();
  }

  setFov() {
    this.camera.fov = this.camMode === 'fpv' ? 72 : 55;
    this.camera.updateProjectionMatrix();
  }

  get agl() {
    return this.pos.y - this.probe(this.pos.x, this.pos.z, this.pos.y).floor;
  }

  update(dt) {
    const k = this.keys;
    const has = (...c) => c.some((x) => k.has(x));
    const boost = has('ShiftLeft', 'ShiftRight');

    // 기수 회전
    const yawIn = (has('ArrowRight', 'KeyE') ? 1 : 0) - (has('ArrowLeft', 'KeyQ') ? 1 : 0);
    this.yaw += yawIn * DRONE.yawRate * dt;

    // 목표 속도 (기체 기준 → 월드). 장면 좌표: 북 = -z, 동 = +x
    const fwd = (has('KeyW') ? 1 : 0) - (has('KeyS') ? 1 : 0);
    const side = (has('KeyD') ? 1 : 0) - (has('KeyA') ? 1 : 0);
    const up = (has('ArrowUp', 'Space') ? 1 : 0) - (has('ArrowDown', 'KeyC') ? 1 : 0);
    const sp = boost ? DRONE.boost : DRONE.speed;
    const fx = Math.sin(this.yaw), fz = -Math.cos(this.yaw); // 전방
    const rx = Math.cos(this.yaw), rz = Math.sin(this.yaw); // 우측
    let tx = (fx * fwd + rx * side) * sp, tz = (fz * fwd + rz * side) * sp;
    const tl = Math.hypot(fwd, side);
    if (tl > 1) { tx /= tl; tz /= tl; }
    const ty = up * (boost ? DRONE.climbBoost : DRONE.climb);

    const a = 1 - Math.exp(-2.2 * dt); // 관성
    let ax = 0, az = 0;
    if (this.tumble > 0) {
      // 균형 상실: 조종 불가, 프로펠러 힘이 약해져 떨어짐 → 시간이 지나면 회복
      this.tumble -= dt;
      this.vel.y -= 9.8 * 0.7 * dt;
      this.vel.x *= Math.exp(-0.6 * dt); this.vel.z *= Math.exp(-0.6 * dt);
    } else {
      ax = (tx - this.vel.x) * a; az = (tz - this.vel.z) * a;
      this.vel.x += ax;
      this.vel.z += az;
      this.vel.y += (ty - this.vel.y) * (1 - Math.exp(-3 * dt));
    }

    // 이동 + 충돌: 건물 벽 · 차량에 부딪히면 반사 (빠를 때 잘게 나눔)
    const n = Math.max(1, Math.ceil((Math.hypot(this.vel.x, this.vel.z) * dt) / 0.5));
    for (let i = 0; i < n; i++) {
      this.pos.x += (this.vel.x * dt) / n;
      this.pos.z += (this.vel.z * dt) / n;
      for (const hit of [this.contact?.(this.pos.x, this.pos.z, this.pos.y - 0.3, 0.9), this.carHit?.(this.pos.x, this.pos.y, this.pos.z, 0.9)]) {
        if (!hit) continue;
        this.pos.x += hit.nx * hit.depth;
        this.pos.z += hit.nz * hit.depth;
        const impact = resolve(this.vel, hit, 0.45, 0.2);
        if (impact > 0.5) this.onImpact(impact, hit);
      }
    }
    this.pos.y += this.vel.y * dt;
    const floor = this.probe(this.pos.x, this.pos.z, this.pos.y - 0.3).floor;
    if (this.pos.y < floor + 0.35) {
      this.pos.y = floor + 0.35;
      if (this.vel.y < -3) { this.onImpact(-this.vel.y, { nx: 0, nz: 0 }); this.vel.y = -this.vel.y * 0.3; } // 바닥에 튕김
      else if (this.vel.y < 0) this.vel.y = 0;
    }
    if (this.pos.y > floor + DRONE.maxAGL) { this.pos.y = floor + DRONE.maxAGL; if (this.vel.y > 0) this.vel.y = 0; }

    // 기체 자세: 기체 기준 속도/가속에 따라 기울임
    const m = this.model;
    m.root.position.copy(this.pos);
    m.root.position.y += Math.sin(performance.now() / 700) * 0.03; // 호버링 흔들림
    m.root.rotation.y = -this.yaw;
    const vF = this.vel.x * fx + this.vel.z * fz, vR = this.vel.x * rx + this.vel.z * rz;
    const aF = (ax * fx + az * fz) / Math.max(dt, 1e-3), aR = (ax * rx + az * rz) / Math.max(dt, 1e-3);
    const pitch = THREE.MathUtils.clamp(-(vF / DRONE.boost) * 0.35 - aF * 0.02, -0.5, 0.5);
    const roll = THREE.MathUtils.clamp(-(vR / DRONE.boost) * 0.35 - aR * 0.02, -0.5, 0.5);
    m.tilt.rotation.x += (pitch - m.tilt.rotation.x) * (1 - Math.exp(-6 * dt));
    m.tilt.rotation.z += (roll - m.tilt.rotation.z) * (1 - Math.exp(-6 * dt));
    const spin = (this.tumble > 0 ? 15 : 60) + Math.hypot(this.vel.x, this.vel.y, this.vel.z) * 2;
    for (const p of m.props) p.rotation.y += p.userData.dir * spin * dt;
    if (this.tumble > 0) { // 빙글빙글 흔들림
      this.spin += dt * 9;
      m.tilt.rotation.z = Math.sin(this.spin) * 0.7 * Math.min(1, this.tumble);
      m.tilt.rotation.x = Math.cos(this.spin * 1.3) * 0.5 * Math.min(1, this.tumble);
      m.root.rotation.y += this.spin * 0.3;
    }
    m.strobe.visible = performance.now() % 1200 < 120;
    m.gimbal.rotation.x = this.gimbalPitch;

    this.updateCamera(dt);
    this.shake.apply(this.camera, dt);
  }

  /** 충돌: 세게 부딪히면(약 22 km/h 이상) 균형을 잃고 떨어지다 회복 */
  onImpact(impact, hit) {
    this.impacts++;
    this.shake.hit(impact);
    if (hit.car) this.onCarHit?.(hit, impact);
    if (impact > 6 && this.tumble <= 0) { this.tumble = Math.min(2.5, 0.8 + impact * 0.08); this.spin = 0; }
  }

  updateCamera(dt) {
    const cam = this.camera;
    if (this.camMode === 'fpv') {
      // 짐벌 안정화: 기체 기울기와 무관하게 수평 유지, 기수 방향 + 짐벌 피치
      cam.position.copy(this.pos).add(new THREE.Vector3(Math.sin(this.yaw) * 0.3, -0.15, -Math.cos(this.yaw) * 0.3));
      cam.rotation.set(0, 0, 0);
      cam.rotation.order = 'YXZ';
      cam.rotation.y = -this.yaw;
      cam.rotation.x = this.gimbalPitch;
      return;
    }
    // 추적 카메라: 기수 뒤쪽 (+ 드래그 오프셋), 부드럽게 따라감
    const yaw = this.yaw + this.chaseYaw;
    const cp = Math.cos(this.chasePitch);
    const desired = new THREE.Vector3(
      this.pos.x - Math.sin(yaw) * cp * this.chaseDist,
      this.pos.y + Math.sin(this.chasePitch) * this.chaseDist + 0.6,
      this.pos.z + Math.cos(yaw) * cp * this.chaseDist,
    );
    // 건물에 가리면 드론 쪽으로 당김
    const dir = desired.clone().sub(this.pos);
    const len = dir.length();
    const step = Math.max(0.5, len / 60);
    for (let t = step; t < len; t += step) {
      const q = this.pos.clone().addScaledVector(dir, t / len);
      if (this.probe(q.x, q.z, q.y).blocked) { desired.copy(this.pos).addScaledVector(dir, Math.max(t - step, 1) / len); break; }
    }
    this.camPos.addScaledVector(this.vel, dt); // 고속(500 km/h)에서도 뒤처지지 않게 드론 속도만큼 먼저 이동
    this.camPos.lerp(desired, 1 - Math.exp(-8 * dt));
    const g = this.heightAt(this.camPos.x, -this.camPos.z) + 0.5;
    if (this.camPos.y < g) this.camPos.y = g;
    cam.position.copy(this.camPos);
    cam.rotation.order = 'XYZ';
    cam.lookAt(this.pos.x, this.pos.y + 0.3, this.pos.z);
  }

  get headingDeg() {
    return ((THREE.MathUtils.radToDeg(this.yaw) % 360) + 360) % 360;
  }
}
