import { project, unproject } from './geo.js';

/**
 * 버스 모의 운행 (실시간 위치를 받을 수 없을 때)
 *
 *  - 노선마다 황금동 안 경유 정류소를 진행 방향 순으로 정렬하고, 앞뒤로 900 m 연장해 도로망으로 연결
 *  - 양방향으로 약 3 km 간격 운행 (노선·방향마다 대개 1대), 최고 40 km/h, 정류소마다 12초 정차
 *  - 5초마다 실시간 응답과 같은 형식의 위치 목록을 만들어 BusLayer.apply 로 넘김 → 같은 애니메이션·라벨·따라가기
 */
const V_MAX = 11, ACC = 1.0, DEC = 1.2, DWELL = 12, HEADWAY = 3000, TICK = 5;

const cumulative = (path) => {
  const c = [0];
  for (let i = 1; i < path.length; i++) c.push(c[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  return c;
};

export class BusSim {
  constructor({ layer, bus }) {
    this.layer = layer;
    this.lines = [];
    this.running = false;
    const g = layer.graph;
    const nearestNode = (pt, maxD = 400) => {
      const s = g.snap(pt, 80);
      if (s) return s;
      let best = -1, bd = maxD * maxD;
      g.nodes.forEach(([x, y], i) => {
        const d = (x - pt[0]) ** 2 + (y - pt[1]) ** 2;
        if (d < bd && g.adj[i].length) { bd = d; best = i; }
      });
      return best < 0 ? null : g.snap(g.nodes[best], 5);
    };

    for (const r of bus.routes) {
      const stops = bus.stops.filter((s) => s.routes?.includes(r.id)).map((s) => ({ ...s, p: project([s.lon, s.lat]) }));
      if (!stops.length) continue;
      // 진행 축: 정류소가 여럿이면 주성분, 하나면 가까운 도로 방향
      const mx = stops.reduce((a, s) => a + s.p[0], 0) / stops.length, my = stops.reduce((a, s) => a + s.p[1], 0) / stops.length;
      let ax = 1, ay = 0;
      if (stops.length >= 2) {
        let sxx = 0, sxy = 0, syy = 0;
        for (const s of stops) { const dx = s.p[0] - mx, dy = s.p[1] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
        const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
        ax = Math.cos(th); ay = Math.sin(th);
      } else {
        const sn = g.snap(stops[0].p, 80);
        if (sn) { const [x0, y0] = g.nodes[sn.a], [x1, y1] = g.nodes[sn.b]; const l = Math.hypot(x1 - x0, y1 - y0) || 1; ax = (x1 - x0) / l; ay = (y1 - y0) / l; }
      }
      stops.sort((a, b) => (a.p[0] - mx) * ax + (a.p[1] - my) * ay - ((b.p[0] - mx) * ax + (b.p[1] - my) * ay));
      const first = stops[0].p, last = stops[stops.length - 1].p;
      const wps = [nearestNode([first[0] - ax * 900, first[1] - ay * 900]), ...stops.map((s) => g.snap(s.p, 80)), nearestNode([last[0] + ax * 900, last[1] + ay * 900])].filter(Boolean);
      if (wps.length < 2) continue;
      let path = [wps[0].p];
      for (let i = 1; i < wps.length; i++) {
        const seg = g.route(wps[i - 1], wps[i], 3000) ?? [wps[i - 1].p, wps[i].p];
        path = path.concat(seg.slice(1));
      }
      const cum = cumulative(path);
      const len = cum.at(-1);
      if (len < 200) continue;
      // 정류소 위치 (경로 위 거리)
      const stopAt = (pts, c) => stops.map((s) => {
        let best = 0, bd = Infinity;
        pts.forEach((q, i) => { const d = (q[0] - s.p[0]) ** 2 + (q[1] - s.p[1]) ** 2; if (d < bd) { bd = d; best = i; } });
        return { s: c[best], name: s.name };
      }).sort((a, b) => a.s - b.s);
      const back = [...path].reverse();
      const cumB = cumulative(back);
      for (const [pts, c, dir] of [[path, cum, 0], [back, cumB, 1]]) {
        const line = { route: r, pts, cum: c, len, stops: stopAt(pts, c), buses: [] };
        const n = len > HEADWAY * 2 ? 2 : 1; // 실시간 운행 대수(황금동 30~40대)와 비슷하게
        for (let k = 0; k < n; k++) line.buses.push({ vehicle: `모의-${r.no}-${dir}${k}`, s: ((k + 0.3 + dir * 0.5) / n) * len, v: V_MAX * 0.7, dwell: 0 });
        this.lines.push(line);
      }
    }
    this.count = this.lines.reduce((a, l) => a + l.buses.length, 0);
  }

  pointAt(line, s) {
    const { pts, cum } = line;
    let i = 1;
    while (i < cum.length - 1 && cum[i] < s) i++;
    const t = Math.min(1, Math.max(0, (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1)));
    return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
  }

  step(dt) {
    for (const line of this.lines)
      for (const b of line.buses) {
        if (b.dwell > 0) { b.dwell -= dt; continue; }
        const next = line.stops.find((st) => st.s > b.s + 0.5);
        const ds = next ? next.s - b.s : Infinity;
        const cap = Math.min(V_MAX, Math.sqrt(2 * DEC * Math.max(0, ds)));
        b.v = b.v < cap ? Math.min(cap, b.v + ACC * dt) : Math.max(cap, b.v - DEC * 2 * dt);
        const move = Math.max(b.v, ds < 4 ? 0.6 : 0) * dt;
        if (move >= ds) { b.s += ds; b.v = 0; b.dwell = DWELL; b.node = next.name; }
        else b.s += move;
        if (b.s >= line.len) { b.s = 0; b.v = V_MAX * 0.6; } // 노선 끝(범위 밖) → 처음으로
      }
  }

  /** 실시간 응답(/api/bus) 과 같은 모양의 목록 */
  snapshot() {
    const list = [];
    for (const line of this.lines)
      for (const b of line.buses) {
        const [lon, lat] = unproject(this.pointAt(line, b.s));
        list.push({ routeId: line.route.id, vehicle: b.vehicle, lon, lat, node: b.node ?? '', nodeId: null });
      }
    return list;
  }

  tick() {
    for (let t = 0; t < TICK; t += 0.25) this.step(0.25);
    this.layer.interval = TICK;
    this.layer.apply(this.snapshot());
    const shown = [...this.layer.buses.values()].filter((b) => !b.leaving).length;
    this.layer.status = `모의 운행 (실시간 위치 없음) · 황금동 ${shown}대`;
    this.layer.onStatus(this.layer.status);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.tick();
    this.timer = setInterval(() => this.tick(), TICK * 1000);
  }

  stop() {
    this.running = false;
    clearInterval(this.timer);
  }
}
