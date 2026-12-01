import { createStore } from 'zustand/vanilla';
import { persist, subscribeWithSelector, createJSONStorage } from 'zustand/middleware';

/**
 * 앱 상태 (Zustand vanilla store)
 *
 *  - 직렬화 가능한 값만 둔다. three.js 객체(메시·버스 상태 등)는 이 값을 보고 장면이 따라 바뀐다.
 *  - 화면 설정(레이어·시간·화질·노선 선택 등)은 localStorage 에 저장 → 새로고침해도 유지
 *  - 모드·선택 건물·따라가는 버스 같은 세션 상태는 저장하지 않음
 *
 * 흐름:  UI 입력 → store 액션 → subscribe → 장면/패널 반영
 */
export const DEFAULT_SETTINGS = {
  layers: { buildings: true, roads: true, boundary: true, names: true, street: true, cars: true, bus: true, routeLine: true, rail: true, forest: true, contour: false },
  carCount: 260,
  ao: true,
  colorMode: 'real', // 'real' | 'use'
  time: 15.5,
  quality: 'balanced', // 'high' | 'balanced' | 'performance'
  routes: null, // 켜진 버스 노선 id 배열, null = 전체
  vz: 1, // 지형 높이 과장 배율 (바꾸면 다시 불러옴)
  season: 'auto', // 'auto'(오늘 날짜) | 'spring' | 'summer' | 'autumn' | 'winter'
};

// 사생활 보호 모드·차단된 저장소에서도 앱이 멈추지 않도록
const safeStorage = {
  getItem: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  setItem: (k, v) => { try { localStorage.setItem(k, v); } catch { /* 저장 불가 */ } },
  removeItem: (k) => { try { localStorage.removeItem(k); } catch { /* 무시 */ } },
};

export const store = createStore(
  subscribeWithSelector(
    persist(
      (set, get) => ({
        ...DEFAULT_SETTINGS,

        // ── 세션 상태 (저장 안 함)
        timeAuto: true, // 현재 시각에 맞춤 (슬라이더를 움직이면 이번 세션만 해제)
        mode: 'map', // 'map' | 'drone' | 'avatar'
        selectedId: null, // 선택된 건물 id
        followVehicle: null, // 따라가는 버스 차량번호
        roadviewOpen: false,
        busStatus: '—',
        loading: '데이터 불러오는 중…', // null = 완료
        renderRatio: 1, // 실제 렌더 해상도 배율 (자동 조절 결과)

        // ── 액션
        setLayer: (key, on) => set((s) => ({ layers: { ...s.layers, [key]: on } })),
        setCarCount: (n) => set({ carCount: Math.max(0, Math.min(1000, Math.round(n))) }),
        setAo: (ao) => set({ ao }),
        setColorMode: (colorMode) => set({ colorMode }),
        setTime: (time) => set({ time: Math.max(0, Math.min(24, time)) }),
        setTimeAuto: (timeAuto) => set({ timeAuto }),
        setQuality: (quality) => set({ quality }),
        setVz: (vz) => set({ vz: [1, 1.5, 2].includes(vz) ? vz : 1 }),
        setSeason: (season) => set({ season: ['auto', 'spring', 'summer', 'autumn', 'winter'].includes(season) ? season : 'auto' }),
        setRoutes: (ids, allIds) => set({ routes: allIds && ids.length === allIds.length ? null : [...ids] }),
        setMode: (mode) => set({ mode }),
        select: (selectedId) => set({ selectedId }),
        follow: (followVehicle) => set({ followVehicle }),
        setRoadviewOpen: (roadviewOpen) => set({ roadviewOpen }),
        setBusStatus: (busStatus) => set({ busStatus }),
        setLoading: (loading) => set({ loading }),
        setRenderRatio: (renderRatio) => set({ renderRatio }),
        resetSettings: () => set({ ...DEFAULT_SETTINGS, layers: { ...DEFAULT_SETTINGS.layers } }),
      }),
      {
        name: 'three-city:settings',
        version: 5,
        // v2: 도시철도 3호선 레이어 추가 → 켜진 상태로
        // v3: 레이어 체크 목록·계절·높이 배율을 패널에서 없앰 → 기본값(모두 켬, 등고선 끔, 자동 계절, ×1)으로 고정
        migrate: (saved, from) => {
          // v4: 차량 대수 · 오클루전 · 화질 · 색상도 패널에서 없앰 → 기본값 (260대 · 켬 · 균형 · 사실적)
          // v5: 실시간 버스 · 노선 경로 토글도 없앰 → 켬
          if (saved && from < 5) saved.layers = { ...(saved.layers || {}), bus: true, routeLine: true };
          if (saved && from < 4) Object.assign(saved, { carCount: 260, ao: true, quality: 'balanced', colorMode: 'real' });
          if (saved && from < 3) {
            saved.layers = { ...DEFAULT_SETTINGS.layers, bus: saved.layers?.bus ?? true, routeLine: saved.layers?.routeLine ?? true };
            saved.vz = 1;
            saved.season = 'auto';
          }
          return saved;
        },
        storage: createJSONStorage(() => safeStorage),
        partialize: (s) => Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((k) => [k, s[k]])),
        // 예전 버전/손상된 값이 들어와도 기본값 위에 덮어씀
        merge: (saved, cur) => ({ ...cur, ...(saved || {}), layers: { ...cur.layers, ...(saved?.layers || {}) } }),
      },
    ),
  ),
);

/** 선택한 값이 바뀔 때마다 fn 실행 (처음에도 한 번). 해제 함수 반환 */
export const watch = (selector, fn, opts = {}) =>
  store.subscribe(selector, fn, { fireImmediately: true, equalityFn: opts.equalityFn ?? Object.is });

/** 배열·객체 값 비교용 (얕은 비교) */
export const shallowEq = (a, b) => {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.is(a[k], b[k]));
};
