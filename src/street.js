import * as THREE from 'three';
import { applySeasonToTrees } from './season.js';
import { project } from './geo.js';

/**
 * 가로 시설물: 가로등 · 가로수 · 신호등 (InstancedMesh)
 *  - 가로등: 폭 6 m 이상 도로를 따라 약 40 m 간격, 좌우 번갈아. 밤에 점등 + 바닥 빛
 *  - 가로수: 폭 9 m 이상 도로의 양쪽 보도에 약 10 m 간격 (건물 안·교차로 제외)
 *  - 신호등: 폭 9 m 이상 도로가 만나는 교차로의 진입부(정지선 옆). 30초 주기로 점멸
 */
const MAJOR = ['motorway', 'trunk', 'primary', 'secondary', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link'];
const THROUGH = new Set([...MAJOR, 'tertiary', 'tertiary_link', 'residential', 'unclassified']);
const CYCLE = 30; // 신호 주기(초)

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export class StreetFurniture {
  constructor({ roads, heightAt, blocked }) {
    this.group = new THREE.Group();
    const rand = rng(20261201);
    const key = ([lon, lat]) => `${lon.toFixed(7)},${lat.toFixed(7)}`;

    // 교차로
    const deg = new Map();
    for (const f of roads.features) {
      const p = f.properties;
      if (f.geometry.type !== 'LineString' || !THROUGH.has(p.kind) || p.tunnel) continue;
      const c = f.geometry.coordinates;
      c.forEach((q, i) => {
        const k = key(q);
        const d = deg.get(k) ?? { n: 0, w: 0, p: project(q), id: deg.size };
        d.n += i === 0 || i === c.length - 1 ? 1 : 2;
        d.w = Math.max(d.w, p.width ?? 6);
        deg.set(k, d);
      });
    }
    const CELL = 40, grid = new Map();
    for (const [k, d] of deg) {
      if (d.n < 3) { deg.delete(k); continue; }
      const g = `${Math.floor(d.p[0] / CELL)},${Math.floor(d.p[1] / CELL)}`;
      if (!grid.has(g)) grid.set(g, []);
      grid.get(g).push(d);
    }
    const inJunction = (x, y, pad = 4) => {
      const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
      for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++)
        for (const d of grid.get(`${i},${j}`) ?? []) if (Math.hypot(d.p[0] - x, d.p[1] - y) < d.w / 2 + pad) return true;
      return false;
    };

    const lamps = [], trees = [], signals = [];
    const m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    const mat = (e, n, yaw, sx = 1, sy = sx) => m4.compose(new THREE.Vector3(e, heightAt(e, n) + 0.3, -n), q4.setFromAxisAngle(up, yaw), new THREE.Vector3(sx, sy, sx)).clone();

    for (const f of roads.features) {
      const p = f.properties;
      if (f.geometry.type !== 'LineString' || !THROUGH.has(p.kind) || p.tunnel || p.bridge) continue;
      const raw = f.geometry.coordinates.map(project);
      const width = p.width ?? 6, hw = width / 2;
      const cum = [0];
      for (let i = 1; i < raw.length; i++) cum.push(cum[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]));
      const total = cum.at(-1);
      const pointAt = (s) => {
        let i = 1;
        while (i < cum.length - 1 && cum[i] < s) i++;
        const a = raw[i - 1], b = raw[i], L = cum[i] - cum[i - 1] || 1, t = (s - cum[i - 1]) / L;
        return { c: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], t: [(b[0] - a[0]) / L, (b[1] - a[1]) / L] };
      };
      const sw = MAJOR.includes(p.kind) ? 2.6 : 1.4; // 보도 폭 (roads.js 와 동일)

      // 가로등
      if (width >= 6) {
        const gap = width >= 9 ? 36 : 45;
        let side = rand() < 0.5 ? 1 : -1;
        for (let s = gap * (0.3 + rand() * 0.5); s < total - 4; s += gap) {
          const { c, t } = pointAt(s);
          side = -side;
          const n = [-t[1] * side, t[0] * side];
          const e = c[0] + n[0] * (hw + 0.7), nn = c[1] + n[1] * (hw + 0.7);
          if (inJunction(e, nn, 1) || blocked(e, nn)) continue;
          lamps.push({ m: mat(e, nn, Math.atan2(n[1], n[0]), 1, width >= 9 ? 1 : 0.7) });
        }
      }
      // 가로수
      if (width >= 9) {
        for (const side of [1, -1]) {
          for (let s = 6 + rand() * 6; s < total - 5; s += 9 + rand() * 4) {
            const { c, t } = pointAt(s);
            const n = [-t[1] * side, t[0] * side];
            const e = c[0] + n[0] * (hw + sw * 0.65), nn = c[1] + n[1] * (hw + sw * 0.65);
            if (inJunction(e, nn, 5) || blocked(e, nn)) continue;
            const sc = 0.75 + rand() * 0.6;
            trees.push({ m: mat(e, nn, rand() * 6.28, sc, sc * (0.9 + rand() * 0.3)), hue: rand() });
          }
        }
      }
      // 신호등
      if (width >= 8) {
        f.geometry.coordinates.forEach((q, i) => {
          const J = deg.get(key(q));
          if (!J || J.w < 9) return;
          for (const dir of [1, -1]) {
            if (p.oneway && dir === 1) continue; // 일방통행: 교차로에서 나가는 쪽
            const d = J.w / 2 + 2.5, s = cum[i] + dir * (d + 4.2);
            if (s < 4 || s > total - 4 || (dir === 1 ? total - cum[i] : cum[i]) < d + 8) continue;
            const sl = pointAt(s);
            const away = [sl.t[0] * dir, sl.t[1] * dir];
            const rn = [-away[1], away[0]]; // 진입 차량 기준 우측
            const e = sl.c[0] + rn[0] * (hw + 0.8), nn = sl.c[1] + rn[1] * (hw + 0.8);
            const bearing = ((Math.atan2(away[0], away[1]) * 180) / Math.PI + 360) % 180;
            signals.push({ m: mat(e, nn, Math.atan2(away[0], -away[1])), phase: bearing > 45 && bearing <= 135 ? 1 : 0, offset: (J.id * 7) % CYCLE });
          }
        });
      }
    }

    const inst = (geo, material, items, shadow = false) => {
      const mesh = new THREE.InstancedMesh(geo, material, Math.max(items.length, 1));
      mesh.count = items.length;
      items.forEach((it, i) => mesh.setMatrixAt(i, it.m));
      mesh.castShadow = shadow;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return mesh;
    };
    const metal = new THREE.MeshStandardMaterial({ color: '#5b6068', roughness: 0.5, metalness: 0.6 });

    // 가로등: 기둥 + 도로 쪽(-x) 팔 + 등기구 + 바닥 빛
    inst(new THREE.CylinderGeometry(0.09, 0.13, 8, 8).translate(0, 4, 0), metal, lamps, true);
    inst(new THREE.BoxGeometry(1.8, 0.1, 0.1).translate(-0.9, 7.95, 0), metal, lamps);
    this.lampMat = new THREE.MeshStandardMaterial({ color: '#d8d8d0', emissive: '#ffe2a6', emissiveIntensity: 0 });
    inst(new THREE.BoxGeometry(0.7, 0.14, 0.28).translate(-1.7, 7.85, 0), this.lampMat, lamps);
    this.glowMat = new THREE.MeshBasicMaterial({ color: '#ffd9a0', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -12, polygonOffsetUnits: -12 });
    this.glow = inst(new THREE.CircleGeometry(7, 24).rotateX(-Math.PI / 2).translate(-1.7, 0.45, 0), this.glowMat, lamps);
    this.glow.visible = false;

    // 가로수: 줄기 + 수관
    inst(new THREE.CylinderGeometry(0.14, 0.2, 2.8, 7).translate(0, 1.4, 0), new THREE.MeshStandardMaterial({ color: '#5a4636', roughness: 1 }), trees, true);
    const crownMat = new THREE.MeshStandardMaterial({ roughness: 0.95, flatShading: true });
    applySeasonToTrees(crownMat, { forestKind: false }); // 가로수(은행·느티 등)도 계절색
    const crown = inst(new THREE.IcosahedronGeometry(2.1, 1).scale(1, 1.15, 1).translate(0, 4.4, 0), crownMat, trees, true);
    const col = new THREE.Color();
    trees.forEach((t, i) => crown.setColorAt(i, col.setHSL(0.25 + t.hue * 0.06, 0.38 + t.hue * 0.15, 0.24 + ((t.hue * 7) % 1) * 0.08, THREE.SRGBColorSpace)) /* sRGB 기준: 숲 나무와 같은 짙은 녹색 */);
    if (trees.length) crown.instanceColor.needsUpdate = true;

    // 신호등: 기둥 + 도로 위 팔(-x) + 등함 + 적·황·녹
    const dark = new THREE.MeshStandardMaterial({ color: '#2a2d31', roughness: 0.6 });
    inst(new THREE.CylinderGeometry(0.11, 0.15, 6.4, 8).translate(0, 3.2, 0), metal, signals, true);
    inst(new THREE.BoxGeometry(4.2, 0.12, 0.12).translate(-2.1, 6.2, 0), metal, signals);
    inst(new THREE.BoxGeometry(1.5, 0.5, 0.3).translate(-4, 5.85, 0), dark, signals);
    const bulb = (x) => inst(new THREE.CircleGeometry(0.17, 14).translate(x, 5.85, 0.16), new THREE.MeshBasicMaterial({ toneMapped: false }), signals);
    this.bulbs = [bulb(-4.45), bulb(-4), bulb(-3.55)]; // 운전자 기준 왼쪽부터 적·황·녹
    this.signals = signals;
    this.t = 0;
    this.acc = 1;
    this.count = { lamps: lamps.length, trees: trees.length, signals: signals.length };
  }

  /** 신호 상태: 0 적 · 1 황 · 2 녹 */
  stateOf(sig) {
    const t = (this.t + sig.offset + sig.phase * (CYCLE / 2)) % CYCLE;
    return t < CYCLE / 2 - 3 ? 2 : t < CYCLE / 2 ? 1 : 0;
  }

  update(dt, night = 0) {
    if (!this.group.visible) return;
    this.t += dt;
    this.lampMat.emissiveIntensity = night * 4;
    this.glow.visible = night > 0.05;
    this.glowMat.opacity = night * 0.22;
    if ((this.acc += dt) < 0.5 || !this.signals.length) return;
    this.acc = 0;
    const ON = ['#ff2a1f', '#ffc21a', '#27e06a'], OFF = ['#3a0d0a', '#3a2c08', '#0a3319'];
    const c = new THREE.Color();
    this.signals.forEach((sig, i) => {
      const st = this.stateOf(sig);
      for (let k = 0; k < 3; k++) this.bulbs[k].setColorAt(i, c.set(st === k ? ON[k] : OFF[k]));
    });
    for (const b of this.bulbs) b.instanceColor.needsUpdate = true;
  }
}
