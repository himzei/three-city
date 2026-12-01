import * as THREE from 'three';
import { project, unproject, lonToPx, latToPx } from './geo.js';
import { SEASON_GLSL, seasonUniform } from './season.js';

const loadImage = (url) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`이미지 로드 실패: ${url}`));
    img.src = url;
  });

/** 타일 범위를 하나의 캔버스로 이어붙인다 */
async function stitch(tiles) {
  const { z, x0, x1, y0, y1, path } = tiles;
  const canvas = document.createElement('canvas');
  canvas.width = (x1 - x0 + 1) * 256;
  canvas.height = (y1 - y0 + 1) * 256;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const jobs = [];
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const url = '/data/' + path.replace('{z}', z).replace('{x}', x).replace('{y}', y);
      jobs.push(loadImage(url).then((img) => ctx.drawImage(img, (x - x0) * 256, (y - y0) * 256)));
    }
  await Promise.all(jobs);
  return { canvas, ctx };
}

/**
 * 지형: terrarium DEM → 높이 함수 + 지면 메시
 * 높이 기준(y=0)은 bbox 안의 최저 고도
 */
/**
 * @param vz 높이 과장 배율 (1 = 실제). heightAt 에 곱해지므로 건물·도로·나무가 모두 함께 따라감
 */
export async function createTerrain(meta, imageryTiles, { vz = 1 } = {}) {
  const t = meta.terrain;
  const { canvas, ctx } = await stitch(t);
  const W = canvas.width, H = canvas.height;
  const px = ctx.getImageData(0, 0, W, H).data;
  const elev = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) elev[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;

  const ox = t.x0 * 256, oy = t.y0 * 256;
  const rawAt = (lon, lat) => {
    const fx = Math.min(Math.max(lonToPx(lon, t.z) - ox - 0.5, 0), W - 1.001);
    const fy = Math.min(Math.max(latToPx(lat, t.z) - oy - 0.5, 0), H - 1.001);
    const ix = Math.floor(fx), iy = Math.floor(fy), dx = fx - ix, dy = fy - iy;
    const i = iy * W + ix;
    return (elev[i] * (1 - dx) + elev[i + 1] * dx) * (1 - dy) + (elev[i + W] * (1 - dx) + elev[i + W + 1] * dx) * dy;
  };

  // 기준 고도 = bbox 내 최저
  const [w, s, e, n] = meta.bbox;
  let base = Infinity, top = -Infinity;
  for (let i = 0; i <= 40; i++)
    for (let j = 0; j <= 40; j++) {
      const h = rawAt(w + ((e - w) * i) / 40, s + ((n - s) * j) / 40);
      base = Math.min(base, h);
      top = Math.max(top, h);
    }
  /** 장면 좌표 (east, north) → 지면 y */
  const heightAt = (east, north) => (rawAt(...unproject([east, north])) - base) * vz;

  // 지면 메시: 타일 영역 전체
  const lonW = (ox / 256 / 2 ** t.z) * 360 - 180;
  const lonE = (((t.x1 + 1) * 256) / 256 / 2 ** t.z) * 360 - 180;
  const tile2lat = (py) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / (256 * 2 ** t.z)))) * 180) / Math.PI;
  const latN = tile2lat(oy), latS = tile2lat((t.y1 + 1) * 256);
  const [x0, z0n] = project([lonW, latS]);
  const [x1, z1n] = project([lonE, latN]);
  const sizeX = x1 - x0, sizeN = z1n - z0n;
  const STEP = 8;
  const segX = Math.round(sizeX / STEP), segN = Math.round(sizeN / STEP);

  const geom = new THREE.PlaneGeometry(sizeX, sizeN, segX, segN);
  geom.rotateX(-Math.PI / 2); // plane XY → XZ (y 위)
  geom.translate(x0 + sizeX / 2, 0, -(z0n + sizeN / 2));
  const pos = geom.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const uv = geom.attributes.uv;
  const urban = new THREE.Color('#a7a596'), forest = new THREE.Color('#4e6638'), grass = new THREE.Color('#8a9a64');
  const c = new THREE.Color();

  let img = null;
  if (imageryTiles) {
    try {
      img = await stitch(imageryTiles);
    } catch (err) {
      console.warn(err);
    }
  }

  for (let i = 0; i < pos.count; i++) {
    const ex = pos.getX(i), nz = -pos.getZ(i);
    const h = heightAt(ex, nz);
    pos.setY(i, h);
    // 경사·고도로 지면 색 (항공사진 없을 때)
    const slope = Math.abs(heightAt(ex + STEP, nz) - heightAt(ex - STEP, nz)) + Math.abs(heightAt(ex, nz + STEP) - heightAt(ex, nz - STEP));
    const k = THREE.MathUtils.smoothstep(h + slope * 2, 18, 45);
    c.copy(urban).lerp(grass, THREE.MathUtils.smoothstep(slope, 1.5, 4) * 0.6).lerp(forest, k);
    colors.set([c.r, c.g, c.b], i * 3);
    if (img) {
      const [lon, lat] = unproject([ex, nz]);
      const it = imageryTiles;
      const u = (lonToPx(lon, it.z) - it.x0 * 256) / img.canvas.width;
      const v = 1 - (latToPx(lat, it.z) - it.y0 * 256) / img.canvas.height;
      uv.setXY(i, u, v);
      // 항공사진 범위 안은 흰색(텍스처 그대로), 밖은 지면색
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) colors.set([1, 1, 1], i * 3);
    }
  }
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    polygonOffset: true,
    polygonOffsetFactor: 4,
    polygonOffsetUnits: 4,
  });
  if (img) {
    const tex = new THREE.CanvasTexture(img.canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    mat.map = tex;
  }
  // 등고선 · 고도 색 (uContour 0 → 1 로 켬). 해발 = 장면 높이 / vz + base
  const contour = { uContour: { value: 0 }, uBase: { value: base }, uVz: { value: vz }, uRange: { value: new THREE.Vector2(base, base + Math.max(120, top - base + 60)) } };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, contour);
    sh.uniforms.uSeason = seasonUniform;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vTerrY;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTerrY = (modelMatrix * vec4(transformed, 1.0)).y;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vTerrY;\nuniform float uContour, uBase, uVz;\nuniform vec2 uRange;\n' + SEASON_GLSL)
      .replace('#include <map_fragment>', `
        #ifdef USE_MAP
          // 범위 밖에서는 텍스처를 쓰지 않음 (가장자리 픽셀이 늘어지는 현상 방지)
          vec4 sampledDiffuseColor = texture2D(map, vMapUv);
          float inImg = step(0.0, vMapUv.x) * step(vMapUv.x, 1.0) * step(0.0, vMapUv.y) * step(vMapUv.y, 1.0);
          diffuseColor *= mix(vec4(1.0), sampledDiffuseColor, inImg);
          diffuseColor.rgb = seasonGround(diffuseColor.rgb); // 계절: 사진 속 녹지만
        #endif
        if (uContour > 0.0) {
          float elev = vTerrY / uVz + uBase;
          // 고도 색: 낮음(초록) → 중간(황토) → 높음(갈색) → 정상(밝은 회색)
          float h01 = clamp((elev - uRange.x) / (uRange.y - uRange.x), 0.0, 1.0);
          vec3 ramp = mix(vec3(0.33, 0.52, 0.26), vec3(0.80, 0.70, 0.38), smoothstep(0.0, 0.45, h01));
          ramp = mix(ramp, vec3(0.58, 0.38, 0.22), smoothstep(0.4, 0.8, h01));
          ramp = mix(ramp, vec3(0.93, 0.92, 0.88), smoothstep(0.8, 1.0, h01));
          diffuseColor.rgb = mix(diffuseColor.rgb, ramp, 0.5 * uContour);
          // 등고선: 10 m 가는 선, 50 m 굵은 선 (화면 두께 일정)
          float e10 = elev / 10.0, e50 = elev / 50.0;
          float l10 = 1.0 - min(abs(fract(e10 - 0.5) - 0.5) / max(fwidth(e10), 1e-4), 1.0);
          float l50 = 1.0 - min(abs(fract(e50 - 0.5) - 0.5) / max(fwidth(e50) * 1.8, 1e-4), 1.0);
          float line = max(l10 * 0.45, l50 * 0.9);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.30, 0.17, 0.08), line * uContour);
        }`);
  };
  const mesh = new THREE.Mesh(geom, mat);
  mesh.receiveShadow = true;

  // 타일 영역 밖은 평지로
  const far = new THREE.Mesh(
    new THREE.PlaneGeometry(40000, 40000).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: '#8f9a74', roughness: 1, polygonOffset: true, polygonOffsetFactor: 8, polygonOffsetUnits: 8 }),
  );
  far.position.y = -1;
  far.receiveShadow = true;

  const group = new THREE.Group();
  group.add(mesh, far);
  return {
    group, mesh, heightAt, base, relief: top - base, hasImagery: !!img,
    imagery: img ? { canvas: img.canvas, tiles: imageryTiles } : null,
    setContour: (on) => (contour.uContour.value = on ? 1 : 0),
    /** 장면 높이 → 해발 (m) */
    elevationAt: (east, north) => (rawAt(...unproject([east, north]))),
    vz,
    extent: { x0, x1, n0: z0n, n1: z1n }, // 지형 메시 범위 (east, north)
    farPlane: far,
  };
}

/**
 * 원경 지형: 반경 ~20 km 저해상도 DEM(z12) + 항공사진(z14)
 *  - 가까운 지형 범위 안은 그리지 않음 (경계 40 m 는 겹쳐서 틈 방지, 약간 아래로 내려 가까운 지형이 이기게)
 *  - 바깥 가장자리 3 km 는 높이를 기준면으로 서서히 낮춰 절벽처럼 끊기지 않게
 */
export async function createFarTerrain(meta, base, near, { vz = 1 } = {}) {
  const t = meta.farTerrain;
  const { canvas, ctx } = await stitch(t);
  const W = canvas.width, H = canvas.height;
  const px = ctx.getImageData(0, 0, W, H).data;
  const elev = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) elev[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
  const ox = t.x0 * 256, oy = t.y0 * 256;
  const rawAt = (lon, lat) => {
    const fx = Math.min(Math.max(lonToPx(lon, t.z) - ox - 0.5, 0), W - 1.001);
    const fy = Math.min(Math.max(latToPx(lat, t.z) - oy - 0.5, 0), H - 1.001);
    const ix = Math.floor(fx), iy = Math.floor(fy), dx = fx - ix, dy = fy - iy;
    const i = iy * W + ix;
    return (elev[i] * (1 - dx) + elev[i + 1] * dx) * (1 - dy) + (elev[i + W] * (1 - dx) + elev[i + W + 1] * dx) * dy;
  };
  const tile2lon = (x) => (x / 2 ** t.z) * 360 - 180;
  const tile2lat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** t.z))) * 180) / Math.PI;
  const [x0, n0] = project([tile2lon(t.x0), tile2lat(t.y1 + 1)]);
  const [x1, n1] = project([tile2lon(t.x1 + 1), tile2lat(t.y0)]);
  const sizeX = x1 - x0, sizeN = n1 - n0;
  const STEP = 100;
  const geom = new THREE.PlaneGeometry(sizeX, sizeN, Math.round(sizeX / STEP), Math.round(sizeN / STEP));
  geom.rotateX(-Math.PI / 2);
  geom.translate(x0 + sizeX / 2, 0, -(n0 + sizeN / 2));
  const pos = geom.attributes.position, uv = geom.attributes.uv;
  let img = null;
  if (meta.farImagery) {
    try { img = await stitch(meta.farImagery); } catch (e) { console.warn(e); }
  }
  const FADE = 3000;
  for (let i = 0; i < pos.count; i++) {
    const e = pos.getX(i), n = -pos.getZ(i);
    const [lon, lat] = unproject([e, n]);
    const edge = Math.min(e - x0, x1 - e, n - n0, n1 - n);
    const k = THREE.MathUtils.smoothstep(edge, 0, FADE);
    pos.setY(i, (rawAt(lon, lat) - base) * vz * k - 2.5);
    if (img) {
      const it = meta.farImagery;
      uv.setXY(i, (lonToPx(lon, it.z) - it.x0 * 256) / img.canvas.width, 1 - (latToPx(lat, it.z) - it.y0 * 256) / img.canvas.height);
    }
  }
  geom.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color: img ? '#ffffff' : '#7d8a62', roughness: 1, polygonOffset: true, polygonOffsetFactor: 6, polygonOffsetUnits: 6 });
  if (img) {
    const tex = new THREE.CanvasTexture(img.canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    mat.map = tex;
  }
  // 가까운 지형 범위 안쪽(40 m 안으로)은 버림
  const M = 40;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uNear = { value: new THREE.Vector4(near.x0 + M, near.x1 - M, near.n0 + M, near.n1 - M) };
    sh.uniforms.uSeason = seasonUniform;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFarXZ;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvFarXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFarXZ;\nuniform vec4 uNear;\n' + SEASON_GLSL)
      .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.rgb = seasonGround(diffuseColor.rgb);')
      .replace('void main() {', `void main() {
        float farN = -vFarXZ.y;
        if (vFarXZ.x > uNear.x && vFarXZ.x < uNear.y && farN > uNear.z && farN < uNear.w) discard;`);
  };
  const mesh = new THREE.Mesh(geom, mat);
  mesh.name = 'farTerrain';
  mesh.receiveShadow = false;
  /** 원경 지면 높이 (장면 y, 가장자리 낮춤 포함) */
  const heightAt = (e, n) => {
    const edge = Math.min(e - x0, x1 - e, n - n0, n1 - n);
    if (edge < 0) return null;
    return (rawAt(...unproject([e, n])) - base) * vz * THREE.MathUtils.smoothstep(edge, 0, FADE) - 2.5;
  };
  return { mesh, extent: { x0, x1, n0, n1 }, hasImagery: !!img, heightAt };
}

/** DEM 없이 평지 */
export function flatTerrain() {
  const far = new THREE.Mesh(
    new THREE.PlaneGeometry(40000, 40000).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: '#8a957a', roughness: 1, polygonOffset: true, polygonOffsetFactor: 4, polygonOffsetUnits: 4 }),
  );
  far.receiveShadow = true;
  const group = new THREE.Group();
  group.add(far);
  return { group, mesh: far, heightAt: () => 0, base: 0, relief: 0, hasImagery: false };
}
