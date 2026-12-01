import * as THREE from 'three';

/**
 * 외벽 재질 텍스처 (코드로 생성, 외부 이미지 없음) → DataArrayTexture 레이어
 *   0 붉은 벽돌 · 1 치장벽돌(갈색 혼합) · 2 도장/미장 · 3 석재 타일 · 4 금속 패널
 * 각 텍스처는 이음매 없이 반복(tileable)되도록 그린다.
 * 실제 크기: 벽돌 1.6 m, 도장 3 m, 석재 2.4 m, 금속 3 m 를 한 장으로 (셰이더의 tscale 과 일치)
 */
export const FACADE = { BRICK_RED: 0, BRICK_BROWN: 1, PLASTER: 2, STONE: 3, METAL: 4 };

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hex = (r, g, b) => `rgb(${r | 0},${g | 0},${b | 0})`;
const jitter = (rand, [r, g, b], k) => {
  const d = (rand() - 0.5) * k;
  return [r + d + (rand() - 0.5) * k * 0.4, g + d + (rand() - 0.5) * k * 0.3, b + d];
};

/** 픽셀 단위 미세 노이즈 (이음매 없음) */
function grain(ctx, S, rand, amt) {
  const img = ctx.getImageData(0, 0, S, S);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (rand() - 0.5) * amt;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  ctx.putImageData(img, 0, 0);
}

/** 감싸며 그리기 (가장자리 넘어가면 반대편에도) */
function wrapped(S, x, y, w, h, draw) {
  for (const dx of [0, -S, S]) for (const dy of [0, -S, S]) {
    if (x + dx + w < 0 || x + dx > S || y + dy + h < 0 || y + dy > S) continue;
    draw(x + dx, y + dy);
  }
}

function bricks(ctx, S, rand, tones, mortar) {
  ctx.fillStyle = hex(...mortar);
  ctx.fillRect(0, 0, S, S);
  const cols = 8, rows = 24; // 1.6 m 에 0.2 m × 0.067 m 모듈
  const cw = S / cols, rh = S / rows, gap = Math.max(1.5, S / 260);
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * cw * 0.5;
    for (let c = -1; c < cols; c++) {
      const base = tones[Math.floor(rand() * tones.length)];
      const col = jitter(rand, base, 26);
      const x = c * cw + off, y = r * rh;
      wrapped(S, x, y, cw, rh, (px, py) => {
        ctx.fillStyle = hex(...col);
        ctx.fillRect(px + gap / 2, py + gap / 2, cw - gap, rh - gap);
        // 벽돌 위쪽 하이라이트 / 아래 그림자
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        ctx.fillRect(px + gap / 2, py + gap / 2, cw - gap, 1.2);
        ctx.fillStyle = 'rgba(0,0,0,0.10)';
        ctx.fillRect(px + gap / 2, py + rh - gap / 2 - 1.2, cw - gap, 1.2);
      });
    }
  }
  grain(ctx, S, rand, 18);
}

function plaster(ctx, S, rand) {
  ctx.fillStyle = hex(236, 234, 228);
  ctx.fillRect(0, 0, S, S);
  // 얼룩 (넓고 옅게)
  for (let i = 0; i < 60; i++) {
    const x = rand() * S, y = rand() * S, r = 20 + rand() * 90, a = 0.025 + rand() * 0.03;
    wrapped(S, x - r, y - r, 2 * r, 2 * r, (px, py) => {
      const g = ctx.createRadialGradient(px + r, py + r, 0, px + r, py + r, r);
      g.addColorStop(0, `rgba(${rand() < 0.5 ? '90,85,75' : '255,255,250'},${a})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(px, py, 2 * r, 2 * r);
    });
  }
  // 빗물 자국 (세로 줄)
  for (let i = 0; i < 26; i++) {
    const x = rand() * S, w = 2 + rand() * 7, h = 40 + rand() * 180, y = rand() * S;
    wrapped(S, x, y, w, h, (px, py) => {
      const g = ctx.createLinearGradient(0, py, 0, py + h);
      g.addColorStop(0, 'rgba(70,66,58,0.10)');
      g.addColorStop(1, 'rgba(70,66,58,0)');
      ctx.fillStyle = g;
      ctx.fillRect(px, py, w, h);
    });
  }
  grain(ctx, S, rand, 14);
}

function stone(ctx, S, rand) {
  const n = 4; // 2.4 m 에 0.6 m 판
  const t = S / n, j = Math.max(1.5, S / 300);
  ctx.fillStyle = hex(120, 116, 110);
  ctx.fillRect(0, 0, S, S);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const col = jitter(rand, [188, 182, 172], 18);
    ctx.fillStyle = hex(...col);
    ctx.fillRect(c * t + j / 2, r * t + j / 2, t - j, t - j);
  }
  // 화강석 반점
  const img = ctx.getImageData(0, 0, S, S);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const q = rand();
    if (q < 0.06) { d[i] -= 55; d[i + 1] -= 55; d[i + 2] -= 52; }
    else if (q < 0.1) { d[i] += 30; d[i + 1] += 28; d[i + 2] += 26; }
    else { const k = (rand() - 0.5) * 16; d[i] += k; d[i + 1] += k; d[i + 2] += k; }
  }
  ctx.putImageData(img, 0, 0);
}

function metal(ctx, S, rand) {
  const cols = 5, rows = 2; // 3 m 에 0.6 m × 1.5 m 패널
  const w = S / cols, h = S / rows;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const base = jitter(rand, [186, 190, 196], 10);
    const g = ctx.createLinearGradient(c * w, 0, (c + 1) * w, 0);
    g.addColorStop(0, hex(base[0] + 8, base[1] + 8, base[2] + 8));
    g.addColorStop(1, hex(base[0] - 10, base[1] - 10, base[2] - 8));
    ctx.fillStyle = g;
    ctx.fillRect(c * w, r * h, w, h);
    ctx.fillStyle = 'rgba(40,44,50,0.55)';
    ctx.fillRect(c * w, r * h, 2, h);
    ctx.fillRect(c * w, r * h, w, 2);
  }
  grain(ctx, S, rand, 8);
}

export function createFacadeTextures(size = 512) {
  const layers = [
    (ctx, S, r) => bricks(ctx, S, r, [[150, 68, 48], [138, 60, 44], [162, 82, 58], [124, 56, 42]], [196, 188, 176]),
    (ctx, S, r) => bricks(ctx, S, r, [[118, 82, 62], [98, 66, 50], [140, 104, 80], [86, 58, 46], [160, 124, 96]], [178, 170, 160]),
    plaster,
    stone,
    metal,
  ];
  const data = new Uint8Array(size * size * 4 * layers.length);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  layers.forEach((draw, i) => {
    ctx.clearRect(0, 0, size, size);
    draw(ctx, size, rng(1234 + i * 77));
    data.set(ctx.getImageData(0, 0, size, size).data, i * size * size * 4);
  });
  const tex = new THREE.DataArrayTexture(data, size, size, layers.length);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/** 건물 속성 → 외벽 재질 (구조코드 우선, 없으면 용도·높이) */
export function facadeOf(p, cat, h, seed) {
  const s = p.structure || '';
  const r = (seed * 9.73) % 1;
  if (/벽돌|조적/.test(s)) return r < 0.55 ? FACADE.BRICK_RED : FACADE.BRICK_BROWN;
  if (/철골/.test(s) && !/콘크리트/.test(s)) return cat === 'commercial' || cat === 'industrial' ? FACADE.METAL : FACADE.PLASTER;
  if (/블록/.test(s)) return FACADE.PLASTER;
  if (/콘크리트/.test(s)) {
    if (cat === 'residential') return h >= 20 ? FACADE.PLASTER : r < 0.4 ? FACADE.BRICK_BROWN : FACADE.PLASTER; // 빌라: 치장벽돌/도장
    if (cat === 'commercial') return r < 0.5 ? FACADE.STONE : FACADE.PLASTER;
    return r < 0.35 ? FACADE.STONE : FACADE.PLASTER;
  }
  // 구조 정보 없음
  if (cat === 'residential') return h >= 20 ? FACADE.PLASTER : r < 0.5 ? FACADE.BRICK_RED : FACADE.PLASTER;
  if (cat === 'commercial') return r < 0.5 ? FACADE.STONE : FACADE.PLASTER;
  if (cat === 'industrial') return FACADE.METAL;
  return FACADE.PLASTER;
}
