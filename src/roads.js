import * as THREE from 'three';
import { project, polygonsOf, densify } from './geo.js';

/**
 * 도로: 아스팔트 노면 + 보도 + 차선(중앙선·차로 경계·가장자리선) + 횡단보도·정지선
 *  - 차선은 교차로 안에서 끊김
 *  - 횡단보도는 교차로(3갈래 이상)의 간선·집산도로 진입부에 배치
 */
const MAJOR = ['motorway', 'trunk', 'primary', 'secondary', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link'];
const MINOR = ['tertiary', 'tertiary_link', 'residential', 'unclassified', 'living_street', 'service', 'track'];
const FOOT = ['pedestrian', 'footway', 'path', 'cycleway', 'steps'];
const STYLE = {
  sidewalk: { color: '#b4afa5', lift: 0.26, rough: 0.95 },
  foot: { color: '#cbbfa9', lift: 0.3, rough: 0.95 },
  minor: { color: '#4b4e54', lift: 0.4, rough: 0.92, asphalt: true },
  realwidth: { color: '#45484e', lift: 0.45, rough: 0.92, asphalt: true },
  major: { color: '#36393e', lift: 0.5, rough: 0.9, asphalt: true },
  white: { color: '#e6e6e0', lift: 0.6, rough: 0.6 },
  yellow: { color: '#e3b222', lift: 0.6, rough: 0.6 },
};
const styleOf = (kind) => (MAJOR.includes(kind) ? 'major' : FOOT.includes(kind) ? 'foot' : 'minor');
const THROUGH = new Set([...MAJOR, 'tertiary', 'tertiary_link', 'residential', 'unclassified']); // 교차로 판정에 쓰는 도로

/** 각 점의 좌측 법선 × 마이터 배율 */
function normals(pts) {
  const n = pts.length, out = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i], a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, n - 1)];
    let d0x = p[0] - a[0], d0y = p[1] - a[1], d1x = b[0] - p[0], d1y = b[1] - p[1];
    const l0 = Math.hypot(d0x, d0y) || 1, l1 = Math.hypot(d1x, d1y) || 1;
    d0x /= l0; d0y /= l0; d1x /= l1; d1y /= l1;
    if (i === 0) { d0x = d1x; d0y = d1y; }
    if (i === n - 1) { d1x = d0x; d1y = d0y; }
    let tx = d0x + d1x, ty = d0y + d1y;
    const tl = Math.hypot(tx, ty);
    if (tl < 1e-6) { tx = d1x; ty = d1y; } else { tx /= tl; ty /= tl; }
    const nx = -ty, ny = tx;
    const m = 1 / Math.max(nx * -d1y + ny * d1x, 0.35);
    out.push([nx * m, ny * m]);
  }
  return out;
}
/** 폴리라인(east,north,y) → 리본 삼각형 */
function ribbon(pts, halfW, out, off = 0) {
  const n = pts.length;
  if (n < 2) return;
  const N = normals(pts);
  const v = (p, k, s) => out.push(p[0] + N[k][0] * s, p[2], -(p[1] + N[k][1] * s));
  for (let i = 0; i < n - 1; i++) {
    v(pts[i], i, off + halfW); v(pts[i], i, off - halfW); v(pts[i + 1], i + 1, off + halfW);
    v(pts[i], i, off - halfW); v(pts[i + 1], i + 1, off - halfW); v(pts[i + 1], i + 1, off + halfW);
  }
}
function offsetLine(pts, d) {
  const N = normals(pts);
  return pts.map((p, i) => [p[0] + N[i][0] * d, p[1] + N[i][1] * d, p[2]]);
}
function disc(p, r, out, seg = 12) {
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
    out.push(p[0], p[2], -p[1], p[0] + Math.cos(a1) * r, p[2], -(p[1] + Math.sin(a1) * r), p[0] + Math.cos(a0) * r, p[2], -(p[1] + Math.sin(a0) * r));
  }
}
function dashed(pts, halfW, out, dash, gap) {
  let acc = 0, seg = [];
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (acc % (dash + gap) < dash) seg.push(pts[i]);
    else if (seg.length) { if (seg.length > 1) ribbon(seg, halfW, out); seg = []; }
  }
  if (seg.length > 1) ribbon(seg, halfW, out);
}

/** 아스팔트: 미세 입자 + 얼룩 (월드 좌표 기반 노이즈) */
function asphalt(mat) {
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vRoadXZ;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRoadXZ = position.xz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vRoadXZ;
        float rh(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
        float rn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(rh(i), rh(i + vec2(1, 0)), f.x), mix(rh(i + vec2(0, 1)), rh(i + vec2(1, 1)), f.x), f.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float fine = rn(vRoadXZ * 9.0) * (1.0 - smoothstep(0.05, 0.4, fwidth(vRoadXZ.x) * 9.0));
        float blot = rn(vRoadXZ * 0.35) * 0.6 + rn(vRoadXZ * 0.09) * 0.4;
        diffuseColor.rgb *= 0.86 + 0.16 * fine + 0.22 * (blot - 0.5);`);
  };
}

export function buildRoads(fc, heightAt, { hasImagery = false } = {}) {
  const B = Object.fromEntries(Object.keys(STYLE).map((k) => [k, []]));
  const key = ([lon, lat]) => `${lon.toFixed(7)},${lat.toFixed(7)}`;

  // ── 교차로 찾기 (통과 도로 3갈래 이상) ──
  const deg = new Map();
  for (const f of fc.features) {
    const p = f.properties;
    if (f.geometry.type !== 'LineString' || !THROUGH.has(p.kind) || p.tunnel) continue;
    const c = f.geometry.coordinates;
    c.forEach((q, i) => {
      const k = key(q);
      const d = deg.get(k) ?? { n: 0, w: 0, p: project(q) };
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
  const inJunction = (x, y) => {
    const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++)
      for (const d of grid.get(`${i},${j}`) ?? []) if (Math.hypot(d.p[0] - x, d.p[1] - y) < d.w / 2 + 2) return true;
    return false;
  };
  /** 교차로 밖 구간들로 나눔 */
  const outside = (pts) => {
    const parts = [];
    let cur = [];
    for (const q of pts) {
      if (inJunction(q[0], q[1])) { if (cur.length > 1) parts.push(cur); cur = []; } else cur.push(q);
    }
    if (cur.length > 1) parts.push(cur);
    return parts;
  };
  const quad = (c, t, n, hl, hw, lift, out) => {
    const P = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
      const e = c[0] + t[0] * hl * a + n[0] * hw * b, nn = c[1] + t[1] * hl * a + n[1] * hw * b;
      return [e, heightAt(e, nn) + lift, -nn];
    });
    for (const i of [0, 1, 2, 0, 2, 3]) out.push(...P[i]);
  };

  let skipped = 0;
  for (const f of fc.features) {
    const p = f.properties;
    if (p.tunnel) { skipped++; continue; }
    if (hasImagery && (p.kind === 'path' || p.kind === 'track' || p.kind === 'steps')) { skipped++; continue; }
    const sk = p.kind === 'realwidth' ? 'realwidth' : styleOf(p.kind);
    const out = B[sk];
    const lift = STYLE[sk].lift;

    if (f.geometry.type !== 'LineString' && f.geometry.type !== 'MultiLineString') {
      // 실폭도로 폴리곤
      for (const poly of polygonsOf(f.geometry)) {
        const ring = poly[0].map(project);
        if (ring.length < 3) continue;
        const shape = new THREE.Shape(ring.map(([x, y]) => new THREE.Vector2(x, y)));
        for (const hole of poly.slice(1)) shape.holes.push(new THREE.Path(hole.map(project).map(([x, y]) => new THREE.Vector2(x, y))));
        const g = new THREE.ShapeGeometry(shape).toNonIndexed();
        const a = g.attributes.position.array;
        for (let i = 0; i < a.length; i += 3) out.push(a[i], heightAt(a[i], a[i + 1]) + lift, -a[i + 1]);
        g.dispose();
      }
      continue;
    }

    const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates;
    const width = p.width ?? 6, hw = width / 2;
    const through = THROUGH.has(p.kind);
    for (const line of lines) {
      const raw = line.map(project);
      const flat = densify(raw, 3);
      const h0 = heightAt(...flat[0]), h1 = heightAt(...flat.at(-1));
      const base = flat.map((q, i) => [q[0], q[1], p.bridge ? h0 + ((h1 - h0) * i) / (flat.length - 1) + 0.5 : heightAt(q[0], q[1])]);
      const at = (l) => base.map((q) => [q[0], q[1], q[2] + l]);
      const pts = at(lift);
      ribbon(pts, hw, out);
      disc(pts[0], hw, out);
      disc(pts.at(-1), hw, out);

      // 보도 (도로 아래에 더 넓게 깔아 양옆으로 드러나게)
      if (through && !p.bridge && width >= 6) {
        const sw = sk === 'major' ? 2.6 : 1.4;
        const sp = at(STYLE.sidewalk.lift);
        ribbon(sp, hw + sw, B.sidewalk);
        disc(sp[0], hw + sw, B.sidewalk);
        disc(sp.at(-1), hw + sw, B.sidewalk);
      }

      // 차선
      if (through && width >= 7) {
        const lanes = Math.max(1, Math.round(width / 3.25));
        for (const part of outside(at(STYLE.white.lift))) {
          if (!p.oneway) {
            if (width >= 13) { ribbon(part, 0.08, B.yellow, 0.17); ribbon(part, 0.08, B.yellow, -0.17); } // 복선 중앙선
            else ribbon(part, 0.09, B.yellow);
            const side = Math.floor(lanes / 2), lw = (hw - 0.3) / Math.max(side, 1);
            for (let k = 1; k < side; k++) for (const s of [1, -1]) dashed(offsetLine(part, s * k * lw), 0.07, B.white, 3, 5);
          } else {
            const lw = (width - 0.6) / lanes;
            for (let k = 1; k < lanes; k++) dashed(offsetLine(part, -hw + 0.3 + k * lw), 0.07, B.white, 3, 5);
          }
          if (width >= 9) for (const s of [1, -1]) ribbon(part, 0.07, B.white, s * (hw - 0.3)); // 가장자리선
        }
      }

      // 횡단보도 + 정지선 (교차로 진입부)
      if (!p.bridge && (sk === 'major' || (through && width >= 8))) {
        const cum = [0];
        for (let i = 1; i < raw.length; i++) cum.push(cum[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]));
        const total = cum.at(-1);
        const pointAt = (s) => {
          let i = 1;
          while (i < cum.length - 1 && cum[i] < s) i++;
          const a = raw[i - 1], b = raw[i], L = cum[i] - cum[i - 1] || 1, t = (s - cum[i - 1]) / L;
          return { c: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], t: [(b[0] - a[0]) / L, (b[1] - a[1]) / L] };
        };
        line.forEach((q, i) => {
          const J = deg.get(key(q));
          if (!J) return;
          for (const dir of [1, -1]) {
            const d = J.w / 2 + 2.5, s = cum[i] + dir * (d + 1.5);
            if (s < 4 || s > total - 4 || (dir === 1 ? total - cum[i] : cum[i]) < d + 8) continue;
            const { c, t } = pointAt(s);
            const n = [-t[1], t[0]];
            for (let o = -hw + 0.6; o <= hw - 0.6; o += 1.0) quad([c[0] + n[0] * o, c[1] + n[1] * o], t, n, 1.5, 0.25, STYLE.white.lift, B.white);
            // 정지선: 교차로로 들어오는 차로 쪽 (우측통행)
            const sl = pointAt(s + dir * 2.7);
            const away = [sl.t[0] * dir, sl.t[1] * dir]; // 교차로에서 멀어지는 방향
            const rn = [-away[1], away[0]]; // 진입 차량 기준 우측
            const half = p.oneway ? hw - 0.3 : (hw - 0.3) / 2;
            const off = p.oneway ? 0 : half + 0.15;
            quad([sl.c[0] + rn[0] * off, sl.c[1] + rn[1] * off], sl.t, [-sl.t[1], sl.t[0]], 0.2, half, STYLE.white.lift, B.white);
          }
        });
      }
    }
  }

  const group = new THREE.Group();
  for (const [k, arr] of Object.entries(B)) {
    if (!arr.length) continue;
    const s = STYLE[k];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    g.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: s.color, roughness: s.rough, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2 - s.lift * 4, polygonOffsetUnits: -2 - s.lift * 4,
    });
    if (s.asphalt) asphalt(mat);
    const mesh = new THREE.Mesh(g, mat);
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return { group, skipped };
}
