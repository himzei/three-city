import * as THREE from 'three';
import { project } from './geo.js';

/**
 * 특정 건물의 도로 쪽 외벽을 실제 모습에 맞춰 그린 정면(파사드)으로 덮는다.
 *  - 사진을 그대로 붙이지 않고, 참고 사진의 구성(간판·기둥·유리문·커튼월)을 캔버스로 다시 그림
 *  - 1층: 어두운 기둥 3칸 + 유리 진열창 + 노란 출입문, 그 위 노란 간판
 *  - 2층 이상: 반사 유리 커튼월
 */
const PX = 120; // 1 m 당 픽셀
const FONT = '"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR","Nanum Gothic",sans-serif';

export const SHOP_1F = 4.3; // 1층(간판 포함) 높이 m
const SIGN_Y0 = 2.85, SIGN_Y1 = 4.2;

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** 유리면 (하늘·맞은편 건물이 비치는 느낌) */
function glass(ctx, x, y, w, h, tone = 0) {
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, tone ? '#3d4a52' : '#8fa3ad');
  g.addColorStop(0.55, tone ? '#2c363c' : '#5d6e76');
  g.addColorStop(1, tone ? '#20282d' : '#3c484e');
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  // 비스듬한 반사광
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.fillStyle = 'rgba(255,255,255,0.07)';
  for (let i = 0; i < 3; i++) {
    const sx = x + w * (0.15 + i * 0.33);
    ctx.beginPath();
    ctx.moveTo(sx, y); ctx.lineTo(sx + w * 0.1, y); ctx.lineTo(sx - h * 0.35 + w * 0.1, y + h); ctx.lineTo(sx - h * 0.35, y + h);
    ctx.fill();
  }
  ctx.restore();
}

/** 간판: 노란 바탕 + 빨강/검정 굵은 글씨 + 검정 전화번호 띠 */
function drawSign(ctx, x, y, w, h, shop) {
  ctx.fillStyle = '#1b1b1b';
  ctx.fillRect(x, y, w, h);
  const m = 0.05;
  ctx.fillStyle = '#f7d21b';
  ctx.fillRect(x + m, y + m, w - 2 * m, h - 2 * m);

  const cy = y + h * 0.46;
  const th = h * 0.62; // 글자 높이
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${th}px ${FONT}`;
  const wA = ctx.measureText(shop.nameA).width, wB = ctx.measureText(shop.nameB).width;
  const mascot = h * 0.9;
  const pillH = h * 0.56;
  ctx.font = `900 ${pillH * 0.8}px ${FONT}`;
  const pillW = ctx.measureText(shop.phone).width + pillH * 0.9;
  const total = mascot + wA + wB + pillW;
  const gap = Math.max(0.1, Math.min(0.6, (w - 0.5 - total) / 3));
  let s = Math.min(1, (w - 0.5) / (total + gap * 3)); // 벽이 좁으면 전체를 줄임
  ctx.save();
  ctx.translate(x + w / 2, 0);
  ctx.scale(s, 1);
  let cx = -(total + gap * 3) / 2;

  // 마스코트 (단순화한 캐릭터: 파란 머리 + 얼굴 + 파란 옷)
  const r = mascot * 0.3, mx = cx + mascot / 2, my = y + h * 0.4;
  ctx.fillStyle = '#2f62c9';
  roundRect(ctx, mx - r * 1.1, my + r * 0.7, r * 2.2, h * 0.3, r * 0.4); ctx.fill();
  ctx.beginPath(); ctx.arc(mx, my - r * 0.25, r * 1.08, Math.PI, 0); ctx.fill();
  ctx.fillStyle = '#ffd9b8';
  ctx.beginPath(); ctx.arc(mx, my, r, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#2f62c9';
  ctx.beginPath(); ctx.arc(mx, my - r * 0.35, r * 1.02, Math.PI * 1.05, Math.PI * 1.95); ctx.fill();
  ctx.fillStyle = '#222';
  ctx.beginPath(); ctx.arc(mx - r * 0.35, my + r * 0.05, r * 0.11, 0, Math.PI * 2); ctx.arc(mx + r * 0.35, my + r * 0.05, r * 0.11, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#b3402e'; ctx.lineWidth = r * 0.1;
  ctx.beginPath(); ctx.arc(mx, my + r * 0.25, r * 0.4, 0.15 * Math.PI, 0.85 * Math.PI); ctx.stroke();
  cx += mascot + gap;

  ctx.font = `900 ${th}px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#e0261c';
  ctx.fillText(shop.nameA, cx, cy);
  cx += wA;
  ctx.fillStyle = '#161616';
  ctx.fillText(shop.nameB, cx, cy);
  cx += wB + gap;

  ctx.fillStyle = '#1a1a1a';
  roundRect(ctx, cx, cy - pillH / 2, pillW, pillH, pillH * 0.22); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `900 ${pillH * 0.8}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.fillText(shop.phone, cx + pillW / 2, cy + pillH * 0.03);
  if (shop.sub) {
    ctx.fillStyle = '#3a3a3a';
    ctx.font = `600 ${h * 0.1}px ${FONT}`;
    ctx.fillText(shop.sub, cx + pillW / 2, y + h * 0.87);
  }
  ctx.restore();
}

/** 노란 출입문 (양쪽 여닫이, 가운데 유리) */
function drawDoor(ctx, x, y, w, h, shop) {
  const lw = w / 2;
  for (let i = 0; i < 2; i++) {
    const dx = x + i * lw;
    ctx.fillStyle = '#f2c81a';
    ctx.fillRect(dx, y, lw, h);
    glass(ctx, dx + lw * 0.16, y + h * 0.12, lw * 0.68, h * 0.45, 1);
    ctx.strokeStyle = '#fff6c8'; ctx.lineWidth = 0.025;
    roundRect(ctx, dx + lw * 0.16, y + h * 0.66, lw * 0.68, h * 0.24, 0.06); ctx.stroke();
    ctx.fillStyle = '#fff6c8';
    ctx.font = `800 ${h * 0.07}px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('친절상담', dx + lw / 2, y + h * 0.78);
    ctx.strokeStyle = '#8a6d00'; ctx.lineWidth = 0.02;
    ctx.strokeRect(dx, y, lw, h);
  }
  // 문 유리 위 상호
  ctx.fillStyle = '#f7d21b';
  ctx.font = `900 ${h * 0.085}px ${FONT}`;
  ctx.fillText(shop.nameA, x + lw * 0.5, y + h * 0.3);
  ctx.fillText(shop.nameB, x + lw * 0.5, y + h * 0.4);
  // 손잡이
  ctx.fillStyle = '#2a2a2a';
  ctx.fillRect(x + lw - 0.07, y + h * 0.45, 0.04, h * 0.14);
  ctx.fillRect(x + lw + 0.03, y + h * 0.45, 0.04, h * 0.14);
}

function drawFacade(ctx, W, H, shop) {
  // 좌표: 미터, 원점 = 벽 왼쪽 아래 (y 위쪽)
  ctx.save();
  ctx.scale(PX, PX);
  ctx.translate(0, H);
  ctx.scale(1, -1);
  const up = (fn) => { ctx.save(); ctx.scale(1, -1); fn(); ctx.restore(); }; // 글자·그라디언트용: y 아래쪽 좌표
  const box = (x, y0, w, h, fn) => up(() => fn(x, -(y0 + h), w, h));

  // ── 2층 이상: 반사 유리 커튼월
  if (H > SHOP_1F) {
    const ch = H - SHOP_1F;
    box(0, SHOP_1F, W, ch, (x, y, w, h) => {
      const g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, '#7f97a6'); g.addColorStop(0.5, '#56707f'); g.addColorStop(1, '#3a4d58');
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);
      // 맞은편 아파트가 비친 모습
      let sx = 0.4, k = 0;
      while (sx < w - 1) {
        const bw = 1.6 + ((k * 37) % 10) * 0.16, bh = h * (0.5 + ((k * 53) % 10) * 0.045);
        ctx.fillStyle = 'rgba(214,220,218,0.26)';
        ctx.fillRect(x + sx, y + h - bh, bw, bh);
        ctx.fillStyle = 'rgba(40,52,60,0.35)';
        for (let wy = y + h - bh + 0.25; wy < y + h - 0.15; wy += 0.42)
          for (let wx = x + sx + 0.18; wx < x + sx + bw - 0.2; wx += 0.45) ctx.fillRect(wx, wy, 0.26, 0.2);
        sx += bw + 0.7 + ((k * 29) % 10) * 0.12; k++;
      }
    });
    // 멀리언 (세로 1.5 m, 가로 층마다)
    ctx.fillStyle = '#26313a';
    const nx = Math.max(2, Math.round(W / 1.5));
    for (let i = 0; i <= nx; i++) ctx.fillRect((W * i) / nx - 0.035, SHOP_1F, 0.07, ch);
    const ny = Math.max(1, Math.round(ch / 1.45));
    for (let j = 0; j <= ny; j++) ctx.fillRect(0, SHOP_1F + (ch * j) / ny - 0.035, W, 0.07);
    ctx.fillStyle = '#39444c';
    ctx.fillRect(0, H - 0.3, W, 0.3); // 옥상 두겁
  }

  // ── 1층 바탕 (어두운 금속 패널)
  ctx.fillStyle = '#2b2d30';
  ctx.fillRect(0, 0, W, SHOP_1F);
  ctx.fillStyle = '#3b3d40';
  ctx.fillRect(0, 0, W, 0.32); // 기단
  ctx.fillStyle = '#55585b';
  ctx.fillRect(W * 0.44, 0, W * 0.16, 0.14); // 출입 계단

  // 3칸: 기둥 4개 사이
  const colW = Math.min(0.5, W * 0.04);
  const y0 = 0.32, y1 = SIGN_Y0 - 0.12;
  const bayW = (W - colW * 4) / 3;
  const bayX = (i) => colW + i * (bayW + colW);

  // 왼쪽 칸: 진열창 2장 + 노란 띠
  for (let k = 0; k < 2; k++) {
    const x = bayX(0) + k * (bayW / 2);
    box(x + 0.05, y0 + 0.28, bayW / 2 - 0.1, y1 - y0 - 0.28, (bx, by, bw, bh) => glass(ctx, bx, by, bw, bh));
    ctx.fillStyle = '#f2c81a';
    ctx.fillRect(x + 0.05, y0 + 0.28, bayW / 2 - 0.1, 0.07);
    ctx.fillRect(x + 0.05, y1 - 0.4, bayW / 2 - 0.1, 0.05);
    ctx.fillStyle = '#e9e6dc';
    ctx.fillRect(x + 0.05, y0, bayW / 2 - 0.1, 0.24);
  }
  // 세로 입간판
  box(bayX(0) + 0.08, y0 + 0.3, 0.42, 1.75, (bx, by, bw, bh) => {
    ctx.fillStyle = '#151515'; ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = '#f7d21b';
    ctx.font = `900 ${bw * 0.5}px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    [...'매물접수중'].forEach((c, i) => ctx.fillText(c, bx + bw / 2, by + bh * (0.12 + i * 0.19)));
  });

  // 가운데 칸: 진열창 + 노란 출입문
  const mx = bayX(1);
  const doorW = Math.min(1.9, bayW * 0.52);
  box(mx + 0.05, y0 + 0.28, bayW - doorW - 0.1, y1 - y0 - 0.28, (bx, by, bw, bh) => glass(ctx, bx, by, bw, bh));
  ctx.fillStyle = '#f2c81a';
  ctx.fillRect(mx + 0.05, y0 + 0.28, bayW - doorW - 0.1, 0.07);
  ctx.fillStyle = '#e9e6dc';
  ctx.fillRect(mx + 0.05, y0, bayW - doorW - 0.1, 0.24);
  box(mx + 0.05, y1 - 0.34, bayW - 0.1, 0.3, (bx, by, bw, bh) => { ctx.fillStyle = '#f4f1e6'; ctx.fillRect(bx, by, bw, bh); }); // 문 위 밝은 띠
  box(mx + bayW - doorW, y0, doorW - 0.05, y1 - y0 - 0.4, (bx, by, bw, bh) => drawDoor(ctx, bx, by, bw, bh, shop));

  // 오른쪽 칸: 짙은 유리문 + 반투명 창
  const rx = bayX(2);
  box(rx + 0.05, y0, bayW * 0.42, y1 - y0 - 0.3, (bx, by, bw, bh) => {
    glass(ctx, bx, by, bw, bh, 1);
    ctx.fillStyle = '#1c2125'; ctx.fillRect(bx + bw / 2 - 0.02, by, 0.04, bh);
    ctx.fillStyle = '#9aa0a4'; ctx.fillRect(bx + bw / 2 - 0.1, by + bh * 0.45, 0.04, bh * 0.14);
  });
  box(rx + bayW * 0.46, y0, bayW * 0.54 - 0.05, y1 - y0 - 0.3, (bx, by, bw, bh) => {
    const g = ctx.createLinearGradient(0, by, 0, by + bh);
    g.addColorStop(0, '#aeb9bd'); g.addColorStop(1, '#7d8a8f');
    ctx.fillStyle = g; ctx.fillRect(bx, by, bw, bh);
    // 붉은 재생 버튼 스티커
    const pw = Math.min(0.55, bw * 0.3), ph = pw * 0.7, px = bx + bw * 0.62, py = by + bh * 0.3;
    ctx.fillStyle = '#d62a23'; roundRect(ctx, px, py, pw, ph, ph * 0.22); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.moveTo(px + pw * 0.4, py + ph * 0.28); ctx.lineTo(px + pw * 0.68, py + ph * 0.5); ctx.lineTo(px + pw * 0.4, py + ph * 0.72); ctx.fill();
  });
  box(rx + 0.05, y1 - 0.26, bayW - 0.1, 0.22, (bx, by, bw, bh) => glass(ctx, bx, by, bw, bh));

  // 기둥 (어두운 금속, 세로 홈)
  for (let i = 0; i < 4; i++) {
    const x = i * (bayW + colW);
    ctx.fillStyle = '#2f3134'; ctx.fillRect(x, 0.14, colW, SIGN_Y0 - 0.14);
    ctx.fillStyle = '#1d1f21'; ctx.fillRect(x + colW * 0.47, 0.14, colW * 0.06, SIGN_Y0 - 0.14);
  }
  // 간판
  box(0.15, SIGN_Y0, W - 0.3, SIGN_Y1 - SIGN_Y0, (bx, by, bw, bh) => drawSign(ctx, bx, by, bw, bh, shop));
  ctx.restore();
}

/** 다각형에서 도로를 향한 가장 긴 벽 */
function frontEdge(pts, toRoad) {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const ccw = area > 0;
  let best = null;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (len < 3) continue;
    const n = ccw ? [dy / len, -dx / len] : [-dy / len, dx / len]; // 바깥쪽 법선
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const r = toRoad(mid);
    const rl = Math.hypot(r[0], r[1]) || 1;
    const score = len * Math.max(0, (n[0] * r[0] + n[1] * r[1]) / rl);
    if (!best || score > best.score) best = { a, b, n, len, score };
  }
  return best;
}

/**
 * @param lonlat   건물 위치
 * @param colliders buildBuildings 의 colliders ({ pts:[east,north][], top })
 * @param roads    roads.json (GeoJSON)
 */
export function createStorefront({ lonlat, colliders, roads, heightAt, shop }) {
  const [e0, n0] = project(lonlat);
  // 가장 가까운 건물
  let col = null, bd = Infinity;
  for (const c of colliders) {
    let cx = 0, cy = 0;
    for (const p of c.pts) { cx += p[0]; cy += p[1]; }
    const d = Math.hypot(cx / c.pts.length - e0, cy / c.pts.length - n0);
    if (d < bd) { bd = d; col = c; }
  }
  if (!col || bd > 40) return null;

  // 가장 가까운 도로 지점 (차도만)
  const segs = [];
  for (const f of roads.features) {
    if (/footway|path|steps|cycleway|pedestrian/.test(f.properties.kind)) continue;
    const cs = f.geometry.coordinates.map(project);
    for (let i = 0; i < cs.length - 1; i++) {
      if (Math.hypot(cs[i][0] - e0, cs[i][1] - n0) < 150) segs.push([cs[i], cs[i + 1], f.properties.width || 6]);
    }
  }
  const toRoad = (p) => {
    let best = [1, 0], d2 = Infinity;
    for (const [a, b, w] of segs) {
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      const q = [a[0] + dx * t - p[0], a[1] + dy * t - p[1]];
      const d = (q[0] * q[0] + q[1] * q[1]) / (w * w); // 넓은 길 우선
      if (d < d2) { d2 = d; best = q; }
    }
    return best;
  };
  const edge = frontEdge(col.pts, toRoad);
  if (!edge) return null;

  const W = edge.len;
  const ga = heightAt(edge.a[0], edge.a[1]), gb = heightAt(edge.b[0], edge.b[1]);
  const ground = Math.max(ga, gb); // 높은 쪽 지면에 1층 바닥을 맞춤
  const H = Math.max(SHOP_1F, col.top - ground);

  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 4096 / (W * PX));
  canvas.width = Math.round(W * PX * scale);
  canvas.height = Math.round(H * PX * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  drawFacade(ctx, W, H, shop);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16;

  // 장면 좌표 (x=east, z=-north). 바깥에서 볼 때 왼쪽→오른쪽
  const N = new THREE.Vector3(edge.n[0], 0, -edge.n[1]);
  const right = new THREE.Vector3(0, 1, 0).cross(N);
  let A = new THREE.Vector3(edge.a[0], 0, -edge.a[1]), B = new THREE.Vector3(edge.b[0], 0, -edge.b[1]);
  if (B.clone().sub(A).dot(right) < 0) [A, B] = [B, A];

  const quad = (L, R, yb, yt, out, u0, u1, v0, v1) => {
    const o = N.clone().multiplyScalar(out);
    const g = new THREE.BufferGeometry();
    const p = [L, R, R, L].map((v, i) => [v.x + o.x, i < 2 ? yb : yt, v.z + o.z]).flat();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute([N, N, N, N].flatMap((v) => [v.x, v.y, v.z]), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([u0, v0, u1, v0, u1, v1, u0, v1], 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    return g;
  };

  const mat = new THREE.MeshStandardMaterial({
    map: tex, roughness: 0.55, metalness: 0.05,
    emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: 0,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const group = new THREE.Group();
  group.name = 'storefront';
  const yBottom = Math.min(ga, gb) - 0.3;
  const wall = new THREE.Mesh(quad(A, B, ground, ground + H, 0.06, 0, 1, 0, 1), mat);
  wall.receiveShadow = true;
  group.add(wall);
  // 지면이 기운 쪽의 기초
  if (ground - yBottom > 0.05) {
    const base = new THREE.Mesh(quad(A, B, yBottom, ground, 0.06, 0, 1, 0, 0.001), new THREE.MeshStandardMaterial({ color: '#3b3d40', roughness: 0.9 }));
    group.add(base);
  }

  // 돌출 간판 (두께 0.22 m 상자 + 앞면에 간판 그림)
  const dir = B.clone().sub(A).normalize();
  const sL = A.clone().addScaledVector(dir, 0.15), sR = B.clone().addScaledVector(dir, -0.15);
  const depth = 0.22;
  const boxGeo = new THREE.BoxGeometry(W - 0.3, SIGN_Y1 - SIGN_Y0, depth);
  const body = new THREE.Mesh(boxGeo, new THREE.MeshStandardMaterial({ color: '#1b1b1b', roughness: 0.6 }));
  body.position.copy(A).add(B).multiplyScalar(0.5).addScaledVector(N, 0.06 + depth / 2);
  body.position.y = ground + (SIGN_Y0 + SIGN_Y1) / 2;
  body.rotation.y = Math.atan2(N.x, N.z);
  body.castShadow = true;
  const face = new THREE.Mesh(
    quad(sL, sR, ground + SIGN_Y0, ground + SIGN_Y1, 0.06 + depth + 0.01, 0.15 / W, 1 - 0.15 / W, SIGN_Y0 / H, SIGN_Y1 / H),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: 0.05 }),
  );
  group.add(body, face);

  return {
    group,
    width: W,
    height: H,
    center: A.clone().add(B).multiplyScalar(0.5).setY(ground + 1.6),
    normal: N,
    /** 건물 정면 앞(벽 폭 + 여유 6 m, 바깥으로 depth m)인가 — 가로수·가로등을 비울 때 사용 */
    inFront(e, n, depth = 16) {
      const px = e - A.x, pz = -n - A.z;
      const along = px * dir.x + pz * dir.z, out = px * N.x + pz * N.z;
      return along > -6 && along < W + 6 && out > -1 && out < depth;
    },
    /** 밤에는 간판·진열창이 빛남 */
    update(night) {
      mat.emissiveIntensity = 0.12 * night;
      face.material.emissiveIntensity = 0.05 + 0.85 * night;
    },
  };
}
