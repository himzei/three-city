/**
 * 공공 건물 SHP 가져오기 (data/raw/buildings/*.shp)
 *
 *  - 도로명주소 전자지도 건물 TL_SPBD_BULD (juso.go.kr, EPSG:5179)
 *      BULD_NM, GRO_FLO_CO(지상층수), UND_FLO_CO, BDTYP_CD(용도코드) …
 *  - GIS건물통합정보 AL_D010 (V-World/국가공간정보포털, EPSG:5186 등)
 *      A9 용도명, A11 구조명, A13 사용승인일, A16 높이, A24 건물명, A26 지상층수 …
 *
 * 좌표계는 .prj 로 판별하고, 없으면 좌표 범위로 추정한다. DBF 인코딩은 .cpg → 없으면 CP949.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as shapefile from 'shapefile';
import proj4 from 'proj4';

const DEFS = {
  'EPSG:5179': '+proj=tmerc +lat_0=38 +lon_0=127.5 +k=0.9996 +x_0=1000000 +y_0=2000000 +ellps=GRS80 +units=m +no_defs',
  'EPSG:5186': '+proj=tmerc +lat_0=38 +lon_0=127 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +units=m +no_defs',
  'EPSG:5187': '+proj=tmerc +lat_0=38 +lon_0=129 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +units=m +no_defs',
  'EPSG:5174': '+proj=tmerc +lat_0=38 +lon_0=127.0028902777778 +k=1 +x_0=200000 +y_0=500000 +ellps=bessel +units=m +no_defs +towgs84=-115.80,474.99,674.11,1.16,-2.31,-1.63,6.43',
  'EPSG:4326': '+proj=longlat +datum=WGS84 +no_defs',
};

/** 건축물 용도코드(앞 2자리) → 용도명 */
/** 건축물 구조코드 → 구조명 */
export const STRUCT_CODE = {
  11: '벽돌구조', 12: '블록구조', 13: '석구조', 19: '기타조적구조', 21: '철근콘크리트구조', 22: '프리캐스트콘크리트구조',
  29: '기타콘크리트구조', 31: '철골구조', 32: '경량철골구조', 33: '강파이프구조', 39: '기타강구조', 41: '철골철근콘크리트구조',
  42: '철골콘크리트구조', 49: '기타철골철근콘크리트구조', 51: '일반목구조', 52: '통나무구조', 99: '기타구조',
};

export const USE_CODE = {
  '01': '단독주택', '02': '공동주택', '03': '제1종근린생활시설', '04': '제2종근린생활시설', '05': '문화및집회시설',
  '06': '종교시설', '07': '판매시설', '08': '운수시설', '09': '의료시설', '10': '교육연구시설', '11': '노유자시설',
  '12': '수련시설', '13': '운동시설', '14': '업무시설', '15': '숙박시설', '16': '위락시설', '17': '공장',
  '18': '창고시설', '19': '위험물저장및처리시설', '20': '자동차관련시설', '21': '동물및식물관련시설',
  '22': '자원순환관련시설', '23': '교정및군사시설', '24': '방송통신시설', '25': '발전시설', '26': '묘지관련시설',
  '27': '관광휴게시설', '28': '장례시설', '29': '야영장시설',
};

function pickProjection(shpPath, sampleXY) {
  const prj = shpPath.replace(/\.shp$/i, '.prj');
  if (fs.existsSync(prj)) {
    const wkt = fs.readFileSync(prj, 'utf8');
    // 흔한 한국 좌표계는 이름/파라미터로 직접 매핑 (WKT 파서보다 확실)
    const lon0 = Number(wkt.match(/central_meridian"?,\s*([\d.]+)/i)?.[1]);
    const fe = Number(wkt.match(/false_easting"?,\s*([\d.]+)/i)?.[1]);
    const fn = Number(wkt.match(/false_northing"?,\s*([\d.]+)/i)?.[1]);
    const bessel = /bessel/i.test(wkt);
    if (/GEOGCS/i.test(wkt) && !/PROJCS/i.test(wkt)) return ['EPSG:4326', DEFS['EPSG:4326']];
    if (lon0 === 127.5 && fe === 1000000 && fn === 2000000) return ['EPSG:5179', DEFS['EPSG:5179']];
    if (!bessel && lon0 === 127 && fe === 200000 && fn === 600000) return ['EPSG:5186', DEFS['EPSG:5186']];
    if (!bessel && lon0 === 129 && fe === 200000 && fn === 600000) return ['EPSG:5187', DEFS['EPSG:5187']];
    if (bessel && fe === 200000 && fn === 500000) return ['EPSG:5174', DEFS['EPSG:5174']];
    try {
      proj4(wkt, DEFS['EPSG:4326'], [0, 0]);
      return ['prj', wkt];
    } catch { /* 아래 추정으로 */ }
  }
  const [x, y] = sampleXY;
  if (Math.abs(x) <= 180 && Math.abs(y) <= 90) return ['EPSG:4326', DEFS['EPSG:4326']];
  if (x > 700000 && y > 1300000) return ['EPSG:5179', DEFS['EPSG:5179']];
  return ['EPSG:5186', DEFS['EPSG:5186']];
}

const firstCoord = (g) => {
  let c = g.coordinates;
  while (Array.isArray(c[0])) c = c[0];
  return c;
};
const mapCoords = (g, fn) => {
  const rec = (c) => (typeof c[0] === 'number' ? fn(c) : c.map(rec));
  return { type: g.type, coordinates: rec(g.coordinates) };
};
const get = (p, ...keys) => {
  for (const k of keys) {
    const v = p[k] ?? p[k.toLowerCase()];
    if (v !== undefined && v !== null && String(v).trim() !== '') return typeof v === 'string' ? v.trim() : v;
  }
  return undefined;
};
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** SHP 속성 → 공통 스키마 */
function normalize(p, kind) {
  const useCode = String(get(p, 'BDTYP_CD', 'A8', 'MAIN_PRPOS_CODE') ?? '');
  const use = get(p, 'A9', 'MAIN_PRPOS_CODE_NM', 'BDTYP_NM') ?? USE_CODE[useCode.slice(0, 2)] ?? '';
  return {
    source: kind,
    height: num(get(p, 'A16', 'BULD_HG', 'HEIGHT')),
    floors: num(get(p, 'A26', 'GRO_FLO_CO', 'GROUND_FLOOR_CO')),
    under: num(get(p, 'A27', 'UND_FLO_CO', 'UNDGRND_FLOOR_CO')),
    name: get(p, 'A24', 'BULD_NM', 'BULD_NM_DC') ?? '',
    dong: get(p, 'A25', 'BULD_DONG_NM') ?? '',
    use,
    useCode,
    structure: get(p, 'A11', 'STRCT_CODE_NM') ?? '',
    approved: String(get(p, 'A13', 'USE_CONFM_DE') ?? ''),
    pnu: String(get(p, 'A2', 'PNU') ?? ''),
  };
}

export function findBuildingShps(rawDir) {
  const dir = path.join(rawDir, 'buildings');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /\.shp$/i.test(f)).map((f) => path.join(dir, f));
}

/** bbox(WGS84) 와 겹치는 건물만 읽어 GeoJSON Feature[] 로 */
export async function importBuildingShps(files, bbox) {
  const out = [];
  let kindAll = '';
  for (const file of files) {
    const cpg = file.replace(/\.shp$/i, '.cpg');
    let encoding = fs.existsSync(cpg) ? fs.readFileSync(cpg, 'utf8').trim().toLowerCase() : 'euc-kr';
    if (/949|euc|ks_c/.test(encoding)) encoding = 'euc-kr';
    if (/utf-?8/.test(encoding)) encoding = 'utf-8';

    const src = await shapefile.open(file, file.replace(/\.shp$/i, '.dbf'), { encoding });
    let first = await src.read();
    if (first.done) continue;
    const [crsName, def] = pickProjection(file, firstCoord(first.value.geometry));
    const toWgs = proj4(def, DEFS['EPSG:4326']);

    // bbox 를 원본 좌표계로 변환해 빠르게 거름
    const corners = [[bbox[0], bbox[1]], [bbox[2], bbox[1]], [bbox[2], bbox[3]], [bbox[0], bbox[3]]].map((c) => toWgs.inverse(c));
    const sx0 = Math.min(...corners.map((c) => c[0])), sx1 = Math.max(...corners.map((c) => c[0]));
    const sy0 = Math.min(...corners.map((c) => c[1])), sy1 = Math.max(...corners.map((c) => c[1]));

    const props0 = first.value.properties;
    const kind = 'A0' in props0 || 'A26' in props0 ? 'GIS건물통합정보' : 'GRO_FLO_CO' in props0 ? '도로명주소 건물' : '건물 SHP';
    kindAll = kindAll && kindAll !== kind ? '건물 SHP' : kind;
    console.log(`  ${path.basename(file)} · 좌표계 ${crsName} · 인코딩 ${encoding} · ${kind}`);
    console.log('  속성 필드:', Object.keys(props0).join(', '));

    let n = 0, kept = 0;
    for (let r = first; !r.done; r = await src.read()) {
      n++;
      const f = r.value;
      if (!f.geometry || !/Polygon/.test(f.geometry.type)) continue;
      let inside = false;
      mapCoords(f.geometry, ([x, y]) => {
        if (!inside && x >= sx0 && x <= sx1 && y >= sy0 && y <= sy1) inside = true;
        return [x, y];
      });
      if (!inside) continue;
      const geometry = mapCoords(f.geometry, (c) => toWgs.forward([c[0], c[1]]));
      const id = String(get(f.properties, 'A1', 'BD_MGT_SN', 'GIS_IDNTFC_NO') ?? `${path.basename(file)}#${n}`);
      out.push({ type: 'Feature', properties: { id, ...normalize(f.properties, kind) }, geometry });
      kept++;
      if (n % 50000 === 0) process.stdout.write(`\r  ${n.toLocaleString()}건 검사 · ${kept.toLocaleString()}동 선택   `);
    }
    process.stdout.write(`\r  ${n.toLocaleString()}건 검사 · ${kept.toLocaleString()}동 선택   \n`);
  }
  return { feats: out, source: kindAll || '건물 SHP' };
}
