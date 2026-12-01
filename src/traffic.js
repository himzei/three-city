import * as THREE from 'three';
import { project } from './geo.js';

/**
 * 무작위 교통 (승용차 · 택시)
 *  - OSM 도로로 방향 그래프 구성 (일방통행 준수, 양방향 도로는 우측 차로)
 *  - 교차로에서 무작위 진행 (직진·큰길 선호, 막다른 길만 유턴)
 *  - 같은 차로 앞차와 간격 유지 (감속/정지)
 *  - InstancedMesh 로 수백 대를 한 번에 그림
 */
const ROAD = {
  primary: { speed: 15, w: 5 }, secondary: { speed: 14, w: 4.5 }, tertiary: { speed: 12, w: 3 },
  primary_link: { speed: 11, w: 2 }, secondary_link: { speed: 11, w: 2 }, tertiary_link: { speed: 10, w: 2 },
  trunk: { speed: 17, w: 5 }, trunk_link: { speed: 12, w: 2 }, motorway: { speed: 22, w: 6 }, motorway_link: { speed: 14, w: 2 },
  residential: { speed: 8, w: 1 }, unclassified: { speed: 8, w: 1 }, living_street: { speed: 5, w: 0.5 }, service: { speed: 5, w: 0.3 },
};
const LIFT = 0.45; // 도로 표면 높이
const CAR_COLORS = ['#f4f4f2', '#f4f4f2', '#f4f4f2', '#c9ccd0', '#c9ccd0', '#8b9096', '#2a2c30', '#2a2c30', '#1d2a44', '#7a1f24', '#3f4c3a', '#b8a58a'];
const TAXI_COLORS = ['#f2a900', '#f2a900', '#e8e2d0', '#e8e2d0', '#ff8a1e']; // 노랑·주황 + 흰 계열
const MAX = 1000;

class DirectedGraph {
  constructor(roads, heightAt) {
    this.nodes = [];
    this.edges = []; // { a, b, len, dx, dn, speed, laneOff, weight, bridge, tunnel, rev }
    this.out = [];
    const index = new Map();
    const node = (lon, lat) => {
      const k = `${lon.toFixed(7)},${lat.toFixed(7)}`;
      let id = index.get(k);
      if (id === undefined) {
        id = this.nodes.length;
        index.set(k, id);
        const p = project([lon, lat]);
        this.nodes.push({ p, h: heightAt(p[0], p[1]) });
        this.out.push([]);
      }
      return id;
    };
    const add = (a, b, info) => {
      const [ax, ay] = this.nodes[a].p, [bx, by] = this.nodes[b].p;
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 0.3) return;
      const id = this.edges.length;
      this.edges.push({ a, b, len, dx: (bx - ax) / len, dn: (by - ay) / len, ...info });
      this.out[a].push(id);
    };
    for (const f of roads.features) {
      const p = f.properties;
      const r = ROAD[p.kind];
      if (!r || f.geometry.type !== 'LineString') continue;
      const c = f.geometry.coordinates;
      const width = p.width ?? 6;
      // 양방향: 차로 중심 = 도로 폭의 1/4 (최대 3.5m), 일방통행: 중앙 근처
      const laneOff = p.oneway ? Math.min(width * 0.15, 1.5) : Math.min(width / 4, 3.5);
      const info = { speed: r.speed, laneOff, weight: r.w, bridge: !!p.bridge, tunnel: !!p.tunnel };
      for (let i = 1; i < c.length; i++) {
        const a = node(...c[i - 1]), b = node(...c[i]);
        if (a === b) continue;
        add(a, b, info);
        if (!p.oneway) add(b, a, info);
      }
    }
    // 역방향 간선 (유턴 판정용)
    const key = new Map(this.edges.map((e, i) => [`${e.a}>${e.b}`, i]));
    this.edges.forEach((e) => (e.rev = key.get(`${e.b}>${e.a}`) ?? -1));
    // 생성 가중치: 길이 × 도로 등급
    this.cumW = [];
    let acc = 0;
    for (const e of this.edges) { acc += e.len * e.weight; this.cumW.push(acc); }
    this.totalW = acc;
  }

  randomEdge() {
    const r = Math.random() * this.totalW;
    let lo = 0, hi = this.cumW.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.cumW[m] < r) lo = m + 1; else hi = m; }
    return lo;
  }

  /** 다음 간선: 직진·큰길 선호, 유턴은 막다른 길일 때만 */
  nextEdge(eid) {
    const e = this.edges[eid];
    const outs = this.out[e.b].filter((o) => o !== e.rev);
    if (!outs.length) return e.rev >= 0 ? e.rev : -1;
    let sum = 0;
    const w = outs.map((o) => {
      const n = this.edges[o];
      const cos = e.dx * n.dx + e.dn * n.dn; // 1 = 직진
      const v = (0.25 + Math.max(cos, 0) ** 2 * 2) * (0.5 + n.weight);
      sum += v;
      return v;
    });
    let r = Math.random() * sum;
    for (let i = 0; i < outs.length; i++) if ((r -= w[i]) <= 0) return outs[i];
    return outs.at(-1);
  }
}

function carGeometries() {
  const body = new THREE.BoxGeometry(1.8, 0.7, 4.4).translate(0, 0.55, 0);
  const cabin = new THREE.BoxGeometry(1.6, 0.58, 2.3).translate(0, 1.19, -0.25);
  const sign = new THREE.BoxGeometry(0.7, 0.28, 0.25).translate(0, 1.62, -0.2); // 택시 지붕등
  const head = new THREE.BoxGeometry(1.5, 0.16, 0.06).translate(0, 0.7, 2.21); // 정면 = +z
  const tail = new THREE.BoxGeometry(1.5, 0.14, 0.06).translate(0, 0.75, -2.21);
  return { body, cabin, sign, head, tail };
}

export class Traffic {
  constructor({ roads, heightAt, bbox }) {
    this.heightAt = heightAt;
    this.graph = new DirectedGraph(roads, heightAt);
    this.group = new THREE.Group();
    const [w, s] = project([bbox[0], bbox[1]]), [e, n] = project([bbox[2], bbox[3]]);
    this.area = [w - 350, s - 350, e + 350, n + 350];

    const G = carGeometries();
    const inst = (geo, mat, shadow) => {
      const m = new THREE.InstancedMesh(geo, mat, MAX);
      m.count = 0;
      m.castShadow = shadow;
      m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(m);
      return m;
    };
    this.body = inst(G.body, new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.45 }), true);
    this.cabin = inst(G.cabin, new THREE.MeshStandardMaterial({ color: '#1a2129', roughness: 0.12, metalness: 0.7 }), true);
    this.sign = inst(G.sign, new THREE.MeshStandardMaterial({ color: '#fff6d8', emissive: '#ffd25a', emissiveIntensity: 0.3 }), false);
    this.headMat = new THREE.MeshStandardMaterial({ color: '#f3f6ff', emissive: '#fff4d6', emissiveIntensity: 0 });
    this.tailMat = new THREE.MeshStandardMaterial({ color: '#7a0d0d', emissive: '#ff2020', emissiveIntensity: 0 });
    this.head = inst(G.head, this.headMat, false);
    this.tail = inst(G.tail, this.tailMat, false);

    this.cars = [];
    this.onEdge = new Map(); // edgeId → Set<car>
    this.taxiRatio = 0.22;
    this.setCount(260);
  }

  inArea([e, n]) {
    const a = this.area;
    return e >= a[0] && e <= a[2] && n >= a[1] && n <= a[3];
  }

  spawn(car) {
    for (let tries = 0; tries < 30; tries++) {
      const eid = this.graph.randomEdge();
      const ed = this.graph.edges[eid];
      if (ed.tunnel || !this.inArea(this.graph.nodes[ed.a].p)) continue;
      this.leave(car);
      car.edge = eid;
      car.s = Math.random() * ed.len;
      car.next = this.graph.nextEdge(eid);
      car.v = ed.speed * car.drive * 0.6;
      car.yaw = Math.atan2(ed.dx, -ed.dn);
      this.enter(car);
      return;
    }
  }
  enter(car) {
    if (!this.onEdge.has(car.edge)) this.onEdge.set(car.edge, new Set());
    this.onEdge.get(car.edge).add(car);
  }
  leave(car) {
    if (car.edge != null) this.onEdge.get(car.edge)?.delete(car);
  }

  setCount(n) {
    n = Math.max(0, Math.min(MAX, Math.round(n)));
    const color = new THREE.Color();
    while (this.cars.length < n) {
      const i = this.cars.length;
      const taxi = Math.random() < this.taxiRatio;
      const car = { i, taxi, edge: null, s: 0, v: 0, yaw: 0, drive: 0.85 + Math.random() * 0.3 };
      this.body.setColorAt(i, color.set(taxi ? TAXI_COLORS[i % TAXI_COLORS.length] : CAR_COLORS[(i * 7) % CAR_COLORS.length]));
      this.cars.push(car);
      this.spawn(car);
    }
    while (this.cars.length > n) this.leave(this.cars.pop());
    this.body.instanceColor.needsUpdate = true;
    this.taxis = this.cars.filter((c) => c.taxi);
    for (const m of [this.body, this.cabin, this.head, this.tail]) m.count = this.cars.length;
    this.sign.count = this.taxis.length;
  }

  /** 같은 차로(현재·다음 간선)에서 앞차까지 거리 */
  gapAhead(car) {
    const G = this.graph;
    let best = Infinity;
    for (const o of this.onEdge.get(car.edge) ?? []) if (o !== car && o.s > car.s) best = Math.min(best, o.s - car.s);
    if (best === Infinity && car.next >= 0) {
      const rem = G.edges[car.edge].len - car.s;
      for (const o of this.onEdge.get(car.next) ?? []) best = Math.min(best, rem + o.s);
    }
    return best;
  }

  update(dt, night = 0) {
    if (!this.group.visible || !this.cars.length) return;
    const G = this.graph;
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), zero = new THREE.Vector3();
    const eul = new THREE.Euler(0, 0, 0, 'YXZ');
    let ti = 0;
    for (const car of this.cars) {
      if (car.edge == null) continue;
      let ed = G.edges[car.edge];
      // 속도: 제한속도 × 운전성향, 앞차 간격에 따라 감속
      const gap = this.gapAhead(car);
      let target = ed.speed * car.drive;
      if (gap < 30) target = Math.min(target, Math.max(0, (gap - 7) * 0.9));
      // 급커브 전 감속
      if (car.next >= 0 && ed.len - car.s < 15) {
        const nx = G.edges[car.next];
        const cos = ed.dx * nx.dx + ed.dn * nx.dn;
        if (cos < 0.5) target = Math.min(target, 4 + (cos + 1) * 4);
      }
      car.v += THREE.MathUtils.clamp(target - car.v, -8 * dt, 3 * dt);
      car.s += car.v * dt;

      // 간선 끝 → 다음 간선
      let guard = 0;
      while (car.s >= ed.len && guard++ < 5) {
        car.s -= ed.len;
        if (car.next < 0 || !this.inArea(G.nodes[ed.b].p)) { this.spawn(car); ed = G.edges[car.edge]; break; }
        this.leave(car);
        car.edge = car.next;
        this.enter(car);
        ed = G.edges[car.edge];
        car.next = G.nextEdge(car.edge);
      }

      // 위치: 간선 위 + 우측 차로 오프셋
      const A = G.nodes[ed.a], B = G.nodes[ed.b];
      const t = car.s / ed.len;
      const e = A.p[0] + (B.p[0] - A.p[0]) * t + ed.dn * ed.laneOff;
      const n = A.p[1] + (B.p[1] - A.p[1]) * t - ed.dx * ed.laneOff;
      let h, pitch = 0;
      if (ed.bridge || ed.tunnel) {
        h = A.h + (B.h - A.h) * t + (ed.bridge ? 0.5 : 0);
        pitch = Math.atan2(B.h - A.h, ed.len);
      } else {
        h = this.heightAt(e, n);
        const hf = this.heightAt(e + ed.dx * 2, n + ed.dn * 2), hb = this.heightAt(e - ed.dx * 2, n - ed.dn * 2);
        pitch = Math.atan2(hf - hb, 4);
      }
      // 방향: 부드럽게 회전
      const yawT = Math.atan2(ed.dx, -ed.dn);
      let d = yawT - car.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      car.yaw += d * (1 - Math.exp(-8 * dt));

      pos.set(e, h + LIFT, -n);
      eul.set(-pitch, car.yaw, 0);
      q.setFromEuler(eul);
      m4.compose(pos, q, ed.tunnel ? zero : one); // 터널 안은 숨김
      this.body.setMatrixAt(car.i, m4);
      this.cabin.setMatrixAt(car.i, m4);
      this.head.setMatrixAt(car.i, m4);
      this.tail.setMatrixAt(car.i, m4);
      if (car.taxi) this.sign.setMatrixAt(ti++, m4);
    }
    for (const m of [this.body, this.cabin, this.head, this.tail, this.sign]) m.instanceMatrix.needsUpdate = true;
    this.headMat.emissiveIntensity = night * 3;
    this.tailMat.emissiveIntensity = 0.3 + night * 2.5;
    this.sign.material.emissiveIntensity = 0.3 + night * 2;
  }
}
