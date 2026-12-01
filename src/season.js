/**
 * 계절 색 (숲 · 가로수 · 항공사진 속 녹지)
 *
 *  uSeason: 0 봄 · 1 여름 · 2 가을 · 3 겨울 (소수는 두 계절 사이, 4 = 다시 봄)
 *  모든 재질이 같은 uniform 객체를 공유 → 값만 바꾸면 즉시 반영
 *  '자동' 은 날짜로 계산 (대구 기준 대략: 4월 봄꽃 · 6~9월 신록 · 10월 말 단풍 절정 · 12월 낙엽)
 */
export const seasonUniform = { value: 1 };

const KEYS = [ // [연중 일자, 계절 값]
  [1, 3], [74, 3], // ~3월 15일 겨울
  [100, 4], [145, 4], // 4월 10일 ~ 5월 25일 봄
  [166, 5], [263, 5], // 6월 15일 ~ 9월 20일 여름
  [298, 6], [324, 6], // 10월 25일 ~ 11월 20일 가을
  [339, 7], [366, 7], // 12월 5일 ~ 겨울
];

export function seasonFromDate(d = new Date()) {
  const doy = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 86400000);
  for (let i = 0; i < KEYS.length - 1; i++) {
    const [d0, s0] = KEYS[i], [d1, s1] = KEYS[i + 1];
    if (doy >= d0 && doy <= d1) return (s0 + ((doy - d0) / Math.max(1, d1 - d0)) * (s1 - s0)) % 4;
  }
  return 3;
}

export const SEASON_VALUE = { spring: 0, summer: 1, autumn: 2, winter: 3 };
const NAMES = ['봄', '여름', '가을', '겨울'];
export function seasonLabel(s) {
  const i = Math.floor(s) % 4, f = s - Math.floor(s);
  if (f < 0.2) return NAMES[i];
  if (f > 0.8) return NAMES[(i + 1) % 4];
  return `${NAMES[i]} → ${NAMES[(i + 1) % 4]}`;
}

/** GLSL: 색은 모두 선형 공간 */
export const SEASON_GLSL = /* glsl */ `
uniform float uSeason;
vec3 sLin(vec3 c) { return pow(c, vec3(2.2)); }
vec3 seasonBlend(vec3 c0, vec3 c1, vec3 c2, vec3 c3) {
  float s = mod(uSeason, 4.0);
  float f = fract(s);
  int i = int(floor(s));
  vec3 a = i == 0 ? c0 : i == 1 ? c1 : i == 2 ? c2 : c3;
  vec3 b = i == 0 ? c1 : i == 1 ? c2 : i == 2 ? c3 : c0;
  return mix(a, b, f);
}
// 나무: base = 여름 항공사진 색, pine = 상록수(소나무), rnd = 나무마다 다른 난수
vec3 seasonTree(vec3 base, float pine, float rnd) {
  if (pine > 0.5) {
    return seasonBlend(base * vec3(1.0, 1.08, 0.92), base, base * 0.96, base * vec3(0.82, 0.86, 0.74));
  }
  vec3 spring = rnd < 0.07 ? sLin(vec3(0.96, 0.80, 0.86)) // 벚꽃 · 진달래
              : mix(base, sLin(vec3(0.60, 0.78, 0.34)), 0.6); // 연두 새잎
  vec3 pal = rnd < 0.30 ? sLin(vec3(0.84, 0.43, 0.12))  // 주황
           : rnd < 0.48 ? sLin(vec3(0.68, 0.17, 0.10))  // 빨강
           : rnd < 0.74 ? sLin(vec3(0.88, 0.68, 0.18))  // 노랑
           :              sLin(vec3(0.54, 0.35, 0.18)); // 갈색
  vec3 autumn = mix(base, pal, 0.82);
  vec3 winter = sLin(vec3(0.44, 0.38, 0.32)) * (0.8 + 0.35 * rnd); // 낙엽 진 가지
  return seasonBlend(spring, base, autumn, winter);
}
// 항공사진 속 녹지(풀·숲)만 계절색으로
vec3 seasonGround(vec3 c) {
  float veg = clamp((2.0 * c.g - c.r - c.b) / max(c.g, 1e-3) * 1.6, 0.0, 1.0);
  float lum = dot(c, vec3(0.30, 0.59, 0.11));
  vec3 sc = seasonBlend(c * vec3(1.08, 1.14, 0.88), c, vec3(lum) * vec3(1.55, 0.98, 0.52), vec3(lum) * vec3(1.22, 1.04, 0.86));
  return mix(c, sc, veg);
}
`;

/** InstancedMesh 나무 재질에 계절색 적용. forestKind: true 면 납작한 수관(소나무) 판정 사용 */
export function applySeasonToTrees(material, { forestKind = true } = {}) {
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (sh, r) => {
    prev?.(sh, r);
    sh.uniforms.uSeason = seasonUniform;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${SEASON_GLSL}`)
      .replace('#include <color_vertex>', `
        #if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )
          vColor = vec3(1.0);
          #ifdef USE_COLOR
            vColor *= color;
          #endif
          #ifdef USE_INSTANCING_COLOR
            float tSx = length(instanceMatrix[0].xyz), tSy = length(instanceMatrix[1].xyz);
            float tPine = ${forestKind ? 'step(tSy / max(tSx, 1e-3), 0.7)' : '0.0'};
            float tRnd = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
            vColor *= seasonTree(instanceColor.rgb, tPine, tRnd);
          #endif
        #endif`);
  };
  material.customProgramCacheKey = () => `season-tree-${forestKind}`;
  material.needsUpdate = true;
}
