import * as THREE from 'three';

/**
 * 간단한 충돌 물리 (드론 · 오토바이 공용)
 *  - 접촉: { nx, nz (장면 수평 법선, 바깥쪽), depth (파고든 깊이) }
 *  - 반응: 법선 방향 속도를 반발계수 e 로 뒤집고, 접선 방향은 마찰로 줄임
 */
export function resolve(vel, hit, e = 0.35, friction = 0.25) {
  const vn = vel.x * hit.nx + vel.z * hit.nz;
  if (vn >= 0) return 0; // 이미 멀어지는 중
  const tx = vel.x - vn * hit.nx, tz = vel.z - vn * hit.nz;
  vel.x = tx * (1 - friction) - e * vn * hit.nx;
  vel.z = tz * (1 - friction) - e * vn * hit.nz;
  return -vn; // 충돌 속도 (m/s)
}

/** 카메라 흔들림 (강도 0~1, 감쇠) */
export class Shake {
  constructor() { this.k = 0; this.off = new THREE.Vector3(); }
  hit(impact) { this.k = Math.min(1, Math.max(this.k, impact / 12)); }
  apply(camera, dt) {
    if (this.k <= 0.001) return;
    const a = this.k * 0.35;
    this.off.set((Math.random() - 0.5) * a, (Math.random() - 0.5) * a, (Math.random() - 0.5) * a);
    camera.position.add(this.off);
    this.k *= Math.exp(-5 * dt);
  }
}
