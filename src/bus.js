import * as THREE from 'three';
import { project, densify } from './geo.js';

// ───────────────────────── 도로 그래프 (스냅 + 최단경로) ─────────────────────────
const DRIVABLE = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link',
  'primary_link', 'secondary_link', 'tertiary_link', 'residential', 'unclassified', 'living_street', 'service']);

class RoadGraph {
  constructor(roads) {
    this.nodes = []; // [e, n]
    this.adj = []; // [[to, len], …]
    this.segs = []; // [a, b]
    const index = new Map();
    const nodeId = (lon, lat) => {
      const k = `${lon.toFixed(7)},${lat.toFixed(7)}`;
      let id = index.get(k);
      if (id === undefined) {
        id = this.nodes.length;
        index.set(k, id);
        this.nodes.push(project([lon, lat]));
        this.adj.push([]);
      }
      return id;
    };
    for (const f of roads.features) {
      const p = f.properties;
      if (!DRIVABLE.has(p.kind) || p.tunnel || f.geometry.type !== 'LineString') continue;
      const c = f.geometry.coordinates;
      for (let i = 1; i < c.length; i++) {
        const a = nodeId(...c[i - 1]), b = nodeId(...c[i]);
        if (a === b) continue;
        const [ax, ay] = this.nodes[a], [bx, by] = this.nodes[b];
        const len = Math.hypot(bx - ax, by - ay);
        this.adj[a].push([b, len]);
        this.adj[b].push([a, len]); // 버스 GPS 오차를 고려해 일방통행은 무시
        this.segs.push([a, b]);
      }
    }
    // 선분 공간 격자
    this.cell = 60;
    this.grid = new Map();
    this.segs.forEach(([a, b], i) => {
      const [ax, ay] = this.nodes[a], [bx, by] = this.nodes[b];
      for (let x = Math.floor(Math.min(ax, bx) / this.cell); x <= Math.floor(Math.max(ax, bx) / this.cell); x++)
        for (let y = Math.floor(Math.min(ay, by) / this.cell); y <= Math.floor(Math.max(ay, by) / this.cell); y++) {
          const k = `${x},${y}`;
          if (!this.grid.has(k)) this.grid.set(k, []);
          this.grid.get(k).push(i);
        }
    });
  }

  /** 가장 가까운 도로 위 점 (maxDist m 이내) */
  snap([e, n], maxDist = 60) {
    const cx = Math.floor(e / this.cell), cy = Math.floor(n / this.cell);
    let best = null, bd = maxDist * maxDist;
    for (let x = cx - 1; x <= cx + 1; x++)
      for (let y = cy - 1; y <= cy + 1; y++)
        for (const i of this.grid.get(`${x},${y}`) ?? []) {
          const [a, b] = this.segs[i];
          const [ax, ay] = this.nodes[a], [bx, by] = this.nodes[b];
          const dx = bx - ax, dy = by - ay;
          const t = Math.max(0, Math.min(1, ((e - ax) * dx + (n - ay) * dy) / (dx * dx + dy * dy || 1)));
          const px = ax + t * dx, py = ay + t * dy;
          const d = (px - e) ** 2 + (py - n) ** 2;
          if (d < bd) { bd = d; best = { a, b, t, p: [px, py] }; }
        }
    return best;
  }

  /** 스냅 점 s → 스냅 점 g 의 도로 경로 (폴리라인). 실패 시 null */
  route(s, g, maxLen = 4000) {
    if ((s.a === g.a && s.b === g.b) || (s.a === g.b && s.b === g.a)) return [s.p, g.p];
    const N = this.nodes;
    const d0 = (i, pt) => Math.hypot(N[i][0] - pt[0], N[i][1] - pt[1]);
    const dist = new Map(), prev = new Map();
    const heap = new MinHeap();
    for (const i of [s.a, s.b]) { dist.set(i, d0(i, s.p)); heap.push(i, dist.get(i)); }
    const goal = new Map([[g.a, d0(g.a, g.p)], [g.b, d0(g.b, g.p)]]);
    let bestEnd = -1, bestTotal = Infinity;
    while (heap.size) {
      const [u, du] = heap.pop();
      if (du > (dist.get(u) ?? Infinity)) continue;
      if (du > Math.min(bestTotal, maxLen)) break;
      if (goal.has(u) && du + goal.get(u) < bestTotal) { bestTotal = du + goal.get(u); bestEnd = u; }
      for (const [v, w] of this.adj[u]) {
        const nd = du + w;
        if (nd < (dist.get(v) ?? Infinity)) { dist.set(v, nd); prev.set(v, u); heap.push(v, nd); }
      }
    }
    if (bestEnd < 0) return null;
    const path = [g.p];
    for (let u = bestEnd; u !== undefined; u = prev.get(u)) path.push(N[u]);
    path.push(s.p);
    return path.reverse();
  }
}

class MinHeap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(v, k) {
    const a = this.a;
    a.push([v, k]);
    for (let i = a.length - 1; i > 0;) {
      const p = (i - 1) >> 1;
      if (a[p][1] <= a[i][1]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l][1] < a[m][1]) m = l;
        if (r < a.length && a[r][1] < a[m][1]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

// ───────────────────────── 버스 모델 ─────────────────────────
export const ROUTE_COLORS = { 급행버스: '#d8312c', 간선버스: '#1f6fd1', 지선버스: '#2e9d4f', 순환버스: '#f0a500', 일반버스: '#7a5bd6' };
const colorOf = (type) => ROUTE_COLORS[type] ?? '#6b7280';

const GEO = {
  body: new THREE.BoxGeometry(2.5, 2.6, 11).translate(0, 1.75, 0),
  windows: new THREE.BoxGeometry(2.56, 0.95, 10.2).translate(0, 2.35, 0.1),
  roof: new THREE.BoxGeometry(2.2, 0.25, 6).translate(0, 3.15, -1),
  wheel: new THREE.CylinderGeometry(0.5, 0.5, 0.35, 16).rotateZ(Math.PI / 2),
};
const MAT = {
  windows: new THREE.MeshStandardMaterial({ color: '#1d2733', roughness: 0.15, metalness: 0.6, emissive: '#ffe2a8', emissiveIntensity: 0 }),
  roof: new THREE.MeshStandardMaterial({ color: '#e8e8e8', roughness: 0.6 }),
  wheel: new THREE.MeshStandardMaterial({ color: '#151515', roughness: 0.9 }),
};
const bodyMats = new Map();

function makeBus(route) {
  const color = colorOf(route.type);
  if (!bodyMats.has(color)) bodyMats.set(color, new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.1 }));
  const g = new THREE.Group();
  const add = (geo, mat, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    g.add(m);
    return m;
  };
  add(GEO.body, bodyMats.get(color));
  add(GEO.windows, MAT.windows);
  add(GEO.roof, MAT.roof);
  for (const [x, z] of [[1.1, 3.6], [-1.1, 3.6], [1.1, -3.4], [-1.1, -3.4]]) add(GEO.wheel, MAT.wheel, x, 0.5, z);
  return g;
}

// ───────────────────────── 정류소 ─────────────────────────
function buildStops(stops, heightAt) {
  const group = new THREE.Group();
  const pole = new THREE.CylinderGeometry(0.08, 0.08, 3, 6).translate(0, 1.5, 0);
  const sign = new THREE.BoxGeometry(0.9, 0.6, 0.08).translate(0, 2.8, 0);
  const shelter = new THREE.BoxGeometry(3.2, 0.12, 1.4).translate(0, 2.5, 0);
  const mPole = new THREE.MeshStandardMaterial({ color: '#4b5563' });
  const mSign = new THREE.MeshStandardMaterial({ color: '#1f6fd1', emissive: '#1f6fd1', emissiveIntensity: 0.3 });
  const mShelter = new THREE.MeshStandardMaterial({ color: '#9bb7c9', transparent: true, opacity: 0.8 });
  for (const s of stops) {
    const [x, n] = project([s.lon, s.lat]);
    const g = new THREE.Group();
    for (const [geo, mat] of [[pole, mPole], [sign, mSign], [shelter, mShelter]]) {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = true;
      g.add(m);
    }
    g.position.set(x, heightAt(x, n), -n);
    g.userData.stop = s;
    group.add(g);
  }
  return group;
}

// ───────────────────────── 실시간 버스 레이어 ─────────────────────────
const tmp = new THREE.Vector3();
export class BusLayer {
  constructor({ bus, roads, heightAt, bbox }) {
    this.meta = bus;
    this.routes = new Map(bus.routes.map((r) => [r.id, r]));
    this.graph = new RoadGraph(roads);
    this.heightAt = heightAt;
    this.group = new THREE.Group();
    this.busGroup = new THREE.Group();
    this.group.add(this.busGroup, buildStops(bus.stops, heightAt));
    this.buses = new Map(); // vehicle → state
    // 표시 범위: bbox + 400m
    const [w, s] = project([bbox[0], bbox[1]]), [e, n] = project([bbox[2], bbox[3]]);
    this.area = [w - 400, s - 400, e + 400, n + 400];
    this.enabled = new Set(bus.routes.map((r) => r.id));
    this.interval = 20; // 서버 갱신 주기(초)
    this.pollMs = 5000; // 브라우저 조회 주기 (서버 캐시만 읽으므로 API 호출 아님)
    this.status = '대기';
    this.onStatus = () => {};
    this.night = 0;
    // 버스 번호 라벨 (HTML 오버레이: 후처리 영향 없음, 항상 선명)
    this.labels = document.createElement('div');
    this.labels.className = 'bus-labels';
    document.body.appendChild(this.labels);

    // 실제 노선 경로 (버스노선정보: 경유 정류소 순서 → 도로망으로 연결)
    this.routePaths = new Map();
    this.lineMeshes = new Map();
    this.routeLines = new THREE.Group();
    this.group.add(this.routeLines);
    this.highlighted = null;
    for (const r of bus.routes) if (r.seq?.length) this.buildRoutePath(r);
    this.setHighlight(null);
  }

  /** 경유 정류소를 순서대로 도로 최단경로로 이어 노선 선형을 복원 (황금동 주변 구간만) */
  buildRoutePath(r) {
    const pieces = [];
    let cur = null, prev = null;
    const seqIndex = new Map();
    r.seq.forEach((st, k) => {
      if (!seqIndex.has(st.id)) seqIndex.set(st.id, []);
      seqIndex.get(st.id).push(k);
      const pt = project([st.lon, st.lat]);
      const sn = this.inArea(pt, 300) ? this.graph.snap(pt, 80) : null;
      if (!sn) { cur = null; prev = null; return; }
      if (cur && prev) {
        const straight = Math.hypot(sn.p[0] - prev.p[0], sn.p[1] - prev.p[1]);
        const seg = straight < 1 ? [prev.p, sn.p] : this.graph.route(prev, sn, Math.max(straight * 3 + 300, 800));
        if (!seg || pathLength(seg) > straight * 4 + 500) cur = null; // 도로망으로 못 이음 → 구간 끊기
        else for (const q of seg.slice(1)) { cur.len += Math.hypot(q[0] - cur.pts.at(-1)[0], q[1] - cur.pts.at(-1)[1]); cur.pts.push(q); }
      }
      if (!cur) { cur = { pts: [sn.p], len: 0, stopS: new Map() }; pieces.push(cur); }
      cur.stopS.set(k, cur.len);
      prev = sn;
    });
    const ok = pieces.filter((pc) => pc.pts.length >= 2 && pc.len > 20);
    for (const pc of ok) pc.cum = cumulative(pc.pts);
    if (!ok.length) return;
    this.routePaths.set(r.id, { pieces: ok, seqIndex });

    // 노선 선 (지면 위 리본)
    const pos = [];
    for (const pc of ok) ribbonOnGround(densify(pc.pts, 8), 1.1, this.heightAt, 1.1, pos);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    // 법선 필수: AO(GTAO) 법선 패스가 법선 없는 메시를 완전히 가려진 것으로 계산함
    const nrm = new Float32Array(pos.length);
    for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    // 불투명 재질 (반투명은 AO 후처리에서 검게 보임). 강조는 색으로 표현
    const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
      color: colorOf(r.type), side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -10, polygonOffsetUnits: -10,
    }));
    mesh.userData.full = new THREE.Color(colorOf(r.type));
    mesh.userData.dim = new THREE.Color(colorOf(r.type)).lerp(new THREE.Color('#3a3d43'), 0.55);
    this.routeLines.add(mesh);
    this.lineMeshes.set(r.id, mesh);
  }

  /** 노선 강조 (null = 전체 옅게) */
  setHighlight(routeId) {
    this.highlighted = routeId;
    for (const [id, m] of this.lineMeshes) {
      m.visible = this.enabled.has(id) && (!routeId || id === routeId);
      m.material.color.copy(routeId ? m.userData.full : m.userData.dim);
    }
  }

  get routeCoverage() {
    return { withPath: this.routePaths.size, total: this.routes.size };
  }

  /** 버스 위치를 노선 경로 위 거리(s)로: 현재 정류소(nodeId) 주변 구간에서만 탐색 */
  routeFix(st, b, pt) {
    const rp = this.routePaths.get(b.routeId);
    if (!rp || !b.nodeId) return null;
    let best = null;
    for (const k of rp.seqIndex.get(b.nodeId) ?? []) {
      for (const pc of rp.pieces) {
        if (!pc.stopS.has(k)) continue;
        const sk = pc.stopS.get(k);
        const lo = sk - 80, hi = (pc.stopS.get(k + 1) ?? sk + 1200) + 80;
        const res = projectOnPiece(pc, pt, lo, hi);
        if (!res || res.d > 70) continue;
        let score = res.d;
        if (st?.piece === pc && st.sEnd != null) score += res.s < st.sEnd - 40 ? 1000 : 0; // 역방향 회피
        if (!best || score < best.score) best = { piece: pc, s: res.s, score };
      }
    }
    return best;
  }

  /** 현재 애니메이션 위치의 노선 거리 */
  currentS(st, now) {
    if (!st.piece) return null;
    const total = st.cum.at(-1);
    const prog = Math.min(Math.max((now - st.t0) / st.dur, 0), 1);
    if (prog >= 1 || st.sStart == null) return prog >= 1 ? st.sEnd : null;
    return st.sStart + prog * total;
  }

  inArea([e, n], extra = 0) {
    const a = this.area;
    return e >= a[0] - extra && e <= a[2] + extra && n >= a[1] - extra && n <= a[3] + extra;
  }

  async poll() {
    if (!this.enabled.size || document.hidden) return;
    try {
      const res = await fetch(`/api/bus?routes=${[...this.enabled].join(',')}`);
      const j = await res.json();
      if (j.error) throw new Error(j.error);
      this.interval = j.ttl || this.interval;
      this.apply(j.buses);
      const shown = [...this.buses.values()].filter((b) => !b.leaving).length;
      const t = j.at ? new Date(j.at).toLocaleTimeString('ko-KR', { hour12: false }) : '—';
      this.status = j.ready < j.total
        ? `노선 위치 불러오는 중 ${j.ready}/${j.total}…`
        : `황금동 ${shown}대 · 전체 운행 ${j.buses.length}대 · ${t} 기준 · API ${j.calls}회`;
      if (j.errors?.length) this.status += ` · 오류 ${j.errors.length}건 (${j.errors[0]})`;
    } catch (e) {
      this.status = `조회 실패: ${e.message}`;
    }
    this.onStatus(this.status);
  }

  start() {
    this.stop();
    this.poll();
    this.timer = setInterval(() => this.poll(), this.pollMs);
    this.visHandler = () => !document.hidden && this.poll();
    document.addEventListener('visibilitychange', this.visHandler);
  }
  stop() {
    clearInterval(this.timer);
    if (this.visHandler) document.removeEventListener('visibilitychange', this.visHandler);
  }

  apply(list) {
    const now = performance.now();
    const seen = new Set();
    for (const b of list) {
      if (!this.enabled.has(b.routeId) || !Number.isFinite(b.lat)) continue;
      const route = this.routes.get(b.routeId);
      const pt = project([b.lon, b.lat]);
      let st = this.buses.get(b.vehicle);
      const inside = this.inArea(pt);
      if (!st) {
        if (!inside) continue;
        const sn = this.graph.snap(pt);
        if (!sn) continue;
        const mesh = makeBus(route);
        this.busGroup.add(mesh);
        const label = document.createElement('div');
        label.className = 'chip bus-label';
        label.style.background = colorOf(route.type);
        label.textContent = route.no;
        this.labels.appendChild(label);
        mesh.userData.label = label;
        st = { vehicle: b.vehicle, route, mesh, path: [sn.p, sn.p], cum: [0, 0], t0: now, dur: 1, snap: sn, heading: 0, visible: true, fade: 0, isNew: true };
        this.buses.set(b.vehicle, st);
      }
      seen.add(b.vehicle);
      st.info = b;
      st.leaving = !inside;
      // 위치가 바뀐 경우에만 새 경로 (서버 캐시가 같으면 계속 진행 중인 애니메이션 유지)
      const fixKey = `${b.lat},${b.lon}`;
      if (st.fixKey === fixKey) continue;
      const gap = st.fixAt ? now - st.fixAt : this.interval * 1000;
      st.fixKey = fixKey;
      st.fixAt = now;
      const dur = THREE.MathUtils.clamp(gap, 5000, 45000); // 다음 위치가 올 때쯤 도착 (한 주기 지연 재생)
      const cur = this.positionOf(st, now);

      // 1) 실제 노선 경로를 따라 이동
      const rf = this.routeFix(st, b, pt);
      if (rf) {
        const curS = st.piece === rf.piece ? this.currentS(st, now) : null;
        if (curS != null && rf.s >= curS - 40) {
          const s1 = Math.max(rf.s, curS);
          st.path = slicePiece(rf.piece, curS, s1);
          st.sStart = curS;
        } else if (st.isNew) {
          const p0 = pointAt(rf.piece, rf.s);
          st.path = [p0, p0];
          st.sStart = rf.s;
        } else {
          // 다른 구간으로 넘어감 → 도로 최단경로로 노선 위 지점까지 연결
          const target = this.graph.snap(pointAt(rf.piece, rf.s), 20);
          const from = this.graph.snap(cur.p, 30);
          st.path = (target && from && this.graph.route(from, target, 2500)) || [cur.p, pointAt(rf.piece, rf.s)];
          st.path[0] = cur.p;
          st.sStart = null;
        }
        st.piece = rf.piece;
        st.sEnd = Math.max(rf.s, st.sStart ?? rf.s);
        st.cum = cumulative(st.path);
        st.t0 = now;
        st.dur = dur;
        st.onRoute = true;
        st.isNew = false;
        continue;
      }
      st.piece = null;
      st.onRoute = false;
      st.isNew = false;

      // 2) 노선 정보가 없으면: 현재 위치 → 새 위치 도로 최단경로
      const sn = this.graph.snap(pt);
      if (!sn) continue;
      const from = this.graph.snap(cur.p, 30) ?? st.snap;
      const straight = Math.hypot(sn.p[0] - cur.p[0], sn.p[1] - cur.p[1]);
      let path = straight < 1 ? [cur.p, cur.p] : this.graph.route(from, sn, Math.max(straight * 3 + 300, 600));
      if (!path || pathLength(path) > straight * 4 + 400) path = [cur.p, sn.p]; // 경로 이상 → 직선
      path[0] = cur.p;
      st.path = path;
      st.cum = cumulative(path);
      st.t0 = now;
      st.dur = dur;
      st.snap = sn;
    }
    // 목록에서 사라진 버스 (운행 종료/노선 해제)
    for (const [v, st] of this.buses) if (!seen.has(v)) st.leaving = true;
  }

  positionOf(st, now) {
    const total = st.cum[st.cum.length - 1];
    const s = Math.min(Math.max((now - st.t0) / st.dur, 0), 1) * total;
    let i = 1;
    while (i < st.cum.length - 1 && st.cum[i] < s) i++;
    const a = st.path[i - 1], b = st.path[i];
    const seg = st.cum[i] - st.cum[i - 1] || 1;
    const t = Math.min(Math.max((s - st.cum[i - 1]) / seg, 0), 1);
    return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], dir: [b[0] - a[0], b[1] - a[1]], moving: total > 0.5 && s < total };
  }

  update(dt, camera) {
    const now = performance.now();
    for (const [v, st] of this.buses) {
      const { p, dir, moving } = this.positionOf(st, now);
      const m = st.mesh;
      // 나타나기/사라지기
      st.fade = Math.min(Math.max(st.fade + (st.leaving ? -dt : dt) * 1.5, 0), 1);
      if (st.leaving && st.fade === 0) {
        this.busGroup.remove(m);
        m.userData.label.remove();
        this.buses.delete(v);
        continue;
      }
      m.scale.setScalar(0.3 + 0.7 * st.fade);
      st.visible = !st.leaving;
      m.position.set(p[0], this.heightAt(p[0], p[1]) + 0.45, -p[1]);
      if (moving && Math.hypot(dir[0], dir[1]) > 0.01) {
        const target = Math.atan2(dir[0], -dir[1]); // 장면 방향 (dx, -dn), 모델 정면 = +z
        let d = target - st.heading;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        st.heading += d * (1 - Math.exp(-6 * dt));
      }
      m.rotation.y = st.heading;
      // 라벨: 버스 위 화면 좌표
      const lb = m.userData.label;
      tmp.copy(m.position).setY(m.position.y + 4.5).project(camera);
      let on = this.group.visible && tmp.z < 1 && Math.abs(tmp.x) < 1.1 && Math.abs(tmp.y) < 1.1;
      if (on && this.isOccluded) {
        // 건물·산에 가린 버스는 라벨도 숨김 (150ms 캐시)
        const t = performance.now();
        if (!st.occAt || t - st.occAt > 150) {
          st.occ = this.isOccluded(m.position.clone().setY(m.position.y + 3.2));
          st.occAt = t;
        }
        on = !st.occ;
      }
      lb.style.display = on ? '' : 'none';
      if (on) {
        lb.style.transform = `translate(-50%, -100%) translate(${((tmp.x + 1) / 2) * innerWidth}px, ${((1 - tmp.y) / 2) * innerHeight}px)`;
        lb.style.opacity = st.fade.toFixed(2);
      }
    }
    MAT.windows.emissiveIntensity = this.night * 1.2;
  }

  setEnabled(ids) {
    this.enabled = new Set(ids);
    this.setHighlight(this.highlighted);
    for (const st of this.buses.values()) if (!this.enabled.has(st.route.id)) st.leaving = true;
    this.poll();
  }

  /** 레이캐스트로 버스 선택. 직접 맞지 않으면 화면상 radius(px) 이내 가장 가까운 버스 (움직이는 대상용) */
  pick(raycaster, radius = 40) {
    const hit = raycaster.intersectObjects(this.busGroup.children, true)[0];
    if (hit) {
      let o = hit.object;
      while (o && o.parent !== this.busGroup) o = o.parent;
      const st = [...this.buses.values()].find((s) => s.mesh === o);
      if (st) return st;
    }
    const cam = raycaster.camera;
    if (!cam) return null;
    const ray = raycaster.ray;
    const m = ray.origin.clone().add(ray.direction.clone().multiplyScalar(100)).project(cam); // 커서의 NDC
    let best = null, bd = radius;
    const q = new THREE.Vector3();
    for (const st of this.buses.values()) {
      if (st.leaving) continue;
      q.copy(st.mesh.position).setY(st.mesh.position.y + 1.5).project(cam);
      if (q.z > 1) continue; // 카메라 뒤
      const d = Math.hypot((q.x - m.x) * innerWidth / 2, (q.y - m.y) * innerHeight / 2);
      if (d < bd) { bd = d; best = st; }
    }
    return best;
  }
}

/** 지면을 따라가는 리본 (경로 선 표시용) */
function ribbonOnGround(pts, hw, heightAt, lift, out) {
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
    const l = Math.hypot(bx - ax, by - ay) || 1;
    const nx = (-(by - ay) / l) * hw, ny = ((bx - ax) / l) * hw;
    const ha = heightAt(ax, ay) + lift, hb = heightAt(bx, by) + lift;
    const v = (x, y, h) => out.push(x, h, -y);
    v(ax + nx, ay + ny, ha); v(ax - nx, ay - ny, ha); v(bx + nx, by + ny, hb);
    v(ax - nx, ay - ny, ha); v(bx - nx, by - ny, hb); v(bx + nx, by + ny, hb);
  }
}

function pointAt(pc, s) {
  const c = pc.cum;
  s = Math.min(Math.max(s, 0), c.at(-1));
  let i = 1;
  while (i < c.length - 1 && c[i] < s) i++;
  const t = (s - c[i - 1]) / (c[i] - c[i - 1] || 1);
  const a = pc.pts[i - 1], b = pc.pts[i];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function slicePiece(pc, s0, s1) {
  const out = [pointAt(pc, s0)];
  for (let i = 0; i < pc.cum.length; i++) if (pc.cum[i] > s0 && pc.cum[i] < s1) out.push(pc.pts[i]);
  out.push(pointAt(pc, s1));
  return out;
}

/** [lo, hi] 거리 구간 안에서 점에 가장 가까운 노선 위 위치 */
function projectOnPiece(pc, [e, n], lo, hi) {
  let best = null;
  for (let i = 0; i < pc.pts.length - 1; i++) {
    if (pc.cum[i + 1] < lo || pc.cum[i] > hi) continue;
    const [ax, ay] = pc.pts[i], [bx, by] = pc.pts[i + 1];
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((e - ax) * dx + (n - ay) * dy) / L2));
    const d = Math.hypot(ax + t * dx - e, ay + t * dy - n);
    const s = Math.min(Math.max(pc.cum[i] + t * Math.sqrt(L2), lo), hi);
    if (!best || d < best.d) best = { d, s };
  }
  return best;
}

function cumulative(path) {
  const c = [0];
  for (let i = 1; i < path.length; i++) c.push(c[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  return c;
}
const pathLength = (p) => cumulative(p).at(-1);
