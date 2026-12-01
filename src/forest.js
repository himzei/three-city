import * as THREE from 'three';
import { project, unproject, lonToPx, latToPx } from './geo.js';
import { applySeasonToTrees } from './season.js';

/**
 * 산림 (입체 나무)
 *
 *  숲 판정: 항공사진에서 짙은 녹지가 넓게 이어진 곳 (20 m 칸의 녹지 비율)
 *           + OSM 숲·공원 영역 안은 기준을 낮춤. 건물·도로 위에는 심지 않음.
 *  나무색: 그 지점 항공사진 색 → 위에서 본 색감이 사진과 이어지고, 옆에서는 부피가 생김
 *  성능: 256 m 구역마다 InstancedMesh. 거리·화질에 따라 그리는 나무 수를 줄이고,
 *        가까운 구역만 세밀한 수관 + 줄기.
 */
const SPACING = 7; // 나무 간격 (m)
const CHUNK = 384;
const CELL = 20; // 숲 판정 칸 (m)
const QUALITY_K = { high: 1, balanced: 0.7, performance: 0.4 };

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** 수관: 찌그러뜨린 이십면체 + 아래쪽 어둡게(자체 그늘) */
function canopyGeometry(detail) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const p = g.attributes.position;
  const r = rng(7 + detail);
  const seen = new Map();
  for (let i = 0; i < p.count; i++) {
    const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    if (!seen.has(key)) seen.set(key, 0.82 + r() * 0.3);
    const k = seen.get(key);
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * (p.getY(i) < 0 ? 0.6 : 1), p.getZ(i) * k); // 아래는 납작하게
  }
  g.computeVertexNormals();
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const t = THREE.MathUtils.smoothstep(p.getY(i), -0.7, 0.9);
    const v = 0.5 + 0.5 * t;
    col.set([v, v, v], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class Forest {
  /**
   * @param imagery  { canvas, tiles } 지형 항공사진
   * @param extent   { x0, x1, n0, n1 } 지형 범위 (east, north)
   * @param blocked  (e, n) => 건물 안이면 true
   */
  constructor({ imagery, extent, heightAt, blocked, roads, nature }) {
    this.group = new THREE.Group();
    this.group.name = 'forest';
    this.quality = 'balanced';
    this.chunks = [];
    if (!imagery) { this.count = 0; return; }
    const t0 = performance.now();

    // ── 항공사진을 1/4 로 줄여 픽셀 읽기 (z17 의 4배 ≈ 4.8 m/px)
    const DS = 4;
    const small = document.createElement('canvas');
    small.width = Math.ceil(imagery.canvas.width / DS);
    small.height = Math.ceil(imagery.canvas.height / DS);
    const sctx = small.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(imagery.canvas, 0, 0, small.width, small.height);
    const px = sctx.getImageData(0, 0, small.width, small.height).data;
    const it = imagery.tiles;
    const pixel = (e, n) => {
      const [lon, lat] = unproject([e, n]);
      const x = Math.floor((lonToPx(lon, it.z) - it.x0 * 256) / DS), y = Math.floor((latToPx(lat, it.z) - it.y0 * 256) / DS);
      if (x < 0 || y < 0 || x >= small.width || y >= small.height) return null;
      return (y * small.width + x) * 4;
    };
    const isGreen = (i) => {
      const r = px[i], g = px[i + 1], b = px[i + 2];
      const exg = 2 * g - r - b; // 초록 지수
      return exg > 14 && g < 150 && r < 140; // 짙은 녹지 (밝은 잔디밭 제외)
    };

    // ── 숲·공원 영역 (장면 좌표)
    const zones = (nature?.forests ?? []).concat(nature?.parks ?? []).map((z) => {
      const ring = z.ring.map((c) => project(c));
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const [x, y] of ring) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      return { ring, x0, x1, y0, y1 };
    });
    const inZone = (e, n) => zones.some((z) => e >= z.x0 && e <= z.x1 && n >= z.y0 && n <= z.y1 && pointInRing(e, n, z.ring));

    // ── 숲 칸 판정
    const { x0, x1, n0, n1 } = extent;
    const cw = Math.ceil((x1 - x0) / CELL), ch = Math.ceil((n1 - n0) / CELL);
    const forestCell = new Uint8Array(cw * ch);
    for (let j = 0; j < ch; j++)
      for (let i = 0; i < cw; i++) {
        let green = 0, tot = 0;
        for (let a = 0; a < 4; a++)
          for (let b = 0; b < 4; b++) {
            const k = pixel(x0 + (i + (a + 0.5) / 4) * CELL, n0 + (j + (b + 0.5) / 4) * CELL);
            if (k == null) continue;
            tot++;
            if (isGreen(k)) green++;
          }
        if (!tot) continue;
        const f = green / tot;
        const e = x0 + (i + 0.5) * CELL, n = n0 + (j + 0.5) * CELL;
        if (f >= 0.75 || (f >= 0.45 && inZone(e, n))) forestCell[j * cw + i] = 1;
      }
    // 고립된 칸(가로수·작은 화단) 제거: 주변 8칸 중 4칸 이상 숲이어야
    const keep = new Uint8Array(cw * ch);
    for (let j = 1; j < ch - 1; j++)
      for (let i = 1; i < cw - 1; i++) {
        if (!forestCell[j * cw + i]) continue;
        let c = 0;
        for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) c += forestCell[(j + b) * cw + i + a];
        if (c >= 5) keep[j * cw + i] = 1;
      }

    // ── 도로 마스크 (4 m 격자)
    const RC = 4, rw = Math.ceil((x1 - x0) / RC), rh = Math.ceil((n1 - n0) / RC);
    const roadMask = new Uint8Array(rw * rh);
    for (const f of roads?.features ?? []) {
      const pts = f.geometry.coordinates.map((c) => project(c));
      const half = (f.properties.width || 6) / 2 + 2;
      for (let k = 0; k < pts.length - 1; k++) {
        const [ax, ay] = pts[k], [bx, by] = pts[k + 1];
        const len = Math.hypot(bx - ax, by - ay), steps = Math.ceil(len / 2);
        for (let s = 0; s <= steps; s++) {
          const cx = ax + ((bx - ax) * s) / steps, cy = ay + ((by - ay) * s) / steps;
          const r = Math.ceil(half / RC);
          const gi = Math.floor((cx - x0) / RC), gj = Math.floor((cy - n0) / RC);
          for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) {
            const ii = gi + a, jj = gj + b;
            if (ii >= 0 && jj >= 0 && ii < rw && jj < rh && Math.hypot(a, b) * RC <= half) roadMask[jj * rw + ii] = 1;
          }
        }
      }
    }

    // ── 나무 심기 (흔든 격자)
    const rand = rng(20261201);
    const byChunk = new Map();
    const col = new THREE.Color();
    let count = 0;
    for (let n = n0 + SPACING / 2; n < n1; n += SPACING)
      for (let e = x0 + SPACING / 2; e < x1; e += SPACING) {
        const te = e + (rand() - 0.5) * SPACING * 0.9, tn = n + (rand() - 0.5) * SPACING * 0.9;
        const ci = Math.floor((te - x0) / CELL), cj = Math.floor((tn - n0) / CELL);
        if (ci < 0 || cj < 0 || ci >= cw || cj >= ch || !keep[cj * cw + ci]) continue;
        const ri = Math.floor((te - x0) / RC), rj = Math.floor((tn - n0) / RC);
        if (roadMask[rj * rw + ri]) continue;
        const k = pixel(te, tn);
        if (k == null || !isGreen(k)) { if (rand() > 0.25) continue; } // 숲 안의 빈 땅은 드문드문
        if (blocked(te, tn)) continue;
        const r = k == null ? 0x40 : px[k], g = k == null ? 0x55 : px[k + 1], b = k == null ? 0x30 : px[k + 2];
        // 사진 색은 위에서 본 그늘 섞인 색 → 약간 밝고 진하게
        col.setRGB(Math.min(1, (r / 255) * 1.15), Math.min(1, (g / 255) * 1.2), Math.min(1, (b / 255) * 1.05), THREE.SRGBColorSpace);
        const pine = rand() < 0.4; // 소나무류: 줄기가 길고 수관이 납작
        const s = 0.85 + rand() * 0.45;
        const tree = {
          e: te, n: tn, y: heightAt(te, tn),
          rad: (pine ? 3.7 : 4.1) * s, ht: (pine ? 12 : 10.5) * s, flat: pine ? 0.6 : 0.8,
          rot: rand() * Math.PI * 2, color: col.clone().multiplyScalar(0.92 + rand() * 0.16),
        };
        const key = `${Math.floor(te / CHUNK)},${Math.floor(tn / CHUNK)}`;
        if (!byChunk.has(key)) byChunk.set(key, []);
        byChunk.get(key).push(tree);
        count++;
      }

    // ── 구역별 InstancedMesh
    const canopyHi = canopyGeometry(1), canopyLo = canopyGeometry(0);
    const trunkGeo = new THREE.CylinderGeometry(0.12, 0.2, 1, 5).translate(0, 0.5, 0);
    this.canopyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 });
    applySeasonToTrees(this.canopyMat); // 활엽수 봄꽃·단풍·낙엽, 소나무 상록
    this.trunkMat = new THREE.MeshStandardMaterial({ color: '#33291f', roughness: 1 });
    const d = new THREE.Object3D();
    for (const [key, trees] of byChunk) {
      // 섞어서 앞쪽 N개만 그려도 고르게 솎아지도록
      for (let i = trees.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [trees[i], trees[j]] = [trees[j], trees[i]]; }
      const N = trees.length;
      const hi = new THREE.InstancedMesh(canopyHi, this.canopyMat, N);
      const lo = new THREE.InstancedMesh(canopyLo, this.canopyMat, N);
      const trunk = new THREE.InstancedMesh(trunkGeo, this.trunkMat, N);
      let cx = 0, cy = 0, cz = 0;
      trees.forEach((t, i) => {
        // 수관 중심 = 지면 + 높이 - 반경*납작함
        d.position.set(t.e, t.y + t.ht - t.rad * t.flat, -t.n);
        d.rotation.set(0, t.rot, 0);
        d.scale.set(t.rad, t.rad * t.flat, t.rad * (0.85 + ((i * 7) % 5) * 0.06));
        d.updateMatrix();
        hi.setMatrixAt(i, d.matrix);
        hi.setColorAt(i, t.color);
        d.position.set(t.e, t.y - 0.3, -t.n);
        d.scale.set(1, t.ht - t.rad * t.flat * 1.4 + 0.3, 1);
        d.updateMatrix();
        trunk.setMatrixAt(i, d.matrix);
        cx += t.e; cy += t.y; cz -= t.n;
      });
      lo.instanceMatrix = hi.instanceMatrix; // 같은 배치 공유
      lo.instanceColor = hi.instanceColor;
      for (const m of [hi, lo, trunk]) {
        m.computeBoundingSphere();
        m.castShadow = true;
        m.receiveShadow = m !== trunk;
        this.group.add(m);
      }
      this.chunks.push({ key, N, hi, lo, trunk, center: new THREE.Vector3(cx / N, cy / N + 8, cz / N), drawn: -1 });
    }
    this.count = count;
    this.buildMs = Math.round(performance.now() - t0);
  }

  setQuality(q) {
    this.quality = q in QUALITY_K ? q : 'balanced';
    this.lastUpdate = 0;
  }

  /** 거리별 표시 수 · 세밀도 (0.25초마다) */
  update(camera) {
    if (!this.group.visible || !this.chunks.length) return;
    const now = performance.now();
    if (now - (this.lastUpdate ?? 0) < 250) return;
    this.lastUpdate = now;
    const qk = QUALITY_K[this.quality];
    let drawn = 0;
    for (const c of this.chunks) {
      const dist = camera.position.distanceTo(c.center);
      const f = dist < 500 ? 1 : dist < 1200 ? 0.65 : dist < 2500 ? 0.4 : 0.22;
      const n = Math.max(1, Math.ceil(c.N * Math.min(1, f * qk * (dist < 500 ? 1.3 : 1))));
      const near = dist < 650;
      const show = dist < 3500; // 그 너머는 항공사진·안개로 충분
      c.hi.visible = show && near;
      c.lo.visible = show && !near;
      c.trunk.visible = dist < 450;
      // 그림자: 성능 모드는 끔, 그 외는 1.5 km 안 구역만
      const cast = this.quality !== 'performance' && dist < 1500;
      c.hi.castShadow = c.lo.castShadow = cast;
      c.trunk.castShadow = cast && this.quality === 'high';
      if (!show) continue;
      c.hi.count = c.lo.count = c.trunk.count = n;
      drawn += n;
    }
    this.drawn = drawn;
  }
}
