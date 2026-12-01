import * as THREE from 'three';
import { project, unproject } from './geo.js';

/**
 * 카카오 로드뷰 패널
 *  - Kakao Maps JavaScript SDK 의 Roadview 를 패널에 띄움 (이미지는 카카오 뷰어 안에서만 표시)
 *  - 3D 장면에 로드뷰 위치·시선 방향 마커 표시, 로드뷰에서 움직이면 마커도 따라감
 *  - 아바타/드론 이동에 맞춰 로드뷰 위치·방향 동기화
 *
 * 필요: .env 의 KAKAO_JS_KEY (카카오 개발자 콘솔 → 앱 → JavaScript 키, 플랫폼 > Web 에 사이트 도메인 등록)
 */
const bearingDeg = ([e0, n0], [e1, n1]) => ((Math.atan2(e1 - e0, n1 - n0) * 180) / Math.PI + 360) % 360;

export class RoadviewPanel {
  constructor({ appKey, scene, heightAt, el }) {
    this.appKey = appKey;
    this.heightAt = heightAt;
    this.el = el; // { panel, view, msg, coord }
    this.isOpen = false;
    this.sdk = null;
    this.rv = null;
    this.last = null; // 마지막 동기화 지점 { e, n, pan, at }
    this.marker = this.makeMarker();
    this.marker.visible = false;
    scene.add(this.marker);
  }

  makeMarker() {
    const g = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: '#ffcc00' });
    const ring = new THREE.Mesh(new THREE.RingGeometry(2.2, 3, 32).rotateX(-Math.PI / 2), mat);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(1.6, 5, 16).rotateX(-Math.PI / 2).translate(0, 0, -5), mat); // 시선 = -z
    const fov = new THREE.Mesh(
      new THREE.CircleGeometry(18, 24, Math.PI / 2 - 0.5, 1.0).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#ffcc00', transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }),
    );
    for (const m of [ring, cone, fov]) {
      m.position.y += 1.2;
      g.add(m);
    }
    // 법선 (AO 패스용)
    for (const m of [ring, cone, fov]) if (!m.geometry.attributes.normal) m.geometry.computeVertexNormals();
    return g;
  }

  message(text) {
    this.el.msg.innerHTML = text ? `<div>${text}</div>` : '';
    this.el.msg.style.display = text ? '' : 'none';
  }

  async ensureSdk() {
    if (this.sdk) return this.sdk;
    if (!this.appKey) {
      throw new Error(`카카오 JavaScript 키가 없습니다.<br><br>
        1. <b>developers.kakao.com</b> → 내 애플리케이션 → 앱 추가<br>
        2. 앱 설정 → 플랫폼 → <b>Web</b> 사이트 도메인에 <code>${location.origin}</code> 등록<br>
        3. 앱 키의 <b>JavaScript 키</b>를 <code>.env</code> 에 <code>KAKAO_JS_KEY=...</code> 로 추가<br>
        4. 개발 서버 재시작 (<code>npm run dev</code>)`);
    }
    this.sdk = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(this.appKey)}&autoload=false`;
      const timer = setTimeout(() => reject(new Error('카카오 지도 SDK 응답 없음')), 10000);
      s.onload = () => {
        if (!window.kakao?.maps?.load) { clearTimeout(timer); return reject(new Error('카카오 SDK 초기화 실패 — 키 또는 등록 도메인을 확인하세요')); }
        window.kakao.maps.load(() => { clearTimeout(timer); resolve(window.kakao); });
      };
      s.onerror = () => { clearTimeout(timer); reject(new Error(`카카오 SDK 로드 실패 — JavaScript 키와 Web 플랫폼 도메인(<code>${location.origin}</code>) 등록을 확인하세요`)); };
      document.head.appendChild(s);
    });
    this.sdk.catch(() => (this.sdk = null)); // 실패 시 재시도 가능
    return this.sdk;
  }

  async ensureViewer() {
    const kakao = await this.ensureSdk();
    if (this.rv) return kakao;
    this.rv = new kakao.maps.Roadview(this.el.view);
    this.client = new kakao.maps.RoadviewClient();
    const ev = kakao.maps.event;
    // 'init' 은 첫 파노라마 때 한 번만 발생 → 이후 지점 변경은 'panoid_changed' 로 처리
    ev.addListener(this.rv, 'init', () => this.onInit?.());
    ev.addListener(this.rv, 'panoid_changed', () => this.onInit?.());
    ev.addListener(this.rv, 'position_changed', () => this.syncMarker());
    ev.addListener(this.rv, 'viewpoint_changed', () => this.syncMarker());
    return kakao;
  }

  open() {
    this.isOpen = true;
    this.el.panel.style.display = '';
    this.rv?.relayout();
  }
  close() {
    this.isOpen = false;
    this.el.panel.style.display = 'none';
    this.marker.visible = false;
    this.last = null;
  }
  toggle() { this.isOpen ? this.close() : this.open(); }
  relayout() { this.rv?.relayout(); }

  /**
   * (east, north) 근처 로드뷰 표시.
   * pan: 바라볼 방위(도, 북=0 시계방향) · lookAt: [e, n] 이 주어지면 그 지점을 바라봄
   */
  async showAt(e, n, { pan = null, lookAt = null, radius = 80, quiet = false } = {}) {
    this.open();
    if (!quiet) this.message('로드뷰 찾는 중…');
    let kakao;
    try {
      kakao = await this.ensureViewer();
    } catch (err) {
      this.message(err.message);
      return;
    }
    const [lon, lat] = unproject([e, n]);
    const pos = new kakao.maps.LatLng(lat, lon);
    this.last = { e, n, pan, at: performance.now() };
    this.client.getNearestPanoId(pos, radius, (panoId) => {
      if (!panoId) {
        if (!quiet) this.message(`반경 ${radius} m 안에 로드뷰가 없습니다.<br><span class="muted">도로 위를 클릭해 보세요.</span>`);
        return;
      }
      this.message('');
      this.onInit = () => {
        this.onInit = null;
        const p = this.rv.getPosition();
        const here = project([p.getLng(), p.getLat()]);
        const target = lookAt ? bearingDeg(here, lookAt) : pan;
        if (target != null) {
          const vp = this.rv.getViewpoint();
          this.rv.setViewpoint(new kakao.maps.Viewpoint(target, lookAt ? 5 : vp.tilt, vp.zoom));
        }
        this.syncMarker();
      };
      this.rv.setPanoId(panoId, pos);
    });
  }

  /** 아바타·드론 위치/방향 따라가기 (이동 15 m 이상 또는 회전 20° 이상일 때만) */
  follow(e, n, panDeg) {
    if (!this.isOpen) return;
    const now = performance.now();
    const L = this.last;
    if (L && now - L.at < 1200) return;
    const moved = !L || Math.hypot(e - L.e, n - L.n) > 15;
    const turned = L && L.pan != null && Math.abs(((panDeg - L.pan + 540) % 360) - 180) > 20;
    if (moved) this.showAt(e, n, { pan: panDeg, radius: 50, quiet: true });
    else if (turned && this.rv && window.kakao) {
      const vp = this.rv.getViewpoint();
      this.rv.setViewpoint(new window.kakao.maps.Viewpoint(panDeg, vp.tilt, vp.zoom));
      this.last = { ...L, pan: panDeg, at: now };
    }
  }

  /** 멀리서도 보이도록 카메라 거리에 비례해 마커 크기 조절 */
  updateMarker(camera) {
    if (!this.marker.visible) return;
    const d = camera.position.distanceTo(this.marker.position);
    this.marker.scale.setScalar(THREE.MathUtils.clamp(d / 90, 1, 30));
  }

  syncMarker() {
    if (!this.rv) return;
    const p = this.rv.getPosition();
    if (!p) return;
    const [e, n] = project([p.getLng(), p.getLat()]);
    const pan = this.rv.getViewpoint().pan;
    this.marker.position.set(e, this.heightAt(e, n) + 0.3, -n);
    this.marker.rotation.y = -THREE.MathUtils.degToRad(pan); // 북(-z) 기준 시계방향
    this.marker.visible = this.isOpen;
    this.el.coord.textContent = `${p.getLat().toFixed(5)}, ${p.getLng().toFixed(5)} · ${Math.round(pan)}°`;
  }
}
