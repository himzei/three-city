import * as THREE from 'three';
import { Shake } from './physics.js';

// 이동 속도 (m/s)
export const SPEED = { walk: 5, run: 25, fly: 40, flyBoost: 150 };
const GRAVITY = 28;
const JUMP = 9;
const STEP_UP = 0.7; // 이 높이 이하 턱은 올라감
const RADIUS = 0.35;
const EYE = 1.15, CAM_H = 1.0; // 아바타를 2/3 크기(키 약 1.27 m)로 줄인 뒤의 눈높이 · 카메라 기준 높이

/** 건물 외곽선 공간 격자 (점 질의용) */
class ColliderGrid {
  constructor(colliders, cell = 48) {
    this.cell = cell;
    this.map = new Map();
    for (const c of colliders) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of c.pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      c.box = [x0 - RADIUS, y0 - RADIUS, x1 + RADIUS, y1 + RADIUS];
      for (let i = Math.floor(c.box[0] / cell); i <= Math.floor(c.box[2] / cell); i++)
        for (let j = Math.floor(c.box[1] / cell); j <= Math.floor(c.box[3] / cell); j++) {
          const k = `${i},${j}`;
          if (!this.map.has(k)) this.map.set(k, []);
          this.map.get(k).push(c);
        }
    }
  }
  query(e, n) {
    return this.map.get(`${Math.floor(e / this.cell)},${Math.floor(n / this.cell)}`) ?? [];
  }
}

/** 점이 다각형 안이거나 경계에서 r 이내인지 */
function hitPoly(e, n, pts, r) {
  let inside = false, d2 = Infinity;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[j];
    if (ay > n !== by > n && e < ((bx - ax) * (n - ay)) / (by - ay) + ax) inside = !inside;
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((e - ax) * dx + (n - ay) * dy) / (dx * dx + dy * dy || 1)));
    const px = ax + t * dx - e, py = ay + t * dy - n;
    d2 = Math.min(d2, px * px + py * py);
  }
  return inside || d2 < r * r;
}

/**
 * 3인칭 아바타 컨트롤러
 *  WASD/방향키 이동 · Shift 질주 · Space 점프 · F 비행 · (비행 중) Space 상승 / C 하강
 *  마우스 드래그 시점 회전 · 휠 거리 · 더블클릭 대시(외부에서 dashTo 호출)
 */
export class Player {
  constructor({ avatar, camera, dom, heightAt, colliders }) {
    this.avatar = avatar;
    this.camera = camera;
    this.heightAt = heightAt;
    this.grid = new ColliderGrid(colliders);
    this.interiors = []; // (x, n, y) => { floor, blocked } | null
    this.carHit = null; // 차량 접촉 (x, y, z, r) — 외부에서 주입
    this.onCarHit = null; // (hit, 충돌 속도) 차에 충격 전달
    this.stagger = 0; // 차에 치여 비틀거리는 시간 (조작 불가)
    this.shake = new Shake();
    this.carHits = 0;
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.facing = 0;
    this.camYaw = Math.PI;
    this.camPitch = 0.35;
    this.camDist = 9;
    this.flying = false;
    this.grounded = true;
    this.active = false;
    this.keys = new Set();
    this.dash = null;
    this.speed = 0;

    addEventListener('keydown', (e) => {
      if (!this.active || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
      this.keys.add(e.code);
      if (e.code === 'KeyF' && !e.repeat) this.toggleFly();
      if (e.code === 'Space' && !e.repeat && !this.flying && this.grounded) {
        this.vel.y = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? JUMP * 2.2 : JUMP;
        this.grounded = false;
      }
      if (/^(Space|Arrow)/.test(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());

    // 시점 드래그
    let drag = null;
    dom.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      drag = { x: e.clientX, y: e.clientY };
      dom.setPointerCapture(e.pointerId);
    });
    dom.addEventListener('pointermove', (e) => {
      if (!this.active || !drag) return;
      this.camYaw -= (e.clientX - drag.x) * 0.005;
      this.camPitch = THREE.MathUtils.clamp(this.camPitch + (e.clientY - drag.y) * 0.004, -0.35, 1.45);
      drag = { x: e.clientX, y: e.clientY };
    });
    dom.addEventListener('pointerup', () => (drag = null));
    dom.addEventListener('contextmenu', (e) => this.active && e.preventDefault());
    dom.addEventListener('wheel', (e) => {
      if (!this.active) return;
      e.preventDefault();
      this.camDist = THREE.MathUtils.clamp(this.camDist * (1 + e.deltaY * 0.0012), 2.5, 600);
    }, { passive: false });
  }

  /** (x, z) 지점의 바닥 높이와 막힘 여부. y = 현재 발 높이 */
  probe(x, z, y) {
    const n = -z;
    // 들어갈 수 있는 실내(증명사진 24 등)는 건물 충돌보다 먼저
    for (const it of this.interiors) {
      const r = it(x, n, y);
      if (r) return r;
    }
    let floor = this.heightAt(x, n);
    let blocked = false;
    for (const c of this.grid.query(x, n)) {
      const b = c.box;
      if (x < b[0] || x > b[2] || n < b[1] || n > b[3]) continue;
      if (!hitPoly(x, n, c.pts, RADIUS)) continue;
      if (y >= c.top - STEP_UP) floor = Math.max(floor, c.top);
      else blocked = true;
    }
    return { floor, blocked };
  }

  /**
   * 건물 벽 접촉: 반경 r 원이 높이 y 에서 막히는 건물과 겹치면 { nx, nz, depth } (장면 좌표, 벽 바깥쪽 법선)
   */
  contact(x, z, y, r) {
    const n = -z;
    let best = null;
    for (const c of this.grid.query(x, n)) {
      const b = c.box;
      if (x < b[0] - r || x > b[2] + r || n < b[1] - r || n > b[3] + r) continue;
      if (y >= c.top - 0.2) continue; // 지붕 위
      const pts = c.pts;
      let inside = false, d2 = Infinity, cx = 0, cy = 0;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [ax, ay] = pts[i], [bx, by] = pts[j];
        if (ay > n !== by > n && x < ((bx - ax) * (n - ay)) / (by - ay) + ax) inside = !inside;
        const dx = bx - ax, dy = by - ay;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (n - ay) * dy) / (dx * dx + dy * dy || 1)));
        const px = ax + t * dx, py = ay + t * dy;
        const d = (px - x) ** 2 + (py - n) ** 2;
        if (d < d2) { d2 = d; cx = px; cy = py; }
      }
      const d = Math.sqrt(d2);
      if (!inside && d >= r) continue;
      // 법선: 가장 가까운 벽 점 → 현재 위치 (안쪽이면 반대)
      let ne = (x - cx) / (d || 1), nn = (n - cy) / (d || 1);
      if (inside) { ne = -ne; nn = -nn; }
      const depth = inside ? r + d : r - d;
      if (!best || depth > best.depth) best = { nx: ne, nz: -nn, depth };
    }
    return best;
  }

  /** 지점들을 차례로 걸어감 (키를 누르면 취소) */
  walkTo(points, faceYaw = null) {
    this.route = points.map((p) => p.clone());
    this.routeYaw = faceYaw; // 도착하면 이 방향을 바라봄 (카메라 yaw)
  }

  placeAt(x, z, y) {
    const p = this.probe(x, z, y ?? 1e6);
    this.pos.set(x, Math.max(y ?? -Infinity, p.floor), z);
    this.vel.set(0, 0, 0);
    this.grounded = true;
  }

  toggleFly() {
    this.flying = !this.flying;
    if (this.flying) { this.vel.y = 0; this.pos.y += 0.5; this.grounded = false; }
  }

  /** 지정 지점으로 포물선 대시. normal: 클릭한 면의 법선(벽이면 벽 앞으로 비켜 착지) */
  dashTo(point, normal) {
    const target = point.clone();
    if (normal && Math.abs(normal.y) < 0.5) {
      target.addScaledVector(new THREE.Vector3(normal.x, 0, normal.z).normalize(), RADIUS + 0.6);
      if (!this.flying) target.y = this.probe(target.x, target.z, target.y).floor;
    } else {
      target.y = this.probe(target.x, target.z, target.y + 0.5).floor;
    }
    const d = this.pos.distanceTo(target);
    this.dash = { from: this.pos.clone(), to: target.clone(), t: 0, dur: THREE.MathUtils.clamp(d / 350, 0.25, 1.4), arc: Math.min(d * 0.18, 80) };
    const dx = target.x - this.pos.x, dz = target.z - this.pos.z;
    if (dx * dx + dz * dz > 1) this.facing = Math.atan2(dx, dz);
  }

  update(dt) {
    const k = this.keys;
    const boost = k.has('ShiftLeft') || k.has('ShiftRight');

    if (this.dash) {
      const D = this.dash;
      D.t = Math.min(D.t + dt / D.dur, 1);
      const s = D.t * D.t * (3 - 2 * D.t);
      this.pos.lerpVectors(D.from, D.to, s);
      this.pos.y += Math.sin(Math.PI * D.t) * D.arc;
      this.speed = D.from.distanceTo(D.to) / D.dur;
      if (D.t >= 1) {
        this.dash = null;
        this.vel.set(0, 0, 0);
        this.grounded = !this.flying;
      }
    } else {
      // 카메라 기준 이동 방향
      if (this.stagger > 0) this.stagger -= dt;
      const ctl = this.stagger <= 0 && !this.frozen; // 치인 직후 · 촬영 중에는 조작 불가
      const fwd = ctl ? (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0) : 0;
      const side = ctl ? (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0) : 0;
      const sy = Math.sin(this.camYaw), cy = Math.cos(this.camYaw);
      let mx = -sy * fwd + cy * side, mz = -cy * fwd - sy * side;
      // 자동 걷기 (walkTo): 키를 누르지 않을 때만 다음 지점으로
      if (this.route?.length) {
        if (fwd || side) this.route = null; // 직접 조작하면 취소
        else {
          const t = this.route[0];
          const dx = t.x - this.pos.x, dz = t.z - this.pos.z, dl = Math.hypot(dx, dz);
          if (dl < 0.3) {
            this.route.shift();
            if (!this.route.length) {
              this.route = null;
              if (this.routeYaw != null) { this.camYaw = this.routeYaw; this.facing = this.routeYaw + Math.PI; }
            }
          }
          else { mx = dx / dl; mz = dz / dl; }
        }
      }
      const ml = Math.hypot(mx, mz);
      if (ml > 0) { mx /= ml; mz /= ml; }

      const top = this.flying ? (boost ? SPEED.flyBoost : SPEED.fly) : boost ? SPEED.run : SPEED.walk;
      const accel = this.stagger > 0 ? (this.grounded ? 4 : 0.3) : this.flying ? 4 : this.grounded ? 12 : 3; // 공중에서는 방향 전환이 둔함, 치이면 미끄러짐
      const a = 1 - Math.exp(-accel * dt);
      this.vel.x += (mx * top - this.vel.x) * a;
      this.vel.z += (mz * top - this.vel.z) * a;

      if (this.flying) {
        const up = (k.has('Space') ? 1 : 0) - (k.has('KeyC') ? 1 : 0);
        this.vel.y += (up * top * 0.6 - this.vel.y) * a;
      } else {
        this.vel.y -= GRAVITY * dt;
      }

      // 수평 이동 (빠를 때는 잘게 나눠 충돌 검사, 막히면 축별로 미끄러짐)
      const stepLen = Math.hypot(this.vel.x, this.vel.z) * dt;
      const n = Math.max(1, Math.ceil(stepLen / 0.5));
      for (let i = 0; i < n; i++) {
        const dx = (this.vel.x * dt) / n, dz = (this.vel.z * dt) / n;
        const y = this.pos.y;
        if (!this.probe(this.pos.x + dx, this.pos.z + dz, y).blocked) { this.pos.x += dx; this.pos.z += dz; }
        else if (!this.probe(this.pos.x + dx, this.pos.z, y).blocked) { this.pos.x += dx; this.vel.z *= 0.5; }
        else if (!this.probe(this.pos.x, this.pos.z + dz, y).blocked) { this.pos.z += dz; this.vel.x *= 0.5; }
        else { this.vel.x = 0; this.vel.z = 0; break; }
      }

      // 차량 충돌: 서 있는 차는 벽처럼 막고, 달리는 차에 치이면 튕겨 날아감
      const hit = !this.flying && this.carHit?.(this.pos.x, this.pos.y + 0.6, this.pos.z, RADIUS);
      if (hit) {
        this.pos.x += hit.nx * hit.depth;
        this.pos.z += hit.nz * hit.depth;
        const car = hit.car, cf = { x: Math.sin(car.yaw), z: Math.cos(car.yaw) };
        const carIn = (cf.x * hit.nx + cf.z * hit.nz) * car.v; // 차가 아바타 쪽으로 오는 속도 (법선 = 차 → 아바타)
        if (car.v > 2.5 && carIn > 1 && this.stagger <= 0) {
          const v = car.v;
          this.vel.x = hit.nx * (2.5 + v * 0.55) + cf.x * v * 0.45;
          this.vel.z = hit.nz * (2.5 + v * 0.55) + cf.z * v * 0.45;
          this.vel.y = 2.5 + v * 0.22;
          this.grounded = false;
          this.stagger = 1.4;
          this.route = null;
          this.carHits++;
          this.shake.hit(v);
          this.onCarHit?.(hit, v);
        } else {
          const vn = this.vel.x * hit.nx + this.vel.z * hit.nz; // 차 쪽으로 가는 속도만 제거
          if (vn < 0) { this.vel.x -= vn * hit.nx; this.vel.z -= vn * hit.nz; }
        }
      }

      // 수직 이동 + 바닥
      const wasGrounded = this.grounded;
      this.pos.y += this.vel.y * dt;
      const { floor } = this.probe(this.pos.x, this.pos.z, this.pos.y);
      if (this.pos.y <= floor) {
        this.pos.y = floor;
        if (this.vel.y < 0) this.vel.y = 0;
        this.grounded = !this.flying;
      } else if (!this.flying && wasGrounded && this.vel.y <= 0 && this.pos.y - floor < 0.6 + Math.hypot(this.vel.x, this.vel.z) * dt * 1.5) {
        this.pos.y = floor; // 내리막 붙기
        this.vel.y = 0;
      } else {
        this.grounded = false;
      }
      if (this.flying && this.pos.y <= floor + 0.01 && k.has('KeyC')) { this.flying = false; this.grounded = true; } // 착지하면 비행 해제

      this.speed = Math.hypot(this.vel.x, this.vel.z);
      if (ml > 0) this.facing = Math.atan2(mx, mz);
    }

    // 아바타 회전 (부드럽게)
    const r = this.avatar.root;
    let d = this.facing - r.rotation.y;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    r.rotation.y += d * (1 - Math.exp(-12 * dt));
    r.position.copy(this.pos);
    this.avatar.update(dt, { speed: this.stagger > 0 ? 0 : this.speed, grounded: this.grounded, flying: this.flying || !!this.dash, vy: this.vel.y, camDist: this.camDist, hurt: this.stagger > 0 });

    // 실내(증명사진 24 등)에 들어가면 1인칭: 좁은 방에서 3인칭 카메라가 벽에 막히므로 눈높이에서 봄
    const indoor = !!this.probe(this.pos.x, this.pos.z, this.pos.y).inside;
    if (indoor !== this.indoor) {
      this.indoor = indoor;
      if (indoor) this.camPitch = Math.min(this.camPitch, 0.1);
    }
    r.visible = !indoor || !!this.showSelf; // 실내 1인칭에서는 숨김 (촬영 때는 보임)
    if (this.cameraOverride) return null; // 외부(촬영)에서 카메라를 잡고 있음
    if (indoor) {
      const eye = new THREE.Vector3(this.pos.x, this.pos.y + EYE, this.pos.z);
      const cp = Math.cos(this.camPitch);
      this.camera.position.copy(eye);
      this.camera.lookAt(eye.x - Math.sin(this.camYaw) * cp, eye.y - Math.sin(this.camPitch), eye.z - Math.cos(this.camYaw) * cp);
      return eye;
    }

    // 3인칭 카메라
    const target = new THREE.Vector3(this.pos.x, this.pos.y + CAM_H, this.pos.z);
    const cp = Math.cos(this.camPitch);
    const cam = this.camera;
    cam.position.set(
      target.x + Math.sin(this.camYaw) * cp * this.camDist,
      target.y + Math.sin(this.camPitch) * this.camDist,
      target.z + Math.cos(this.camYaw) * cp * this.camDist,
    );
    // 카메라 충돌: 아바타→카메라 방향으로 진행하며 건물에 막히면 그 앞에서 멈춤
    const dir = cam.position.clone().sub(target);
    const len = dir.length();
    const step = Math.max(0.5, len / 80);
    for (let t = step; t < len; t += step) {
      const q = target.clone().addScaledVector(dir, t / len);
      if (this.probe(q.x, q.z, q.y).blocked) {
        cam.position.copy(target).addScaledVector(dir, Math.max(t - step, 0.8) / len);
        break;
      }
    }
    const g = this.heightAt(cam.position.x, -cam.position.z) + 0.6;
    if (cam.position.y < g) cam.position.y = g;
    cam.lookAt(target);
    this.shake.apply(cam, dt);
    return target;
  }

  get mode() {
    if (this.dash) return '대시';
    if (this.flying) return this.speed > SPEED.fly + 5 ? '비행 부스트' : '비행';
    if (!this.grounded) return '점프';
    if (this.speed > SPEED.walk + 1) return '질주';
    return this.speed > 0.3 ? '걷기' : '정지';
  }
}
