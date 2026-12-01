import * as THREE from 'three';
import { project } from './geo.js';

/**
 * 건물 이름 라벨 (HTML 오버레이)
 *  - 건물 자체 이름 (숫자면 "103동", 속한 단지/학교 이름을 보조 줄로)
 *  - 이름 없는 건물은 내부 장소(POI) 이름 (예: 마트·병원·은행)
 *  - 단지·학교 구역 라벨은 멀리서, 건물 라벨은 가까이서
 *  - 화면에서 겹치는 라벨은 가까운 것 우선으로 숨김
 */
const pointInPoly = ([x, y], pts) => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[j];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
};
const areaOf = (pts) => {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  return Math.abs(a) / 2;
};
const centroid = (pts) => {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const f = pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
    a += f; cx += (pts[j][0] + pts[i][0]) * f; cy += (pts[j][1] + pts[i][1]) * f;
  }
  if (Math.abs(a) < 1e-6) return pts.reduce((s, p) => [s[0] + p[0] / pts.length, s[1] + p[1] / pts.length], [0, 0]);
  return [cx / (3 * a), cy / (3 * a)];
};
const GENERIC = /^(강당|급식실|체육관|본관|별관|신관|후관|기숙사|도서관|관리동|경비실|상가|주차장)/;

export class BuildingLabels {
  constructor({ ranges, colliders, places, heightAt, queryColliders }) {
    this.items = [];
    this.root = document.createElement('div');
    this.root.className = 'bld-labels';
    document.body.appendChild(this.root);
    this.maxBuildingDist = 900;
    this.isOccluded = null; // (item) => boolean, 외부에서 주입 (건물·지형 가림 판정)
    this.maxCount = 70;

    // 건물별 대표 외곽 (가장 큰 폴리곤) + 전체 바닥면적
    const anchor = new Map();
    const footprint = new Map();
    for (const c of colliders) {
      const a = areaOf(c.pts);
      footprint.set(c.bi, (footprint.get(c.bi) ?? 0) + a);
      const cur = anchor.get(c.bi);
      if (!cur || a > cur.area) anchor.set(c.bi, { pts: c.pts, top: c.top, area: a });
    }
    this.info = new Map(); // bi → 상세 패널용 정보

    // 구역 (단지·학교)
    const areas = (places?.areas ?? []).map((ar) => {
      const pts = ar.ring.map(project);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      return { ...ar, pts, box: [x0, y0, x1, y1], area: areaOf(pts), maxTop: -Infinity };
    }).sort((a, b) => a.area - b.area); // 작은 구역 우선 (단지 안 학교 등)
    const areaAt = (p) => areas.find((a) => p[0] >= a.box[0] && p[0] <= a.box[2] && p[1] >= a.box[1] && p[1] <= a.box[3] && pointInPoly(p, a.pts));

    // 장소(POI) → 포함하는 건물
    const poiByBuilding = new Map();
    for (const poi of places?.pois ?? []) {
      const p = project([poi.lon, poi.lat]);
      const hit = queryColliders(p[0], p[1]).find((c) => pointInPoly(p, c.pts));
      if (!hit) continue;
      if (!poiByBuilding.has(hit.bi)) poiByBuilding.set(hit.bi, []);
      poiByBuilding.get(hit.bi).push(poi.name);
    }

    // 건물 라벨
    for (const [bi, an] of anchor) {
      const props = ranges[bi]?.props;
      if (!props) continue;
      const c = centroid(an.pts);
      const area = areaAt(c);
      if (area) area.maxTop = Math.max(area.maxTop, an.top);
      const name = String(props.name ?? '').trim();
      let dong = String(props.dong ?? '').trim();
      if (/^(주건축물|부속건축물|제?\d+동?$)/.test(dong) && !/^\d+동$/.test(dong)) dong = /^\d+$/.test(dong) ? dong : ''; // 의미 없는 동명 제거
      let main = '', sub = '';
      if (/^\d+(-\d+)?$/.test(name)) { main = `${name}동`; sub = area?.name ?? ''; }
      else if (/^[\dA-Za-z-]+동$/.test(name)) { main = name; sub = area?.name ?? ''; }
      else if (name) {
        main = dong && !name.includes(dong) ? `${name} ${dong}` : name;
        if (area && !name.includes(area.name) && (GENERIC.test(name) || name.length <= 4)) sub = area.name;
      } else if (dong) { main = /^\d+$/.test(dong) ? `${dong}동` : dong; sub = area?.name ?? ''; }
      else if (poiByBuilding.has(bi)) {
        const list = [...new Set(poiByBuilding.get(bi))];
        main = list[0] + (list.length > 1 ? ` 외 ${list.length - 1}` : '');
      }
      this.info.set(bi, {
        main, sub, area: area ? { name: area.name, kind: area.kind } : null,
        pois: [...new Set(poiByBuilding.get(bi) ?? [])], centroid: c, top: an.top, footprint: footprint.get(bi) ?? an.area,
      });
      if (!main) continue;
      this.add({ kind: 'bld', bi, main, sub, pos: new THREE.Vector3(c[0], an.top + 2.5, -c[1]), prio: 0 });
    }

    // 구역 라벨 (단지·학교 이름)
    for (const a of areas) {
      const c = centroid(a.pts);
      const ground = heightAt(c[0], c[1]);
      const top = Number.isFinite(a.maxTop) ? a.maxTop : ground;
      this.add({ kind: a.kind === 'complex' ? 'complex' : 'school', areaName: a.name, main: a.name, sub: '', pos: new THREE.Vector3(c[0], top + 18, -c[1]), prio: 1, area: a.area });
    }
    this.count = { buildings: this.items.filter((i) => i.kind === 'bld').length, areas: areas.length };
  }

  add(item) {
    const el = document.createElement('div');
    el.className = `bl bl-${item.kind}`;
    el.innerHTML = `<b></b>${item.sub ? '<small></small>' : ''}`;
    el.querySelector('b').textContent = item.main;
    if (item.sub) el.querySelector('small').textContent = item.sub;
    el.style.display = 'none';
    this.root.appendChild(el);
    this.items.push({ ...item, el, w: 0, h: 0, shown: false });
  }

  set visible(v) { this.root.style.display = v ? '' : 'none'; this._visible = v; }
  get visible() { return this._visible !== false; }

  update(camera) {
    if (!this.visible) return;
    const W = innerWidth, H = innerHeight;
    const v = new THREE.Vector3();
    const cand = [];
    for (const it of this.items) {
      const d = camera.position.distanceTo(it.pos);
      let ok = false;
      if (it.kind === 'bld') ok = d < this.maxBuildingDist;
      else ok = d > 220 && d < 6000; // 구역 라벨: 멀리서
      if (ok) {
        v.copy(it.pos).project(camera);
        ok = v.z < 1 && v.x > -1.05 && v.x < 1.05 && v.y > -1.05 && v.y < 1.05;
      }
      if (!ok) { if (it.shown) { it.el.style.display = 'none'; it.shown = false; } continue; }
      // 우선순위: 구역 라벨은 멀수록 유리, 건물 라벨은 가까울수록 유리
      const score = it.kind === 'bld' ? d : d * 0.35 - Math.sqrt(it.area ?? 0) * 0.5;
      cand.push({ it, x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H, score, d });
    }
    cand.sort((a, b) => a.score - b.score);
    const placed = [];
    let n = 0;
    for (const c of cand) {
      const it = c.it;
      const w = it.w || it.main.length * 8 + 16, h = it.h || (it.sub ? 34 : 22);
      const r = [c.x - w / 2 - 3, c.y - h - 3, c.x + w / 2 + 3, c.y + 3];
      const clash = n >= this.maxCount || placed.some((p) => r[0] < p[2] && r[2] > p[0] && r[1] < p[3] && r[3] > p[1]);
      // 가림 판정 (결과를 150ms 캐시, 라벨마다 시점을 흩뜨려 프레임 부하 분산)
      let hidden = clash;
      if (!hidden && this.isOccluded) {
        const now = performance.now();
        if (!it.occAt || now - it.occAt > 150) {
          it.occ = this.isOccluded(it);
          it.occAt = now - Math.random() * 50;
        }
        hidden = it.occ;
      }
      if (hidden) { if (it.shown) { it.el.style.display = 'none'; it.shown = false; } continue; }
      placed.push(r);
      n++;
      if (!it.shown) {
        it.el.style.display = '';
        it.shown = true;
        if (!it.w) { it.w = it.el.offsetWidth; it.h = it.el.offsetHeight; }
      }
      it.el.style.transform = `translate(${(c.x - it.w / 2).toFixed(1)}px, ${(c.y - it.h).toFixed(1)}px)`;
      it.el.style.opacity = it.kind === 'bld' ? Math.min(1, (this.maxBuildingDist - c.d) / 200).toFixed(2) : '1';
    }
  }
}
