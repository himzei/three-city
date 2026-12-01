import * as THREE from 'three';

/**
 * 화질 설정 (렌더링 부하 조절)
 *
 *  high        : 오클루전 전체 해상도 · 그림자 4096² 부드러운 PCF · 매 프레임 갱신 · 해상도 최대 2배
 *  balanced    : 오클루전 절반 해상도 + 움직이는 동안 끔 · 그림자 2048² · 30 Hz 갱신 · 최대 1.5배 + 자동 조절
 *  performance : 오클루전 끔 · 그림자 2048² PCF · 15 Hz 갱신 · 최대 1배 + 자동 조절
 *
 * 그림자는 태양/그림자 영역이 움직이면 즉시 다시 그리고, 그 외에는 위 주기로만 갱신한다.
 * 자동 해상도: 2초 평균 프레임이 40fps 아래면 0.25 단계씩 낮추고, 58fps 이상이면 다시 올린다.
 */
export const PRESETS = {
  high: { label: '고화질', ao: true, aoScale: 1, aoWhileMoving: true, shadow: 4096, soft: true, shadowHz: 0, maxRatio: 2, minRatio: 2, snap: 0 },
  balanced: { label: '균형', ao: true, aoScale: 0.5, aoWhileMoving: false, shadow: 2048, soft: true, shadowHz: 30, maxRatio: 1.5, minRatio: 0.75, snap: 24 },
  performance: { label: '성능', ao: false, aoScale: 0.5, aoWhileMoving: false, shadow: 2048, soft: false, shadowHz: 15, maxRatio: 1, minRatio: 0.6, snap: 32 },
};

export class Quality {
  constructor({ renderer, composer, gtao, sun, scene, camera }) {
    Object.assign(this, { renderer, composer, gtao, sun, scene, camera });
    this.aoUser = true; // 패널의 "앰비언트 오클루전" 체크
    this.ratio = 1;
    this.lastPos = new THREE.Vector3(1e9, 0, 0);
    this.lastQuat = new THREE.Quaternion();
    this.stillFor = 0;
    this.shadowAge = 1e9;
    this.lastSun = new THREE.Vector3(1e9, 0, 0);
    this.lastTarget = new THREE.Vector3(1e9, 0, 0);
    this.frames = 0;
    this.frameTime = 0;
    this.onChange = null; // (info) => void  — 해상도 자동 조절 결과 표시용

    // 오클루전을 화면보다 작은 해상도로 계산 (aoScale)
    const setSize = gtao.setSize.bind(gtao);
    gtao.setSize = (w, h) => setSize(Math.max(1, Math.round(w * (this.p?.aoScale ?? 1))), Math.max(1, Math.round(h * (this.p?.aoScale ?? 1))));
    renderer.shadowMap.autoUpdate = false;
  }

  get preset() { return this.name; }

  set(name) {
    const p = PRESETS[name] || PRESETS.balanced;
    const prev = this.p;
    this.name = PRESETS[name] ? name : 'balanced';
    this.p = p;

    // 그림자 맵 크기 / 필터
    if (!prev || prev.shadow !== p.shadow) {
      this.sun.shadow.mapSize.set(p.shadow, p.shadow);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    const type = p.soft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    if (this.renderer.shadowMap.type !== type) {
      this.renderer.shadowMap.type = type;
      this.scene.traverse((o) => {
        if (!o.material) return;
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.needsUpdate = true;
      });
    }
    this.ratio = Math.min(devicePixelRatio, p.maxRatio);
    this.applyRatio();
    this.gtao.blendIntensity = 1;
    this.updateAo(true);
    this.shadowAge = 1e9;
    this.frames = 0;
    this.frameTime = 0;
  }

  setAoEnabled(on) {
    this.aoUser = on;
    this.updateAo(true);
  }

  updateAo(still) {
    this.gtao.enabled = this.aoUser && this.p.ao && (still || this.p.aoWhileMoving);
  }

  applyRatio() {
    this.renderer.setPixelRatio(this.ratio);
    this.composer.setPixelRatio(this.ratio);
    this.onChange?.({ preset: this.name, ratio: this.ratio });
  }

  /** 그림자 영역 중심을 격자에 맞춤 → 이동 중에도 그림자 맵을 덜 자주 다시 그림 (가장자리 떨림도 줄어듦) */
  snap(v) {
    const s = this.p?.snap;
    if (!s) return v;
    v.x = Math.round(v.x / s) * s;
    v.z = Math.round(v.z / s) * s;
    return v;
  }

  /** 매 프레임 렌더 직전에 호출 */
  frame(dt) {
    const p = this.p;
    // ── 카메라가 움직이는가 (오클루전 끄기 판단)
    const c = this.camera;
    const moved = this.lastPos.distanceToSquared(c.position) > 1e-6 || Math.abs(this.lastQuat.dot(c.quaternion)) < 0.9999999;
    this.lastPos.copy(c.position);
    this.lastQuat.copy(c.quaternion);
    this.stillFor = moved ? 0 : this.stillFor + dt;
    this.updateAo(this.stillFor > 0.2);

    // ── 그림자 갱신
    this.shadowAge += dt;
    const sunMoved = this.lastSun.distanceToSquared(this.sun.position) > 1e-4 || this.lastTarget.distanceToSquared(this.sun.target.position) > 1e-4;
    if (!p.shadowHz || sunMoved || this.shadowAge >= 1 / p.shadowHz) {
      this.renderer.shadowMap.needsUpdate = true;
      this.shadowAge = 0;
      this.lastSun.copy(this.sun.position);
      this.lastTarget.copy(this.sun.target.position);
    }

    // ── 자동 해상도
    if (p.minRatio >= p.maxRatio) return;
    this.frames++;
    this.frameTime += dt;
    if (this.frameTime < 2) return;
    const fps = this.frames / this.frameTime;
    this.frames = 0;
    this.frameTime = 0;
    const max = Math.min(devicePixelRatio, p.maxRatio);
    let r = this.ratio;
    if (fps < 40) r = Math.max(p.minRatio, r - 0.25);
    else if (fps > 58) r = Math.min(max, r + 0.25);
    if (r !== this.ratio) {
      this.ratio = r;
      this.applyRatio();
    }
  }
}
