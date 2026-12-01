import { defineConfig, loadEnv } from 'vite';

/**
 * /api/bus?routes=ID1,ID2,…  →  TAGO 버스위치정보(getRouteAcctoBusLcList) 서버측 프록시
 *  - data.go.kr 키는 서버에만 있고 브라우저로 나가지 않음
 *  - 요청에는 캐시를 즉시 응답하고, 오래된 노선은 백그라운드에서 순차 갱신
 *    (노선당 BUS_TTL 초에 1회, 호출 간격 300ms → 초당 요청 제한 회피)
 *  - 브라우저가 조회하지 않으면 갱신도 멈춤 → 일일 트래픽 절약
 */
function busProxy(env) {
  const KEY = env.DATA_GO_KR_KEY || env.DATA_API_KEY;
  const TTL = Number(env.BUS_TTL || 20) * 1000;
  const GAP = 300;
  const cache = new Map(); // routeId → { at, buses, error }
  const wanted = new Map(); // routeId → 마지막 요청 시각
  let calls = 0, running = false;
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

  async function fetchRoute(routeId) {
    const q = new URLSearchParams({ _type: 'json', numOfRows: '100', pageNo: '1', cityCode: '22', routeId });
    calls++;
    const res = await fetch(`https://apis.data.go.kr/1613000/BusLcInfoInqireService/getRouteAcctoBusLcList?serviceKey=${KEY}&${q}`, {
      signal: AbortSignal.timeout(10000),
    });
    const text = await res.text();
    let j;
    try { j = JSON.parse(text); } catch { throw new Error(text.match(/<returnAuthMsg>([^<]+)/)?.[1] ?? text.slice(0, 120).replace(/\s+/g, ' ')); }
    const err = j.OpenAPI_ServiceResponse?.cmmMsgHeader;
    if (err) throw new Error(err.returnAuthMsg || err.errMsg);
    if (j.response?.header?.resultCode !== '00') throw new Error(j.response?.header?.resultMsg ?? 'unknown');
    const it = j.response.body?.items?.item;
    return (it ? (Array.isArray(it) ? it : [it]) : []).map((b) => ({
      routeId,
      vehicle: String(b.vehicleno),
      lat: Number(b.gpslati),
      lon: Number(b.gpslong),
      node: b.nodenm ?? '',
      nodeId: b.nodeid ?? '',
      nodeOrd: Number(b.nodeord ?? 0),
    }));
  }

  async function refreshLoop() {
    if (running) return;
    running = true;
    try {
      for (;;) {
        const now = Date.now();
        // 최근 1분 안에 요청된 노선 중 가장 오래된 것부터
        const stale = [...wanted].filter(([id, t]) => now - t < 60000 && now - (cache.get(id)?.at ?? 0) >= TTL)
          .map(([id]) => id).sort((a, b) => (cache.get(a)?.at ?? 0) - (cache.get(b)?.at ?? 0));
        if (!stale.length) break;
        const id = stale[0];
        const prev = cache.get(id);
        let entry;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            entry = { at: Date.now(), buses: await fetchRoute(id), error: null };
            break;
          } catch (e) {
            entry = { at: Date.now() - TTL + 5000, buses: prev?.buses ?? [], error: e.message }; // 5초 뒤 재시도
            await sleep(1000);
          }
        }
        cache.set(id, entry);
        await sleep(GAP);
      }
    } finally {
      running = false;
    }
  }

  const handler = (req, res, next) => {
    if (!req.url.startsWith('/api/bus')) return next();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (!KEY) {
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: '.env 에 DATA_API_KEY(data.go.kr) 가 없습니다' }));
    }
    const url = new URL(req.url, 'http://x');
    const ids = (url.searchParams.get('routes') || '').split(',').filter((s) => /^[A-Z0-9]+$/.test(s)).slice(0, 40);
    const now = Date.now();
    for (const id of ids) wanted.set(id, now);
    refreshLoop();

    const buses = [], errors = [];
    let oldest = Infinity;
    for (const id of ids) {
      const c = cache.get(id);
      if (!c) continue;
      buses.push(...c.buses);
      if (c.error) errors.push(`${id}: ${c.error}`);
      oldest = Math.min(oldest, c.at);
    }
    res.end(JSON.stringify({
      at: Number.isFinite(oldest) ? oldest : null,
      ttl: TTL / 1000,
      calls,
      ready: ids.filter((id) => cache.has(id)).length,
      total: ids.length,
      buses,
      errors,
    }));
  };

  return {
    name: 'bus-proxy',
    configureServer(server) { server.middlewares.use(handler); },
    configurePreviewServer(server) { server.middlewares.use(handler); },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ''); // 서버 전용 (클라이언트로 노출 안 됨)
  // 카카오 JavaScript 키: 브라우저용 공개 키 (카카오 콘솔에 등록한 도메인에서만 동작)
  const kakaoKey = env.KAKAO_JS_KEY || env.KAKAO_JAVASCRIPT_KEY || env.VITE_KAKAO_JS_KEY || env.KAKAO_KEY || '';
  return { plugins: [busProxy(env)], define: { __KAKAO_JS_KEY__: JSON.stringify(kakaoKey) } };
});
