import { buildGraph, overpassQuery, recommend, dist } from './router.js';

const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
let cache = null; // 같은 곳에서 다시 찾을 때 지도 데이터를 새로 받지 않는다

async function load(start, km) {
  if (cache && cache.km >= km && cache.km <= km * 1.5 && dist(cache.start, start) < 150) return cache.elements;
  let last;
  // 무료 공용 서버라 순간적으로 붐비면 바로 거절한다. 잠깐 쉬고 다시 시도한다.
  for (let i = 0; i < SERVERS.length * 3; i++) {
    const url = SERVERS[i % SERVERS.length];
    if (i && i % SERVERS.length === 0) await new Promise(r => setTimeout(r, 6000));
    try {
      const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: overpassQuery(start, km) }), signal: AbortSignal.timeout(75000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      if (json.remark && /error/i.test(json.remark)) throw new Error(json.remark);
      cache = { start, km, elements: json.elements };
      return json.elements;
    } catch (e) { last = e; }
  }
  throw last;
}

onmessage = async ({ data: { id, start, km, seed, trails, calm } }) => {
  const send = m => postMessage({ id, ...m });
  try {
    send({ step: 'load' });
    let elements;
    try { elements = await load(start, km); } catch (e) { console.error(e); return send({ error: 'network' }); }
    send({ step: 'plan', progress: 0 });
    const g = buildGraph(elements, start);
    if (!g || g.startGap > 500) return send({ error: 'noroad' });
    const routes = recommend(g, km, { seed, trails, calm, onProgress: progress => send({ step: 'plan', progress }) });
    send(routes.length ? { routes } : { error: 'noroute' });
  } catch (e) { console.error(e); send({ error: 'internal' }); }
};
