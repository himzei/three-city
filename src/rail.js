import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { project } from './geo.js';

/**
 * 도시철도 3호선 (고가 모노레일) — OSM 선로·역 (public/data/rail.json)
 *
 *  - 궤도빔: 방향별 선로(OSM way)마다 콘크리트 빔 1개 (폭 0.85 m · 높이 1.5 m), 지면 위 약 11 m
 *  - 교각: 30 m 간격 원형 기둥 + 두 빔을 받치는 T자 머리
 *  - 역사: 빔을 감싸는 고가 정거장 (승강장 · 지붕 · 유리벽 · 역명판 · 지상 계단탑)
 *  - 열차: 3량 편성 과좌식 모노레일, 방향별 약 1.1 km 간격, 역마다 정차 (실시간 위치 아님 — 운행 흉내)
 */
const BEAM_W = 0.85, BEAM_H = 1.5;
const CLEAR = 11; // 빔 아래 ~ 지면 (m)
const STEP = 2; // 선로 재표본 간격 (m)
const PIER_GAP = 30;
const CAR_L = 14.8, CAR_GAP = 0.5, CARS = 3;
const TRAIN_L = CARS * CAR_L + (CARS - 1) * CAR_GAP;
const V_MAX = 16, ACC = 0.9, DEC = 1.0, DWELL = 25; // m/s, m/s², s
const STATION_L = 64;
const HEADWAY_M = 1100; // 같은 방향 열차 간격 (m) → 역마다 약 1분 30초에 한 대
const LINE_COLOR = '#f2a900'; // 3호선 노선색 (노랑)

const MAT = {
  concrete: new THREE.MeshStandardMaterial({ color: '#cfccc4', roughness: 0.85 }),
  beam: new THREE.MeshStandardMaterial({ color: '#d8d5cd', roughness: 0.8 }),
  roof: new THREE.MeshStandardMaterial({ color: '#8e979e', roughness: 0.45, metalness: 0.5 }),
  glass: new THREE.MeshStandardMaterial({ color: '#6d8796', roughness: 0.15, metalness: 0.55, emissive: '#ffe2a8', emissiveIntensity: 0 }),
  accent: new THREE.MeshStandardMaterial({ color: LINE_COLOR, roughness: 0.5 }),
  body: new THREE.MeshStandardMaterial({ color: '#f1f2ef', roughness: 0.35, metalness: 0.15 }),
  window: new THREE.MeshStandardMaterial({ color: '#1c2830', roughness: 0.12, metalness: 0.6, emissive: '#ffe7b5', emissiveIntensity: 0 }),
  stripe: new THREE.MeshStandardMaterial({ color: LINE_COLOR, roughness: 0.4 }),
  dark: new THREE.MeshStandardMaterial({ color: '#3a3f44', roughness: 0.7 }),
};

const box = (sx, sy, sz, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z);

/** 폴리라인 → 일정 간격 표본 { p:[x,z][], s:[], g:[] 지면, y:[] 빔 아래, t:[tx,tz][] } */
function samplePath(pts, heightAt) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = cum.at(-1);
  const n = Math.max(2, Math.ceil(L / STEP) + 1);
  const p = [], s = [], g = [];
  let j = 0;
  for (let i = 0; i < n; i++) {
    const d = (L * i) / (n - 1);
    while (j < cum.length - 2 && cum[j + 1] < d) j++;
    const k = (d - cum[j]) / (cum[j + 1] - cum[j] || 1);
    const x = pts[j][0] + (pts[j + 1][0] - pts[j][0]) * k;
    const z = pts[j][1] + (pts[j + 1][1] - pts[j][1]) * k;
    p.push([x, z]); s.push(d); g.push(heightAt(x, -z));
  }
  // 빔 높이: 지면을 ±60 m 이동평균해 완만하게, 최소 여유 8.5 m
  const W = Math.round(60 / (L / (n - 1)));
  const y = g.map((_, i) => {
    let sum = 0, c = 0;
    for (let k = Math.max(0, i - W); k <= Math.min(n - 1, i + W); k++) { sum += g[k]; c++; }
    return Math.max(sum / c + CLEAR, g[i] + 8.5);
  });
  const t = p.map((_, i) => {
    const a = p[Math.max(0, i - 1)], b = p[Math.min(n - 1, i + 1)];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  });
  return { p, s, g, y, t, len: L };
}

/** 경로 위 거리 d 의 위치 (빔 윗면 높이 포함) */
function at(path, d, out = new THREE.Vector3()) {
  const { p, y, len } = path;
  const n = p.length;
  const f = Math.max(0, Math.min(n - 1.0001, (d / len) * (n - 1)));
  const i = Math.floor(f), k = f - i;
  out.set(p[i][0] + (p[i + 1][0] - p[i][0]) * k, y[i] + (y[i + 1] - y[i]) * k + BEAM_H, p[i][1] + (p[i + 1][1] - p[i][1]) * k);
  return out;
}

/** 점에서 경로까지 가장 가까운 표본 */
function nearest(path, x, z) {
  let best = -1, bd = Infinity;
  for (let i = 0; i < path.p.length; i++) {
    const d = (path.p[i][0] - x) ** 2 + (path.p[i][1] - z) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return { i: best, d: Math.sqrt(bd) };
}

/** 빔: 직사각형 단면을 경로를 따라 압출 */
function beamGeometry(path) {
  const pos = [], nor = [];
  const quad = (a, b, c, d, n) => {
    pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    for (let k = 0; k < 6; k++) nor.push(...n);
  };
  const hw = BEAM_W / 2;
  for (let i = 0; i < path.p.length - 1; i++) {
    const c = [i, i + 1].map((j) => {
      const [x, z] = path.p[j], [tx, tz] = path.t[j];
      const rx = -tz, rz = tx; // 오른쪽
      const y0 = path.y[j], y1 = y0 + BEAM_H;
      return { L0: [x - rx * hw, y0, z - rz * hw], L1: [x - rx * hw, y1, z - rz * hw], R0: [x + rx * hw, y0, z + rz * hw], R1: [x + rx * hw, y1, z + rz * hw], r: [rx, 0, rz] };
    });
    const [A, B] = c;
    quad(A.L1, A.R1, B.R1, B.L1, [0, 1, 0]); // 윗면
    quad(A.R0, A.L0, B.L0, B.R0, [0, -1, 0]); // 아랫면
    quad(A.R1, A.R0, B.R0, B.R1, A.r); // 오른쪽
    quad(A.L0, A.L1, B.L1, B.L0, [-A.r[0], 0, -A.r[2]]); // 왼쪽
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return g;
}

/** 역명판 텍스처 */
function signTexture(name) {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 128;
  const x = c.getContext('2d');
  x.fillStyle = '#20262b'; x.fillRect(0, 0, 1024, 128);
  x.fillStyle = LINE_COLOR; x.fillRect(0, 108, 1024, 20);
  x.beginPath(); x.arc(84, 56, 40, 0, Math.PI * 2); x.fill();
  x.fillStyle = '#20262b'; x.font = '900 56px "Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",sans-serif';
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText('3', 84, 58);
  x.fillStyle = '#ffffff'; x.font = '800 64px "Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",sans-serif';
  x.fillText(name, 560, 58);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export class RailLayer {
  constructor({ rail, heightAt, bbox }) {
    this.group = new THREE.Group();
    this.group.name = 'rail';
    this.isOccluded = null;
    this.heightAt = heightAt;
    const [w, s] = project([bbox[0], bbox[1]]), [e, n] = project([bbox[2], bbox[3]]);
    const M = 600;
    const inside = ([x, nn]) => x > w - M && x < e + M && nn > s - M && nn < n + M;

    // 선로: 영역 안의 연속 구간만 (장면 좌표 [x, z])
    this.paths = [];
    for (const l of rail.lines) {
      if (l.tunnel) continue;
      let run = [];
      const flush = () => {
        if (run.length >= 2) {
          const path = samplePath(run, heightAt);
          if (path.len > 80) this.paths.push(path);
        }
        run = [];
      };
      for (const c of l.coords) {
        const q = project(c);
        if (inside(q)) run.push([q[0], -q[1]]);
        else flush();
      }
      flush();
    }

    for (const path of this.paths) {
      const m = new THREE.Mesh(beamGeometry(path), MAT.beam);
      m.castShadow = m.receiveShadow = true;
      this.group.add(m);
    }
    this.buildPiers();
    this.buildStations(rail.stations);
    this.buildTrains();
    this.makeLabels();
  }

  // ── 교각 (두 빔이 가까우면 하나의 T자 교각으로)
  buildPiers() {
    const cols = [], caps = [];
    const v = new THREE.Vector3();
    this.paths.forEach((path, pi) => {
      const every = Math.round(PIER_GAP / STEP);
      for (let i = Math.floor(every / 2); i < path.p.length; i += every) {
        const [x, z] = path.p[i];
        // 다른 선로의 가까운 점
        let mate = null;
        this.paths.forEach((o, oi) => {
          if (oi === pi) return;
          const nr = nearest(o, x, z);
          if (nr.d < 9 && (!mate || nr.d < mate.d)) mate = { ...nr, path: o, oi };
        });
        if (mate && mate.oi < pi) continue; // 짝 교각은 앞 선로가 만듦
        let cx = x, cz = z, ax, az, span, top = path.y[i];
        if (mate) {
          const [mx, mz] = mate.path.p[mate.i];
          cx = (x + mx) / 2; cz = (z + mz) / 2;
          ax = mx - x; az = mz - z;
          span = Math.hypot(ax, az) + BEAM_W + 1.6;
          top = Math.min(top, mate.path.y[mate.i]);
        } else {
          ax = -path.t[i][1]; az = path.t[i][0];
          span = BEAM_W + 1.6;
        }
        const g = this.heightAt(cx, -cz);
        const capH = 1.3;
        const colH = top - capH - g + 0.3;
        if (colH < 1) continue;
        cols.push({ x: cx, z: cz, y: g - 0.3, h: colH });
        caps.push({ x: cx, z: cz, y: top - capH / 2, span, yaw: Math.atan2(ax, az) });
      }
    });
    const d = new THREE.Object3D();
    const colGeo = new THREE.CylinderGeometry(0.85, 1.0, 1, 18).translate(0, 0.5, 0);
    const colMesh = new THREE.InstancedMesh(colGeo, MAT.concrete, cols.length);
    cols.forEach((c, i) => {
      d.position.set(c.x, c.y, c.z); d.rotation.set(0, 0, 0); d.scale.set(1, c.h, 1); d.updateMatrix();
      colMesh.setMatrixAt(i, d.matrix);
    });
    const capGeo = new THREE.BoxGeometry(1, 1.3, 2.2);
    const capMesh = new THREE.InstancedMesh(capGeo, MAT.concrete, caps.length);
    caps.forEach((c, i) => {
      d.position.set(c.x, c.y, c.z); d.rotation.set(0, c.yaw + Math.PI / 2, 0); d.scale.set(c.span, 1, 1); d.updateMatrix();
      capMesh.setMatrixAt(i, d.matrix);
    });
    for (const m of [colMesh, capMesh]) { m.castShadow = m.receiveShadow = true; this.group.add(m); }
    this.pierCount = cols.length;
  }

  // ── 고가 역사
  buildStations(list) {
    this.stations = [];
    const parts = { concrete: [], roof: [], glass: [], accent: [], dark: [] };
    for (const st of list) {
      const [e, n] = project([st.lon, st.lat]);
      const x = e, z = -n;
      // 가장 가까운 선로 두 개(방향별)
      const near = this.paths.map((p) => ({ p, ...nearest(p, x, z) })).filter((r) => r.d < 40).sort((a, b) => a.d - b.d);
      if (!near.length) continue;
      const A = near[0], B = near.find((r) => r.p !== A.p && Math.hypot(r.p.p[r.i][0] - A.p.p[A.i][0], r.p.p[r.i][1] - A.p.p[A.i][1]) < 14);
      const pa = A.p.p[A.i], pb = B ? B.p.p[B.i] : pa;
      const cx = (pa[0] + pb[0]) / 2, cz = (pa[1] + pb[1]) / 2;
      const [tx, tz] = A.p.t[A.i];
      const sep = B ? Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) : 0;
      const yBeam = Math.min(A.p.y[A.i], B ? B.p.y[B.i] : Infinity); // 빔 아래
      const deck = yBeam + BEAM_H + 0.9; // 승강장 바닥 (열차 바닥 높이)
      const width = sep + 2 * (1.6 + 3.6); // 빔 + 열차 + 승강장
      const g = this.heightAt(cx, -cz);

      // 역사 로컬 좌표: z = 선로 방향, x = 가로
      const local = [];
      const add = (kind, geo) => local.push([kind, geo]);
      const L = STATION_L;
      add('concrete', box(width + 1, 1.2, L, 0, yBeam - 1.6, 0)); // 대합실 바닥판 (빔 아래)
      add('glass', box(width - 2, 3.6, L * 0.55, 0, yBeam - 4.0, 0)); // 대합실 (빔 아래 층)
      add('concrete', box(width - 1.6, 0.4, L * 0.55 + 0.4, 0, yBeam - 6.0, 0));
      for (const sx of [-1, 1]) {
        const px = sx * (sep / 2 + 1.6 + 1.8);
        add('concrete', box(3.6, deck - (yBeam - 1.0), L, px, (deck + yBeam - 1.0) / 2, 0)); // 승강장
        add('accent', box(0.25, 0.06, L, sx * (sep / 2 + 1.75), deck + 0.03, 0)); // 안전선
        add('glass', box(0.12, 4.4, L, sx * (width / 2 + 0.4), deck + 2.2, 0)); // 바깥 유리벽
        add('dark', box(0.1, 1.5, L - 4, sx * (sep / 2 + 1.7), deck + 0.75, 0)); // 스크린도어
        for (let k = -3; k <= 3; k++) add('roof', box(0.35, 5.2, 0.35, sx * (width / 2 + 0.2), deck + 2.6, (k * L) / 7)); // 기둥
        add('accent', box(0.3, 0.9, L + 3, sx * (width / 2 + 0.75), deck + 5.4, 0)); // 지붕 처마 띠
        // 지상 계단탑 (도로 양쪽 보도)
        const ox = sx * (width / 2 + 5), oz = (sx * L) / 3;
        const tg = this.heightAt(cx + tx * oz - tz * ox, -(cz + tz * oz + tx * ox));
        const th = yBeam - 4 - tg + 2;
        add('glass', box(5, th, 8, ox, tg + th / 2 - 1, oz));
        add('roof', box(5.6, 0.4, 8.6, ox, tg + th - 0.8, oz));
        add('concrete', box(Math.abs(ox) - width / 2 + 1, 2.6, 3.4, sx * (width / 4 + Math.abs(ox) / 2), yBeam - 4.3, oz)); // 연결 통로
      }
      add('roof', box(width + 2.2, 0.5, L + 4, 0, deck + 5.8, 0)); // 지붕
      add('roof', box(width * 0.7, 0.9, L + 2, 0, deck + 6.3, 0));
      // 기둥 (지면 → 대합실)
      for (const k of [-1, 1]) add('concrete', box(1.6, yBeam - 6.2 - g + 0.3, 1.6, 0, (yBeam - 6.2 + g - 0.3) / 2, (k * L) / 3));

      const mtx = new THREE.Matrix4().makeRotationY(Math.atan2(tx, tz)).setPosition(cx, 0, cz);
      for (const [kind, geo] of local) { geo.applyMatrix4(mtx); parts[kind].push(geo); }

      // 역명판 (지붕 처마 양쪽)
      const tex = signTexture(st.name);
      for (const sx of [-1, 1]) {
        const plane = new THREE.Mesh(new THREE.PlaneGeometry(14, 1.75), new THREE.MeshStandardMaterial({ map: tex, emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: 0.1, roughness: 0.6 }));
        plane.position.set(sx * (width / 2 + 0.95), deck + 4.2, 0).applyMatrix4(mtx);
        plane.rotation.y = Math.atan2(tx, tz) + (sx > 0 ? Math.PI / 2 : -Math.PI / 2);
        this.group.add(plane);
        (this.signs ??= []).push(plane.material);
      }
      this.stations.push({ name: st.name, pos: new THREE.Vector3(cx, deck + 9, cz), stops: [] });
      // 각 선로의 정차 위치 (열차 중앙이 역 중앙에)
      for (const r of [A, B].filter(Boolean)) r.p.stops = [...(r.p.stops ?? []), { s: r.p.s[r.i] + TRAIN_L / 2, name: st.name }].sort((a, b) => a.s - b.s);
    }
    for (const [kind, list] of Object.entries(parts)) {
      if (!list.length) continue;
      const m = new THREE.Mesh(mergeGeometries(list), MAT[kind]);
      m.castShadow = m.receiveShadow = true;
      this.group.add(m);
    }
  }

  // ── 열차 (인스턴스)
  buildTrains() {
    // 차량 로컬: +z = 진행 방향, y = 0 이 빔 윗면
    const body = mergeGeometries([
      box(2.98, 3.2, CAR_L, 0, 0.95, 0), // 차체
      box(2.6, 0.25, CAR_L - 0.8, 0, 2.66, 0), // 지붕
    ]);
    const skirt = box(2.7, 0.55, CAR_L - 1.2, 0, -0.95, 0);
    const win = box(3.02, 0.95, CAR_L - 1.8, 0, 1.55, 0);
    const stripe = box(3.02, 0.22, CAR_L, 0, 0.7, 0);
    const cab = mergeGeometries([box(2.5, 1.25, 0.12, 0, 1.6, CAR_L / 2 + 0.02), box(2.98, 0.3, 0.1, 0, 0.75, CAR_L / 2 + 0.02)]);
    this.trains = [];
    for (const path of this.paths) {
      path.stops ??= [];
      const n = Math.max(1, Math.round(path.len / HEADWAY_M));
      for (let k = 0; k < n; k++) this.trains.push({ path, s: TRAIN_L + ((k + 0.37) / n) * (path.len - TRAIN_L), v: V_MAX * 0.6, dwell: 0 });
    }
    const N = this.trains.length;
    this.meshes = {
      body: new THREE.InstancedMesh(body, MAT.body, N * CARS),
      skirt: new THREE.InstancedMesh(skirt, MAT.dark, N * CARS),
      win: new THREE.InstancedMesh(win, MAT.window, N * CARS),
      stripe: new THREE.InstancedMesh(stripe, MAT.stripe, N * CARS),
      cab: new THREE.InstancedMesh(cab, MAT.window, N * 2),
    };
    for (const m of Object.values(this.meshes)) {
      m.castShadow = true;
      m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(m);
    }
  }

  makeLabels() {
    this.labelBox = document.createElement('div');
    this.labelBox.className = 'bus-labels';
    document.body.appendChild(this.labelBox);
    for (const st of this.stations) {
      const el = document.createElement('div');
      el.className = 'rail-label';
      el.innerHTML = `<i>3</i>${st.name}`;
      el.style.display = 'none';
      this.labelBox.appendChild(el);
      st.el = el;
    }
  }

  set visible(on) {
    this.group.visible = on;
    this.labelBox.style.display = on ? '' : 'none';
  }
  get visible() { return this.group.visible; }

  /** 다음 정차 위치까지 남은 거리 */
  nextStop(tr) {
    for (const st of tr.path.stops) if (st.s > tr.s + 0.05) return st.s - tr.s;
    return Infinity;
  }

  /** 다음(또는 정차 중인) 역 이름 */
  nextStation(tr) {
    for (const st of tr.path.stops) if (st.s > tr.s - 0.5) return st.name;
    return null;
  }

  /** 열차 가운데(2호차) 위치 */
  trainPos(tr, out = new THREE.Vector3()) {
    return at(tr.path, tr.s - TRAIN_L / 2, out);
  }

  /** 따라가기 패널 문구 */
  trainText(tr) {
    const no = this.trains.indexOf(tr) + 1;
    const next = this.nextStation(tr);
    if (tr.dwell > 0) return `3호선 열차 ${no} · ${next ?? ''} 정차 중 (${Math.ceil(tr.dwell)}초 후 출발)`;
    return `3호선 열차 ${no} · ${Math.round(tr.v * 3.6)} km/h${next ? ` · 다음 역 ${next}` : ''}`;
  }

  /**
   * 클릭한 열차. 직접 맞지 않으면 화면상 radius(px) 이내 가장 가까운 열차 (빠르게 움직이므로)
   */
  pick(raycaster, camera, px, py, radius = 30) {
    if (!this.group.visible) return null;
    const m = this.meshes.body;
    m.computeBoundingSphere(); // 인스턴스가 매 프레임 움직이므로 갱신
    const hit = raycaster.intersectObject(m)[0];
    if (hit?.instanceId != null) return this.trains[Math.floor(hit.instanceId / CARS)] ?? null;
    let best = null, bd = radius;
    const v = new THREE.Vector3();
    for (const tr of this.trains) {
      this.trainPos(tr, v).project(camera);
      if (v.z >= 1) continue;
      const d = Math.hypot(((v.x + 1) / 2) * innerWidth - px, ((1 - v.y) / 2) * innerHeight - py);
      if (d < bd) { bd = d; best = tr; }
    }
    return best;
  }

  update(dt, camera, night = 0) {
    MAT.window.emissiveIntensity = 0.9 * night;
    MAT.glass.emissiveIntensity = 0.35 * night;
    for (const m of this.signs ?? []) m.emissiveIntensity = 0.1 + 0.8 * night;
    if (!this.group.visible) return;

    const d = this._d ??= new THREE.Object3D();
    const f = this._f ??= new THREE.Vector3(), b = this._b ??= new THREE.Vector3();
    let ci = 0, cabI = 0;
    for (const tr of this.trains) {
      // 운행: 가속 → 순항 → 역 앞 감속 → 정차 → 출발
      if (tr.dwell > 0) tr.dwell -= dt;
      else {
        const ds = this.nextStop(tr);
        const vCap = Math.min(V_MAX, Math.sqrt(2 * DEC * Math.max(0, ds)));
        tr.v = tr.v < vCap ? Math.min(vCap, tr.v + ACC * dt) : Math.max(vCap, tr.v - DEC * 2 * dt);
        const step = Math.max(tr.v, ds < 5 ? 0.5 : 0) * dt; // 마지막 몇 m 는 천천히 진입
        if (step >= ds) { tr.s += ds; tr.v = 0; tr.dwell = DWELL; }
        else tr.s += step;
        if (tr.s > tr.path.len) { tr.s = TRAIN_L; tr.v = V_MAX * 0.5; } // 구간 끝 → 처음으로 (화면 밖)
      }
      for (let c = 0; c < CARS; c++) {
        const front = tr.s - c * (CAR_L + CAR_GAP);
        at(tr.path, front, f);
        at(tr.path, front - CAR_L, b);
        d.position.addVectors(f, b).multiplyScalar(0.5);
        d.lookAt(f);
        d.updateMatrix();
        for (const k of ['body', 'skirt', 'win', 'stripe']) this.meshes[k].setMatrixAt(ci, d.matrix);
        if (c === 0) this.meshes.cab.setMatrixAt(cabI++, d.matrix);
        if (c === CARS - 1) { d.lookAt(b); d.updateMatrix(); this.meshes.cab.setMatrixAt(cabI++, d.matrix); }
        ci++;
      }
    }
    for (const m of Object.values(this.meshes)) m.instanceMatrix.needsUpdate = true;

    // 역 이름 라벨
    const W = innerWidth, H = innerHeight, v = this._v ??= new THREE.Vector3();
    const now = performance.now();
    for (const st of this.stations) {
      const dist = camera.position.distanceTo(st.pos);
      v.copy(st.pos).project(camera);
      let on = dist < 3500 && v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05;
      if (on && this.isOccluded) {
        if (!st.occAt || now - st.occAt > 200) { st.occ = this.isOccluded(st.pos); st.occAt = now; }
        on = !st.occ;
      }
      st.el.style.display = on ? '' : 'none';
      if (on) st.el.style.transform = `translate(${(((v.x + 1) / 2) * W).toFixed(1)}px, ${(((1 - v.y) / 2) * H).toFixed(1)}px) translate(-50%, -100%)`;
    }
  }
}
