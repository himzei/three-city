import * as THREE from 'three';
import { project, unproject, lonToPx, latToPx } from './geo.js';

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
export async function createTerrain(meta, imageryTiles) {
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
  const heightAt = (east, north) => rawAt(...unproject([east, north])) - base;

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
    // 범위 밖에서는 텍스처를 쓰지 않음 (가장자리 픽셀이 늘어지는 현상 방지)
    mat.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `
        vec4 sampledDiffuseColor = texture2D(map, vMapUv);
        float inImg = step(0.0, vMapUv.x) * step(vMapUv.x, 1.0) * step(0.0, vMapUv.y) * step(vMapUv.y, 1.0);
        diffuseColor *= mix(vec4(1.0), sampledDiffuseColor, inImg);`);
    };
  }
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
  return { group, mesh, heightAt, base, relief: top - base, hasImagery: !!img };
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
