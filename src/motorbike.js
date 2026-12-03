import * as THREE from 'three';
import { resolve, Shake } from './physics.js';

/**
 * 오토바이
 *  W/↑ 가속 · S/↓ 브레이크(정지 후 후진) · A/D/←/→ 조향 · Shift 고속 · E/Esc 내리기
 *  최고 120 km/h (Shift 300 km/h). 건물에 부딪히면 멈추고, 지면·옥상 높이를 따라감.
 *  앞 방향 = (sin h, cos h) (장면 x, z), 모델은 +z 가 앞
 */
const BIKE = { vmax: 33.3, vboost: 83.3, acc: 7, accBoost: 14, brake: 14, drag: 0.6, steer: 1.9, reverse: 3 }; // 최고 120 km/h · Shift 300 km/h

function createBikeModel() {
  const root = new THREE.Group();
  const lean = new THREE.Group(); // 기울기 (선회)
  root.add(lean);
  const std = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.3, ...o });
  const add = (geo, mat, x = 0, y = 0, z = 0, rx = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.x = rx;
    m.castShadow = true;
    lean.add(m);
    return m;
  };
  const body = std('#c8102e', { metalness: 0.5, roughness: 0.3 }); // 빨강 차체
  const dark = std('#1b1c1e', { roughness: 0.7 });
  const chrome = std('#c9ccd0', { metalness: 0.95, roughness: 0.2 });
  const tire = new THREE.TorusGeometry(0.3, 0.09, 10, 24).rotateY(Math.PI / 2);
  const rim = new THREE.CylinderGeometry(0.2, 0.2, 0.06, 16).rotateZ(Math.PI / 2);
  const wheels = [];
  for (const z of [0.72, -0.68]) {
    const w = new THREE.Group();
    w.position.set(0, 0.39, z);
    const t = new THREE.Mesh(tire, dark); t.castShadow = true;
    const r = new THREE.Mesh(rim, chrome);
    w.add(t, r);
    for (let k = 0; k < 3; k++) { const sp = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.38, 0.03), chrome); sp.rotation.x = (k * Math.PI) / 3; w.add(sp); }
    lean.add(w);
    wheels.push(w);
  }
  add(new THREE.BoxGeometry(0.3, 0.32, 0.9), dark, 0, 0.55, -0.02); // 엔진
  add(new THREE.CapsuleGeometry(0.2, 0.42, 4, 10).rotateX(Math.PI / 2), body, 0, 0.88, 0.22); // 연료탱크
  add(new THREE.BoxGeometry(0.3, 0.1, 0.62), dark, 0, 0.9, -0.36); // 안장
  add(new THREE.BoxGeometry(0.26, 0.16, 0.5), body, 0, 0.82, -0.72, 0.18); // 뒤 카울
  add(new THREE.CylinderGeometry(0.035, 0.035, 0.75, 8), chrome, 0, 0.78, 0.66, -0.35); // 앞 포크
  add(new THREE.CylinderGeometry(0.025, 0.025, 0.72, 8).rotateZ(Math.PI / 2), dark, 0, 1.12, 0.52); // 핸들바
  add(new THREE.SphereGeometry(0.11, 14, 10), std('#fff8e0', { emissive: '#fff2c0', emissiveIntensity: 0.6 }), 0, 0.98, 0.8); // 전조등
  add(new THREE.BoxGeometry(0.14, 0.06, 0.04), std('#7a0d0d', { emissive: '#ff2020', emissiveIntensity: 0.5 }), 0, 0.84, -0.98); // 미등
  add(new THREE.CylinderGeometry(0.05, 0.06, 0.62, 10), chrome, 0.18, 0.42, -0.45, Math.PI / 2 - 0.12); // 머플러
  add(new THREE.BoxGeometry(0.34, 0.04, 0.5), body, 0, 0.72, 0.72, 0.25); // 앞 펜더
  // 사이드 스탠드 (주차 때만)
  const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.45, 6), dark);
  stand.position.set(-0.18, 0.2, -0.1); stand.rotation.z = -0.6;
  lean.add(stand);
  return { root, lean, wheels, stand };
}

export class Motorbike {
  constructor({ scene, probe, contact, carHit, onCarHit }) {
    this.probe = probe; // (x, z, y) => { floor, blocked }
    this.contact = contact; // 건물 벽 접촉 (x, z, y, r)
    this.carHit = carHit; // 차량 접촉 (x, y, z, r)
    this.onCarHit = onCarHit; // (hit, impact) 차에 충격 전달
    this.knock = new THREE.Vector3(); // 옆으로 밀리는 속도
    this.crash = 0; // 넘어진 시간 (초)
    this.crashSide = 1;
    this.shake = new Shake();
    this.impacts = 0;
    this.model = createBikeModel();
    scene.add(this.model.root);
    this.pos = new THREE.Vector3();
    this.heading = 0;
    this.speed = 0;
    this.steer = 0;
    this.riding = false;
    this.keys = new Set();
    this.camPos = new THREE.Vector3();
    addEventListener('keydown', (e) => {
      if (!this.riding || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  /** 세워 두기 (사이드 스탠드로 살짝 기움) */
  park(pos, heading) {
    this.pos.copy(pos);
    this.heading = heading;
    this.speed = 0;
    this.riding = false;
    this.keys.clear();
    this.place(0.18);
    this.model.stand.visible = true;
  }

  place(leanAngle) {
    const r = this.model.root;
    r.position.copy(this.pos);
    r.rotation.y = this.heading;
    this.model.lean.rotation.z = leanAngle;
  }

  get forward() { return new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading)); }
  get kmh() { return Math.abs(this.speed) * 3.6; }

  mount() {
    this.riding = true;
    this.model.stand.visible = false;
    this.camPos.copy(this.pos).addScaledVector(this.forward, -6).add(new THREE.Vector3(0, 2.6, 0));
  }

  update(dt, camera) {
    const k = this.keys;
    const up = k.has('KeyW') || k.has('ArrowUp'), down = k.has('KeyS') || k.has('ArrowDown');
    const left = k.has('KeyA') || k.has('ArrowLeft'), right = k.has('KeyD') || k.has('ArrowRight');
    const boost = k.has('ShiftLeft') || k.has('ShiftRight');
    const vmax = boost ? BIKE.vboost : BIKE.vmax;
    const ctl = this.crash <= 0; // 넘어져 있으면 조작 불가
    if (!ctl) { this.crash -= dt; this.speed *= Math.exp(-2.5 * dt); }
    else if (up) this.speed = Math.min(vmax, this.speed + (boost ? BIKE.accBoost : BIKE.acc) * dt);
    else if (down) this.speed = this.speed > 0.2 ? Math.max(0, this.speed - BIKE.brake * dt) : Math.max(-BIKE.reverse, this.speed - BIKE.acc * 0.5 * dt);
    else this.speed -= Math.sign(this.speed) * Math.min(Math.abs(this.speed), (BIKE.drag + Math.abs(this.speed) * 0.04) * dt);
    if (this.speed > vmax) this.speed = Math.max(vmax, this.speed - BIKE.brake * dt);

    // 조향: 빠를수록 덜 꺾임
    const st = ctl ? (left ? 1 : 0) - (right ? 1 : 0) : 0;
    this.steer += (st - this.steer) * (1 - Math.exp(-6 * dt));
    const turn = this.steer * BIKE.steer * Math.min(1, Math.abs(this.speed) / 4) / (1 + Math.abs(this.speed) / 20);
    this.heading += turn * dt * Math.sign(this.speed || 1);

    // 이동 + 충돌 (속도 = 진행방향 속도 + 옆으로 밀림). 빠를 때는 잘게 나눠 벽을 뚫지 않게
    const f = this.forward;
    const vel = new THREE.Vector3(f.x * this.speed + this.knock.x, 0, f.z * this.speed + this.knock.z);
    const steps = Math.max(1, Math.ceil((vel.length() * dt) / 0.4));
    const R = 0.5;
    for (let i = 0; i < steps; i++) {
      this.pos.x += (vel.x * dt) / steps;
      this.pos.z += (vel.z * dt) / steps;
      for (const hit of [this.contact?.(this.pos.x, this.pos.z, this.pos.y + 0.5, R), this.carHit?.(this.pos.x, this.pos.y + 0.5, this.pos.z, R)]) {
        if (!hit) continue;
        this.pos.x += hit.nx * hit.depth; // 밀어내기
        this.pos.z += hit.nz * hit.depth;
        const impact = resolve(vel, hit, hit.car ? 0.25 : 0.3, 0.3);
        if (impact > 0.5) this.onImpact(impact, hit);
      }
    }
    // 다시 진행방향 속도 + 옆 밀림으로 나눔 (타이어 마찰로 옆 밀림은 빨리 사라짐)
    this.speed = vel.x * f.x + vel.z * f.z;
    this.knock.set(vel.x - f.x * this.speed, 0, vel.z - f.z * this.speed).multiplyScalar(Math.exp(-(this.crash > 0 ? 1.5 : 4) * dt));
    const fy = this.probe(this.pos.x, this.pos.z, this.pos.y + 0.6).floor;
    this.pos.y += (fy - this.pos.y) * (fy > this.pos.y ? 1 : 1 - Math.exp(-12 * dt));

    // 모델: 선회 기울기(넘어지면 옆으로 눕힘) · 바퀴 회전
    const leanT = this.crash > 0 ? this.crashSide * 1.35 : -this.steer * Math.min(1, Math.abs(this.speed) / 12) * 0.45;
    this.model.lean.rotation.z += (leanT - this.model.lean.rotation.z) * (1 - Math.exp(-5 * dt));
    this.model.root.position.copy(this.pos);
    this.model.root.rotation.y = this.heading;
    for (const w of this.model.wheels) w.rotation.x += (this.speed * dt) / 0.39;

    // 추적 카메라 (속도가 빠르면 조금 더 멀리)
    const back = 5.5 + Math.min(Math.abs(this.speed), 40) * 0.08 + Math.max(0, Math.abs(this.speed) - 40) * 0.04;
    const want = this.pos.clone().addScaledVector(f, -back).add(new THREE.Vector3(0, 2.3, 0));
    this.camPos.lerp(want, 1 - Math.exp(-5 * dt));
    camera.position.copy(this.camPos);
    camera.lookAt(this.pos.x + f.x * 3, this.pos.y + 1.1, this.pos.z + f.z * 3);
    this.shake.apply(camera, dt);
  }

  /** 충돌: 세게 부딪히면(30 km/h 이상) 넘어짐 */
  onImpact(impact, hit) {
    this.impacts++;
    this.shake.hit(impact);
    if (hit.car) this.onCarHit?.(hit, impact);
    if (impact > 8 && this.crash <= 0) {
      this.crash = 2.2;
      this.crashSide = Math.random() < 0.5 ? -1 : 1;
      this.lastCrash = { impact, car: !!hit.car };
    }
  }

  get crashed() { return this.crash > 0; }

  /** 아바타를 안장 위에 (기울기 따라감) */
  seat(avatarRoot, hip = null) {
    if (this.crash > 0) {
      // 넘어지면 아바타는 옆으로 튕겨 나가 누움
      const side = new THREE.Vector3(Math.cos(this.heading), 0, -Math.sin(this.heading)).multiplyScalar(-this.crashSide * 1.3);
      avatarRoot.position.copy(this.pos).add(side).setY(this.pos.y + 0.15);
      avatarRoot.rotation.set(-Math.PI / 2, this.heading, 0, 'YXZ');
      return;
    }
    const t = this.model.lean.rotation.z;
    avatarRoot.rotation.set(0, this.heading, 0);
    avatarRoot.rotateZ(t);
    if (hip) {
      // GLB 아바타: 오토바이 자세의 엉덩이가 안장(높이 0.95 m, 중심에서 0.36 m 뒤)에 오도록
      const seat = this.pos.clone().add(new THREE.Vector3(0, 0.95, 0)).addScaledVector(this.forward, -0.36);
      avatarRoot.position.copy(seat).sub(hip.clone().applyQuaternion(avatarRoot.quaternion));
      return;
    }
    // 절차적 아바타: 엉덩이(허리 높이 0.63 m)가 안장 위에 오도록
    avatarRoot.position.copy(this.pos).add(new THREE.Vector3(0, 0.33, 0)).addScaledVector(this.forward, -0.3);
  }
}
