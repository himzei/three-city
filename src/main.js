import * as THREE from 'three';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

// BVH 가속 레이캐스트 (라벨 가림 판정 · 호버 · 클릭)
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { setOrigin, project, unproject, densify } from './geo.js';
import { createTerrain, flatTerrain, createFarTerrain } from './terrain.js';
import { Forest } from './forest.js';
import { seasonUniform, seasonFromDate, seasonLabel, SEASON_VALUE } from './season.js';
import { buildBuildings, findRange, CATEGORIES, useLabel } from './buildings.js';
import { createStorefront } from './storefront.js';
import { RailLayer } from './rail.js';
import { Quality, PRESETS } from './quality.js';
import { store, watch, shallowEq } from './store.js';
import { loadData, busFeed } from './queries.js';
import { BusSim } from './bussim.js';
import { Motorbike } from './motorbike.js';
import { ROUTE_COLORS as BUS_COLORS } from './bus.js';
import { buildRoads } from './roads.js';
import { createAvatar } from './avatar.js';
import { Player } from './player.js';
import { Drone } from './drone.js';
import { BuildingLabels } from './labels.js';
import { Traffic } from './traffic.js';
import { RoadviewPanel } from './roadview.js';
import { StreetFurniture } from './street.js';
import { BusLayer, ROUTE_COLORS } from './bus.js';

// 패널에서 지운 항목(id 없음)도 코드가 그대로 동작하도록 빈 요소를 돌려줌
const $missing = new Map();
const $ = (id) => document.getElementById(id) ?? ($missing.get(id) || $missing.set(id, document.createElement('input')).get(id));
const params = new URLSearchParams(location.search);

// ───────────────────────── 렌더러 / 장면 ─────────────────────────
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.75;
$('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog('#c9d6e3', 2500, 9000);

const camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 5, 30000);
camera.position.set(-700, 900, 1300);

/** 시작 시점: 청솔로 15 (V-World 주소 검색 좌표) */
const START = {
  name: '대구광역시 수성구 청솔로 15',
  label: '청솔로 15',
  lonlat: [128.62022076683888, 35.847998493389554],
  offset: new THREE.Vector3(-700, 900, 1300).setLength(420),
  // 1층 상가 간판 (현장 사진 참고)
  shop: { nameA: '꿀단지', nameB: '부동산', phone: '792-7777', sub: '엘포레 공인중개사사무소' },
};

const controls = new MapControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI / 2.05;
controls.minDistance = 40;
controls.maxDistance = 9000;

// ───────────────────────── 하늘 / 태양 ─────────────────────────
function makeSky(scale) {
  const s = new Sky();
  s.scale.setScalar(scale);
  const u = s.material.uniforms;
  u.turbidity.value = 6;
  u.rayleigh.value = 1.6;
  u.mieCoefficient.value = 0.004;
  u.mieDirectionalG.value = 0.8;
  return s;
}
const sky = makeSky(20000);
scene.add(sky);

const hemi = new THREE.HemisphereLight('#dfe9f5', '#5d6650', 0.8);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff3df', 3);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
Object.assign(sun.shadow.camera, { left: -2200, right: 2200, top: 2200, bottom: -2200, near: 10, far: 9000 });
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 1.5;
scene.add(sun, sun.target);

// 유리 반사용 환경맵 (하늘을 PMREM 으로 구움)
const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene();
const envSky = makeSky(1000);
envScene.add(envSky);
let envRT = null;

let buildingMat = null;
const sunDir = new THREE.Vector3();
const C = (c) => new THREE.Color(c);

/** hour(5~21) → 태양 위치·조명·하늘·야간 창문 */
/**
 * 태양 위치 (근사식, 오차 1° 안팎): 고도·방위(북=0°, 시계방향)
 * date: 실제 시각(Date), lat/lon: 도
 */
function sunPosition(date, lat, lon) {
  const rad = Math.PI / 180;
  const d = date.getTime() / 86400000 - 10957.5; // J2000.0 부터 일수
  const g = (357.529 + 0.98560028 * d) * rad;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const e = (23.439 - 0.00000036 * d) * rad;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = (((18.697374558 + 24.06570982441908 * d) % 24) + 24) % 24;
  const H = (gmst * 15 + lon) * rad - ra;
  const phi = lat * rad;
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(-Math.sin(H), Math.tan(dec) * Math.cos(phi) - Math.sin(phi) * Math.cos(H));
  return { elev: alt / rad, az: ((az / rad) + 360) % 360 };
}
/** 오늘(한국 날짜)의 hour 시 → Date (KST = UTC+9) */
function kstDate(hour) {
  const k = new Date(Date.now() + 9 * 3600e3); // 한국 날짜
  return new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate()) + (hour - 9) * 3600e3);
}

function setTime(hour) {
  // 실제 태양 궤적 (오늘 날짜 · 황금동 위치) — 12월이면 늦게 뜨고 일찍 지며 한낮에도 낮게 뜸
  const sp = sunPosition(kstDate(hour), 35.8406, 128.632);
  const elev = sp.elev;
  const az = THREE.MathUtils.degToRad(sp.az);
  const alt = THREE.MathUtils.degToRad(Math.max(elev, -8));
  // 장면 좌표: 동=+x, 북=−z
  sunDir.set(Math.sin(az) * Math.cos(alt), Math.sin(alt), -Math.cos(az) * Math.cos(alt));
  sky.material.uniforms.sunPosition.value.copy(sunDir);
  envSky.material.uniforms.sunPosition.value.copy(sunDir);

  const day = THREE.MathUtils.smoothstep(elev, -4, 12);
  const golden = 1 - THREE.MathUtils.smoothstep(elev, 4, 25);
  const night = 1 - THREE.MathUtils.smoothstep(elev, -8, 2);

  sun.position.copy(sunDir).multiplyScalar(5000).add(sun.target.position);
  sun.intensity = 2.6 * day;
  sun.color.copy(C('#fff6e8')).lerp(C('#ffb067'), golden * 0.8);
  hemi.intensity = 0.12 + 0.45 * day + 0.9 * night; // 밤: 달빛·도시광
  hemi.color.copy(C('#dfe9f5')).lerp(C('#5a6c9a'), night);
  hemi.groundColor.copy(C('#5d6650')).lerp(C('#3a3428'), night);
  renderer.toneMappingExposure = 0.75 + 0.35 * night;

  scene.fog.color.copy(C('#c9d6e3')).lerp(C('#e7c2a0'), golden * 0.6).lerp(C('#0b1020'), night);
  sky.visible = night <= 0.6;
  scene.background = sky.visible ? null : scene.fog.color;

  if (buildingMat) buildingMat.userData.uniforms.uNight.value = night;

  envRT?.dispose();
  envRT = pmrem.fromScene(envScene);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.15 + 0.45 * day;

  const hh = Math.floor(hour), mm = Math.round((hour - hh) * 60);
  $('timev').textContent = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

// ───────────────────────── 후처리 (AO) ─────────────────────────
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const gtao = new GTAOPass(scene, camera, innerWidth, innerHeight);
gtao.blendIntensity = 1.0;
gtao.updateGtaoMaterial({ radius: 6, distanceExponent: 1.5, thickness: 4, scale: 1.2, samples: 16 });
composer.addPass(gtao);
composer.addPass(new OutputPass());

// 화질 설정 (?q=high|balanced|performance, 패널에서 바꾸면 브라우저에 기억)
const quality = new Quality({ renderer, composer, gtao, sun, scene, camera });

// ───────────────────────── 데이터 로드 ─────────────────────────
const groups = { terrain: new THREE.Group(), roads: new THREE.Group(), buildings: new THREE.Group(), boundary: new THREE.Group() };
Object.values(groups).forEach((g) => scene.add(g));
let buildingMesh = null, ranges = [];
let player = null, terrainMesh = null, busLayer = null, followBus = null, drone = null, labels = null;
let rangeIndex = new Map();
let busSim = null, simRetry = null;
let bike = null, dronePark = null, droneLaunch = null; // 세워 둔 오토바이 · 드론
let traffic = null, roadview = null, startMarker = null, street = null, storefront = null, busFeedCtl = null, rail = null, forest = null, farTerrain = null;
let terrainInfo = null, busStops = [], busRoutes = new Map(), selected = null, flyAnim = null;
const avatar = createAvatar();
avatar.root.scale.setScalar(2 / 3); // 키 약 1.27 m
if (import.meta.env.DEV) window.__avatar = avatar;
// 사람 모델(GLB, Mixamo 리그 · 걷기/오토바이 애니메이션) — 불러오기 전까지는 절차적 아바타
avatar.loadModel('/models/man_avatar.glb').catch((e) => console.warn('아바타 모델 로드 실패, 기본 아바타 사용', e));
avatar.root.visible = false;
scene.add(avatar.root);
const status = (t) => store.getState().setLoading(t);

function drapedLine(coords, heightAt, material, lift = 2.5) {
  const pts = densify(coords.map(project), 10).map(([x, y]) => new THREE.Vector3(x, heightAt(x, y) + lift, -y));
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), material);
  if (material.isLineDashedMaterial) line.computeLineDistances();
  return line;
}

async function load() {
  // 필수 데이터는 동시에, 선택 데이터(places·bus)도 미리 요청해 둠 (TanStack Query 캐시·재시도)
  const placesQ = loadData('places', { optional: true }).catch(() => null);
  const busQ = loadData('bus', { optional: true }).catch(() => null);
  const railQ = loadData('rail', { optional: true }).catch(() => null);
  const natureQ = loadData('nature', { optional: true }).catch(() => null);
  const [meta, boundary, buildings, roads] = await Promise.all(['meta', 'boundary', 'buildings', 'roads'].map((n) => loadData(n)));
  setOrigin(meta.center);

  status('지형 생성 중…');
  let terrain;
  try {
    terrain = meta.terrain ? await createTerrain(meta, params.has('noimagery') ? null : meta.imagery, { vz: store.getState().vz }) : flatTerrain();
  } catch (e) {
    console.warn('지형 실패, 평지로 대체', e);
    terrain = flatTerrain();
  }
  groups.terrain.add(terrain.group);
  const { heightAt } = terrain;
  terrainInfo = terrain;
  // 원경 산 (반경 ~20 km): 기다리지 않고 뒤에서 생성
  if (meta.farTerrain && terrain.extent && !params.has('nofar')) {
    createFarTerrain(meta, terrain.base, terrain.extent, { vz: terrain.vz }).then((f) => {
      farTerrain = f;
      groups.terrain.add(f.mesh);
      terrain.farPlane.position.y = -80; // 평면은 원경 지형 아래로
      Object.assign(scene.fog, { near: 3500, far: 32000 }); // 멀리 능선이 보이도록 안개를 멀리
      f.mesh.visible = store.getState().layers.forest;
    }).catch((e) => console.warn('원경 지형 실패', e));
  }

  status('도로 생성 중…');
  groups.roads.add(buildRoads(roads, heightAt, { hasImagery: terrain.hasImagery }).group);

  // 무작위 교통 (승용차·택시)
  traffic = new Traffic({ roads, heightAt, bbox: meta.bbox });
  scene.add(traffic.group);
  if (import.meta.env.DEV) window.__traffic = traffic;

  // 카카오 로드뷰 패널
  roadview = new RoadviewPanel({
    appKey: typeof __KAKAO_JS_KEY__ === 'string' ? __KAKAO_JS_KEY__ : '',
    scene, heightAt,
    el: { panel: $('roadview'), view: $('rvView'), msg: $('rvMsg'), coord: $('rvCoord') },
  });

  status('건물 생성 중…');
  const b = buildBuildings(buildings, heightAt);
  buildingMesh = b.mesh;
  ranges = b.ranges;
  buildingMat = buildingMesh.material;
  groups.buildings.add(buildingMesh);
  terrainMesh = terrain.mesh;
  buildingMesh.geometry.computeBoundsTree({ indirect: true }); // 정점 순서 유지 (gl_VertexID 기반 강조와 호환)
  terrainMesh.geometry.computeBoundsTree();
  rangeIndex = new Map(ranges.map((r, i) => [r, i]));
  player = new Player({ avatar, camera, dom: renderer.domElement, heightAt, colliders: b.colliders });
  if (import.meta.env.DEV) window.__player = player;
  drone = new Drone({ scene, camera, dom: renderer.domElement, heightAt, probe: (x, z, y) => player.probe(x, z, y) });

  // 청솔로 15: 실제 1층 상가 모습(노란 간판 · 유리문 · 커튼월)으로 도로 쪽 외벽을 덮음
  storefront = createStorefront({ lonlat: START.lonlat, colliders: b.colliders, roads, heightAt, shop: START.shop });
  if (storefront) groups.buildings.add(storefront.group);
  if (storefront) player.interiors.push(storefront.probeInterior); // 아바타가 증명사진 24 안으로
  // 충돌 물리: 건물 벽 · 차량 (부딪힌 차는 밀려나 잠시 멈춤)
  const contact = (x, z, y, r) => player.contact(x, z, y, r);
  const carHit = (x, y, z, r) => traffic?.hitTest(x, y, z, r);
  const onCarHit = (hit, impact) => traffic?.bump(hit.car, hit.nx, hit.nz, impact);
  bike = new Motorbike({ scene, probe: (x, z, y) => player.probe(x, z, y), contact, carHit, onCarHit });
  Object.assign(drone, { contact, carHit, onCarHit });
  Object.assign(player, { carHit, onCarHit }); // 아바타도 차에 부딪힘
  if (import.meta.env.DEV) window.__drone = drone;
  if (import.meta.env.DEV) window.__bike = bike;
  if (import.meta.env.DEV) window.__storefront = storefront;

  // 가로등 · 가로수 · 신호등 (건물 안에는 세우지 않음)
  street = new StreetFurniture({ roads, heightAt, blocked: (e, n) => player.probe(e, -n, -1e6).blocked || !!storefront?.inFront(e, n) });
  scene.add(street.group);
  $('tgStreetN').textContent = `가로등 ${street.count.lamps.toLocaleString()} · 가로수 ${street.count.trees.toLocaleString()} · 신호등 ${street.count.signals.toLocaleString()}`;
  if (import.meta.env.DEV) window.__street = street;

  // 산림: 항공사진의 짙은 녹지 + OSM 숲·공원 영역에 입체 나무
  status('숲 생성 중…');
  const nature = await natureQ;
  forest = new Forest({
    imagery: terrain.imagery, extent: terrain.extent, heightAt, roads, nature,
    blocked: (e, n) => player.probe(e, -n, -1e6).blocked,
  });
  scene.add(forest.group);
  $('tgForestN').textContent = forest.count ? `나무 ${forest.count.toLocaleString()}그루 · 원경 반경 20 km` : '항공사진이 없어 숲을 만들지 못했습니다';
  if (import.meta.env.DEV) window.__forest = forest;

  const vzNote = terrain.vz !== 1 ? ` · 높이 ×${terrain.vz}` : '';
  $('tgContourN').textContent = terrain.elevationAt ? `해발 ${Math.round(terrain.base)}~${Math.round(terrain.base + terrain.relief)} m (황금동)${vzNote}` : '';

  // 도시철도 3호선 (고가 모노레일: 궤도빔 · 교각 · 역사 · 열차)
  const railData = await railQ;
  if (railData?.lines?.length) {
    rail = new RailLayer({ rail: railData, heightAt, bbox: meta.bbox });
    rail.isOccluded = (p) => rayBlocked(p);
    scene.add(rail.group);
    $('tgRailN').textContent = `역 ${rail.stations.length}곳 · 교각 ${rail.pierCount} · 열차 ${rail.trains.length}편성`;
    if (import.meta.env.DEV) window.__rail = rail;
  } else $('tgRailN').textContent = 'rail.json 없음 — npm run fetch:rail';

  // 건물 이름 라벨 (places.json 이 있으면 단지·장소 이름으로 보강)
  const places = await placesQ;
  labels = new BuildingLabels({ ranges, colliders: b.colliders, places, heightAt, queryColliders: (e, n) => player.grid.query(e, n) });
  // 가림 판정: 건물 라벨은 자기 건물, 단지·학교 라벨은 같은 구역 건물에 가린 것은 무시
  labels.isOccluded = (it) => {
    if (it.kind === 'bld') {
      const own = ranges[it.bi];
      return rayBlocked(it.pos, (h) => findRange(ranges, h.face.a) === own);
    }
    return rayBlocked(it.pos, (h) => labels.info.get(rangeIndex.get(findRange(ranges, h.face.a)))?.area?.name === it.areaName);
  };

  // 실시간 버스 (bus.json 이 있을 때)
  const busMeta = await busQ;
  if (busMeta) {
    busStops = busMeta.stops.map((st) => ({ ...st, p: project([st.lon, st.lat]) }));
    busRoutes = new Map(busMeta.routes.map((r) => [r.id, r]));
  }
  if (busMeta?.routes?.length) {
    busLayer = new BusLayer({ bus: busMeta, roads, heightAt, bbox: meta.bbox });
    busLayer.isOccluded = (p) => rayBlocked(p);
    scene.add(busLayer.group);
    const cov = busLayer.routeCoverage;
    busLayer.onStatus = (t) => store.getState().setBusStatus(`${t} · 실제 노선 경로 ${cov.withPath}/${cov.total}`);
    // 실시간 위치 → 실패하면(키 없음·배포 환경 등) 모의 운행 애니메이션, 1분마다 실시간 재시도
    busSim = new BusSim({ layer: busLayer, bus: busMeta });
    busFeedCtl = busFeed({
      onData: (j) => {
        if (busSim.running) { busSim.stop(); clearInterval(simRetry); }
        busLayer.receive(j);
      },
      onError: () => (busSim.running ? busFeedCtl.stop() : startBusSim()), // 모의 운행 중 재시도 실패 → 다시 1분 대기
    });
    if (params.has('bussim')) setTimeout(() => startBusSim(), 0); // 강제 모의 운행
    if (import.meta.env.DEV) window.__busSim = busSim;
    if (import.meta.env.DEV) Object.assign(window, { __bus: busLayer, __camera: camera, __controls: controls, __project: project }); // 디버그용 (개발 서버에서만)
  } else {
    store.getState().setBusStatus('bus.json 없음 — npm run fetch 로 정류소·노선 수집');
  }

  for (const f of boundary.features)
    for (const poly of f.geometry.coordinates)
      groups.boundary.add(drapedLine(poly[0], heightAt, new THREE.LineBasicMaterial({ color: '#ff5a1f' })));
  const [w, s, e, n] = meta.bbox;
  groups.boundary.add(drapedLine([[w, s], [e, s], [e, n], [w, n], [w, s]], heightAt,
    new THREE.LineDashedMaterial({ color: '#2a6fdb', dashSize: 24, gapSize: 14 }), 3));

  // 시작 위치: 대구 수성구 청솔로 15 (황금동). ?start=경도,위도 로 바꿀 수 있음
  const [slon, slat] = params.has('start') ? params.get('start').split(',').map(Number) : START.lonlat;
  const [se, sn] = project([slon, slat]);
  const cy = heightAt(se, sn);
  controls.target.set(se, cy, -sn);
  camera.position.copy(controls.target).add(START.offset); // 남서쪽 위에서 비스듬히 내려다봄
  sun.target.position.copy(controls.target);
  // 시작 마커: 주소 지점이 건물 안이면 옥상 위에
  const base = player.probe(se, -sn, 1e6).floor;
  startMarker = createStartMarker(new THREE.Vector3(se, base, -sn), params.has('start') ? '시작 위치' : START.label);
  if (params.has('cam')) {
    const [x, y, z, tx, ty, tz] = params.get('cam').split(',').map(Number);
    camera.position.set(x, y, z);
    controls.target.set(tx, ty, tz);
  }

  $('bbox').textContent = `bbox ${meta.bbox.map((v) => v.toFixed(4)).join(', ')}`;
  $('nBld').textContent = `${ranges.length.toLocaleString()}동 · ${meta.buildingSource}`;
  $('nRoad').textContent = `${roads.features.length.toLocaleString()}개 · ${meta.roadSource}`;
  $('nTer').textContent = meta.terrain ? `기복 ${terrain.relief.toFixed(0)}m${terrain.hasImagery ? ' · 항공사진' : ''}` : '평지';
  const est = ranges.filter((x) => x.props._est === '추정').length;
  $('nEst').textContent = `${est.toLocaleString()} / ${ranges.length.toLocaleString()}동`;

  bindScene(); // store → 장면 연결 (저장된 설정 즉시 반영)
  store.getState().setLoading(null);
  // 기본 시작: 드론 뷰 (청솔로 15 상가 앞 도로 위에서 정면을 바라봄)
  //   ?avatar → 아바타, ?map → 기존 지도 탐색 모드
  // 기본 시작: 아바타 모드 — 청솔로 15 사진관(증명사진 24) 문 바로 앞에서 가게를 바라봄
  //   ?drone → 드론, ?map → 지도 탐색 모드, ?start=경도,위도 → 그 위치에 아바타
  if (params.has('drone')) enterDrone(START_DRONE);
  else if (!params.has('map') && !params.has('cam')) startAtPhotoStudio();
}

// ───────────────────────── UI ─────────────────────────
$('legend').innerHTML = CATEGORIES.map((c) => `<span><i style="background:${c.color}"></i>${c.label}</span>`).join('');
$('legend').style.display = 'none';
// 패널 입력 → store (장면은 store 를 구독해서 바뀜)
const act = store.getState();
const LAYER_INPUTS = { tgBld: 'buildings', tgRoad: 'roads', tgBnd: 'boundary', tgNames: 'names', tgStreet: 'street', tgCars: 'cars', tgBus: 'bus', tgRouteLine: 'routeLine', tgRail: 'rail', tgForest: 'forest', tgContour: 'contour' };
for (const [id, key] of Object.entries(LAYER_INPUTS)) $(id).onchange = (e) => act.setLayer(key, e.target.checked);
$('carCount').oninput = (e) => act.setCarCount(Number(e.target.value));
$('tgAO').onchange = (e) => act.setAo(e.target.checked);
$('mode').onchange = (e) => act.setColorMode(e.target.value);
$('time').oninput = (e) => { act.setTimeAuto(false); act.setTime(Number(e.target.value)); };
$('timeAuto').onchange = (e) => act.setTimeAuto(e.target.checked);
/** 현재 시각 (시 단위 소수) */
const nowHours = () => { const d = new Date(); return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600; };
let timeTimer = null;
$('quality').onchange = (e) => act.setQuality(e.target.value);
$('season').onchange = (e) => act.setSeason(e.target.value);
$('btnReset').onclick = () => act.resetSettings();
$('vz').onchange = (e) => {
  act.setVz(Number(e.target.value));
  $('status').textContent = '높이 배율 적용 중… (다시 불러옵니다)';
  $('status').style.display = '';
  setTimeout(() => location.reload(), 50); // 지형·건물·도로를 새 높이로 다시 생성
};

// URL 이 우선: ?t=시각, ?q=high|balanced|performance
if (params.has('t')) { act.setTimeAuto(false); act.setTime(Number(params.get('t'))); }
if (PRESETS[params.get('q')]) act.setQuality(params.get('q'));

// store → 패널 표시
watch((s) => s.layers, (L) => { for (const [id, key] of Object.entries(LAYER_INPUTS)) $(id).checked = L[key]; });
watch((s) => s.carCount, (n) => { $('carCount').value = n; $('carCountV').textContent = n; });
watch((s) => s.ao, (on) => ($('tgAO').checked = on));
watch((s) => s.colorMode, (m) => { $('mode').value = m; $('legend').style.display = m === 'real' ? 'none' : ''; });
watch((s) => s.time, (t) => ($('time').value = t));
// 현재 시각 모드: 지금 시각으로 맞추고 30초마다 갱신 (해·조명·야간 불빛이 실제 시간을 따라감)
watch((s) => s.timeAuto, (on) => {
  $('timeAuto').checked = on;
  clearInterval(timeTimer);
  if (!on) return;
  act.setTime(nowHours());
  timeTimer = setInterval(() => act.setTime(nowHours()), 30_000);
});
watch((s) => s.quality, (q) => ($('quality').value = q));
watch((s) => s.vz, (v) => ($('vz').value = String(v)));
// 계절: 자동 = 오늘 날짜 (?season=spring|summer|autumn|winter 로 지정 가능)
if (params.get('season') in SEASON_VALUE) act.setSeason(params.get('season'));
watch((s) => s.season, (mode) => {
  $('season').value = mode;
  const v = mode in SEASON_VALUE ? SEASON_VALUE[mode] : seasonFromDate();
  seasonUniform.value = v;
  const d = new Date();
  $('seasonInfo').textContent = mode === 'auto' ? `${d.getMonth() + 1}월 ${d.getDate()}일 · ${seasonLabel(v)}` : '';
});
watch((s) => s.renderRatio, (r) => ($('qualityInfo').textContent = `해상도 ×${r.toFixed(2)}`));
watch((s) => s.loading, (t) => { $('status').textContent = t ?? ''; $('status').style.display = t ? '' : 'none'; });

// store → 렌더 설정 (장면 생성 전에도 적용 가능한 것)
quality.onChange = ({ ratio }) => act.setRenderRatio(ratio);
watch((s) => s.quality, (q) => quality.set(q));
watch((s) => s.ao, (on) => quality.setAoEnabled(on));

/** store → 장면 (load() 끝에서 한 번 호출, 이후 값이 바뀔 때마다 반영) */
function bindScene() {
  watch((s) => s.layers, (L) => {
    groups.buildings.visible = L.buildings;
    groups.roads.visible = L.roads;
    groups.boundary.visible = L.boundary;
    if (labels) labels.visible = L.buildings && L.names;
    if (street) street.group.visible = L.street;
    if (traffic) traffic.group.visible = L.cars;
    if (rail) rail.visible = L.rail;
    if (forest) forest.group.visible = L.forest && !L.contour; // 등고선 볼 때는 숲을 걷어냄
    terrainInfo?.setContour?.(L.contour);
    if (farTerrain) farTerrain.mesh.visible = L.forest;
    if (busLayer) {
      busLayer.routeLines.visible = L.routeLine;
      busLayer.group.visible = L.bus;
      if (L.bus) { if (busSim?.running || params.has('bussim')) busSim?.start(); else busFeedCtl?.start(); }
      else { busFeedCtl?.stop(); busSim?.stop(); clearInterval(simRetry); setFollow(null); }
    }
  });
  watch((s) => s.carCount, (n) => traffic?.setCount(n));
  watch((s) => s.colorMode, (m) => { if (buildingMat) buildingMat.userData.uniforms.uRealistic.value = m === 'real' ? 1 : 0; });
  watch((s) => s.time, (t) => setTime(t));
  watch((s) => s.quality, (q) => forest?.setQuality(q));
  if (busLayer) {
    const all = busLayer.routeIds;
    busLayer.setEnabled(all); // 노선 선택 목록 삭제 → 항상 전체 노선
    busFeedCtl.setRoutes(all);
  }
  if (import.meta.env.DEV) window.__store = store;
}

/** 실시간 버스 위치를 받을 수 없을 때 모의 운행 */
function startBusSim() {
  if (!busSim || busSim.running || !store.getState().layers.bus) return;
  busFeedCtl?.stop();
  busSim.start();
  clearInterval(simRetry);
  if (!params.has('bussim')) simRetry = setInterval(() => busFeedCtl?.start(), 60_000); // 성공하면 onData 에서 모의 운행 종료
}

/** 따라가는 버스 (장면 객체는 여기, 차량번호는 store 에) */
function setFollow(bus) {
  followBus = bus;
  if (bus) followTrain = null;
  act.follow(bus?.vehicle ?? null);
}

/** 3호선 열차 따라가기 */
let followTrain = null, followTextAt = 0;
function setFollowTrain(tr) {
  if (tr) { setFollow(null); busLayer?.setHighlight(null); }
  followTrain = tr;
  act.follow(tr ? `rail:${rail.trains.indexOf(tr) + 1}` : null);
  $('follow').style.display = tr ? '' : 'none';
  followTextAt = 0;
}
/** 지금 보는 곳에서 가장 가까운 열차로 날아가 따라가기 */
function showNearestTrain() {
  if (!rail) return;
  exitDrone();
  exitAvatar();
  if (!store.getState().layers.rail) act.setLayer('rail', true);
  const v = new THREE.Vector3();
  let best = null, bd = Infinity;
  for (const tr of rail.trains) {
    const d = rail.trainPos(tr, v).distanceTo(controls.target);
    if (d < bd) { bd = d; best = tr; }
  }
  if (!best) return;
  flyTo(rail.trainPos(best, v), 110);
  setFollowTrain(best);
}
$('btnTrain').onclick = (e) => { e.currentTarget.blur(); showNearestTrain(); };

// 호버 툴팁
const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();
const tip = $('tip');
let hovered = null;
renderer.domElement.addEventListener('pointermove', (ev) => {
  if (!buildingMesh || !groups.buildings.visible || player?.active || drone?.active) return;
  mouse.set((ev.clientX / innerWidth) * 2 - 1, -(ev.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(mouse, camera);
  const bus = busLayer?.group.visible ? busLayer.pick(raycaster) : null;
  busLayer?.setHighlight(bus ? bus.route.id : followBus?.route.id ?? chipHover ?? null);
  if (bus) {
    if (hovered) { hovered = null; buildingMat.userData.uniforms.uHover.value.set(-1, -1); }
    const r = bus.route, i = bus.info ?? {};
    tip.innerHTML = `<div class="t"><span class="chip" style="background:${ROUTE_COLORS[r.type] ?? '#6b7280'}">${r.no}</span> ${r.type}</div>` +
      [['차량', bus.vehicle], ['현재 정류소', i.node || '—'], ['운행', `${r.start} → ${r.end}`], ['경로', bus.onRoute ? '실제 노선 경로' : '도로 최단경로(추정)'], ['', followBus === bus ? '클릭: 따라가기 해제' : '클릭: 따라가기']]
        .map(([k, v]) => `<div><span class="k">${k}</span> ${v}</div>`).join('');
    tip.style.display = 'block';
    tip.style.left = `${Math.min(ev.clientX + 14, innerWidth - tip.offsetWidth - 8)}px`;
    tip.style.top = `${Math.min(ev.clientY + 14, innerHeight - tip.offsetHeight - 8)}px`;
    return;
  }
  const hit = raycaster.intersectObject(buildingMesh)[0];
  const r = hit ? findRange(ranges, hit.face.a) : null;
  if (r !== hovered) {
    hovered = r;
    const hv = r && r !== selected?.r; // 선택된 건물은 선택 색 유지
    buildingMat.userData.uniforms.uHover.value.set(hv ? r.start : -1, hv ? r.start + r.count : -1);
  }
  if (!r) {
    // 지면: 해발 고도
    const th = terrainMesh && terrainInfo?.elevationAt ? raycaster.intersectObject(terrainMesh)[0] : null;
    if (!th) { tip.style.display = 'none'; return; }
    const elev = terrainInfo.elevationAt(th.point.x, -th.point.z);
    tip.innerHTML = `<div class="t">해발 ${Math.round(elev)} m</div><div><span class="k">황금동 최저 대비</span> +${Math.round(elev - terrainInfo.base)} m</div>`;
    tip.style.display = 'block';
    tip.style.left = `${Math.min(ev.clientX + 14, innerWidth - tip.offsetWidth - 8)}px`;
    tip.style.top = `${Math.min(ev.clientY + 14, innerHeight - tip.offsetHeight - 8)}px`;
    return;
  }
  const p = r.props;
  const rows = [
    ['용도', useLabel(p) || '—'],
    ['높이', `${p._h.toFixed(1)} m${p._est ? ` (${p._est})` : ''}`],
    ['층수', p.floors ? `지상 ${p.floors}${p.under ? ` / 지하 ${p.under}` : ''}` : '—'],
    p.structure && ['구조', p.structure],
    p.approved && ['사용승인', p.approved],
    p.pnu && ['PNU', p.pnu],
    terrainInfo?.elevationAt && hit && ['지반 해발', `${Math.round(terrainInfo.elevationAt(hit.point.x, -hit.point.z))} m`],
    ['출처', p.source],
  ].filter(Boolean);
  tip.innerHTML = `<div class="t">${[p.name, p.dong].filter(Boolean).join(' ') || '건물'}</div>` +
    rows.map(([k, v]) => `<div><span class="k">${k}</span> ${v}</div>`).join('');
  tip.style.display = 'block';
  tip.style.left = `${Math.min(ev.clientX + 14, innerWidth - tip.offsetWidth - 8)}px`;
  tip.style.top = `${Math.min(ev.clientY + 14, innerHeight - tip.offsetHeight - 8)}px`;
});
renderer.domElement.addEventListener('pointerleave', () => (tip.style.display = 'none'));

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
});

load().catch((e) => {
  status(e.message);
  console.error(e);
});

// ───────────────────────── 아바타 모드 ─────────────────────────
const SHADOW_WIDE = { left: -2200, right: 2200, top: 2200, bottom: -2200, near: 10, far: 9000 };
const SHADOW_NEAR = { left: -320, right: 320, top: 320, bottom: -320, near: 10, far: 4000 };
function setShadowFrustum(o) {
  Object.assign(sun.shadow.camera, o);
  sun.shadow.camera.updateProjectionMatrix();
}

function startAtPhotoStudio() {
  if (!storefront || params.has('start')) return enterAvatar();
  const d = storefront.boothDoor, n = storefront.normal;
  enterAvatar(new THREE.Vector3(d.x, d.y, d.z));
  player.camYaw = Math.atan2(n.x, n.z); // 카메라는 아바타 뒤(도로 쪽)
  player.facing = player.camYaw + Math.PI; // 아바타는 가게 쪽
  avatar.root.rotation.y = player.facing;
  player.camPitch = 0.18;
  player.camDist = 5;
  parkProps(d, n);
}

/** 아바타 옆 보도에 오토바이(오른쪽) · 드론(왼쪽) 세워 두기. at = 아바타 위치, n = 가게 바깥 방향 */
function parkProps(at, n) {
  const side = new THREE.Vector3(n.z, 0, -n.x); // 벽을 따라 (바깥에서 볼 때 오른쪽)
  const floorAt = (p) => player.probe(p.x, p.z, p.y + 0.5).floor;
  if (bike) {
    const bp = at.clone().addScaledVector(side, 2.0).addScaledVector(n, 0.4);
    bp.y = floorAt(bp);
    bike.park(bp, Math.atan2(side.x, side.z) + 0.35); // 벽과 나란히, 살짝 비스듬히
  }
  if (drone) {
    const dp = at.clone().addScaledVector(side, -1.8).addScaledVector(n, 0.5);
    dp.y = floorAt(dp);
    dronePark = { pos: dp, yaw: Math.atan2(-n.x, n.z) + Math.PI * 0.25 };
    showParkedDrone();
  }
}
function showParkedDrone() {
  if (!dronePark || drone.active) return;
  const m = drone.model.root;
  m.visible = true;
  m.position.copy(dronePark.pos).setY(dronePark.pos.y + 0.35);
  m.rotation.y = -dronePark.yaw;
  drone.model.tilt.rotation.set(0, 0, 0);
}

// ───────────────────────── 오토바이 ─────────────────────────
function rideBike() {
  if (!bike || bike.riding) return;
  if (drone?.active) exitDrone();
  if (!player.active) enterAvatar();
  // 오토바이가 멀리 있으면 아바타 옆으로 가져옴
  if (bike.pos.distanceTo(player.pos) > 40) bike.park(player.pos.clone().add(new THREE.Vector3(1.5, 0, 0)), avatar.root.rotation.y);
  player.active = false;
  player.keys.clear();
  player.route = null;
  bike.mount();
  act.setMode('bike');
  avatar.root.visible = true;
  $('btnBike').textContent = '오토바이 내리기 (B)';
  $('btnBike').classList.add('on');
  $('hudMode').textContent = '오토바이';
}
function leaveBike() {
  if (!bike?.riding) return;
  bike.park(bike.pos.clone(), bike.heading);
  const side = new THREE.Vector3(Math.cos(bike.heading), 0, -Math.sin(bike.heading)); // 오른쪽
  const p = bike.pos.clone().addScaledVector(side, -1.0);
  player.placeAt(p.x, p.z);
  player.camYaw = bike.heading + Math.PI;
  player.facing = bike.heading;
  player.active = true;
  avatar.beacon.visible = true;
  act.setMode('avatar');
  $('btnBike').textContent = '오토바이 타기 (B)';
  $('btnBike').classList.remove('on');
}
$('btnBike').onclick = (e) => { e.currentTarget.blur(); bike?.riding ? leaveBike() : rideBike(); };

// ───────────────────────── 세워 둔 드론 조종 ─────────────────────────
function flyParkedDrone() {
  if (!drone || drone.active) return;
  if (bike?.riding) leaveBike();
  droneLaunch = player?.active ? { pos: player.pos.clone(), yaw: player.camYaw } : null;
  enterDrone(dronePark ? { at: dronePark.pos, yaw: dronePark.yaw } : {});
}

// 오토바이 · 드론 · 사진관 문 위 안내 (아바타 모드에서 가까울 때)
const propLabels = {};
function makePropLabel(key, html, onClick, extra = '') {
  const el = document.createElement('button');
  el.className = `prop-label ${extra}`;
  el.innerHTML = html;
  el.style.display = 'none';
  el.onclick = (e) => { e.stopPropagation(); el.blur(); onClick(); };
  document.body.appendChild(el);
  propLabels[key] = el;
}
makePropLabel('bike', '🏍 오토바이 타기<small>클릭 또는 B</small>', () => rideBike());
makePropLabel('drone', '🚁 드론 조종<small>클릭 또는 G</small>', () => flyParkedDrone());
makePropLabel('kiosk', '📸 증명사진 찍기<small>키오스크 카메라로 촬영합니다</small>', () => takeIdPhoto(), 'door');
makePropLabel('door', '🚪 증명사진 24 들어가기<small>클릭하면 걸어 들어갑니다 · 문 앞에서 W</small>', () => enterStudio(), 'door');
function enterStudio() {
  if (!storefront || !player) return;
  if (bike?.riding) leaveBike();
  if (!player.active) enterAvatar();
  const inside = player.indoor;
  const path = storefront.boothPath();
  const n = storefront.normal, inYaw = Math.atan2(n.x, n.z); // 카메라가 바깥쪽 → 안을 바라봄
  player.walkTo(inside ? [path[1], path[0]] : path, inside ? inYaw + Math.PI : inYaw); // 안에 있으면 나가기
}
// ───────────────────────── 사진 찍기 ─────────────────────────
let photo = null; // 진행 중인 촬영 { kind, t, ... }
let photoBackdrop = null; // 증명사진 배경막
let captureCb = null; // 다음 렌더 직후 화면을 읽을 콜백
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function flash() {
  const f = $('flash');
  f.style.transition = 'none'; f.style.opacity = '1';
  requestAnimationFrame(() => { f.style.transition = 'opacity 0.6s ease-out'; f.style.opacity = '0'; });
}
const capture = () => new Promise((resolve) => (captureCb = resolve));
function showPhoto(url, caption, name) {
  $('photoImg').src = url;
  $('photoCap').textContent = caption;
  $('photoSave').href = url;
  $('photoSave').download = name;
  $('photoCard').style.display = 'block';
}
$('photoClose').onclick = () => ($('photoCard').style.display = 'none');

/** 사진관 키오스크: 카메라 앞에 서서 3·2·1 → 플래시 → 증명사진(3:4) */
async function takeIdPhoto() {
  if (photo || !storefront || !player?.active) return;
  const k = storefront.boothKiosk();
  photo = { kind: 'id' };
  const toKiosk = Math.atan2(k.lens.x - k.stand.x, k.lens.z - k.stand.z);
  player.walkTo([k.stand], toKiosk + Math.PI);
  for (let i = 0; i < 80 && player.route; i++) await sleep(50);
  player.frozen = true;
  player.facing = toKiosk; // 카메라를 바라봄
  player.showSelf = true;
  player.cameraOverride = true;
  // 촬영용 배경막 (연회색, 아바타 뒤 0.9 m) — 촬영하는 동안만
  const back = new THREE.Vector3(k.stand.x - k.lens.x, 0, k.stand.z - k.lens.z).normalize();
  if (!photoBackdrop) {
    photoBackdrop = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 2.4), new THREE.MeshStandardMaterial({ color: '#dfe7ee', roughness: 0.9, emissive: '#dfe7ee', emissiveIntensity: 0.55 }));
    scene.add(photoBackdrop);
  }
  photoBackdrop.position.copy(k.stand).addScaledVector(back, 0.9).setY(k.stand.y + 1.2);
  photoBackdrop.lookAt(k.lens.x, photoBackdrop.position.y, k.lens.z);
  photoBackdrop.visible = true;
  photo.cam = () => {
    const head = player.pos.clone().add(new THREE.Vector3(0, 1.1, 0)); // 키 1.27 m 의 얼굴 높이
    camera.position.set(k.lens.x, head.y + 0.03, k.lens.z); // 눈높이에서 정면으로
    camera.lookAt(head.x, head.y - 0.05, head.z);
    camera.fov = 30;
    camera.updateProjectionMatrix();
  };
  const cd = $('countdown');
  for (const n of ['3', '2', '1']) { cd.textContent = n; cd.style.display = 'block'; await sleep(800); }
  cd.style.display = 'none';
  flash();
  const shot = await capture();
  // 가운데 3:4 로 잘라 증명사진 크기(300×400)로
  const img = new Image();
  img.src = shot;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = 300; c.height = 400;
  const sw = img.height * 0.75 * 0.7, sh = sw / 0.75; // 얼굴·어깨가 차도록 조금 확대
  const cx = c.getContext('2d');
  cx.fillStyle = '#e8eef3'; cx.fillRect(0, 0, 300, 400);
  cx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2 - sh * 0.03, sw, sh, 0, 0, 300, 400); // 머리 위 여백 확보
  showPhoto(c.toDataURL('image/jpeg', 0.92), '증명사진 24 · 황금점 — 촬영 완료', 'id-photo.jpg');
  await sleep(600);
  camera.fov = 42; camera.updateProjectionMatrix();
  player.cameraOverride = false;
  player.showSelf = false;
  player.frozen = false;
  photoBackdrop.visible = false;
  photo = null;
}

/** 야외: 아바타가 사진 찍는 동작(TakePhoto) → 찰칵 → 지금 화면 저장 */
async function takeSnapshot() {
  if (photo) return;
  if (bike?.riding) leaveBike();
  if (drone?.active) { flash(); const url = await capture(); showPhoto(url, '드론 촬영', 'drone-photo.jpg'); return; }
  if (!player?.active) { flash(); const url = await capture(); showPhoto(url, '황금동', 'photo.jpg'); return; }
  if (player.indoor) return takeIdPhoto();
  photo = { kind: 'snap' };
  player.frozen = true;
  player.route = null;
  const done = avatar.playOnce('TakePhoto');
  // 휴대폰을 들어 올린 순간(애니메이션 2.6초 지점)에 찰칵 — 느린 컴퓨터에서도 동작에 맞춤
  if (avatar.isGlb) for (let i = 0; i < 600 && avatar.busy && avatar.onceTime < 2.6; i++) await sleep(30);
  else await sleep(300);
  flash();
  const url = await capture();
  await done;
  player.frozen = false;
  photo = null;
  const d = new Date();
  showPhoto(url, `황금동 · ${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, 'hwanggeum-photo.jpg');
}
$('btnPhoto').onclick = (e) => { e.currentTarget.blur(); takeSnapshot(); };

const _lv = new THREE.Vector3();
function placeLabel(el, pos, show) {
  if (!show) { el.style.display = 'none'; return; }
  _lv.copy(pos).project(camera);
  if (_lv.z >= 1 || Math.abs(_lv.x) > 1.05 || Math.abs(_lv.y) > 1.05) { el.style.display = 'none'; return; }
  el.style.display = '';
  el.style.transform = `translate(${(((_lv.x + 1) / 2) * innerWidth).toFixed(1)}px, ${(((1 - _lv.y) / 2) * innerHeight).toFixed(1)}px) translate(-50%, -100%)`;
}
function updatePropLabels() {
  const on = !!player?.active;
  const me = player?.pos;
  if (bike) placeLabel(propLabels.bike, bike.pos.clone().setY(bike.pos.y + 1.7), on && !bike.riding && me.distanceTo(bike.pos) < 25);
  if (dronePark) placeLabel(propLabels.drone, dronePark.pos.clone().setY(dronePark.pos.y + 1.6), on && !drone.active && me.distanceTo(dronePark.pos) < 25);
  if (storefront) {
    const near = on && storefront.boothDistance(me) < 7 && !player.route;
    propLabels.door.innerHTML = player?.indoor ? '🚪 나가기<small>클릭하면 걸어 나갑니다</small>' : '🚪 증명사진 24 들어가기<small>클릭하면 걸어 들어갑니다 · 문 앞에서 W</small>';
    // 키오스크 앞: 증명사진 찍기 (실내에서 키오스크 3 m 안)
    const k = storefront.boothKiosk();
    const kNear = on && player.indoor && !photo && Math.hypot(me.x - k.stand.x, me.z - k.stand.z) < 3;
    if (kNear) {
      const el = propLabels.kiosk;
      el.style.display = '';
      el.style.transform = `translate(${(innerWidth / 2).toFixed(0)}px, ${(innerHeight - 140).toFixed(0)}px) translate(-50%, -100%)`;
    } else propLabels.kiosk.style.display = 'none';
    if (photo) { propLabels.door.style.display = 'none'; return; }
    if (near && player.indoor) { // 실내(1인칭)에서는 문이 뒤에 있으므로 화면 아래 가운데에
      const el = propLabels.door;
      el.style.display = '';
      el.style.transform = `translate(${(innerWidth / 2).toFixed(0)}px, ${(innerHeight - 70).toFixed(0)}px) translate(-50%, -100%)`;
    } else placeLabel(propLabels.door, storefront.boothDoorTop(), near);
  }
}

function enterAvatar(point) {
  if (!player || player.active) return;
  exitDrone();
  const p = point ?? controls.target;
  player.placeAt(p.x, p.z, point ? p.y : undefined);
  // 현재 시점 방향을 유지
  const off = camera.position.clone().sub(controls.target);
  player.camYaw = Math.atan2(off.x, off.z);
  player.camDist = 9;
  player.facing = player.camYaw + Math.PI;
  avatar.root.rotation.y = player.facing;
  player.active = true;
  act.setMode('avatar');
  avatar.root.visible = true;
  controls.enabled = false;
  camera.near = 0.3;
  camera.updateProjectionMatrix();
  setShadowFrustum(SHADOW_NEAR);
  tip.style.display = 'none';
  buildingMat.userData.uniforms.uHover.value.set(-1, -1);
  $('hud').style.display = '';
  $('btnAvatar').textContent = '탐색 모드로 (Tab)';
}
function exitAvatar() {
  if (!player?.active) return;
  player.active = false;
  act.setMode('map');
  player.keys.clear();
  controls.target.copy(player.pos);
  controls.enabled = true;
  camera.near = 5;
  camera.updateProjectionMatrix();
  setShadowFrustum(SHADOW_WIDE);
  quality.snap(sun.target.position.copy(player.pos));
  $('hud').style.display = 'none';
  $('btnAvatar').textContent = '아바타 모드 (Tab)';
}
$('btnAvatar').onclick = (e) => {
  e.currentTarget.blur();
  player?.active ? exitAvatar() : enterAvatar();
};
addEventListener('keydown', (e) => {
  if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  if (e.code === 'Tab') {
    e.preventDefault();
    if (bike?.riding) leaveBike();
    else player?.active ? exitAvatar() : enterAvatar();
  } else if (e.code === 'KeyR' && !e.repeat && !drone?.active) {
    toggleRoadview();
  } else if (e.code === 'KeyG' && !e.repeat) {
    drone?.active ? exitDrone() : flyParkedDrone();
  } else if (e.code === 'KeyB' && !e.repeat) {
    bike?.riding ? leaveBike() : rideBike();
  } else if (e.code === 'KeyP' && !e.repeat) {
    takeSnapshot();
  } else if ((e.code === 'KeyE' || e.code === 'Escape') && bike?.riding) {
    leaveBike();
  } else if (e.code === 'Escape' && !player?.active && !drone?.active) {
    clearSelection();
  } else if (e.code === 'Escape') {
    exitAvatar();
    exitDrone();
  }
});

// ───────────────────────── 드론 모드 ─────────────────────────
const START_DRONE = {};
function enterDrone(opt = {}) {
  if (!drone || drone.active) return;
  exitAvatar();
  if (opt.at) {
    drone.spawn(opt.at, opt.yaw, 0.4); // 세워 둔 자리에서 이륙 (↑/Space 로 상승)
  } else if (opt === START_DRONE && storefront && !params.has('start')) {
    // 상가 정면에서 도로 쪽으로 30 m 떨어진 상공, 기수는 상가를 향함
    const c = storefront.center, n = storefront.normal;
    const at = new THREE.Vector3(c.x + n.x * 30, 0, c.z + n.z * 30);
    drone.spawn(at, Math.atan2(-n.x, n.z), 7);
  } else {
    const off = camera.position.clone().sub(controls.target);
    drone.spawn(controls.target, Math.atan2(-off.x, off.z)); // 현재 시점이 보던 방향으로 기수
  }
  drone.active = true;
  act.setMode('drone');
  if (followTrain) setFollowTrain(null);
  controls.enabled = false;
  camera.near = 0.2;
  camera.updateProjectionMatrix();
  setShadowFrustum(SHADOW_NEAR);
  tip.style.display = 'none';
  buildingMat.userData.uniforms.uHover.value.set(-1, -1);
  setFollow(null);
  $('follow').style.display = 'none';
  $('droneHud').style.display = '';
  $('btnDrone').textContent = '탐색 모드로 (G)';
}
function exitDrone() {
  if (!drone?.active) return;
  drone.active = false;
  act.setMode('map');
  drone.keys.clear();
  drone.model.root.visible = false;
  const ground = drone.probe(drone.pos.x, drone.pos.z, drone.pos.y).floor;
  controls.target.set(drone.pos.x, ground, drone.pos.z);
  controls.enabled = true;
  camera.fov = 42;
  camera.near = 5;
  camera.updateProjectionMatrix();
  camera.position.copy(drone.camMode === 'fpv' ? drone.pos.clone().add(new THREE.Vector3(0, 30, 40)) : camera.position);
  setShadowFrustum(SHADOW_WIDE);
  sun.target.position.copy(controls.target);
  $('droneHud').style.display = 'none';
  $('btnDrone').textContent = '드론 조종 (G)';
  // 세워 둔 드론으로 날았으면: 드론은 제자리로, 아바타 모드로 복귀
  if (droneLaunch) {
    const L = droneLaunch;
    droneLaunch = null;
    enterAvatar(L.pos);
    player.camYaw = L.yaw;
  }
  showParkedDrone();
}
$('btnDrone').onclick = (e) => {
  e.currentTarget.blur();
  drone?.active ? exitDrone() : flyParkedDrone();
};
const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
// 더블클릭: 그 지점으로 대시 (탐색 모드면 아바타 모드로 진입)
renderer.domElement.addEventListener('dblclick', (ev) => {
  if (!player || drone?.active) return;
  mouse.set((ev.clientX / innerWidth) * 2 - 1, -(ev.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(mouse, camera);
  const targets = [terrainMesh, groups.buildings.visible && buildingMesh].filter(Boolean);
  const hit = raycaster.intersectObjects(targets, false)[0];
  if (!hit) return;
  const normal = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : null;
  if (!player.active) {
    enterAvatar(player.pos.set(controls.target.x, controls.target.y, controls.target.z));
    player.dashTo(hit.point, normal);
  } else player.dashTo(hit.point, normal);
});

// ───────────────────────── 로드뷰 패널 ─────────────────────────
function toggleRoadview() {
  if (!roadview) return;
  if (roadview.isOpen) return roadview.close(), ($('btnRoadview').classList.remove('on')), act.setRoadviewOpen(false);
  $('btnRoadview').classList.add('on');
  act.setRoadviewOpen(true);
  // 현재 보고 있는 곳(탐색: 화면 중심, 아바타: 아바타 위치)의 로드뷰
  if (player?.active) {
    const f = avatar.root.rotation.y;
    roadview.showAt(player.pos.x, -player.pos.z, { pan: ((Math.atan2(Math.sin(f), -Math.cos(f)) * 180) / Math.PI + 360) % 360 });
  } else {
    const t = controls.target, off = camera.position.clone().sub(t);
    roadview.showAt(t.x, -t.z, { pan: ((Math.atan2(-off.x, off.z) * 180) / Math.PI + 360) % 360, radius: 150 });
  }
}
$('btnRoadview').onclick = (e) => { e.currentTarget.blur(); toggleRoadview(); };
$('rvClose').onclick = () => { roadview?.close(); $('btnRoadview').classList.remove('on'); act.setRoadviewOpen(false); };
$('rvExpand').onclick = () => {
  $('roadview').classList.toggle('big');
  setTimeout(() => roadview?.relayout(), 50);
};

// ───────────────────────── 가림 판정 ─────────────────────────
const occRay = new THREE.Raycaster();
const occDir = new THREE.Vector3();
/** 카메라 → target 사이를 지형·건물이 막는지. ignoreHit(hit) 가 true 인 건물 교차는 무시 */
function rayBlocked(target, ignoreHit) {
  occDir.copy(target).sub(camera.position);
  const dist = occDir.length();
  if (dist < 2) return false;
  occDir.divideScalar(dist);
  occRay.set(camera.position, occDir);
  occRay.near = 0.5;
  occRay.far = dist - 1;
  occRay.firstHitOnly = true;
  if (terrainMesh && occRay.intersectObject(terrainMesh, false).length) return true;
  if (!buildingMesh || !groups.buildings.visible) return false;
  occRay.firstHitOnly = !ignoreHit;
  const hits = occRay.intersectObject(buildingMesh, false);
  return ignoreHit ? hits.some((h) => !ignoreHit(h)) : hits.length > 0;
}

// ───────────────────────── 버스 UI ─────────────────────────
let chipHover = null; // (노선 칩 목록은 삭제됨)
// 버스 클릭: 따라가기 (드래그와 구분)
let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => (downAt = [e.clientX, e.clientY]));
renderer.domElement.addEventListener('click', (ev) => {
  if (!buildingMesh || player?.active || drone?.active || !downAt || Math.hypot(ev.clientX - downAt[0], ev.clientY - downAt[1]) > 5) return;
  mouse.set((ev.clientX / innerWidth) * 2 - 1, -(ev.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(mouse, camera);
  const train = rail?.pick(raycaster, camera, ev.clientX, ev.clientY);
  if (train) {
    setFollowTrain(train !== followTrain ? train : null);
    return;
  }
  if (followTrain) setFollowTrain(null);
  const bus = busLayer?.group.visible ? busLayer.pick(raycaster, 25) : null;
  if (bus) {
    setFollow(bus !== followBus ? bus : null);
    busLayer.setHighlight(followBus?.route.id ?? null);
    $('follow').style.display = followBus ? '' : 'none';
    if (followBus) $('follow').textContent = `${followBus.route.no}번 (${followBus.vehicle}) 따라가는 중 · 빈 곳 클릭 시 해제`;
    return;
  }
  if (followBus) {
    setFollow(null);
    busLayer?.setHighlight(null);
    $('follow').style.display = 'none';
  }
  const hit = groups.buildings.visible ? raycaster.intersectObject(buildingMesh)[0] : null;
  const r = hit ? findRange(ranges, hit.face.a) : null;
  r ? selectBuilding(ranges.indexOf(r)) : clearSelection();
  if (roadview?.isOpen) {
    if (r) {
      const c = labels?.info.get(ranges.indexOf(r))?.centroid;
      if (c) roadview.showAt(c[0], c[1], { lookAt: c, radius: 120 });
    } else {
      const g = terrainMesh && raycaster.intersectObject(terrainMesh, false)[0];
      if (g) roadview.showAt(g.point.x, -g.point.z, { radius: 60 });
    }
  }
});

// ───────────────────────── 건물 상세 패널 ─────────────────────────
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmtDate = (d) => (/^\d{8}$/.test(d) ? `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6)}` : d);
const CAT_LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.key, c]));

function selectBuilding(bi) {
  const r = ranges[bi];
  if (!r) return;
  selected = { bi, r };
  act.select(r.props.id);
  buildingMat.userData.uniforms.uSelect.value.set(r.start, r.start + r.count);
  hovered = null;
  buildingMat.userData.uniforms.uHover.value.set(-1, -1);
  const p = r.props, inf = labels?.info.get(bi) ?? {};
  const cat = CAT_LABEL[p._cat];
  const c = inf.centroid ?? [0, 0];
  const ground = terrainInfo.heightAt(c[0], c[1]);
  const base = terrainInfo.base ?? 0;
  const [lon, lat] = unproject(c);
  const fp = inf.footprint ?? 0;
  const floors = p.floors || null;
  const estFloors = floors ?? Math.max(1, Math.round(p._h / 3.1));

  const title = inf.main || p.name || `${cat?.label ?? ''} 건물`;
  const sub = inf.sub || (inf.area && inf.area.name !== title ? inf.area.name : '');
  const rows = [
    ['용도', useLabel(p) ? esc(useLabel(p)) : `${esc(cat?.label)} <span class="muted">(분류 추정)</span>`],
    ['높이', `${p._h.toFixed(1)} m${p._est ? ` <span class="muted">(${p._est})</span>` : ''}`],
    ['층수', floors ? `지상 ${floors}층${p.under ? ` · 지하 ${p.under}층` : ''}` : `<span class="muted">정보 없음 (약 ${estFloors}층 추정)</span>`],
    p.structure && ['구조', esc(p.structure)],
    ['외벽', `${['붉은 벽돌', '치장 벽돌', '도장 마감', '석재 타일', '금속 패널'][p._facade] ?? '—'} <span class="muted">(${p.structure ? '구조 기반' : '용도 기반'} 표현)</span>`],
    p.approved && ['사용승인', esc(fmtDate(p.approved))],
    p.buildArea
      ? ['건축면적', `${Math.round(p.buildArea).toLocaleString()} m² <span class="muted">(${Math.round(p.buildArea / 3.3058).toLocaleString()}평)</span>`]
      : ['바닥면적', `${Math.round(fp).toLocaleString()} m² <span class="muted">(${Math.round(fp / 3.3058).toLocaleString()}평, 외곽선 기준)</span>`],
    p.totalArea
      ? ['연면적', `${Math.round(p.totalArea).toLocaleString()} m² <span class="muted">(${Math.round(p.totalArea / 3.3058).toLocaleString()}평)</span>`]
      : ['연면적', `약 ${Math.round(fp * estFloors).toLocaleString()} m² <span class="muted">(바닥면적 × ${floors ? '' : '추정 '}층수)</span>`],
    ['해발', `지면 ${(ground + base).toFixed(0)} m · 옥상 ${(inf.top + base).toFixed(0)} m`],
    ['좌표', `${lat.toFixed(5)}, ${lon.toFixed(5)}`],
    p.pnu && ['PNU', `<code>${esc(p.pnu)}</code>`],
    ['출처', esc(p.source)],
  ].filter(Boolean);

  // 가까운 버스 정류소
  let stopHtml = '';
  if (busStops.length) {
    const near = busStops.map((st) => ({ st, d: Math.hypot(st.p[0] - c[0], st.p[1] - c[1]) })).sort((a, b) => a.d - b.d).slice(0, 2).filter((x) => x.d < 600);
    stopHtml = near.map(({ st, d }) => `<div class="stop"><div><b>${esc(st.name)}</b> <span class="muted">${Math.round(d)} m</span></div>
      <div class="chips">${(st.routes ?? []).map((id) => busRoutes.get(id)).filter(Boolean)
        .map((rt) => `<span class="chip" data-route="${rt.id}" style="background:${BUS_COLORS[rt.type] ?? '#6b7280'}">${esc(rt.no)}</span>`).join('') || '<span class="muted">경유 노선 정보 없음</span>'}</div></div>`).join('');
  }

  $('detail').innerHTML = `
    <button class="x" id="dClose" title="닫기 (Esc)">×</button>
    <div class="d-cat"><span class="chip" style="background:${cat?.color ?? '#888'};color:#1b1f27">${esc(cat?.label)}</span></div>
    <h2>${esc(title)}</h2>
    ${sub ? `<div class="d-sub">${esc(sub)}</div>` : ''}
    <div class="d-rows">${rows.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}</div>
    ${inf.pois?.length ? `<h3>건물 안 장소</h3><div class="d-list">${inf.pois.map((n) => `<span>${esc(n)}</span>`).join('')}</div>` : ''}
    ${stopHtml ? `<h3>가까운 버스 정류소</h3>${stopHtml}` : ''}
    <div class="d-actions">
      <button class="btn" id="dFly">이 건물로 이동</button>
      <button class="btn" id="dAvatar">아바타로 가기</button>
      <button class="btn" id="dDrone">드론으로 보기</button>
      <button class="btn rv" id="dRoadview">카카오 로드뷰로 보기</button>
    </div>`;
  $('detail').style.display = '';
  const top = new THREE.Vector3(c[0], inf.top, -c[1]);
  $('dClose').onclick = clearSelection;
  $('dFly').onclick = () => flyTo(top, Math.max(80, p._h * 2.2 + Math.sqrt(fp) * 1.5));
  $('dAvatar').onclick = (e) => {
    e.currentTarget.blur();
    enterAvatar();
    player.dashTo(top, new THREE.Vector3(0, 1, 0)); // 옥상으로 대시
  };
  $('dRoadview').onclick = (e) => {
    e.currentTarget.blur();
    roadview?.showAt(c[0], c[1], { lookAt: c, radius: 120 });
  };
  $('dDrone').onclick = (e) => {
    e.currentTarget.blur();
    enterDrone();
    drone.pos.set(c[0] + 30, inf.top + 25, -c[1] + 30);
    drone.yaw = Math.atan2(c[0] - drone.pos.x, drone.pos.z + c[1]); // 건물을 바라보도록
    drone.camPos.copy(drone.pos).add(new THREE.Vector3(10, 6, 10));
  };
  for (const chip of $('detail').querySelectorAll('[data-route]')) {
    chip.onmouseenter = () => busLayer?.setHighlight(chip.dataset.route);
    chip.onmouseleave = () => busLayer?.setHighlight(followBus?.route.id ?? null);
  }
}

function clearSelection() {
  selected = null;
  act.select(null);
  buildingMat?.userData.uniforms.uSelect.value.set(-1, -1);
  $('detail').style.display = 'none';
}

/** 카메라를 대상 위로 부드럽게 이동 (현재 보는 방향 유지) */
// ───────────────────────── 시작 마커 ─────────────────────────
function createStartMarker(pos, text) {
  const g = new THREE.Group();
  g.position.copy(pos);
  const red = new THREE.MeshStandardMaterial({ color: '#e53935', roughness: 0.35, metalness: 0.1, emissive: '#7a0f0d', emissiveIntensity: 0.4 });
  // 지도 핀: 아래로 뾰족한 원뿔 + 둥근 머리 + 흰 점 (높이 약 12 m, 끝이 지면)
  const cone = new THREE.Mesh(new THREE.ConeGeometry(2.2, 7, 24).rotateX(Math.PI).translate(0, 3.5, 0), red);
  const head = new THREE.Mesh(new THREE.SphereGeometry(3, 24, 16).translate(0, 8.6, 0), red);
  const dot = new THREE.Mesh(new THREE.SphereGeometry(1.15, 16, 12).translate(0, 8.6, 2.2), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  const pin = new THREE.Group();
  pin.add(cone, head, dot);
  for (const m of [cone, head]) m.castShadow = true;
  // 바닥 파동 링
  const ringMat = new THREE.MeshBasicMaterial({ color: '#e53935', transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 48).rotateX(-Math.PI / 2), ringMat);
  ring.position.y = 0.4;
  const disc = new THREE.Mesh(new THREE.CircleGeometry(2.4, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#e53935', transparent: true, opacity: 0.35, depthWrite: false }));
  disc.position.y = 0.35;
  g.add(pin, ring, disc);
  scene.add(g);

  const label = document.createElement('button');
  label.className = 'start-label';
  label.innerHTML = `<b>${esc(text)}</b><small>시작 위치 · 클릭하면 이동</small>`;
  label.onclick = () => flyTo(pos.clone(), 260);
  document.body.appendChild(label);

  const v = new THREE.Vector3(), top = new THREE.Vector3();
  let occAt = 0, occ = false;
  return {
    group: g,
    update(cam) {
      const d = cam.position.distanceTo(pos);
      const s = THREE.MathUtils.clamp(d / 260, 0.6, 9); // 멀리서도 보이게
      pin.scale.setScalar(s);
      pin.position.y = Math.sin(performance.now() / 450) * 0.6 * s; // 살짝 떠오르는 움직임
      pin.rotation.y = Math.atan2(cam.position.x - pos.x, cam.position.z - pos.z); // 흰 점이 카메라 쪽
      const t = (performance.now() % 1800) / 1800;
      ring.scale.setScalar((2 + t * 10) * s);
      ringMat.opacity = 0.6 * (1 - t);
      disc.scale.setScalar(s);
      // 라벨
      top.copy(pos).setY(pos.y + 13 * s);
      v.copy(top).project(cam);
      const on = v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
      label.style.display = on ? '' : 'none';
      if (!on) return;
      const now = performance.now();
      if (now - occAt > 200) { occ = rayBlocked(top); occAt = now; }
      label.style.opacity = occ ? '0.55' : '1'; // 가려져도 위치는 알 수 있게 흐리게
      label.style.transform = `translate(-50%, -100%) translate(${((v.x + 1) / 2) * innerWidth}px, ${((1 - v.y) / 2) * innerHeight}px)`;
    },
  };
}

function flyTo(target, dist) {
  const dir = camera.position.clone().sub(controls.target).normalize();
  if (dir.y < 0.35) { dir.y = 0.6; dir.normalize(); }
  flyAnim = {
    t: 0, dur: 1.2,
    t0: controls.target.clone(), t1: target.clone(),
    c0: camera.position.clone(), c1: target.clone().addScaledVector(dir, dist),
  };
}
renderer.domElement.addEventListener('pointerdown', () => (flyAnim = null)); // 사용자가 조작하면 중단
const followPos = new THREE.Vector3();

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  if (drone?.active) {
    drone.update(dt);
    roadview?.follow(drone.pos.x, -drone.pos.z, drone.headingDeg);
    quality.snap(sun.target.position.copy(drone.pos));
    sun.position.copy(sunDir).multiplyScalar(2000).add(sun.target.position);
    const hd = drone.headingDeg;
    $('dAlt').textContent = terrainInfo?.elevationAt ? `${drone.agl.toFixed(0)} m · 해발 ${Math.round(terrainInfo.base + (drone.pos.y - drone.agl) / terrainInfo.vz + drone.agl)} m` : `${drone.agl.toFixed(0)} m`;
    $('dSpeed').textContent = `${Math.round(Math.hypot(drone.vel.x, drone.vel.z) * 3.6)} km/h`;
    $('dVs').textContent = `${drone.vel.y >= 0 ? '+' : ''}${drone.vel.y.toFixed(1)} m/s`;
    $('dHead').textContent = `${hd.toFixed(0).padStart(3, '0')}° ${DIRS[Math.round(hd / 45) % 8]}`;
    $('dCam').textContent = drone.camMode === 'fpv' ? `FPV · 짐벌 ${THREE.MathUtils.radToDeg(drone.gimbalPitch).toFixed(0)}° · 화각 ${camera.fov.toFixed(0)}°` : '추적 카메라';
  } else if (bike?.riding) {
    bike.update(dt, camera);
    bike.seat(avatar.root, avatar.sitHip);
    avatar.update(dt, { speed: 0, grounded: true, flying: false, vy: 0, camDist: 6, sit: !bike.crashed });
    avatar.ring.visible = false; // 오토바이 위에서는 발밑 표시 숨김
    avatar.beacon.visible = false;
    quality.snap(sun.target.position.copy(bike.pos));
    sun.position.copy(sunDir).multiplyScalar(2000).add(sun.target.position);
    $('hudMode').textContent = '오토바이 · E 내리기';
    $('hudSpeed').textContent = `${Math.round(bike.kmh)} km/h`;
    roadview?.follow(bike.pos.x, -bike.pos.z, ((Math.atan2(Math.sin(bike.heading), -Math.cos(bike.heading)) * 180) / Math.PI + 360) % 360);
  } else if (player?.active) {
    player.update(dt);
    const f = avatar.root.rotation.y; // 장면 방향 (sin f, cos f) → 방위
    roadview?.follow(player.pos.x, -player.pos.z, ((Math.atan2(Math.sin(f), -Math.cos(f)) * 180) / Math.PI + 360) % 360);
    // 그림자를 아바타 주변으로 집중 (선명하게)
    quality.snap(sun.target.position.copy(player.pos));
    sun.position.copy(sunDir).multiplyScalar(2000).add(sun.target.position);
    $('hudMode').textContent = player.mode;
    $('hudSpeed').textContent = `${Math.round(player.speed * 3.6)} km/h`;
    $('hudAlt').textContent = `지면 +${Math.max(0, player.pos.y - player.heightAt(player.pos.x, -player.pos.z)).toFixed(0)} m`;
  } else {
    if (followTrain) {
      if (!rail?.visible) setFollowTrain(null);
      else {
        rail.trainPos(followTrain, followPos);
        const d = followPos.sub(controls.target).multiplyScalar(1 - Math.exp(-6 * dt));
        controls.target.add(d);
        camera.position.add(d);
        if (performance.now() - followTextAt > 400) {
          followTextAt = performance.now();
          $('follow').textContent = `${rail.trainText(followTrain)} · 빈 곳 클릭 시 해제`;
        }
      }
    }
    if (followBus) {
      if (!busLayer.buses.has(followBus.vehicle)) { setFollow(null); $('follow').style.display = 'none'; }
      else {
        followPos.copy(followBus.mesh.position);
        const d = followPos.sub(controls.target).multiplyScalar(1 - Math.exp(-6 * dt));
        controls.target.add(d);
        camera.position.add(d);
      }
    }
    if (flyAnim) {
      flyAnim.t = Math.min(flyAnim.t + dt / flyAnim.dur, 1);
      const k = flyAnim.t * flyAnim.t * (3 - 2 * flyAnim.t);
      controls.target.lerpVectors(flyAnim.t0, flyAnim.t1, k);
      camera.position.lerpVectors(flyAnim.c0, flyAnim.c1, k);
      camera.position.y += Math.sin(Math.PI * flyAnim.t) * flyAnim.c0.distanceTo(flyAnim.c1) * 0.15; // 포물선
      if (flyAnim.t >= 1) flyAnim = null;
    }
    controls.update();
  }
  labels?.update(camera);
  roadview?.updateMarker(camera);
  street?.update(dt, buildingMat?.userData.uniforms.uNight.value ?? 0);
  storefront?.update(buildingMat?.userData.uniforms.uNight.value ?? 0);
  storefront?.setInteriorView(player?.active ? player.pos : null, dt);
  updatePropLabels();
  startMarker?.update(camera);
  traffic?.update(dt, buildingMat?.userData.uniforms.uNight.value ?? 0);
  rail?.update(dt, camera, buildingMat?.userData.uniforms.uNight.value ?? 0);
  forest?.update(camera);
  if (busLayer) {
    busLayer.night = buildingMat?.userData.uniforms.uNight.value ?? 0;
    busLayer.update(dt, camera);
  }
  if (photo?.cam) photo.cam(); // 키오스크 촬영 시점
  quality.frame(dt);
  composer.render();
  if (captureCb) { const cb = captureCb; captureCb = null; cb(renderer.domElement.toDataURL('image/jpeg', 0.92)); } // 렌더 직후에 읽어야 빈 화면이 아님
});
