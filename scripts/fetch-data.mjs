#!/usr/bin/env node
/**
 * 대구 수성구 황금동 3D 데이터 수집기
 *
 *  - 범위   : OSM 법정동 경계(relation 8864374) → bbox
 *  - 건물   : 국토교통부 GIS건물통합정보 (V-World WFS getBldgisSpceWFS, typename=dt_d010)
 *             실패/키 없음/`--osm-buildings` 지정 시 OSM 건물로 대체
 *  - 도로   : OSM highway 라인 (기본)
 *             data/raw/realwidth_roads.geojson 이 있으면 실폭도로 폴리곤을 사용
 *
 * 결과: public/data/{meta,boundary,buildings,roads}.json  (모두 WGS84 lon/lat GeoJSON)
 *
 * .env 형식 (둘 다 지원)
 *   VWORLD_KEY=...          ← GIS건물통합정보(V-World) 호출 키
 *   VWORLD_DOMAIN=http://localhost:5173   (V-World 키 등록 도메인, 선택)
 *   DATA_GO_KR_KEY=...      ← 공공데이터포털 키
 *   또는 키 값 한 줄만      ← DATA_GO_KR_KEY 로 간주
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBuildingShps, importBuildingShps, USE_CODE, STRUCT_CODE } from './import-shp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'data');
const RAW = path.join(ROOT, 'data', 'raw');
const args = new Set(process.argv.slice(2));

const HWANGGEUM_RELATION = 8864374; // 황금동(법정동), 수성구, 대구
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const UA = 'three-city-demo/0.1';

// ───────────────────────── env ─────────────────────────
function loadEnv() {
  const file = path.join(ROOT, '.env');
  const env = {};
  if (!fs.existsSync(file)) return env;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) {
      env.DATA_GO_KR_KEY ??= line; // 키 값만 있는 줄
    } else {
      env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    }
  }
  // 별칭: WORLD_KEY / WORLD_DOMAIN (V 누락), DATA_API_KEY
  env.VWORLD_KEY ??= env.WORLD_KEY;
  env.VWORLD_DOMAIN ??= env.WORLD_DOMAIN;
  env.DATA_GO_KR_KEY ??= env.DATA_API_KEY;
  return { ...env, ...pick(process.env, ['VWORLD_KEY', 'VWORLD_DOMAIN', 'DATA_GO_KR_KEY']) };
}
const pick = (o, ks) => Object.fromEntries(ks.filter((k) => o[k]).map((k) => [k, o[k]]));

// ───────────────────────── utils ─────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const writeJSON = (name, obj) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, name), JSON.stringify(obj));
  console.log(`  → public/data/${name}`);
};

async function overpass(query) {
  // 응답 캐시 (data/cache) — 재실행 시 Overpass 재요청 생략. --refresh 로 무시
  const { createHash } = await import('node:crypto');
  const cacheFile = path.join(ROOT, 'data', 'cache', createHash('sha1').update(query).digest('hex') + '.json');
  if (!args.has('--refresh') && fs.existsSync(cacheFile)) return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  const json = await overpassFetch(query);
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(json));
  return json;
}
async function overpassFetch(query) {
  let lastErr;
  for (const url of OVERPASS) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(query),
          signal: AbortSignal.timeout(180_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch (e) {
        lastErr = e;
        console.warn(`  ! Overpass ${new URL(url).host} 실패 (${e.message}), 재시도…`);
        await sleep(3000 * (attempt + 1));
      }
    }
  }
  throw new Error(`Overpass 실패: ${lastErr?.message}`);
}

// EPSG:3857 <-> WGS84
const R = 6378137;
const toMerc = (lon, lat) => [
  (lon * Math.PI * R) / 180,
  R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)),
];
const fromMerc = (x, y) => [
  (x / R) * (180 / Math.PI),
  (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI),
];

// ───────────────────────── 1. 경계 / bbox ─────────────────────────
async function fetchBoundary() {
  console.log('[1/7] 황금동 경계 (OSM relation %d)', HWANGGEUM_RELATION);
  const data = await overpass(`[out:json][timeout:60];relation(${HWANGGEUM_RELATION});out geom;`);
  const rel = data.elements[0];
  if (!rel) throw new Error('경계 relation을 찾지 못함');

  const outers = rel.members
    .filter((m) => m.type === 'way' && m.role === 'outer' && m.geometry)
    .map((m) => m.geometry.map((p) => [p.lon, p.lat]));
  const rings = stitchRings(outers);

  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (const ring of rings)
    for (const [lon, lat] of ring) {
      minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
      minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
    }
  const bbox = [minLon, minLat, maxLon, maxLat];
  console.log('  bbox =', bbox.map((v) => v.toFixed(6)).join(', '));

  writeJSON('boundary.json', {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: { name: rel.tags?.name ?? '황금동', osm_id: rel.id },
      geometry: { type: 'MultiPolygon', coordinates: rings.map((r) => [r]) },
    }],
  });
  return bbox;
}

/** outer way 조각들을 닫힌 링으로 이어붙인다 */
function stitchRings(segments) {
  const segs = segments.map((s) => s.slice());
  const rings = [];
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  while (segs.length) {
    let ring = segs.shift();
    let grew = true;
    while (!same(ring[0], ring[ring.length - 1]) && grew) {
      grew = false;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        const end = ring[ring.length - 1];
        if (same(end, s[0])) ring = ring.concat(s.slice(1));
        else if (same(end, s[s.length - 1])) ring = ring.concat(s.slice(0, -1).reverse());
        else continue;
        segs.splice(i, 1);
        grew = true;
        break;
      }
    }
    rings.push(ring);
  }
  return rings;
}

// ───────────────────────── 2. 건물 ─────────────────────────
/** GIS건물통합정보 속성 → 공통 스키마. 필드명이 소스/버전마다 달라 후보를 모두 확인 */
const FIELD = {
  height: ['buld_hg', 'bld_hg', 'height', 'hg', 'a16', 'A16', '높이'],
  floors: ['ground_floor_co', 'grnd_flr_co', 'grnd_floor_co', 'gro_flo_co', 'grnd_flr', 'a26', 'A26', '지상층수'],
  under: ['undgrnd_floor_co', 'ugrnd_flr_co', 'und_flo_co', 'a27', 'A27', '지하층수'],
  name: ['buld_nm', 'bld_nm', 'a24', 'A24', '건물명'],
  dong: ['buld_dong_nm', 'dong_nm', 'a25', 'A25', '건물동명'],
  use: ['main_prpos_code_nm', 'buld_prpos_nm', 'prpos_nm', 'a9', 'A9', '건축물용도명'],
  useCode: ['main_prpos_code', 'buld_prpos_code', 'a8', 'A8', '건축물용도코드'],
  structure: ['strct_code_nm', 'buld_strct_nm', 'a11', 'A11', '건축물구조명'],
  approved: ['use_confm_de', 'useaprv_de', 'a13', 'A13', '사용승인일자'],
  pnu: ['pnu', 'a2', 'A2', '고유번호'],
};
function firstOf(props, keys) {
  for (const k of keys) {
    const v = props[k] ?? props[k.toUpperCase()];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

function normalizeGisBuilding(props) {
  const useCode = String(firstOf(props, FIELD.useCode) ?? '');
  const structRaw = firstOf(props, FIELD.structure) ?? firstOf(props, ['strct_code']);
  return {
    source: 'GIS건물통합정보',
    height: num(firstOf(props, FIELD.height)),
    floors: num(firstOf(props, FIELD.floors)),
    under: num(firstOf(props, FIELD.under)),
    name: firstOf(props, FIELD.name) ?? '',
    dong: firstOf(props, FIELD.dong) ?? '',
    use: firstOf(props, FIELD.use) ?? USE_CODE[useCode.slice(0, 2)] ?? '',
    useCode,
    structure: STRUCT_CODE[structRaw] ?? (typeof structRaw === 'string' && /\D/.test(structRaw) ? structRaw : ''),
    totalArea: num(firstOf(props, ['totar', 'A14', '연면적'])), // 연면적 (m²)
    buildArea: num(firstOf(props, ['ar', 'A12', '건축면적'])), // 건축면적 (m²)
    approved: String(firstOf(props, FIELD.approved) ?? ''),
    pnu: String(firstOf(props, FIELD.pnu) ?? ''),
  };
}

/** 좌표 배열을 lon/lat 로 변환 (EPSG:3857 이거나 lat,lon 순서인 경우 처리) */
function toLonLat(pt) {
  let [a, b] = pt;
  if (Math.abs(a) > 180 || Math.abs(b) > 180) return fromMerc(a, b); // 미터 좌표
  if (a < 90 && b > 90) [a, b] = [b, a]; // 한국: lat≈35, lon≈128 → 순서 뒤집힘
  return [a, b];
}
function mapCoords(geom, fn) {
  const rec = (c) => (typeof c[0] === 'number' ? fn(c) : c.map(rec));
  return { type: geom.type, coordinates: rec(geom.coordinates) };
}

async function vworldTile(key, domain, [x0, y0, x1, y1]) {
  const q = new URLSearchParams({
    key,
    typename: 'dt_d010',
    bbox: `${x0},${y0},${x1},${y1},EPSG:3857`,
    srsName: 'EPSG:3857',
    maxFeatures: '1000',
    resultType: 'results',
    output: 'application/json',
  });
  // 주의: domain 파라미터를 붙이면 INCORRECT_KEY 가 남. 등록 도메인은 Referer 헤더로 전달
  const res = await fetch(`https://api.vworld.kr/ned/wfs/getBldgisSpceWFS?${q}`, {
    headers: { 'User-Agent': UA, Referer: domain || 'http://localhost:5173' },
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    // OGC ServiceExceptionReport: <ServiceException code="...">메시지</ServiceException>
    const m = text.match(/<ServiceException[^>]*?(?:code="([^"]*)")?[^>]*>([\s\S]*?)<\/ServiceException>/);
    if (m) throw new Error(`V-World 예외 [${m[1] ?? '-'}] ${m[2].replace(/<!\[CDATA\[|\]\]>/g, '').trim()}`);
    throw new Error(`JSON 아님 (HTTP ${res.status}): ${text.slice(0, 600).replace(/\s+/g, ' ')}`);
  }
  if (!Array.isArray(json.features)) {
    throw new Error(`오류 응답: ${JSON.stringify(json).slice(0, 300)}`);
  }
  return json.features;
}

async function fetchGisBuildings(bbox, key, domain) {
  const [mx0, my0] = toMerc(bbox[0], bbox[1]);
  const [mx1, my1] = toMerc(bbox[2], bbox[3]);
  const STEP = 500; // m
  const queue = [];
  for (let x = mx0; x < mx1; x += STEP)
    for (let y = my0; y < my1; y += STEP)
      queue.push([x, y, Math.min(x + STEP, mx1), Math.min(y + STEP, my1)]);

  const seen = new Map();
  let printedKeys = false;
  let done = 0;
  while (queue.length) {
    const tile = queue.shift();
    const feats = await vworldTile(key, domain, tile);
    if (feats.length >= 1000) {
      // 최대 건수에 걸리면 4분할
      const [x0, y0, x1, y1] = tile;
      const xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
      queue.push([x0, y0, xm, ym], [xm, y0, x1, ym], [x0, ym, xm, y1], [xm, ym, x1, y1]);
      continue;
    }
    for (const f of feats) {
      if (!f.geometry) continue;
      if (!printedKeys) {
        console.log('  속성 필드:', Object.keys(f.properties ?? {}).join(', '));
        printedKeys = true;
      }
      const id = f.id ?? f.properties?.gis_idntfc_no ?? JSON.stringify(f.geometry.coordinates).slice(0, 80);
      if (seen.has(id)) continue;
      seen.set(id, {
        type: 'Feature',
        properties: { id: String(id), ...normalizeGisBuilding(f.properties ?? {}) },
        geometry: mapCoords(f.geometry, toLonLat),
      });
    }
    done++;
    process.stdout.write(`\r  타일 ${done} 완료 · 건물 ${seen.size}동   `);
    await sleep(150);
  }
  process.stdout.write('\n');
  return [...seen.values()];
}

async function fetchOsmBuildings(bbox) {
  const [w, s, e, n] = bbox;
  const data = await overpass(
    `[out:json][timeout:120];(way["building"](${s},${w},${n},${e});relation["building"]["type"="multipolygon"](${s},${w},${n},${e}););out geom;`,
  );
  const feats = [];
  for (const el of data.elements) {
    const t = el.tags ?? {};
    let rings = [];
    if (el.type === 'way' && el.geometry) rings = [el.geometry.map((p) => [p.lon, p.lat])];
    else if (el.type === 'relation') {
      const outer = stitchRings(el.members.filter((m) => m.role === 'outer' && m.geometry).map((m) => m.geometry.map((p) => [p.lon, p.lat])));
      const inner = stitchRings(el.members.filter((m) => m.role === 'inner' && m.geometry).map((m) => m.geometry.map((p) => [p.lon, p.lat])));
      rings = outer.length === 1 ? [outer[0], ...inner] : [];
      if (outer.length > 1) {
        feats.push(...outer.map((o, i) => osmFeature(`${el.type}/${el.id}/${i}`, t, [o])));
        continue;
      }
    }
    if (rings.length && rings[0].length >= 4) feats.push(osmFeature(`${el.type}/${el.id}`, t, rings));
  }
  return feats;
}
function osmFeature(id, t, rings) {
  return {
    type: 'Feature',
    properties: {
      id,
      source: 'OSM',
      height: num(parseFloat(t.height)),
      floors: num(t['building:levels']),
      under: num(t['building:levels:underground']),
      name: t.name ?? '',
      dong: '',
      use: t.building !== 'yes' ? t.building : '',
      useCode: '',
      structure: '',
      approved: '',
      pnu: '',
    },
    geometry: { type: 'Polygon', coordinates: rings },
  };
}

/** V-World 인증키(UUID 형식)만 반환. data.go.kr 키 등 다른 형식이면 경고 후 null */
const UUID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;
let warnedKey = false;
function vworldKey(env) {
  const key = env.VWORLD_KEY ?? env.DATA_GO_KR_KEY;
  if (key && UUID.test(key)) return key;
  if (!warnedKey) {
    warnedKey = true;
    console.warn(key
      ? '  ! VWORLD_KEY 가 V-World 인증키 형식(XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX)이 아닙니다 (data.go.kr 키는 V-World에서 인증되지 않음). V-World 요청을 건너뜁니다.'
      : '  ! VWORLD_KEY 없음 — V-World 요청을 건너뜁니다.');
  }
  return null;
}

// ── 폴리곤 헬퍼 (lon/lat) ──
const pipLL = ([x, y], ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
};
const outerRings = (g) => (g.type === 'Polygon' ? [g.coordinates[0]] : g.type === 'MultiPolygon' ? g.coordinates.map((p) => p[0]) : []);
const ringCentroid = (ring) => ring.reduce((s, p) => [s[0] + p[0] / ring.length, s[1] + p[1] / ring.length], [0, 0]);
const ringAreaM2 = (ring) => {
  const lat = ring[0][1] * Math.PI / 180, kx = 111320 * Math.cos(lat), ky = 110574;
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j][0] * kx * ring[i][1] * ky - ring[i][0] * kx * ring[j][1] * ky;
  return Math.abs(a) / 2;
};
function indexPolys(feats) {
  return feats.map((f) => {
    const rings = outerRings(f.geometry);
    const all = rings.flat();
    return { f, rings, box: [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))] };
  });
}
const findContaining = (idx, c) => idx.find((g) => c[0] >= g.box[0] && c[0] <= g.box[2] && c[1] >= g.box[1] && c[1] <= g.box[3] && g.rings.some((r) => pipLL(c, r)));

/** V-World 도로명주소 건물(LT_C_SPBD): 지상층수·건물명 (전체 페이지) */
async function fetchSpbd(bbox, key, referer) {
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const q = `service=data&request=GetFeature&data=LT_C_SPBD&key=${key}&geomFilter=BOX(${bbox.join(',')})&size=1000&page=${page}&format=json&crs=EPSG:4326&geometry=true&attribute=true`;
    const j = await (await fetch(`https://api.vworld.kr/req/data?${q}`, { headers: { 'User-Agent': UA, Referer: referer } })).json();
    const r = j.response;
    if (r.status === 'NOT_FOUND') break;
    if (r.status !== 'OK') throw new Error(`${r.error?.code ?? r.status} ${r.error?.text ?? ''}`);
    out.push(...r.result.featureCollection.features);
    if (page >= Number(r.page.total)) break;
    await sleep(150);
  }
  return out;
}

let spbdCache = null;

/**
 * 최신화: 도로명주소 건물(LT_C_SPBD, 수시 갱신)을 현존 기준으로 삼아 GIS건물통합정보를 보정
 *  ① 주소 DB 에만 있는 건물(신축) → 추가
 *  ② 주소 DB 에 없는 GIS 건물(멸실 추정) → 신축 건물과 겹치거나, 50 m 안에 같은 처지의 건물이 3동 이상 모여 있으면(재개발 구역) 제거
 *     홀로 떨어진 건물은 대조 오차일 수 있어 남김
 */
function syncWithAddressDb(feats) {
  if (!spbdCache?.length) return;
  const overlaps = (aIdx, b) => b.rings.some((r) => findContaining(aIdx, ringCentroid(r)));
  const boxHit = (a, b) => a.box[0] <= b.box[2] && a.box[2] >= b.box[0] && a.box[1] <= b.box[3] && a.box[3] >= b.box[1];
  const S = indexPolys(spbdCache);
  let G = indexPolys(feats);
  const matched = (g, I) => overlaps(I, g) || I.some((s) => boxHit(s, g) && s.rings.some((r) => g.rings.some((gr) => pipLL(ringCentroid(r), gr))));

  // ① 신축
  const fresh = S.filter((sp) => !matched(sp, G));
  const freshIdx = indexPolys(fresh.map((x) => x.f));
  // ② 멸실 추정
  const orphans = G.filter((g) => g.f.properties.source === 'GIS건물통합정보' && !matched(g, S));
  const cen = new Map(orphans.map((g) => [g, ringCentroid(g.rings[0])]));
  const dist = (a, b) => Math.hypot((a[0] - b[0]) * 90300, (a[1] - b[1]) * 110574);
  const remove = new Set();
  for (const g of orphans) {
    const c = cen.get(g);
    const cluster = orphans.filter((o) => o !== g && dist(cen.get(o), c) < 50).length >= 3;
    if (cluster || matched(g, freshIdx)) remove.add(g.f);
  }
  for (let i = feats.length - 1; i >= 0; i--) if (remove.has(feats[i])) feats.splice(i, 1);
  for (const sp of fresh) {
    const q = sp.f.properties, fl = Number(q.gro_flo_co) || undefined;
    feats.push({
      type: 'Feature',
      properties: {
        id: `spbd/${q.bd_mgt_sn}`, source: '도로명주소 건물 (신축 반영)', height: undefined, floors: fl, under: Number(q.und_flo_co) || undefined,
        name: q.buld_nm || '', dong: q.buld_nm_dc || '', use: '', useCode: '', structure: '', approved: '', pnu: '', floorsSrc: fl ? '도로명주소 건물' : undefined,
      },
      geometry: sp.f.geometry,
    });
  }
  console.log(`  최신화(도로명주소 건물 기준): 신축 ${fresh.length}동 추가, 멸실 추정 ${remove.size}동 제거 (주소 DB에 없지만 남긴 건물 ${orphans.length - remove.size}동)`);
}

/** 높이·층수가 빈 공공 건물 채우기: ① 도로명주소 건물 층수 ② 주변 아파트 층수 중앙값(추정) */
async function fillMissingFloors(feats, bbox, env) {
  const missing = () => feats.filter((f) => !f.properties.height && !f.properties.floors);
  console.log(`  높이·층수 없는 건물 ${missing().length}동 → 보완`);
  const key = vworldKey(env);
  if (key) {
    try {
      const spbd = await fetchSpbd(bbox, key, env.VWORLD_DOMAIN || 'http://localhost:5173');
      spbdCache = spbd;
      const idx = indexPolys(spbd);
      let n = 0;
      for (const f of missing()) {
        const p = f.properties;
        // GIS 건물 중심이 도로명주소 건물 안 (또는 그 반대)
        let hit = null;
        for (const ring of outerRings(f.geometry)) { hit = findContaining(idx, ringCentroid(ring)); if (hit) break; }
        if (!hit) {
          const gi = indexPolys([f]);
          hit = idx.find((s) => s.rings.some((r) => findContaining(gi, ringCentroid(r))));
        }
        const fl = Number(hit?.f.properties.gro_flo_co);
        if (!fl) continue;
        p.floors = fl;
        p.under = Number(hit.f.properties.und_flo_co) || p.under;
        p.name ||= hit.f.properties.buld_nm || '';
        p.dong ||= hit.f.properties.buld_nm_dc || '';
        p.floorsSrc = '도로명주소 건물';
        n++;
      }
      console.log(`  도로명주소 건물(${spbd.length}동)에서 층수 ${n}동 보완`);
    } catch (e) {
      console.warn('  ! 도로명주소 건물 조회 실패:', e.message);
    }
  }
  // 남은 큰 공동주택: 반경 150 m 안 공동주택(5층 이상) 층수 중앙값
  const apts = feats.filter((f) => /공동주택|apartments/.test(f.properties.use) && f.properties.floors >= 5)
    .map((f) => ({ c: ringCentroid(outerRings(f.geometry)[0]), fl: f.properties.floors }));
  let est = 0;
  for (const f of missing()) {
    const p = f.properties;
    const ring = outerRings(f.geometry)[0];
    if (!ring || !/공동주택|apartments/.test(p.use) || ringAreaM2(ring) < 250) continue;
    const c = ringCentroid(ring);
    const near = apts.filter((a) => Math.hypot((a.c[0] - c[0]) * 90300, (a.c[1] - c[1]) * 110574) < 150).map((a) => a.fl).sort((a, b) => a - b);
    if (!near.length) continue;
    p.floors = near[Math.floor(near.length / 2)];
    p.floorsSrc = '주변 아파트 추정';
    est++;
  }
  if (est) console.log(`  주변 아파트 층수로 ${est}동 추정`);
  console.log(`  남은 높이·층수 없음 ${missing().length}동`);
}

/**
 * 재개발 반영: 공공 데이터에 옛 건물만 남고 신축 아파트가 없는 곳을 OSM 으로 보완
 *  ① OSM 의 큰 건물(8층 이상 또는 아파트, 250 m² 이상) 자리에 공공 데이터 고층 건물이 없으면
 *     → OSM 건물 추가, 그 자리의 옛 건물 제거
 *  ② 신축 동이 2개 이상 들어간 아파트 단지 → 단지 안의 2015년 이전 승인 5층 이하 건물은 철거로 보고 제거,
 *     단지 안의 나머지 OSM 건물(상가·커뮤니티 등)도 추가
 */
async function reconcileRedevelopment(feats, bbox) {
  let osm, areas;
  try {
    osm = await fetchOsmBuildings(bbox);
    areas = (await queryPlaces(bbox)).areas.filter((a) => a.kind === 'complex');
  } catch (e) {
    console.warn('  ! 재개발 반영 생략:', e.message);
    return;
  }
  const gIdx = indexPolys(feats);
  const removed = new Set();
  const added = new Set();
  const osmFeature = (o) => ({ ...o, properties: { ...o.properties, source: 'OSM (신축 반영)', floorsSrc: o.properties.floors ? 'OSM' : undefined } });
  const underOsm = (o) => {
    const oIdx = indexPolys([o]);
    const under = gIdx.filter((g) => !removed.has(g.f) && g.rings.some((r) => findContaining(oIdx, ringCentroid(r))));
    const cont = findContaining(gIdx, ringCentroid(outerRings(o.geometry)[0]));
    if (cont && !removed.has(cont.f) && !under.includes(cont)) under.push(cont);
    return under;
  };

  for (const o of osm) {
    const p = o.properties;
    const ring = outerRings(o.geometry)[0];
    // 층수가 확인된 OSM 고층 건물만 근거로 삼음 (층수 모르는 건물로 공공 데이터를 덮어쓰지 않음)
    if (!ring || ringAreaM2(ring) < 250 || !((p.floors ?? 0) >= 8)) continue;
    const oFl = p.floors;
    const under = underOsm(o);
    const hasTower = under.some((g) => (g.f.properties.floors ?? 0) >= oFl * 0.6 || (g.f.properties.height ?? 0) >= oFl * 2.9 * 0.6);
    if (hasTower) continue;
    under.forEach((g) => removed.add(g.f));
    added.add(o);
  }

  // 재개발 단지 정리
  const cleared = [];
  for (const a of areas) {
    const inArea = (ring) => pipLL(ringCentroid(ring), a.ring);
    if ([...added].filter((o) => inArea(outerRings(o.geometry)[0])).length < 2) continue;
    cleared.push(a.name);
    for (const g of gIdx) {
      if (removed.has(g.f) || !inArea(g.rings[0])) continue;
      const p = g.f.properties;
      const yr = Number(String(p.approved || '').slice(0, 4)) || 0;
      if ((p.floors ?? 0) <= 5 && (p.height ?? 0) < 18 && yr < 2015) removed.add(g.f);
    }
    for (const o of osm) {
      const ring = outerRings(o.geometry)[0];
      if (!ring || added.has(o) || !inArea(ring)) continue;
      if (underOsm(o).length === 0) added.add(o); // 남은 공공 건물과 겹치지 않는 OSM 건물
    }
  }

  if (!added.size) return;
  for (let i = feats.length - 1; i >= 0; i--) if (removed.has(feats[i])) feats.splice(i, 1);
  for (const o of added) feats.push(osmFeature(o));
  console.log(`  재개발 반영: OSM 신축 ${added.size}동 추가, 옛 건물 ${removed.size}동 제거${cleared.length ? ` (단지: ${cleared.join(', ')})` : ''}`);
}

/** OSM 건물 이름(아파트 동 번호·학교 건물명 등)을 위치가 겹치는 공공 데이터 건물로 옮김 */
async function transferOsmNames(feats, bbox) {
  let osm;
  try { osm = await fetchOsmBuildings(bbox); } catch (e) { console.warn('  ! OSM 이름 이전 생략:', e.message); return; }
  const pip = ([x, y], ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[i], [bx, by] = ring[j];
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    }
    return inside;
  };
  const outer = (g) => (g.type === 'Polygon' ? [g.coordinates[0]] : g.type === 'MultiPolygon' ? g.coordinates.map((p) => p[0]) : []);
  const centroid = (ring) => ring.reduce((s, p) => [s[0] + p[0] / ring.length, s[1] + p[1] / ring.length], [0, 0]);
  const gis = feats.map((f) => {
    const rings = outer(f.geometry);
    const all = rings.flat();
    return { f, rings, box: [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))] };
  });
  let moved = 0;
  for (const o of osm) {
    const p = o.properties;
    if (!p.name && !p.floors && !p.height) continue;
    for (const ring of outer(o.geometry)) {
      const c = centroid(ring);
      const hit = gis.find((g) => c[0] >= g.box[0] && c[0] <= g.box[2] && c[1] >= g.box[1] && c[1] <= g.box[3] && g.rings.some((r) => pip(c, r)));
      if (!hit) continue;
      const hp = hit.f.properties;
      if (p.name && !hp.name) { hp.name = p.name; moved++; }
      if (!hp.use && p.use) hp.use = p.use;
      // 공공 데이터에 높이·층수가 없으면 OSM 층수/높이 사용
      if (!hp.height && (!hp.floors || hp.floorsSrc === '주변 아파트 추정') && (p.floors || p.height)) {
        hp.floors = p.floors ?? hp.floors;
        hp.height = p.height ?? hp.height;
        hp.floorsSrc = 'OSM';
      }
      break;
    }
  }
  console.log(`  OSM 이름 ${moved}개를 공공 건물에 이전`);
}

async function fetchBuildings(bbox, env) {
  console.log('[2/7] 건물');
  // 1순위: data/raw/buildings/*.shp (도로명주소 건물 / GIS건물통합정보 파일)
  const shps = findBuildingShps(RAW);
  if (shps.length && !args.has('--osm-buildings')) {
    console.log(`  로컬 SHP ${shps.length}개 사용`);
    const r = await importBuildingShps(shps, bbox);
    if (r.feats.length) return r;
    console.warn('  ! SHP 에서 황금동 범위 건물을 찾지 못함 (시도/시군구 파일이 맞는지 확인)');
  }
  const key = vworldKey(env);
  if (!args.has('--osm-buildings') && key) {
    console.log('  GIS건물통합정보 (V-World WFS) 요청');
    try {
      const feats = await fetchGisBuildings(bbox, key, env.VWORLD_DOMAIN);
      if (feats.length) {
        await fillMissingFloors(feats, bbox, env);
        await reconcileRedevelopment(feats, bbox);
        syncWithAddressDb(feats);
        await transferOsmNames(feats, bbox);
        return { feats, source: 'GIS건물통합정보' };
      }
      console.warn('  ! 결과 0건');
    } catch (e) {
      console.warn('  ! GIS건물통합정보 실패:', e.message);
      console.warn('    V-World 인증키가 필요할 수 있습니다 → .env 에 VWORLD_KEY=..., VWORLD_DOMAIN=... 추가');
    }
  }
  console.log('  OSM 건물로 대체');
  return { feats: await fetchOsmBuildings(bbox), source: 'OSM' };
}

// ───────────────────────── 3. 도로 ─────────────────────────
const ROAD_WIDTH = {
  motorway: 22, trunk: 20, primary: 18, secondary: 14, tertiary: 10,
  motorway_link: 8, trunk_link: 8, primary_link: 7, secondary_link: 7, tertiary_link: 6,
  residential: 6, unclassified: 6, living_street: 5, service: 4,
  pedestrian: 4, footway: 2, path: 1.5, cycleway: 2, steps: 2, track: 3,
};

async function fetchRoads(bbox) {
  console.log('[3/7] 도로');
  const realWidth = path.join(RAW, 'realwidth_roads.geojson');
  if (fs.existsSync(realWidth)) {
    console.log('  실폭도로 파일 사용:', path.relative(ROOT, realWidth));
    const gj = JSON.parse(fs.readFileSync(realWidth, 'utf8'));
    const [w, s, e, n] = bbox;
    const feats = gj.features.filter((f) => {
      let hit = false;
      mapCoords(f.geometry, ([lon, lat]) => {
        if (lon >= w && lon <= e && lat >= s && lat <= n) hit = true;
        return [lon, lat];
      });
      return hit;
    }).map((f) => ({ ...f, geometry: mapCoords(f.geometry, toLonLat), properties: { kind: 'realwidth', ...f.properties } }));
    return { feats, source: '실폭도로' };
  }

  const [w, s, e, n] = bbox;
  const data = await overpass(`[out:json][timeout:120];way["highway"](${s},${w},${n},${e});out geom tags;`);
  const feats = [];
  for (const el of data.elements) {
    const t = el.tags ?? {};
    const hw = t.highway;
    if (!(hw in ROAD_WIDTH) || !el.geometry) continue;
    const lanes = num(t.lanes);
    const width = num(parseFloat(t.width)) ?? (lanes ? Math.max(lanes * 3.25, ROAD_WIDTH[hw]) : ROAD_WIDTH[hw]);
    feats.push({
      type: 'Feature',
      properties: { id: `way/${el.id}`, kind: hw, name: t.name ?? '', width, oneway: t.oneway === 'yes', bridge: t.bridge === 'yes', tunnel: t.tunnel === 'yes' || t.covered === 'yes', layer: Number(t.layer ?? 0) },
      geometry: { type: 'LineString', coordinates: el.geometry.map((p) => [p.lon, p.lat]) },
    });
  }
  return { feats, source: 'OSM' };
}

// ───────────────────────── 4. 지형(DEM) / 항공사진 타일 ─────────────────────────
const lonToTile = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const latToTile = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
};
/** bbox 를 margin(m) 만큼 넓힌 영역을 덮는 타일 범위 */
function tileRange(bbox, z, margin) {
  const dLat = margin / 110574;
  const dLon = margin / (111320 * Math.cos((((bbox[1] + bbox[3]) / 2) * Math.PI) / 180));
  return {
    z,
    x0: Math.floor(lonToTile(bbox[0] - dLon, z)),
    x1: Math.floor(lonToTile(bbox[2] + dLon, z)),
    y0: Math.floor(latToTile(bbox[3] + dLat, z)),
    y1: Math.floor(latToTile(bbox[1] - dLat, z)),
  };
}
async function downloadTiles(range, dir, urlOf, ext, headers = {}) {
  const { z, x0, x1, y0, y1 } = range;
  const total = (x1 - x0 + 1) * (y1 - y0 + 1);
  let n = 0;
  const jobs = [];
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) jobs.push([x, y]);
  const worker = async () => {
    while (jobs.length) {
      const [x, y] = jobs.shift();
      const file = path.join(OUT, dir, String(z), String(x), `${y}.${ext}`);
      if (!fs.existsSync(file)) {
        const res = await fetch(urlOf(z, x, y), { headers: { 'User-Agent': UA, ...headers } });
        const type = res.headers.get('content-type') ?? '';
        if (!res.ok || !type.startsWith('image/')) {
          const body = (await res.text()).slice(0, 300).replace(/\s+/g, ' ');
          throw new Error(`타일 ${z}/${x}/${y} 실패 (HTTP ${res.status}, ${type}): ${body}`);
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      }
      process.stdout.write(`\r  ${dir}: ${++n}/${total}   `);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  process.stdout.write('\n');
  return { ...range, path: `${dir}/{z}/{x}/{y}.${ext}` };
}

async function fetchTerrain(bbox) {
  console.log('[4/7] 지형 DEM (AWS Terrain Tiles, terrarium)');
  return downloadTiles(
    tileRange(bbox, 15, 500), 'terrain',
    (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`, 'png',
  );
}

async function fetchImagery(bbox, env) {
  console.log('[5/7] 항공사진 (V-World Satellite WMTS)');
  const key = vworldKey(env);
  if (!key || args.has('--no-imagery')) return null;
  const domain = env.VWORLD_DOMAIN;
  try {
    return await downloadTiles(
      tileRange(bbox, 17, 500), 'imagery',
      (z, x, y) => `https://api.vworld.kr/req/wmts/1.0.0/${key}/Satellite/${z}/${y}/${x}.jpeg${domain ? `?domain=${encodeURIComponent(domain)}` : ''}`,
      'jpeg', domain ? { Referer: domain } : {},
    );
  } catch (e) {
    console.warn('  ! 항공사진 실패:', e.message);
    return null;
  }
}

// ───────────────────────── 7. 이름 보강: 단지·학교 구역 + 장소(POI) ─────────────────────────
async function fetchPlaces(bbox) {
  console.log('[7/7] 건물 이름 보강 (OSM 단지·구역·장소)');
  const { areas, pois } = await queryPlaces(bbox);
  console.log(`  구역 ${areas.length}개 · 장소 ${pois.length}개`);
  writeJSON('places.json', { areas, pois });
}

/** OSM 단지·학교 구역 + 장소(POI) (Overpass 응답은 캐시됨) */
async function queryPlaces(bbox) {
  const [w, s, e, n] = bbox;
  const B = `(${s},${w},${n},${e})`;
  const data = await overpass(`[out:json][timeout:120];(
    way["landuse"="residential"]["name"]${B};
    relation["landuse"="residential"]["name"]${B};
    way["amenity"~"^(school|university|college|hospital|kindergarten)$"]["name"]${B};
    relation["amenity"~"^(school|university|college|hospital)$"]["name"]${B};
    node["name"]["amenity"]${B}; node["name"]["shop"]${B}; node["name"]["office"]${B};
    node["name"]["healthcare"]${B}; node["name"]["tourism"]${B}; node["name"]["leisure"]${B};
  );out geom;`);
  const areas = [], pois = [];
  for (const el of data.elements) {
    const t = el.tags ?? {};
    if (el.type === 'node') {
      pois.push({ name: t.name, kind: t.amenity ?? t.shop ?? t.office ?? t.healthcare ?? t.tourism ?? t.leisure ?? '', lon: el.lon, lat: el.lat });
      continue;
    }
    let rings = [];
    if (el.type === 'way' && el.geometry) rings = [el.geometry.map((p) => [p.lon, p.lat])];
    else if (el.type === 'relation') rings = stitchRings(el.members.filter((m) => m.role === 'outer' && m.geometry).map((m) => m.geometry.map((p) => [p.lon, p.lat])));
    for (const r of rings) if (r.length >= 4) areas.push({ name: t.name, kind: t.landuse === 'residential' ? 'complex' : t.amenity, ring: r });
  }
  return { areas, pois };
}

// ───────────────────────── 9. 산 (숲 영역 · 넓은 항공사진 · 원경 지형) ─────────────────────────
const tileToLon = (x, z) => (x / 2 ** z) * 360 - 180;
const tileToLat = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

/**
 * 산을 사실적으로 그리기 위한 데이터
 *  - nature.json : OSM 숲(landuse=forest, natural=wood/scrub) · 공원 영역 (지형 타일 범위 전체)
 *  - 항공사진    : 지형(z15) 타일 범위 전체를 z17 로 (산이 bbox 밖까지 이어지므로)
 *  - 원경        : 반경 약 15 km 지형 z12 + 항공사진 z14 (도시를 둘러싼 산 능선)
 */
async function fetchNature(meta, env) {
  console.log('[9] 산 (숲 영역 · 항공사진 확장 · 원경 지형)');
  const t = meta.terrain;
  const ext = [tileToLon(t.x0, t.z), tileToLat(t.y1 + 1, t.z), tileToLon(t.x1 + 1, t.z), tileToLat(t.y0, t.z)]; // w,s,e,n
  const B = `(${ext[1]},${ext[0]},${ext[3]},${ext[2]})`;
  const data = await overpass(`[out:json][timeout:180];(
    way["landuse"="forest"]${B}; relation["landuse"="forest"]${B};
    way["natural"~"^(wood|scrub)$"]${B}; relation["natural"~"^(wood|scrub)$"]${B};
    way["leisure"~"^(park|nature_reserve)$"]${B}; relation["leisure"~"^(park|nature_reserve)$"]${B};
  );out geom;`);
  const forests = [], parks = [];
  for (const el of data.elements) {
    const tg = el.tags ?? {};
    let rings = [];
    if (el.type === 'way' && el.geometry) rings = [el.geometry.map((p) => [p.lon, p.lat])];
    else if (el.type === 'relation') rings = stitchRings(el.members.filter((m) => m.role === 'outer' && m.geometry).map((m) => m.geometry.map((p) => [p.lon, p.lat])));
    const isPark = tg.leisure === 'park' || tg.leisure === 'nature_reserve';
    for (const r of rings) if (r.length >= 4) (isPark ? parks : forests).push({ name: tg.name ?? '', kind: tg.landuse ?? tg.natural ?? tg.leisure, ring: r });
  }
  // 산봉우리 (원경 범위까지: 이름 · 해발)
  const fr = tileRange([meta.center[0], meta.center[1], meta.center[0], meta.center[1]], 12, 15000);
  const FB = `(${tileToLat(fr.y1 + 1, 12)},${tileToLon(fr.x0, 12)},${tileToLat(fr.y0, 12)},${tileToLon(fr.x1 + 1, 12)})`;
  const pk = await overpass(`[out:json][timeout:120];node["natural"~"^(peak|hill)$"]["name"]${FB};out;`).catch((e) => {
    console.warn('  ! 산봉우리 실패:', e.message);
    return { elements: [] };
  });
  const peaks = pk.elements.map((el) => ({ name: el.tags.name, ele: Number(String(el.tags.ele ?? '').replace(/[^\d.]/g, '')) || null, lon: el.lon, lat: el.lat }));
  console.log(`  숲 ${forests.length}개 · 공원 ${parks.length}개 · 봉우리 ${peaks.length}곳`);
  writeJSON('nature.json', { forests, parks, peaks });

  // 항공사진: 지형 범위 전체 (z17)
  const key = vworldKey(env);
  const domain = env.VWORLD_DOMAIN;
  const vw = (layer) => (z, x, y) => `https://api.vworld.kr/req/wmts/1.0.0/${key}/${layer}/${z}/${y}/${x}.jpeg${domain ? `?domain=${encodeURIComponent(domain)}` : ''}`;
  const hdr = domain ? { Referer: domain } : {};
  if (key && !args.has('--no-imagery')) {
    const k = 2 ** (17 - t.z);
    const img = { z: 17, x0: t.x0 * k, x1: (t.x1 + 1) * k - 1, y0: t.y0 * k, y1: (t.y1 + 1) * k - 1 };
    console.log(`  항공사진 확장 z17 ${(img.x1 - img.x0 + 1) * (img.y1 - img.y0 + 1)}장`);
    await downloadTiles(img, 'imagery', vw('Satellite'), 'jpeg', hdr);
    meta.imagery = { ...img, path: 'imagery/{z}/{x}/{y}.jpeg' };
  }

  // 원경: 중심에서 반경 ~15 km
  const far = tileRange([meta.center[0], meta.center[1], meta.center[0], meta.center[1]], 12, 15000);
  await downloadTiles(far, 'terrain', (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`, 'png');
  meta.farTerrain = { ...far, path: 'terrain/{z}/{x}/{y}.png' };
  if (key && !args.has('--no-imagery')) {
    const k = 2 ** (14 - 12);
    const fi = { z: 14, x0: far.x0 * k, x1: (far.x1 + 1) * k - 1, y0: far.y0 * k, y1: (far.y1 + 1) * k - 1 };
    console.log(`  원경 항공사진 z14 ${(fi.x1 - fi.x0 + 1) * (fi.y1 - fi.y0 + 1)}장`);
    try {
      await downloadTiles(fi, 'imagery', vw('Satellite'), 'jpeg', hdr);
      meta.farImagery = { ...fi, path: 'imagery/{z}/{x}/{y}.jpeg' };
    } catch (e) { console.warn('  ! 원경 항공사진 실패:', e.message); }
  }
  writeJSON('meta.json', meta);
}

// ───────────────────────── 8. 철도 (도시철도 3호선 모노레일 등) ─────────────────────────
/** OSM 철도 선로 + 역 (bbox 바깥 400m 까지: 화면 가장자리에서 끊기지 않게) */
async function fetchRail(bbox) {
  console.log('[8] 철도 (OSM 선로·역)');
  const m = 0.0045; // ≈ 400 m
  const [w, s, e, n] = [bbox[0] - m, bbox[1] - m, bbox[2] + m, bbox[3] + m];
  const B = `(${s},${w},${n},${e})`;
  const data = await overpass(`[out:json][timeout:120];(
    way["railway"~"^(monorail|subway|light_rail|rail)$"]${B};
    node["railway"~"^(station|halt)$"]${B};
    node["public_transport"="station"]${B};
  );out geom;`);
  const lines = [], stations = new Map();
  for (const el of data.elements) {
    const t = el.tags ?? {};
    if (el.type === 'way' && el.geometry) {
      lines.push({
        id: `way/${el.id}`, kind: t.railway, name: t.name ?? '', line: t.line ?? t.ref ?? '',
        bridge: t.bridge === 'yes' || t.bridge === 'viaduct', layer: Number(t.layer) || 0,
        level: t.level ?? '', tunnel: t.tunnel === 'yes', service: t.service ?? '',
        coords: el.geometry.map((p) => [p.lon, p.lat]),
      });
    } else if (el.type === 'node' && t.name) {
      const key = t.name.replace(/역$/, '');
      if (!stations.has(key)) stations.set(key, { name: t.name.endsWith('역') ? t.name : `${t.name}역`, kind: t.station ?? t.railway, line: t.line ?? t.network ?? '', lon: el.lon, lat: el.lat });
    }
  }
  console.log(`  선로 ${lines.length}개 (${[...new Set(lines.map((l) => l.kind))].join(', ') || '없음'}) · 역 ${stations.size}곳`);
  writeJSON('rail.json', { lines, stations: [...stations.values()] });
  return { lines: lines.length, stations: stations.size };
}

// ───────────────────────── 6. 버스 정류소 · 경유 노선 (TAGO) ─────────────────────────
const TAGO = 'https://apis.data.go.kr/1613000';
const DAEGU = 22;
async function tago(env, svc, op, params) {
  const q = new URLSearchParams({ _type: 'json', numOfRows: '200', pageNo: '1', ...params });
  // serviceKey 는 이미 인코딩된 키일 수 있으므로 그대로 붙임
  const url = `${TAGO}/${svc}/${op}?serviceKey=${env.DATA_GO_KR_KEY}&${q}`;
  const text = await (await fetch(url, { signal: AbortSignal.timeout(20000) })).text();
  let j;
  try { j = JSON.parse(text); } catch { throw new Error(text.slice(0, 200).replace(/\s+/g, ' ')); }
  const err = j.OpenAPI_ServiceResponse?.cmmMsgHeader;
  if (err) throw new Error(`${err.returnAuthMsg ?? err.errMsg} (${svc})`);
  if (j.response?.header?.resultCode !== '00') throw new Error(`${j.response?.header?.resultMsg} (${svc})`);
  const it = j.response?.body?.items?.item;
  return it ? (Array.isArray(it) ? it : [it]) : [];
}

async function fetchBus(bbox, env) {
  console.log('[6/7] 버스 정류소·노선 (TAGO)');
  if (!env.DATA_GO_KR_KEY) {
    console.warn('  ! DATA_API_KEY 없음 — 건너뜀');
    return null;
  }
  const [w, s, e, n] = bbox;
  const stops = new Map();
  // 좌표 근처 정류소 조회를 격자로 반복 (반경 약 500m)
  const step = 0.004;
  for (let lat = s; lat <= n + step / 2; lat += step)
    for (let lon = w; lon <= e + step / 2; lon += step) {
      const items = await tago(env, 'BusSttnInfoInqireService', 'getCrdntPrxmtSttnList', { gpsLati: lat.toFixed(6), gpsLong: lon.toFixed(6) });
      for (const it of items) {
        const la = Number(it.gpslati), lo = Number(it.gpslong);
        if (Number(it.citycode) !== DAEGU || la < s || la > n || lo < w || lo > e) continue;
        stops.set(it.nodeid, { id: it.nodeid, name: it.nodenm, no: String(it.nodeno ?? ''), lon: lo, lat: la });
      }
      process.stdout.write(`\r  정류소 ${stops.size}개   `);
    }
  process.stdout.write('\n');

  const routes = new Map();
  let i = 0;
  for (const st of stops.values()) {
    const items = await tago(env, 'BusSttnInfoInqireService', 'getSttnThrghRouteList', { cityCode: String(DAEGU), nodeid: st.id });
    st.routes = items.map((r) => r.routeid);
    for (const r of items) {
      const cur = routes.get(r.routeid) ?? { id: r.routeid, no: String(r.routeno), type: r.routetp ?? '', start: r.startnodenm ?? '', end: r.endnodenm ?? '', stops: 0 };
      cur.stops++;
      routes.set(r.routeid, cur);
    }
    process.stdout.write(`\r  경유 노선 조회 ${++i}/${stops.size} · 노선 ${routes.size}개   `);
  }
  process.stdout.write('\n');
  const list = [...routes.values()].sort((a, b) => b.stops - a.stops);

  // 노선별 경유 정류소 순서 (버스노선정보 API) → 브라우저에서 도로망으로 이어 실제 경로 복원
  let withSeq = 0;
  for (const [k, r] of list.entries()) {
    try {
      const items = await tago(env, 'BusRouteInfoInqireService', 'getRouteAcctoThrghSttnList', { cityCode: String(DAEGU), routeId: r.id, numOfRows: '1000' });
      r.seq = items
        .map((it) => ({ id: it.nodeid, name: it.nodenm, ord: Number(it.nodeord), updown: Number(it.updowncd ?? 0), lon: Number(it.gpslong), lat: Number(it.gpslati) }))
        .filter((x) => Number.isFinite(x.lon) && Number.isFinite(x.lat))
        .sort((a, b) => a.ord - b.ord);
      if (r.seq.length) withSeq++;
    } catch (e) {
      if (k === 0) console.warn('  ! 노선 경유정류소 조회 실패 (버스노선정보 API):', e.message);
      if (/등록되지 않은|NOT_REGISTERED/.test(e.message)) break;
    }
    process.stdout.write(`\r  노선 경로(경유 정류소) ${withSeq}/${list.length}   `);
    await sleep(150);
  }
  process.stdout.write('\n');
  writeJSON('bus.json', { cityCode: DAEGU, stops: [...stops.values()], routes: list });
  return { stops: stops.size, routes: list.length };
}

// ───────────────────────── main ─────────────────────────
const env = loadEnv();
if (args.has('--places-only')) {
  const meta = JSON.parse(fs.readFileSync(path.join(OUT, 'meta.json'), 'utf8'));
  await fetchPlaces(meta.bbox);
  console.log('완료.');
  process.exit(0);
}
if (args.has('--nature-only')) {
  const meta = JSON.parse(fs.readFileSync(path.join(OUT, 'meta.json'), 'utf8'));
  await fetchNature(meta, env);
  console.log('완료.');
  process.exit(0);
}
if (args.has('--rail-only')) {
  const meta = JSON.parse(fs.readFileSync(path.join(OUT, 'meta.json'), 'utf8'));
  await fetchRail(meta.bbox);
  console.log('완료.');
  process.exit(0);
}
if (args.has('--bus-only')) {
  // 버스 정보만 갱신 (기존 meta.json 의 bbox 사용)
  const meta = JSON.parse(fs.readFileSync(path.join(OUT, 'meta.json'), 'utf8'));
  await fetchBus(meta.bbox, env);
  console.log('완료.');
  process.exit(0);
}
const bbox = await fetchBoundary();
const b = await fetchBuildings(bbox, env);
console.log(`  건물 ${b.feats.length}동 (${b.source})`);
writeJSON('buildings.json', { type: 'FeatureCollection', features: b.feats });
const r = await fetchRoads(bbox).catch((e) => {
  const old = path.join(OUT, 'roads.json');
  if (!fs.existsSync(old)) throw e;
  console.warn('  ! 도로 수집 실패 → 기존 roads.json 재사용:', e.message);
  return { feats: JSON.parse(fs.readFileSync(old, 'utf8')).features, source: 'OSM' };
});
console.log(`  도로 ${r.feats.length}개 (${r.source})`);
writeJSON('roads.json', { type: 'FeatureCollection', features: r.feats });
const terrain = await fetchTerrain(bbox);
const imagery = await fetchImagery(bbox, env);
await fetchPlaces(bbox).catch((e) => console.warn('  ! 이름 보강 실패:', e.message));
await fetchRail(bbox).catch((e) => console.warn('  ! 철도 수집 실패:', e.message));
const bus = await fetchBus(bbox, env).catch((e) => {
  console.warn('  ! 버스 정보 실패:', e.message);
  return null;
});
const metaOut = {
  name: '대구광역시 수성구 황금동',
  bbox,
  center: [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2],
  buildingSource: b.source,
  roadSource: r.source,
  terrain,
  imagery,
  fetchedAt: new Date().toISOString(),
};
writeJSON('meta.json', metaOut);
if (terrain) await fetchNature(metaOut, env).catch((e) => console.warn('  ! 산 데이터 실패:', e.message)); // meta.json 에 확장 범위 기록
console.log('완료.');
