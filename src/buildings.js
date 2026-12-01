import * as THREE from 'three';
import { project, polygonsOf } from './geo.js';
import { createFacadeTextures, facadeOf } from './facades.js';

// ───────────────────────── 분류 / 높이 ─────────────────────────
export const CATEGORIES = [
  { key: 'residential', label: '주거', color: '#e9d8b4' },
  { key: 'commercial', label: '상업·업무', color: '#8fb3d9' },
  { key: 'education', label: '교육', color: '#a9d18e' },
  { key: 'public', label: '공공·의료·종교', color: '#e0a3a3' },
  { key: 'industrial', label: '공업·창고', color: '#b7a6d6' },
  { key: 'other', label: '기타', color: '#c9ccd1' },
];
const CAT = Object.fromEntries(CATEGORIES.map((c, i) => [c.key, i]));

/** OSM building 태그 → 한글 용도 */
const USE_KO = {
  apartments: '아파트', house: '단독주택', residential: '주거', detached: '단독주택', semidetached_house: '단독주택', terrace: '연립주택',
  dormitory: '기숙사', commercial: '상업시설', retail: '판매시설', office: '업무시설', hotel: '숙박시설', supermarket: '대형마트',
  school: '학교', university: '대학교', college: '대학', kindergarten: '유치원', hospital: '병원', church: '교회', cathedral: '성당',
  temple: '사찰', public: '공공시설', civic: '공공시설', government: '관공서', train_station: '역사', transportation: '교통시설',
  industrial: '공업시설', warehouse: '창고', garage: '차고', garages: '차고', roof: '지붕 구조물', construction: '공사 중',
  sports_centre: '체육시설', parking: '주차장', service: '설비 건물', yes: '',
};
export const useLabel = (p) => (p.use in USE_KO ? USE_KO[p.use] : p.use) || '';

export function categorize(p) {
  const s = `${p.use} ${p.useCode}`;
  if (/주택|아파트|공동|다세대|다가구|연립|기숙|apartments|house|residential|detached|terrace|dormitory/.test(s)) return 'residential';
  if (/근린|판매|업무|숙박|위락|commercial|retail|office|hotel|supermarket/.test(s)) return 'commercial';
  if (/교육|학교|연구|school|university|college|kindergarten/.test(s)) return 'education';
  if (/공공|의료|종교|문화|집회|노유자|운동|church|cathedral|hospital|public|civic|government|temple|sports|train_station/.test(s)) return 'public';
  if (/공장|창고|위험물|자동차|industrial|warehouse|garage/.test(s)) return 'industrial';
  return 'other';
}

/** 높이(m)와 층고. 실측 → 층수 → 용도 추정 순 */
function heightInfo(p, cat) {
  const floorH = cat === 'residential' ? 2.9 : cat === 'commercial' ? 3.8 : cat === 'education' || cat === 'public' ? 3.6 : 3.3;
  if (p.height && p.floors) return { h: p.height, floorH: p.height / p.floors, est: '' };
  if (p.height) return { h: p.height, floorH, est: '' };
  if (p.floors) return { h: p.floors * floorH + (p.floors > 5 ? 1.5 : 0.6), floorH, est: p.floorsSrc === '주변 아파트 추정' ? '주변 아파트 기준 추정' : `층수 기반${p.floorsSrc ? ` · ${p.floorsSrc}` : ''}` };
  if (/apartments/.test(p.use)) return { h: 15 * floorH, floorH, est: '추정' };
  if (/school|university|hospital/.test(p.use)) return { h: 4 * floorH, floorH, est: '추정' };
  if (/kindergarten|house/.test(p.use)) return { h: 2 * floorH, floorH, est: '추정' };
  return { h: 3 * floorH, floorH, est: '추정' };
}

// 지붕만 있는 구조물·교량은 별도 처리
const SKIP = /^(bridge)$/;
const CANOPY = /^(roof|carport)$/;

// ───────────────────────── 기하 ─────────────────────────
const LAY_FLAT = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

function polygonToShape(rings) {
  const toPts = (ring) => {
    const pts = ring.map(project).map(([x, y]) => new THREE.Vector2(x, y));
    if (pts.length > 1 && pts[0].distanceTo(pts[pts.length - 1]) < 1e-6) pts.pop();
    return pts;
  };
  const outer = toPts(rings[0]);
  if (outer.length < 3) return null;
  const shape = new THREE.Shape(outer);
  for (const hole of rings.slice(1)) {
    const h = toPts(hole);
    if (h.length >= 3) shape.holes.push(new THREE.Path(h));
  }
  return shape;
}

/** 다각형 면적 중심 + 주축 방향(가장 긴 변) */
function footprintFrame(pts) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    const f = p.x * q.y - q.x * p.y;
    a += f; cx += (p.x + q.x) * f; cy += (p.y + q.y) * f;
  }
  a /= 2;
  if (Math.abs(a) < 1e-6) return null;
  let best = 0, ang = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    const l = p.distanceTo(q);
    if (l > best) { best = l; ang = Math.atan2(q.y - p.y, q.x - p.x); }
  }
  return { area: Math.abs(a), c: new THREE.Vector2(cx / (6 * a), cy / (6 * a)), ang };
}

function pointInPoly(pt, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if (a.y > pt.y !== b.y > pt.y && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** 옥탑(계단실·기계실) 사각형 */
function rooftopShape(frame, area) {
  const len = Math.min(Math.sqrt(area) * 0.45, 14), wid = Math.min(Math.sqrt(area) * 0.22, 6);
  const ca = Math.cos(frame.ang), sa = Math.sin(frame.ang);
  const corner = (u, v) => new THREE.Vector2(frame.c.x + u * ca - v * sa, frame.c.y + u * sa + v * ca);
  return new THREE.Shape([corner(-len / 2, -wid / 2), corner(len / 2, -wid / 2), corner(len / 2, wid / 2), corner(-len / 2, wid / 2)]);
}

// ───────────────────────── 재질 (외벽 텍스처 + 절차적 창호·간판 셰이더) ─────────────────────────
let facadeTex = null;
export function createBuildingMaterial() {
  facadeTex ??= createFacadeTextures(512);
  const uniforms = {
    uHover: { value: new THREE.Vector2(-1, -1) },
    uSelect: { value: new THREE.Vector2(-1, -1) },
    uNight: { value: 0 },
    uRealistic: { value: 1 },
    uFacade: { value: facadeTex },
  };
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.0 });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 aInfo;   // groundY, height, floorH, seed
        attribute float aCat;
        attribute float aMat;   // 외벽 재질 (facades.js FACADE)
        uniform vec2 uHover; uniform vec2 uSelect;
        varying vec3 vObjPos; varying vec3 vObjNormal; varying vec4 vInfo; varying float vCat; varying float vMat; varying float vHover; varying float vSelect;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vObjPos = position; vObjNormal = normal; vInfo = aInfo; vCat = aCat; vMat = aMat;
        float vid = float(gl_VertexID);
        vHover = (vid >= uHover.x && vid < uHover.y) ? 1.0 : 0.0;
        vSelect = (vid >= uSelect.x && vid < uSelect.y) ? 1.0 : 0.0;`);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uNight; uniform float uRealistic;
        uniform highp sampler2DArray uFacade;
        varying vec3 vObjPos; varying vec3 vObjNormal; varying vec4 vInfo; varying float vCat; varying float vMat; varying float vHover; varying float vSelect;
        float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
        float rectm(vec2 p, vec4 r, float aa) {
          return smoothstep(r.x - aa, r.x + aa, p.x) * (1.0 - smoothstep(r.z - aa, r.z + aa, p.x))
               * smoothstep(r.y - aa, r.y + aa, p.y) * (1.0 - smoothstep(r.w - aa, r.w + aa, p.y));
        }
        vec3 srgb(vec3 c) { return pow(c, vec3(2.2)); }
        // 도장 외벽 색 (흰색·미색·베이지·회색·연노랑·연분홍·연녹)
        vec3 paintTint(float s, bool apt) {
          int i = int(floor(s * (apt ? 3.0 : 7.0)));
          vec3 c = i == 0 ? vec3(0.95,0.94,0.91) : i == 1 ? vec3(0.95,0.91,0.83) : i == 2 ? vec3(0.90,0.85,0.76)
                 : i == 3 ? vec3(0.83,0.83,0.82) : i == 4 ? vec3(0.95,0.90,0.72) : i == 5 ? vec3(0.93,0.83,0.77) : vec3(0.84,0.88,0.80);
          return srgb(c) / srgb(vec3(0.925, 0.918, 0.894)); // 텍스처 기본 밝기로 나눠 색 보정
        }
        vec3 signPalette(float h) {
          int i = int(floor(h * 7.0));
          vec3 c = i == 0 ? vec3(0.82,0.12,0.12) : i == 1 ? vec3(0.10,0.30,0.70) : i == 2 ? vec3(0.08,0.50,0.25)
                 : i == 3 ? vec3(0.98,0.78,0.10) : i == 4 ? vec3(0.95,0.45,0.08) : i == 5 ? vec3(0.96,0.96,0.94) : vec3(0.10,0.10,0.12);
          return srgb(c);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 bN = normalize(vObjNormal);
        int bCat = int(vCat + 0.5);
        int bMat = int(vMat + 0.5);
        float bSeed = vInfo.w;
        float isRoof = step(0.5, bN.y);
        float isWall = 1.0 - step(0.5, abs(bN.y));
        float hRel = vObjPos.y - vInfo.x;
        float bFh = vInfo.z;
        bool apt = bCat == 0 && vInfo.y >= 20.0;
        float bBay = apt ? 2.4 : bCat == 1 ? 3.6 : bMat <= 1 ? 2.8 : 3.2;
        vec2 tan2 = normalize(vec2(-bN.z, bN.x) + 1e-5);
        float wallU = dot(vObjPos.xz, tan2);
        float bu = wallU / bBay;
        float bv = hRel / bFh;
        float bFl = floor(bv), bCol = floor(bu);
        float bFx = fract(bu), bFy = fract(bv);
        vec2 cp = vec2(bFx, bFy);
        bool shopFloor = (bCat == 1 || (bCat == 0 && vInfo.y < 20.0 && bSeed > 0.6)) && bFl < 1.0;
        bool piloti = bCat == 0 && !apt && !shopFloor && bFl < 1.0 && vInfo.y > 9.0 && fract(bSeed * 5.1) < 0.5; // 빌라 1층 주차장
        float bFw = max(fwidth(bu), fwidth(bv));
        float bFar = smoothstep(0.35, 0.9, bFw);

        // ── 창호: 바깥 틀 / 유리 / 창살 ──
        vec4 wr = shopFloor ? vec4(0.04, 0.06, 0.96, 0.78) : apt ? vec4(0.06, 0.30, 0.94, 0.92)
                : bMat <= 1 ? vec4(0.22, 0.32, 0.78, 0.84) : vec4(0.15, 0.32, 0.85, 0.84);
        float bAa = 0.02;
        float valid = isWall * step(0.3, hRel) * step(hRel, vInfo.y - 0.8);
        if (apt) valid *= step(0.5, mod(bCol, 4.0)) * step(bFh, hRel);
        float winOuter = rectm(cp, wr, bAa) * valid;
        float fr = shopFloor ? 0.015 : 0.035;
        float winInner = rectm(cp, wr + vec4(fr, fr * 1.4, -fr, -fr * 1.4), bAa) * valid;
        float mid = (wr.x + wr.z) * 0.5;
        float mullion = 1.0 - rectm(cp, vec4(mid - 0.012, wr.y, mid + 0.012, wr.w), 0.006); // 가운데 창살
        float bWin = winInner * mullion;
        float bFrame = clamp(winOuter - bWin, 0.0, 1.0);
        float rail = apt ? winOuter * (1.0 - smoothstep(0.50, 0.52, bFy)) : 0.0; // 발코니 난간 (유리)
        float railBar = rail * step(0.82, fract(wallU / 0.12));                 // 난간 살
        float pil = piloti ? isWall * step(0.12, bFx) * step(0.3, hRel) * step(hRel, bFh * 0.92) : 0.0;
        // 멀리서는 평균값 (모아레 방지)
        bWin = mix(bWin, 0.38 * valid, bFar);
        bFrame *= 1.0 - bFar; rail *= 1.0 - bFar; railBar *= 1.0 - bFar;

        // ── 외벽 재질 텍스처 ──
        float tscale = bMat <= 1 ? 1.6 : bMat == 3 ? 2.4 : 3.0;
        vec2 tuv = vec2(wallU, hRel) / tscale + vec2(bSeed * 7.0, 0.0);
        vec3 tex = texture(uFacade, vec3(tuv, float(bMat))).rgb;
        vec3 tint = bMat == 2 ? paintTint(fract(bSeed * 13.7), apt)
                  : bMat == 3 ? mix(vec3(1.0), vec3(1.06, 1.0, 0.9), fract(bSeed * 3.3))
                  : bMat == 4 ? mix(vec3(0.88, 0.94, 1.04), vec3(1.0), fract(bSeed * 2.1))
                  : vec3(0.88 + 0.24 * fract(bSeed * 4.7));
        vec3 wallC = mix(diffuseColor.rgb, tex * tint, uRealistic);
        float bSlab = (bMat >= 2 ? 1.0 : 0.0) * isWall * (1.0 - smoothstep(0.0, 0.05, bFy)) * (1.0 - bFar);
        wallC *= 1.0 - 0.12 * bSlab;

        float bR = hash12(vec2(bFl * 13.1 + bCol, bSeed * 57.0));
        vec3 bGlass = srgb(mix(vec3(0.16, 0.20, 0.24), vec3(0.38, 0.44, 0.50), bR));
        if (shopFloor) bGlass = srgb(mix(vec3(0.22, 0.26, 0.28), vec3(0.45, 0.48, 0.48), bR)); // 상가 유리 (안이 밝음)
        vec3 frameC = bMat <= 1 ? srgb(vec3(0.28, 0.22, 0.18)) : shopFloor ? srgb(vec3(0.22, 0.23, 0.25)) : srgb(vec3(0.84, 0.85, 0.86));
        vec3 railC = srgb(vec3(0.70, 0.76, 0.80));

        // ── 상가 간판 띠 (1층 상단, 2베이마다 다른 가게) ──
        float bSignM = 0.0; vec3 signC = vec3(0.0);
        if (shopFloor && bCat == 1) {
          float shop = floor(bu * 0.5);
          float hs = hash12(vec2(shop, bSeed * 19.0));
          signC = signPalette(hs);
          bSignM = isWall * rectm(cp, vec4(0.0, 0.80, 1.0, 0.97), 0.01) * step(0.3, hRel) * (1.0 - bFar);
          // 글자 흉내: 가게 가운데 0.45 m 간격 블록
          float local = fract(bu * 0.5);
          float gid = floor(wallU / 0.45);
          float glyph = rectm(vec2(fract(wallU / 0.45), bFy), vec4(0.16, 0.835, 0.84, 0.935), 0.02)
                      * step(0.18, local) * step(local, 0.82) * step(0.22, hash12(vec2(gid, shop + bSeed)));
          vec3 txtC = hs > 0.71 && hs < 0.86 ? srgb(vec3(0.08)) : srgb(vec3(0.98));
          signC = mix(signC, txtC, glyph);
        }

        // 지붕: 녹색 우레탄 방수 / 회색 콘크리트
        vec3 roofC = mix(vec3(0.56, 0.56, 0.54), vec3(0.32, 0.47, 0.37), step(0.55, fract(bSeed * 3.7)) * step(float(bCat), 0.5));
        roofC = mix(diffuseColor.rgb * 0.8, srgb(roofC), uRealistic);

        vec3 bodyC = wallC;
        bodyC = mix(bodyC, srgb(vec3(0.05)), pil);
        bodyC = mix(bodyC, bGlass, bWin);
        bodyC = mix(bodyC, frameC, bFrame * uRealistic);
        bodyC = mix(bodyC, railC, rail * 0.45 * uRealistic);
        bodyC = mix(bodyC, srgb(vec3(0.9)), railBar * 0.6 * uRealistic);
        bodyC = mix(bodyC, signC, bSignM * uRealistic);
        bodyC = mix(bodyC, roofC, isRoof);
        bodyC = mix(bodyC, vec3(0.10, 0.62, 0.95), vSelect * 0.6); // 선택: 하늘색
        diffuseColor.rgb = mix(bodyC, vec3(1.0, 0.45, 0.15), vHover * 0.75);
        float bLit = (shopFloor ? 1.0 : step(0.5, hash12(vec2(bFl * 7.7 + bCol * 1.3, bSeed * 33.0)))) * bWin;
        float bSign = bSignM * uRealistic;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, bMat == 4 ? 0.45 : bMat == 3 ? 0.6 : 0.9, isWall);
        roughnessFactor = mix(roughnessFactor, 0.12, bWin);`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, bMat == 4 ? 0.5 : 0.0, isWall * (1.0 - bWin));
        metalnessFactor = mix(metalnessFactor, 0.55, bWin * (1.0 - uNight));`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += bLit * uNight * mix(vec3(1.0, 0.72, 0.42), vec3(0.85, 0.92, 1.0), step(0.7, bR)) * 1.6;
        totalEmissiveRadiance += bSign * signC * (0.15 + uNight * 2.2); // 간판 발광`);
  };
  mat.userData.uniforms = uniforms;
  return mat;
}

// ───────────────────────── 메시 생성 ─────────────────────────
/**
 * @returns {{ mesh, ranges }}  ranges: 건물별 정점 구간(호버/툴팁용)
 */
export function buildBuildings(fc, heightAt) {
  const positions = [], normals = [], colors = [], info = [], cats = [], mats = [];
  const ranges = [];
  const colliders = []; // 아바타 충돌용: 외곽선(east,north) + 지붕 높이
  const color = new THREE.Color();

  let curMat = 2;
  const pushGeom = (g, groundY, h, floorH, seed, cat) => {
    const geo = g.index ? g.toNonIndexed() : g;
    geo.computeVertexNormals();
    const pa = geo.attributes.position.array, na = geo.attributes.normal.array;
    for (let i = 0; i < pa.length; i++) { positions.push(pa[i]); normals.push(na[i]); }
    for (let i = 0; i < pa.length / 3; i++) {
      colors.push(color.r, color.g, color.b);
      info.push(groundY, h, floorH, seed);
      cats.push(CAT[cat]);
      mats.push(curMat);
    }
    if (geo !== g) geo.dispose();
    g.dispose();
  };

  for (const f of fc.features) {
    const p = f.properties;
    if (SKIP.test(p.use)) continue;
    const cat = categorize(p);
    const { h, floorH, est } = heightInfo(p, cat);
    color.set(CATEGORIES[CAT[cat]].color).convertSRGBToLinear();
    const seed = (hashStr(p.id) % 1000) / 1000;
    curMat = facadeOf(p, cat, h, seed);
    const start = positions.length / 3;

    for (const poly of polygonsOf(f.geometry)) {
      const shape = polygonToShape(poly);
      if (!shape) continue;
      const pts = shape.getPoints();
      // 지면 높이: 외곽점 최저/평균 (경사지에서 떠 보이지 않게 최저점부터 올림)
      let minG = Infinity, sumG = 0;
      for (const v of pts) { const g = heightAt(v.x, v.y); minG = Math.min(minG, g); sumG += g; }
      const avgG = sumG / pts.length;

      if (CANOPY.test(p.use)) {
        // 캐노피: 지상 4m 위 얇은 판
        const g = new THREE.ExtrudeGeometry(shape, { depth: 0.4, bevelEnabled: false }).applyMatrix4(LAY_FLAT);
        g.translate(0, avgG + 4, 0);
        pushGeom(g, avgG + 4, 0.4, 3, seed, cat);
        continue;
      }

      const bottom = minG - 1.0;
      const top = avgG + h;
      let g;
      try {
        g = new THREE.ExtrudeGeometry(shape, { depth: top - bottom, bevelEnabled: false });
      } catch { continue; }
      g.applyMatrix4(LAY_FLAT).translate(0, bottom, 0);
      pushGeom(g, avgG, h, floorH, seed, cat);
      colliders.push({ pts: pts.map((v) => [v.x, v.y]), top, bi: ranges.length }); // bi: 이 건물의 ranges 인덱스

      // 파라펫 (평지붕 난간): 외곽을 1m 올림 → 지붕 가장자리 그림자로 입체감
      if (h >= 8 && pts.length <= 40) {
        const frame = footprintFrame(pts);
        if (frame && frame.area > 60) {
          const inner = pts.map((v) => v.clone().lerp(frame.c, Math.min(0.6 / Math.sqrt(frame.area) * 2, 0.15)));
          if (inner.every((v) => pointInPoly(v, pts))) {
            const ring = new THREE.Shape(pts);
            ring.holes.push(new THREE.Path(inner.slice().reverse()));
            try {
              const pg = new THREE.ExtrudeGeometry(ring, { depth: 1.0, bevelEnabled: false }).applyMatrix4(LAY_FLAT).translate(0, top, 0);
              pushGeom(pg, avgG, h, floorH, seed, cat);
            } catch { /* 자기교차 폴리곤 무시 */ }
          }
          // 옥탑
          if (h >= 20 && pointInPoly(frame.c, pts)) {
            const rg = new THREE.ExtrudeGeometry(rooftopShape(frame, frame.area), { depth: 3.5, bevelEnabled: false })
              .applyMatrix4(LAY_FLAT).translate(0, top, 0);
            pushGeom(rg, top, h, 1000, seed, cat); // floorH 크게 → 창문 없음
          }
        }
      }
    }
    const count = positions.length / 3 - start;
    if (count) ranges.push({ start, count, props: { ...p, _h: h, _est: est, _cat: cat, _facade: curMat } });
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 4));
  geom.setAttribute('aCat', new THREE.Float32BufferAttribute(cats, 1));
  geom.setAttribute('aMat', new THREE.Float32BufferAttribute(mats, 1));
  geom.computeBoundingSphere();

  const mesh = new THREE.Mesh(geom, createBuildingMaterial());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return { mesh, ranges, colliders };
}

export function findRange(ranges, vertexIndex) {
  let lo = 0, hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid];
    if (vertexIndex < r.start) hi = mid - 1;
    else if (vertexIndex >= r.start + r.count) lo = mid + 1;
    else return r;
  }
  return null;
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
