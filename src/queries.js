import { QueryClient, QueryObserver } from '@tanstack/query-core';

/**
 * 서버 데이터 (TanStack Query core)
 *
 *  - 정적 데이터(/data/*.json): 한 번 받아 캐시, 일시적 실패는 지수 백오프로 재시도, 404 는 재시도 안 함
 *  - 실시간 버스(/api/bus): 5초마다 다시 조회, 탭이 숨겨지면 멈추고 돌아오면 즉시 갱신,
 *    실패 시 재시도, 노선 선택이 바뀌면 쿼리 키가 바뀌어 바로 새로 조회
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: Infinity,
      refetchOnWindowFocus: false,
      retry: (n, err) => !err?.notFound && n < 3,
      retryDelay: (n) => Math.min(800 * 2 ** n, 8000),
    },
  },
});
queryClient.mount(); // 탭 포커스·온라인 상태 감지 시작

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.notFound = status === 404;
  }
}

async function getJson(url, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new HttpError(r.status, `${url} → HTTP ${r.status}`);
  return r.json();
}

/**
 * /data/<name>.json
 * optional: 파일이 없으면(404) 오류 대신 null
 */
export function loadData(name, { optional = false } = {}) {
  return queryClient
    .fetchQuery({ queryKey: ['data', name], queryFn: ({ signal }) => getJson(`/data/${name}.json`, signal) })
    .catch((e) => {
      if (optional && e.notFound) return null;
      if (e.notFound) throw new Error(`${name}.json 없음 — 먼저 \`npm run fetch\` 실행`);
      throw e;
    });
}

export const BUS_POLL_MS = 5000; // 브라우저 → 개발 서버 캐시 조회 주기 (data.go.kr 호출 아님)

/**
 * 실시간 버스 위치 구독
 * @returns {{ setRoutes(ids), start(), stop() }}
 */
export function busFeed({ onData, onError }) {
  let ids = [];
  let unsub = null;
  const options = () => ({
    queryKey: ['bus', ids],
    queryFn: async ({ signal }) => {
      const j = await getJson(`/api/bus?routes=${ids.join(',')}`, signal);
      if (j.error) throw new Error(j.error);
      return j;
    },
    enabled: ids.length > 0,
    staleTime: 0,
    gcTime: 30_000,
    refetchInterval: BUS_POLL_MS,
    refetchIntervalInBackground: false, // 탭이 안 보이면 조회 중지
    refetchOnWindowFocus: true, // 돌아오면 즉시 갱신
    retry: 2,
  });
  const observer = new QueryObserver(queryClient, options());
  let lastAt = 0;
  const handle = (res) => {
    if (res.data && res.dataUpdatedAt !== lastAt) {
      lastAt = res.dataUpdatedAt;
      onData(res.data);
    }
    if (res.isError && res.fetchStatus === 'idle') onError(res.error);
  };
  return {
    setRoutes(next) {
      ids = [...next].sort();
      observer.setOptions(options());
    },
    start() {
      if (!unsub) unsub = observer.subscribe(handle);
    },
    stop() {
      unsub?.();
      unsub = null;
    },
  };
}
