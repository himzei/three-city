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
import { createTerrain, flatTerrain } from './terrain.js';
import { buildBuildings, findRange, CATEGORIES, useLabel } from './buildings.js';
import { createStorefront } from './storefront.js';
import { RailLayer } from './rail.js';
import { Quality, PRESETS } from './quality.js';
import { store, watch, shallowEq } from './store.js';
import { loadData, busFeed } from './queries.js';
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

const $ = (id) => document.getElementById(id);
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
function setTime(hour) {
  // 단순 궤적: 6시 동쪽 일출 → 12시 남중(고도 50°) → 18시 서쪽 일몰
  const elev = 50 * Math.sin((Math.PI * (hour - 6)) / 12);
  const az = THREE.MathUtils.degToRad(90 + ((hour - 6) / 12) * 180); // 방위각: 동 90° → 남 180° → 서 270°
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
let traffic = null, roadview = null, startMarker = null, street = null, storefront = null, busFeedCtl = null, rail = null;
let terrainInfo = null, busStops = [], busRoutes = new Map(), selected = null, flyAnim = null;
const avatar = createAvatar();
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
  const [meta, boundary, buildings, roads] = await Promise.all(['meta', 'boundary', 'buildings', 'roads'].map((n) => loadData(n)));
  setOrigin(meta.center);

  status('지형 생성 중…');
  let terrain;
  try {
    terrain = meta.terrain ? await createTerrain(meta, params.has('noimagery') ? null : meta.imagery) : flatTerrain();
  } catch (e) {
    console.warn('지형 실패, 평지로 대체', e);
    terrain = flatTerrain();
  }
  groups.terrain.add(terrain.group);
  const { heightAt } = terrain;
  terrainInfo = terrain;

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
  drone = new Drone({ scene, camera, dom: renderer.domElement, heightAt, probe: (x, z, y) => player.probe(x, z, y) });

  // 청솔로 15: 실제 1층 상가 모습(노란 간판 · 유리문 · 커튼월)으로 도로 쪽 외벽을 덮음
  storefront = createStorefront({ lonlat: START.lonlat, colliders: b.colliders, roads, heightAt, shop: START.shop });
  if (storefront) groups.buildings.add(storefront.group);
  if (import.meta.env.DEV) window.__storefront = storefront;

  // 가로등 · 가로수 · 신호등 (건물 안에는 세우지 않음)
  street = new StreetFurniture({ roads, heightAt, blocked: (e, n) => player.probe(e, -n, -1e6).blocked || !!storefront?.inFront(e, n) });
  scene.add(street.group);
  $('tgStreetN').textContent = `가로등 ${street.count.lamps.toLocaleString()} · 가로수 ${street.count.trees.toLocaleString()} · 신호등 ${street.count.signals.toLocaleString()}`;
  if (import.meta.env.DEV) window.__street = street;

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
    busFeedCtl = busFeed({ onData: (j) => busLayer.receive(j), onError: (e) => busLayer.fail(e) });
    renderRouteList(busMeta.routes);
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
  if (params.has('avatar')) enterAvatar();
  else if (!params.has('map') && !params.has('cam')) enterDrone(START_DRONE);
}

// ───────────────────────── UI ─────────────────────────
$('legend').innerHTML = CATEGORIES.map((c) => `<span><i style="background:${c.color}"></i>${c.label}</span>`).join('');
$('legend').style.display = 'none';
// 패널 입력 → store (장면은 store 를 구독해서 바뀜)
const act = store.getState();
const LAYER_INPUTS = { tgBld: 'buildings', tgRoad: 'roads', tgBnd: 'boundary', tgNames: 'names', tgStreet: 'street', tgCars: 'cars', tgBus: 'bus', tgRouteLine: 'routeLine', tgRail: 'rail' };
for (const [id, key] of Object.entries(LAYER_INPUTS)) $(id).onchange = (e) => act.setLayer(key, e.target.checked);
$('carCount').oninput = (e) => act.setCarCount(Number(e.target.value));
$('tgAO').onchange = (e) => act.setAo(e.target.checked);
$('mode').onchange = (e) => act.setColorMode(e.target.value);
$('time').oninput = (e) => act.setTime(Number(e.target.value));
$('quality').onchange = (e) => act.setQuality(e.target.value);
$('btnReset').onclick = () => act.resetSettings();

// URL 이 우선: ?t=시각, ?q=high|balanced|performance
if (params.has('t')) act.setTime(Number(params.get('t')));
if (PRESETS[params.get('q')]) act.setQuality(params.get('q'));

// store → 패널 표시
watch((s) => s.layers, (L) => { for (const [id, key] of Object.entries(LAYER_INPUTS)) $(id).checked = L[key]; });
watch((s) => s.carCount, (n) => { $('carCount').value = n; $('carCountV').textContent = n; });
watch((s) => s.ao, (on) => ($('tgAO').checked = on));
watch((s) => s.colorMode, (m) => { $('mode').value = m; $('legend').style.display = m === 'real' ? 'none' : ''; });
watch((s) => s.time, (t) => ($('time').value = t));
watch((s) => s.quality, (q) => ($('quality').value = q));
watch((s) => s.renderRatio, (r) => ($('qualityInfo').textContent = `해상도 ×${r.toFixed(2)}`));
watch((s) => s.busStatus, (t) => ($('busStatus').textContent = t));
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
    if (busLayer) {
      busLayer.routeLines.visible = L.routeLine;
      busLayer.group.visible = L.bus;
      if (L.bus) busFeedCtl?.start();
      else { busFeedCtl?.stop(); setFollow(null); }
    }
  });
  watch((s) => s.carCount, (n) => traffic?.setCount(n));
  watch((s) => s.colorMode, (m) => { if (buildingMat) buildingMat.userData.uniforms.uRealistic.value = m === 'real' ? 1 : 0; });
  watch((s) => s.time, (t) => setTime(t));
  if (busLayer) {
    const all = busLayer.routeIds;
    watch((s) => s.routes, (ids) => {
      const on = ids ? ids.filter((id) => all.includes(id)) : all;
      for (const box of $('routes').querySelectorAll('input')) box.checked = on.includes(box.value);
      busLayer.setEnabled(on);
      busFeedCtl.setRoutes(on);
    }, { equalityFn: shallowEq });
  }
  if (import.meta.env.DEV) window.__store = store;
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
  if (!r) { tip.style.display = 'none'; return; }
  const p = r.props;
  const rows = [
    ['용도', useLabel(p) || '—'],
    ['높이', `${p._h.toFixed(1)} m${p._est ? ` (${p._est})` : ''}`],
    ['층수', p.floors ? `지상 ${p.floors}${p.under ? ` / 지하 ${p.under}` : ''}` : '—'],
    p.structure && ['구조', p.structure],
    p.approved && ['사용승인', p.approved],
    p.pnu && ['PNU', p.pnu],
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
    player?.active ? exitAvatar() : enterAvatar();
  } else if (e.code === 'KeyR' && !e.repeat && !drone?.active) {
    toggleRoadview();
  } else if (e.code === 'KeyG' && !e.repeat) {
    drone?.active ? exitDrone() : enterDrone();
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
  if (opt === START_DRONE && storefront && !params.has('start')) {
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
  $('btnDrone').textContent = '드론 뷰 (G)';
}
$('btnDrone').onclick = (e) => {
  e.currentTarget.blur();
  drone?.active ? exitDrone() : enterDrone();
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
let chipHover = null;
function renderRouteList(routes) {
  $('routes').innerHTML = routes.map((r) => `<label title="${r.start} → ${r.end} · 황금동 정류소 ${r.stops}곳">
      <input type="checkbox" value="${r.id}" checked /><span class="chip" style="background:${ROUTE_COLORS[r.type] ?? '#6b7280'}">${r.no}</span></label>`).join('');
  $('routes').onmouseover = (e) => {
    const id = e.target.closest('label')?.querySelector('input')?.value;
    chipHover = id ?? null;
    busLayer.setHighlight(chipHover ?? followBus?.route.id ?? null);
  };
  $('routes').onmouseleave = () => {
    chipHover = null;
    busLayer.setHighlight(followBus?.route.id ?? null);
  };
  $('routes').onchange = () => {
    act.setRoutes([...$('routes').querySelectorAll('input:checked')].map((i) => i.value), busLayer.routeIds);
  };
}
$('routesAll').onclick = () => {
  if (!busLayer) return;
  act.setRoutes(store.getState().routes ? busLayer.routeIds : [], busLayer.routeIds); // 일부만 켜져 있으면 전체 켜기, 전체면 모두 끄기
};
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
    $('dAlt').textContent = `${drone.agl.toFixed(0)} m`;
    $('dSpeed').textContent = `${Math.round(Math.hypot(drone.vel.x, drone.vel.z) * 3.6)} km/h`;
    $('dVs').textContent = `${drone.vel.y >= 0 ? '+' : ''}${drone.vel.y.toFixed(1)} m/s`;
    $('dHead').textContent = `${hd.toFixed(0).padStart(3, '0')}° ${DIRS[Math.round(hd / 45) % 8]}`;
    $('dCam').textContent = drone.camMode === 'fpv' ? `FPV · 짐벌 ${THREE.MathUtils.radToDeg(drone.gimbalPitch).toFixed(0)}° · 화각 ${camera.fov.toFixed(0)}°` : '추적 카메라';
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
  startMarker?.update(camera);
  traffic?.update(dt, buildingMat?.userData.uniforms.uNight.value ?? 0);
  rail?.update(dt, camera, buildingMat?.userData.uniforms.uNight.value ?? 0);
  if (busLayer) {
    busLayer.night = buildingMat?.userData.uniforms.uNight.value ?? 0;
    busLayer.update(dt, camera);
  }
  quality.frame(dt);
  composer.render();
});
