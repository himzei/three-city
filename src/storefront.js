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

const BOOTH_GREEN = '#0aa84f';

/** 증명사진 24 매장 유리면 (x, y = 왼쪽 위, y 아래쪽 좌표, 단위 m) */
function drawPhotoBooth(ctx, x, y, w, h) {
  const fr = 0.06; // 스테인리스 틀
  ctx.fillStyle = '#b9bdc0'; ctx.fillRect(x, y, w, h);
  const ix = x + fr, iy = y + fr, iw = w - 2 * fr, ih = h - 2 * fr;
  // 밝은 실내: 흰 벽 · 타일 바닥 · 천장 조명
  let g = ctx.createLinearGradient(0, iy, 0, iy + ih);
  g.addColorStop(0, '#f4efe4'); g.addColorStop(0.62, '#e9e2d5'); g.addColorStop(0.63, '#d8d2c6'); g.addColorStop(1, '#c9c3b7');
  ctx.fillStyle = g; ctx.fillRect(ix, iy, iw, ih);
  ctx.strokeStyle = 'rgba(120,112,100,0.25)'; ctx.lineWidth = 0.01;
  for (let k = 1; k < 6; k++) { ctx.beginPath(); ctx.moveTo(ix + (iw * k) / 6, iy + ih * 0.63); ctx.lineTo(ix + (iw * (k - 0.5)) / 6, iy + ih); ctx.stroke(); }
  ctx.fillStyle = '#fffbe8';
  for (let k = 0; k < 5; k++) { ctx.beginPath(); ctx.ellipse(ix + iw * (0.15 + k * 0.18), iy + ih * 0.27, 0.07, 0.025, 0, 0, Math.PI * 2); ctx.fill(); }
  ctx.fillStyle = '#4b4b4d'; ctx.fillRect(ix + iw * 0.2, iy + ih * 0.38, iw * 0.12, ih * 0.27); // 촬영 부스 커튼
  ctx.fillStyle = '#f7f7f5'; ctx.fillRect(ix + iw * 0.62, iy + ih * 0.42, iw * 0.08, ih * 0.24); // 키오스크
  ctx.fillStyle = '#2d3a44'; ctx.fillRect(ix + iw * 0.63, iy + ih * 0.44, iw * 0.06, ih * 0.06);

  // 문 · 고정창 구획 (왼쪽 문 38% · 가운데 22% · 오른쪽 40%), 위쪽 가로대
  const c1 = ix + iw * 0.38, c2 = ix + iw * 0.6, tr = iy + ih * 0.2;
  const L = { x: ix, w: c1 - ix }, M = { x: c1, w: c2 - c1 }, R = { x: c2, w: ix + iw - c2 };
  // 시트지: 초록·검정 아치
  const archDown = (ax, aw, top, hh, col) => { // 위에서 내려오는 아치 (아래가 둥근)
    ctx.fillStyle = col; ctx.beginPath();
    ctx.moveTo(ax, top); ctx.lineTo(ax + aw, top); ctx.lineTo(ax + aw, top + hh - aw / 2);
    ctx.arc(ax + aw / 2, top + hh - aw / 2, aw / 2, 0, Math.PI); ctx.closePath(); ctx.fill();
  };
  const archUp = (ax, aw, bottom, hh, col) => { // 아래에서 올라오는 아치 (위가 둥근)
    ctx.fillStyle = col; ctx.beginPath();
    ctx.moveTo(ax, bottom); ctx.lineTo(ax, bottom - hh + aw / 2);
    ctx.arc(ax + aw / 2, bottom - hh + aw / 2, aw / 2, Math.PI, 0); ctx.lineTo(ax + aw, bottom); ctx.closePath(); ctx.fill();
  };
  const bot = iy + ih;
  archDown(L.x + L.w * 0.1, L.w * 0.34, tr, ih * 0.27, BOOTH_GREEN);
  archDown(L.x + L.w * 0.44, L.w * 0.34, tr, ih * 0.27, '#111');
  archUp(L.x + L.w * 0.66, L.w * 0.34, tr + ih * 0.27, ih * 0.18, BOOTH_GREEN);
  archUp(M.x, M.w * 0.35, bot, ih * 0.42, '#111');
  archUp(M.x + M.w * 0.3, M.w * 0.7, bot, ih * 0.42, BOOTH_GREEN);
  archUp(R.x + R.w * 0.1, R.w * 0.3, bot, ih * 0.48, BOOTH_GREEN);
  archUp(R.x + R.w * 0.4, R.w * 0.3, bot, ih * 0.48, '#111');
  archUp(R.x + R.w * 0.7, R.w * 0.3, bot, ih * 0.48, BOOTH_GREEN);
  // 링 · 점 세 개
  ctx.strokeStyle = BOOTH_GREEN; ctx.lineWidth = 0.05;
  ctx.beginPath(); ctx.arc(L.x + L.w * 0.12, iy + ih * 0.8, 0.09, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = BOOTH_GREEN;
  for (let k = 0; k < 3; k++) { ctx.beginPath(); ctx.arc(R.x + R.w * (0.66 + k * 0.1), iy + ih * 0.36, 0.05, 0, Math.PI * 2); ctx.fill(); }
  // 흰 글씨
  ctx.fillStyle = '#ffffff'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.font = `700 ${ih * 0.075}px ${FONT}`;
  ['증명', '여권', '사진'].forEach((t, k) => ctx.fillText(t, R.x + R.w * 0.12, iy + ih * (0.27 + k * 0.085)));
  ['가격', '만원'].forEach((t, k) => ctx.fillText(t, R.x + R.w * 0.12, iy + ih * (0.56 + k * 0.085)));
  ctx.font = `700 ${ih * 0.032}px ${FONT}`;
  ctx.fillText('증명사진24', L.x + L.w * 0.15, iy + ih * 0.6);
  // 유리 반사 · 문틀 · 손잡이 · 가로대
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  for (const p of [L, M, R]) { ctx.beginPath(); ctx.moveTo(p.x + p.w * 0.2, iy); ctx.lineTo(p.x + p.w * 0.38, iy); ctx.lineTo(p.x + p.w * 0.08, bot); ctx.lineTo(p.x - p.w * 0.1, bot); ctx.fill(); }
  ctx.fillStyle = '#9ea3a6';
  for (const cx of [c1, c2]) ctx.fillRect(cx - 0.03, iy, 0.06, ih);
  ctx.fillStyle = '#2a2b2d'; ctx.fillRect(ix, tr - 0.05, iw, 0.08);
  ctx.fillStyle = '#1a1a1a'; ctx.fillRect(c1 - 0.12, iy + ih * 0.52, 0.035, ih * 0.22); // 문 손잡이
  ctx.fillStyle = '#7d8286'; ctx.fillRect(ix, bot - 0.05, iw, 0.05);
}

/** 바닥 타일 텍스처 (60 cm 타일) */
function tileTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const x = c.getContext('2d');
  x.fillStyle = '#d9d5cc'; x.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
    const v = 214 + ((i * 3 + j * 5) % 4) * 4;
    x.fillStyle = `rgb(${v},${v - 3},${v - 9})`;
    x.fillRect(i * 128 + 2, j * 128 + 2, 124, 124);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** 유리에 붙은 시트지만 (나머지는 투명) */
function decalTexture(wM, hM) {
  const S = 140;
  const c = document.createElement('canvas');
  c.width = Math.round(wM * S); c.height = Math.round(hM * S);
  const ctx = c.getContext('2d');
  ctx.scale(S, S);
  // drawPhotoBooth 와 같은 배치이되 실내·유리색 없이
  const fr = 0.06, ix = fr, iy = fr, iw = wM - 2 * fr, ih = hM - 2 * fr;
  ctx.fillStyle = '#b9bdc0';
  ctx.fillRect(0, 0, wM, fr); ctx.fillRect(0, hM - fr, wM, fr); ctx.fillRect(0, 0, fr, hM); ctx.fillRect(wM - fr, 0, fr, hM);
  const c1 = ix + iw * 0.38, c2 = ix + iw * 0.6, tr = iy + ih * 0.2, bot = iy + ih;
  const L = { x: ix, w: c1 - ix }, M = { x: c1, w: c2 - c1 }, R = { x: c2, w: ix + iw - c2 };
  const archDown = (ax, aw, top, hh, col) => { ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(ax, top); ctx.lineTo(ax + aw, top); ctx.lineTo(ax + aw, top + hh - aw / 2); ctx.arc(ax + aw / 2, top + hh - aw / 2, aw / 2, 0, Math.PI); ctx.closePath(); ctx.fill(); };
  const archUp = (ax, aw, b, hh, col) => { ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(ax, b); ctx.lineTo(ax, b - hh + aw / 2); ctx.arc(ax + aw / 2, b - hh + aw / 2, aw / 2, Math.PI, 0); ctx.lineTo(ax + aw, b); ctx.closePath(); ctx.fill(); };
  archDown(L.x + L.w * 0.1, L.w * 0.34, tr, ih * 0.27, BOOTH_GREEN);
  archDown(L.x + L.w * 0.44, L.w * 0.34, tr, ih * 0.27, '#111');
  archUp(L.x + L.w * 0.66, L.w * 0.34, tr + ih * 0.27, ih * 0.18, BOOTH_GREEN);
  archUp(M.x, M.w * 0.35, bot, ih * 0.42, '#111');
  archUp(M.x + M.w * 0.3, M.w * 0.7, bot, ih * 0.42, BOOTH_GREEN);
  archUp(R.x + R.w * 0.1, R.w * 0.3, bot, ih * 0.48, BOOTH_GREEN);
  archUp(R.x + R.w * 0.4, R.w * 0.3, bot, ih * 0.48, '#111');
  archUp(R.x + R.w * 0.7, R.w * 0.3, bot, ih * 0.48, BOOTH_GREEN);
  ctx.strokeStyle = BOOTH_GREEN; ctx.lineWidth = 0.05;
  ctx.beginPath(); ctx.arc(L.x + L.w * 0.12, iy + ih * 0.8, 0.09, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = BOOTH_GREEN;
  for (let k = 0; k < 3; k++) { ctx.beginPath(); ctx.arc(R.x + R.w * (0.66 + k * 0.1), iy + ih * 0.36, 0.05, 0, Math.PI * 2); ctx.fill(); }
  ctx.fillStyle = '#ffffff'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.font = `700 ${ih * 0.075}px ${FONT}`;
  ['증명', '여권', '사진'].forEach((t, k) => ctx.fillText(t, R.x + R.w * 0.12, iy + ih * (0.27 + k * 0.085)));
  ['가격', '만원'].forEach((t, k) => ctx.fillText(t, R.x + R.w * 0.12, iy + ih * (0.56 + k * 0.085)));
  ctx.font = `700 ${ih * 0.032}px ${FONT}`;
  ctx.fillText('증명사진24', L.x + L.w * 0.15, iy + ih * 0.6);
  ctx.fillStyle = '#9ea3a6';
  for (const cx of [c1, c2]) ctx.fillRect(cx - 0.03, iy, 0.06, ih);
  ctx.fillStyle = '#2a2b2d'; ctx.fillRect(ix, tr - 0.05, iw, 0.08);
  ctx.fillStyle = '#7d8286'; ctx.fillRect(ix, bot - 0.05, iw, 0.05);
  // 왼쪽 문짝을 따로 잘라 냄 (열리는 문) — 손잡이 포함
  const door = { x: ix, y: tr + 0.03, w: c1 - 0.03 - ix, h: bot - (tr + 0.03) };
  ctx.fillStyle = '#9ea3a6'; // 문틀
  ctx.fillRect(door.x, door.y, 0.04, door.h); ctx.fillRect(door.x + door.w - 0.04, door.y, 0.04, door.h);
  ctx.fillRect(door.x, door.y + door.h - 0.05, door.w, 0.05);
  ctx.fillStyle = '#1a1a1a'; ctx.fillRect(door.x + door.w - 0.16, door.y + door.h * 0.38, 0.035, door.h * 0.26); // 손잡이
  const dc = document.createElement('canvas');
  dc.width = Math.round(door.w * S); dc.height = Math.round(door.h * S);
  dc.getContext('2d').drawImage(c, door.x * S, door.y * S, door.w * S, door.h * S, 0, 0, dc.width, dc.height);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(door.x * S, door.y * S, door.w * S, door.h * S);
  const mk = (cv) => { const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
  return { tex: mk(c), doorTex: mk(dc), door };
}

/**
 * 증명사진 24 실내 (폭 = 유리면 폭, 깊이 6 m, 천장 2.9 m)
 *  로컬 좌표: x = 벽을 따라(A 에서), y = 위, z = 바깥쪽(+) / 안쪽(-)
 *  사진 참고: 흰 벽 · 밝은 타일 바닥 · 천장 매입등 · 커튼 달린 촬영 부스 · 키오스크
 */
function buildBoothInterior({ A, dir, N, ground, u0, u1, y0, y1 }) {
  const D = 6, CH = 2.9, RAD = 0.35;
  const w = u1 - u0;
  const group = new THREE.Group();
  group.name = 'booth-interior';
  group.visible = false;
  const basis = new THREE.Matrix4().makeBasis(dir, new THREE.Vector3(0, 1, 0), N);
  group.quaternion.setFromRotationMatrix(basis);
  group.position.set(A.x, ground, A.z);
  const lit = (color, emissive = 0.45) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, emissive: color, emissiveIntensity: emissive }); // 실내 조명 대신 자체 밝기
  const add = (geo, mat, x, y, z, ry = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.y = ry;
    group.add(m);
    return m;
  };
  const cx = u0 + w / 2;
  // 바닥 · 천장 · 벽 (안쪽을 향하게)
  const tile = tileTexture();
  tile.repeat.set(w / 1.2, D / 1.2);
  add(new THREE.PlaneGeometry(w, D).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: tile, roughness: 0.35, emissive: '#ffffff', emissiveMap: tile, emissiveIntensity: 0.2 }), cx, 0.01, -D / 2);
  add(new THREE.PlaneGeometry(w, D).rotateX(Math.PI / 2), lit('#f6f4ef', 0.4), cx, CH, -D / 2);
  const wallM = lit('#ebe7df', 0.28);
  add(new THREE.PlaneGeometry(w, CH), wallM, cx, CH / 2, -D); // 뒷벽 (앞을 봄)
  add(new THREE.PlaneGeometry(D, CH), wallM, u0, CH / 2, -D / 2, Math.PI / 2); // 왼벽
  add(new THREE.PlaneGeometry(D, CH), wallM, u1, CH / 2, -D / 2, -Math.PI / 2); // 오른벽
  add(new THREE.PlaneGeometry(w, CH - y1), wallM, cx, (CH + y1) / 2, -0.02, Math.PI); // 앞벽 윗부분 (안에서 봄)
  // 천장 매입등
  const lamp = new THREE.MeshBasicMaterial({ color: '#fffaf0' });
  for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++)
    add(new THREE.CircleGeometry(0.09, 20).rotateX(Math.PI / 2), lamp, u0 + w * (0.2 + i * 0.3), CH - 0.01, -D * (0.3 + j * 0.4));
  // 키오스크 사진기계 (뒷벽 앞): 흰 몸체 · 위쪽 카메라 렌즈 · 터치 화면 · 사진 출력구
  const scr = new THREE.MeshBasicMaterial({ color: '#4f86c6' });
  const blackM = new THREE.MeshBasicMaterial({ color: '#202428' });
  const kiosks = [[cx, -D + 0.45]]; // 키오스크 사진기계 1대 (뒷벽 가운데)
  for (const [kx, kz] of kiosks) {
    add(new THREE.BoxGeometry(0.7, 1.75, 0.5), lit('#f5f5f3', 0.5), kx, 0.875, kz);
    add(new THREE.BoxGeometry(0.72, 0.08, 0.52), lit('#0aa84f', 0.4), kx, 1.79, kz); // 초록 머리띠
    add(new THREE.CircleGeometry(0.06, 20), blackM, kx, 1.58, kz + 0.251); // 카메라 렌즈
    add(new THREE.RingGeometry(0.06, 0.085, 20), new THREE.MeshBasicMaterial({ color: '#9aa0a4' }), kx, 1.58, kz + 0.252);
    const s1 = add(new THREE.PlaneGeometry(0.46, 0.34), scr, kx, 1.22, kz + 0.27);
    s1.rotation.x = -0.25;
    add(new THREE.BoxGeometry(0.3, 0.05, 0.02), blackM, kx, 0.82, kz + 0.255); // 사진 출력구
    add(new THREE.BoxGeometry(0.18, 0.12, 0.02), blackM, kx + 0.18, 0.98, kz + 0.255); // 카드 단말
  }
  // 거울 (오른벽) + 조명 테두리 + 선반
  add(new THREE.PlaneGeometry(1.1, 1.5), new THREE.MeshStandardMaterial({ color: '#cfd8de', metalness: 0.9, roughness: 0.05, emissive: '#9fb0ba', emissiveIntensity: 0.35 }), u1 - 0.01, 1.45, -2.6, -Math.PI / 2);
  add(new THREE.PlaneGeometry(1.24, 1.64), new THREE.MeshBasicMaterial({ color: '#fffaf0' }), u1 - 0.005, 1.45, -2.6, -Math.PI / 2);
  add(new THREE.BoxGeometry(1.0, 0.04, 0.28), lit('#ffffff', 0.4), u1 - 0.15, 0.62, -2.6, -Math.PI / 2);

  // 유리면: 시트지만 불투명 (alphaTest), 문(왼쪽)은 열려 있음
  const ww = u1 - u0, hh = y1 - y0;
  const dec = decalTexture(ww, hh);
  const decal = new THREE.Mesh(new THREE.PlaneGeometry(ww, hh), new THREE.MeshStandardMaterial({ map: dec.tex, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.4, emissive: '#ffffff', emissiveMap: dec.tex, emissiveIntensity: 0.15 }));
  decal.position.set(u0 + ww / 2, y0 + hh / 2, 0.05);
  group.add(decal);
  // 열리는 문: 왼쪽 경첩, 안쪽으로 열림
  const dd = dec.door;
  const doorA = u0 + dd.x, doorB = u0 + dd.x + dd.w;
  const hinge = new THREE.Group();
  hinge.position.set(doorA, y0 + hh - (dd.y + dd.h / 2), 0.05);
  const doorMesh = new THREE.Mesh(new THREE.PlaneGeometry(dd.w, dd.h).translate(dd.w / 2, 0, 0),
    new THREE.MeshStandardMaterial({ map: dec.doorTex, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.4, emissive: '#ffffff', emissiveMap: dec.doorTex, emissiveIntensity: 0.15 }));
  // 문 유리 (아주 옅게 보이도록 얇은 판) 대신 문틀만 보이게 하고, 손잡이는 입체로
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.035, dd.h * 0.26, 0.06), new THREE.MeshStandardMaterial({ color: '#1a1a1a', roughness: 0.4 }));
  handle.position.set(dd.w - 0.14, 0.02, 0.03);
  hinge.add(doorMesh, handle);
  group.add(hinge);
  let open = 0; // 0 닫힘 ~ 1 열림
  const doorMid = new THREE.Vector3((doorA + doorB) / 2, 0, 0); // 로컬

  // 충돌: 장면 (x, n) → 로컬 (u, v)  (v>0 바깥)
  const toLocal = (x, n) => {
    const px = x - A.x, pz = -n - A.z;
    return [px * dir.x + pz * dir.z, px * N.x + pz * N.z];
  };
  return {
    group,
    /** 문 열림 애니메이션: 아바타가 문 앞뒤 2.2 m 안이면 열림 */
    update(dt, p) {
      let want = 0;
      if (p) {
        const [u, v] = toLocal(p.x, -p.z);
        if (Math.abs(u - (doorA + doorB) / 2) < 1.6 && Math.abs(v) < 2.2) want = 1;
      }
      open += (want - open) * (1 - Math.exp(-(want ? 5 : 3) * dt));
      hinge.rotation.y = open * 1.45; // 안쪽(-z)으로
    },
    get doorOpen() { return open; },
    /** 문 앞 바깥 · 문턱 안 · 실내 가운데 (장면 좌표) — 자동 입장 경로 */
    path() {
      const w2 = (u, v) => new THREE.Vector3(u, 0, v).applyQuaternion(group.quaternion).add(group.position);
      const um = (doorA + doorB) / 2;
      return [w2(um, 1.4), w2(um, -0.8), w2(cx, -1.9)]; // 실내 앞쪽에 서서 키오스크 2대 · 거울이 함께 보이게
    },
    doorWorld() { return new THREE.Vector3((doorA + doorB) / 2, y0 + hh + 0.25, 0.1).applyQuaternion(group.quaternion).add(group.position); },
    /** 키오스크 카메라 렌즈 · 촬영 위치(키오스크 앞 1.3 m) · 화면 (장면 좌표) */
    kiosk() {
      const w2 = (u, y, v) => new THREE.Vector3(u, y, v).applyQuaternion(group.quaternion).add(group.position);
      const [kx, kz] = kiosks[0];
      return { lens: w2(kx, 1.58, kz + 0.3), stand: w2(kx, 0, kz + 1.55), screen: w2(kx, 1.22, kz + 0.3) };
    },
    distance(p) {
      const [u, v] = toLocal(p.x, -p.z);
      return Math.hypot(Math.max(0, u0 - u, u - u1), v > 0 ? v : 0);
    },
    probe(x, n, y) {
      const [u, v] = toLocal(x, n);
      if (u < u0 - 0.6 || u > u1 + 0.6 || v < -D - 0.8 || v > 0.9) return null; // 이 구역 밖 → 일반 판정
      const floor = ground;
      if (v >= 0.05) return { floor: Math.max(floor, -Infinity), blocked: false, inside: false }; // 문 앞 보도
      const inDoor = u > doorA + RAD && u < doorB - RAD && open > 0.6; // 문이 열려 있어야 통과
      if (v > -RAD && !inDoor) return { floor, blocked: true }; // 앞 유리벽
      if (u < u0 + RAD || u > u1 - RAD || v < -D + RAD) return { floor, blocked: true }; // 옆·뒷벽
      if (y > ground + CH - 0.3) return { floor, blocked: true }; // 천장 (카메라)
      // 부스·키오스크 (대략 상자)
      const boxes = kiosks.map(([kx, kz]) => [kx - 0.35, kx + 0.35, kz - 0.25, kz + 0.25]).concat([[u1 - 0.3, u1, -3.1, -2.1]]); // 키오스크 · 거울 선반
      for (const [a, b, c, d] of boxes) if (u > a - RAD && u < b + RAD && v > c - RAD && v < d + RAD) return { floor, blocked: true };
      return { floor, blocked: false, inside: true };
    },
  };
}

/** 매달린 초록 간판 텍스처 */
function boothSignTexture() {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 256;
  const x = c.getContext('2d');
  x.fillStyle = '#c9cdd0'; x.fillRect(0, 0, 1024, 256);
  x.fillStyle = BOOTH_GREEN; x.fillRect(10, 10, 1004, 236);
  x.fillStyle = '#fff'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = `800 112px ${FONT}`; x.fillText('증명사진 24', 512, 118);
  x.font = `700 40px ${FONT}`; x.textAlign = 'right'; x.fillText('황금점', 980, 212);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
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

  // 오른쪽 칸: 증명사진 24 (밝은 실내 + 초록·검정 아치 시트지 + 흰 글씨)
  const rx = bayX(2);
  box(rx + 0.05, y0, bayW - 0.1, y1 - y0 - 0.05, (bx, by, bw, bh) => drawPhotoBooth(ctx, bx, by, bw, bh));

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
  // 벽면: 증명사진 24 칸(오른쪽 칸 유리면)은 따로 떼어 둠 → 아바타가 다가오면 실제 유리 + 실내로 바꿈
  const dirW = B.clone().sub(A).normalize();
  const at = (u) => A.clone().addScaledVector(dirW, u);
  const colW0 = Math.min(0.5, W * 0.04), bayW0 = (W - colW0 * 4) / 3;
  const bx0 = colW0 + 2 * (bayW0 + colW0) + 0.05, bx1 = bx0 + bayW0 - 0.1; // 유리면 가로 범위 (A 에서 m)
  const by0 = 0.32, by1 = SIGN_Y0 - 0.17; // 세로 범위
  const pieces = [
    [0, bx0, 0, H], [bx1, W, 0, H], // 왼쪽 · 오른쪽
    [bx0, bx1, 0, by0], [bx0, bx1, by1, H], // 유리면 아래 · 위
  ];
  for (const [u0, u1, v0, v1] of pieces) {
    const m = new THREE.Mesh(quad(at(u0), at(u1), ground + v0, ground + v1, 0.06, u0 / W, u1 / W, v0 / H, v1 / H), mat);
    m.receiveShadow = true;
    group.add(m);
  }
  const bayPainted = new THREE.Mesh(quad(at(bx0), at(bx1), ground + by0, ground + by1, 0.06, bx0 / W, bx1 / W, by0 / H, by1 / H), mat);
  group.add(bayPainted);
  const booth = buildBoothInterior({ A, dir: dirW, N, ground, u0: bx0, u1: bx1, y0: by0, y1: by1 });
  group.add(booth.group);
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

  // 증명사진 24: 오른쪽 칸 문 위에 매달린 초록 간판 (봉 2개)
  const colW = Math.min(0.5, W * 0.04), bayW = (W - colW * 4) / 3;
  const along = colW + 2 * (bayW + colW) + bayW / 2; // 오른쪽 칸 가운데 (A 에서 거리)
  const sw = Math.min(2.6, bayW * 0.55), sh = sw * 0.25;
  const signTex = boothSignTexture();
  const signMat = new THREE.MeshStandardMaterial({ map: signTex, emissive: '#ffffff', emissiveMap: signTex, emissiveIntensity: 0.05, roughness: 0.45 });
  const hang = new THREE.Mesh(new THREE.BoxGeometry(sw, sh, 0.1), [
    new THREE.MeshStandardMaterial({ color: '#c9cdd0' }), new THREE.MeshStandardMaterial({ color: '#c9cdd0' }),
    new THREE.MeshStandardMaterial({ color: '#c9cdd0' }), new THREE.MeshStandardMaterial({ color: '#c9cdd0' }),
    signMat, signMat,
  ]);
  const yTop = ground + SIGN_Y0 - 0.12;
  hang.position.copy(A).addScaledVector(dir, along).addScaledVector(N, 0.35);
  hang.position.y = yTop - 0.5 - sh / 2;
  hang.rotation.y = Math.atan2(N.x, N.z);
  hang.castShadow = true;
  group.add(hang);
  for (const k of [-0.35, 0.35]) {
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.5, 6), new THREE.MeshStandardMaterial({ color: '#b9bdc0', metalness: 0.7, roughness: 0.3 }));
    rod.position.copy(hang.position).addScaledVector(dir, k * sw);
    rod.position.y = yTop - 0.25;
    group.add(rod);
  }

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
    /** 아바타 위치에 따라 실내 보이기 (가까우면 그림 대신 실제 유리 + 실내) */
    setInteriorView(pos, dt = 0) {
      const near = !!pos && booth.distance(pos) < 14;
      bayPainted.visible = !near;
      booth.group.visible = near;
      booth.update(dt, near ? pos : null);
    },
    boothPath: () => booth.path(),
    boothDoorTop: () => booth.doorWorld(),
    boothDistance: (p) => booth.distance(p),
    boothKiosk: () => booth.kiosk(),
    /** 실내 충돌 (Player.probe 에서 건물 충돌보다 먼저 확인) */
    probeInterior: (x, n, y) => booth.probe(x, n, y),
    /** 증명사진 24 문 앞 · 실내 가운데 (장면 좌표) */
    boothDoor: at(bx0 + (bx1 - bx0) * 0.2).addScaledVector(N, 1.5).setY(ground),
    boothCenter: at((bx0 + bx1) / 2).addScaledVector(N, -3).setY(ground),
    /** 밤에는 간판·진열창이 빛남 */
    update(night) {
      mat.emissiveIntensity = 0.12 * night;
      face.material.emissiveIntensity = 0.05 + 0.85 * night;
      signMat.emissiveIntensity = 0.05 + 0.8 * night;
    },
  };
}
