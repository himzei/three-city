// lon/lat ↔ 로컬 미터 (등장방형 근사, 수 km 범위에서 충분히 정확)
// 장면 좌표: x = 동(+), y = 위(+), z = 남(+)  → 북쪽은 -z
let LON0 = 0, LAT0 = 0, KX = 1, KY = 1;

export function setOrigin([lon, lat]) {
  LON0 = lon;
  LAT0 = lat;
  KY = 110574;
  KX = 111320 * Math.cos((lat * Math.PI) / 180);
}
/** [lon, lat] → [east, north] (m) */
export const project = ([lon, lat]) => [(lon - LON0) * KX, (lat - LAT0) * KY];
/** [east, north] → [lon, lat] */
export const unproject = ([e, n]) => [LON0 + e / KX, LAT0 + n / KY];

// Web Mercator 타일 픽셀 좌표 (zoom z, 256px 타일)
export const lonToPx = (lon, z) => ((lon + 180) / 360) * 2 ** z * 256;
export const latToPx = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z * 256;
};

export const polygonsOf = (geom) =>
  geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];

/** 폴리라인을 maxSeg(m) 이하 간격으로 촘촘하게 (지형에 붙이기 위함) */
export function densify(pts, maxSeg) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / maxSeg));
    for (let k = 1; k <= n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
  }
  return out;
}
