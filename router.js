// 코스 생성 엔진. 화면·네트워크와 무관한 순수 계산이라 Node에서도 테스트할 수 있다.
const RAD = Math.PI / 180, EARTH = 6371008.8;

export function dist(a, b) {
  const s = Math.sin((b[0] - a[0]) * RAD / 2), t = Math.sin((b[1] - a[1]) * RAD / 2);
  return 2 * EARTH * Math.asin(Math.sqrt(s * s + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * t * t));
}
function move([lat, lon], bearing, m) {
  return [lat + m * Math.cos(bearing) / EARTH / RAD,
    lon + m * Math.sin(bearing) / EARTH / RAD / Math.cos(lat * RAD)];
}

// cost: 1m를 몇 m처럼 느끼는가(낮을수록 선호). kind: 통계용 분류
const PATH = { cost: 0.7, kind: 'path' }, QUIET = { cost: 1, kind: 'quiet' }, BUSY = { cost: 1.7, kind: 'busy' };
const TYPES = {
  footway: PATH, path: PATH, pedestrian: PATH, track: PATH, cycleway: PATH,
  living_street: QUIET, residential: QUIET, unclassified: QUIET, service: { cost: 1.2, kind: 'quiet' },
  tertiary: { cost: 1.3, kind: 'busy' }, tertiary_link: BUSY, secondary: BUSY, secondary_link: BUSY,
  primary: { cost: 2.2, kind: 'busy' }, primary_link: { cost: 2.2, kind: 'busy' },
  steps: { cost: 5, kind: 'path' },
};

export function classify(t = {}) {
  const type = TYPES[t.highway];
  if (!type) return null;
  const foot = t.foot, footOk = foot && !/^(no|private)$/.test(foot);
  if (foot && !footOk) return null;
  if (/^(no|private)$/.test(t.access || '') && !footOk) return null;
  if (/^(driveway|parking_aisle|drive-through)$/.test(t.service || '')) return null;
  if (t.motorroad === 'yes' || (t.indoor && t.indoor !== 'no')) return null;
  // 차도 옆 인도와 횡단보도는 걷기엔 안전하지만 '산책로'는 아니다
  if (/^(sidewalk|crossing|traffic_island)$/.test(t.footway || '')) return { cost: 1.15, kind: 'quiet' };
  return type;
}

export function overpassQuery([lat, lon], km) {
  const R = Math.round(searchRadius(km)), all = Object.keys(TYPES).join('|');
  const at = r => `(around:${r},${lat.toFixed(6)},${lon.toFixed(6)})`;
  // 장거리는 데이터가 너무 커지므로 먼 곳에서는 골목길을 뺀다
  const ways = R <= 3900 ? `way${at(R)}[highway~"^(${all})$"];`
    : `way${at(2000)}[highway~"^(${all})$"];` +
      `way${at(R)}[highway~"^(path|pedestrian|track|cycleway|living_street|unclassified|tertiary|secondary|primary)$"];` +
      `way${at(R)}[highway=footway][footway!~"^(sidewalk|crossing)$"];`;
  return `[out:json][timeout:60];(${ways})->.w;.w out body;node(w.w)->.n;.n out skel qt;` +
    `node.n[highway~"^(crossing|traffic_signals)$"];out ids;`;
}
export const searchRadius = km => km * 300 + 300;

// OSM 데이터 → 교차로를 꼭짓점으로 하는 그래프
export function buildGraph(elements, start) {
  const pos = new Map(), ways = [], crossings = new Set();
  for (const e of elements) {
    if (e.type === 'node') {
      if (e.lat === undefined) crossings.add(e.id); else pos.set(e.id, [e.lat, e.lon]);
    } else if (e.type === 'way') {
      const c = classify(e.tags);
      if (c) ways.push({ c, nodes: e.nodes, zebra: e.tags.footway === 'crossing' });
    }
  }
  const uses = new Map();
  for (const w of ways) {
    w.nodes = w.nodes.filter(id => pos.has(id));
    // 횡단보도가 점 없이 선으로만 그려진 곳은 가운데 점을 횡단보도로 본다
    if (w.zebra && w.nodes.length && !w.nodes.some(id => crossings.has(id))) crossings.add(w.nodes[w.nodes.length >> 1]);
    w.nodes.forEach((id, i) => uses.set(id, (uses.get(id) || 0) + (i === 0 || i === w.nodes.length - 1 ? 2 : 1)));
  }
  // 어느 섬(연결 덩어리)이 본 도로망인지 먼저 구해 외딴 길에 출발점이 잡히지 않게 한다
  const parent = new Map(), find = x => {
    let r = x;
    while (parent.has(r)) r = parent.get(r);
    while (x !== r) { const n = parent.get(x); parent.set(x, r); x = n; }
    return r;
  };
  for (const w of ways) for (let i = 1; i < w.nodes.length; i++) {
    const a = find(w.nodes[i - 1]), b = find(w.nodes[i]);
    if (a !== b) parent.set(a, b);
  }
  const size = new Map();
  for (const id of uses.keys()) { const r = find(id); size.set(r, (size.get(r) || 0) + 1); }
  let main, most = 0;
  for (const [r, n] of size) if (n > most) { most = n; main = r; }
  let startId, startGap = Infinity;
  for (const id of uses.keys()) if (find(id) === main) {
    const d = dist(start, pos.get(id));
    if (d < startGap) { startGap = d; startId = id; }
  }
  if (startId === undefined) return null;
  uses.set(startId, 2);

  const index = new Map(), points = [], adj = [], edges = [];
  const vertex = id => {
    if (!index.has(id)) { index.set(id, points.length); points.push(pos.get(id)); adj.push([]); }
    return index.get(id);
  };
  for (const w of ways) {
    if (!w.nodes.length || find(w.nodes[0]) !== main) continue;
    let geo = [w.nodes[0]], len = 0;
    for (let i = 1; i < w.nodes.length; i++) {
      const id = w.nodes[i];
      len += dist(pos.get(w.nodes[i - 1]), pos.get(id));
      geo.push(id);
      if (uses.get(id) < 2) continue;
      const a = vertex(geo[0]), b = vertex(id), e = edges.length;
      if (len > 0) {
        edges.push({ a, b, len, cost: len * w.c.cost, kind: w.c.kind, geo });
        adj[a].push(e);
        if (a !== b) adj[b].push(e);
      }
      geo = [id]; len = 0;
    }
  }
  return { points, adj, edges, pos, crossings, start: vertex(startId), startGap };
}

class Heap {
  constructor() { this.k = []; this.v = []; }
  push(k, v) {
    const K = this.k, V = this.v; let i = K.length;
    while (i) { const p = (i - 1) >> 1; if (K[p] <= k) break; K[i] = K[p]; V[i] = V[p]; i = p; }
    K[i] = k; V[i] = v;
  }
  pop() {
    const K = this.k, V = this.v, top = V[0], k = K.pop(), v = V.pop(), n = K.length;
    if (n) {
      let i = 0;
      for (let c; (c = 2 * i + 1) < n; i = c) {
        if (c + 1 < n && K[c + 1] < K[c]) c++;
        if (K[c] >= k) break;
        K[i] = K[c]; V[i] = V[c];
      }
      K[i] = k; V[i] = v;
    }
    return top;
  }
  get size() { return this.k.length; }
}

const REUSE = 6; // 이미 지난 길을 다시 쓰는 벌점
function search(g, from, to, used) {
  const n = g.points.length, cost = new Float64Array(n).fill(Infinity), via = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n), h = new Heap(), goal = to >= 0 ? g.points[to] : null;
  const est = v => goal ? dist(g.points[v], goal) * 0.699 : 0;
  cost[from] = 0; h.push(est(from), from);
  while (h.size) {
    const v = h.pop();
    if (v === to) break;
    if (done[v]) continue;
    done[v] = 1;
    for (const e of g.adj[v]) {
      const E = g.edges[e], u = E.a === v ? E.b : E.a, c = cost[v] + E.cost * (used?.has(e) ? REUSE : 1);
      if (c < cost[u]) { cost[u] = c; via[u] = e; h.push(c + est(u), u); }
    }
  }
  return { cost, via };
}
function trace(g, via, from, to) {
  const path = [];
  for (let v = to; v !== from;) {
    const e = via[v];
    if (e < 0) return null;
    path.push(e);
    v = g.edges[e].a === v ? g.edges[e].b : g.edges[e].a;
  }
  return path.reverse();
}
function nearest(g, p) {
  let best = 0, min = Infinity;
  const k = Math.cos(p[0] * RAD);
  for (let i = 0; i < g.points.length; i++) {
    const q = g.points[i], y = q[0] - p[0], x = (q[1] - p[1]) * k, d = x * x + y * y;
    if (d < min) { min = d; best = i; }
  }
  return best;
}

// 출발점을 지나는 원 위에 경유지 3개를 놓고 잇는다. 이미 쓴 길은 피한다.
function loopOnce(g, bearing, radius) {
  const center = move(g.points[g.start], bearing, radius);
  const stops = [1, 2, 3].map(i => nearest(g, move(center, bearing + Math.PI + i * Math.PI / 2, radius)));
  const used = new Set(), out = [];
  let at = g.start;
  for (const stop of [...stops, g.start]) {
    if (stop === at) continue;
    const leg = trace(g, search(g, at, stop, used).via, at, stop);
    if (!leg) return null;
    for (const e of leg) {
      used.add(e);
      if (out.at(-1) === e) out.pop(); else out.push(e); // 막다른 길 들어갔다 나오기 제거
    }
    at = stop;
  }
  return out;
}

function toCoords(g, path) {
  let v = g.start;
  const ids = [];
  for (const e of path) {
    const E = g.edges[e], fwd = E.a === v, geo = fwd ? E.geo : [...E.geo].reverse();
    ids.push(...(ids.length ? geo.slice(1) : geo));
    v = fwd ? E.b : E.a;
  }
  return ids;
}
function findCrossings(g, ids) {
  const spots = [];
  for (const id of new Set(ids)) if (g.crossings.has(id)) {
    const p = g.pos.get(id);
    if (!spots.some(q => dist(p, q) < 30)) spots.push(p); // 한 교차로의 중복 표시는 하나로
  }
  return spots;
}
function describe(g, path, shape) {
  const ids = toCoords(g, path), seen = new Set(), kinds = { path: 0, quiet: 0, busy: 0 };
  let length = 0, repeat = 0;
  for (const e of path) {
    const E = g.edges[e];
    length += E.len; kinds[E.kind] += E.len;
    if (seen.has(e)) repeat += E.len; else seen.add(e);
  }
  const marks = findCrossings(g, ids);
  return { shape, length, coords: ids.map(id => g.pos.get(id)), crossings: marks.length, marks,
    repeat: repeat / length, path: kinds.path / length, quiet: kinds.quiet / length, busy: kinds.busy / length, seen };
}
const score = (r, target) => 5 * Math.abs(r.length - target) / target + r.repeat + 0.6 * r.busy
  - 0.5 * r.path + 0.03 * r.crossings / (r.length / 1000);

// 순환 코스가 안 나오는 곳(외길, 해안 등)을 위한 왕복 코스. 거리를 정확히 맞춘다.
function outAndBack(g, target) {
  const half = target / 2, { cost, via } = search(g, g.start, -1), len = new Float64Array(g.points.length);
  const order = [...cost.keys()].filter(v => cost[v] < Infinity).sort((a, b) => cost[a] - cost[b]);
  let end = -1, best = Infinity;
  for (const v of order) {
    if (v === g.start) continue;
    const E = g.edges[via[v]], before = len[E.a === v ? E.b : E.a];
    len[v] = before + E.len;
    if (before < half && len[v] >= half) {
      const c = cost[v] / len[v];
      if (c < best) { best = c; end = v; }
    }
  }
  if (end < 0) return null;
  const path = trace(g, via, g.start, end), r = describe(g, path, 'back');
  const half1 = [r.coords[0]];
  let run = 0;
  for (let i = 1; i < r.coords.length; i++) {
    const a = r.coords[i - 1], b = r.coords[i], d = dist(a, b);
    if (run + d >= half) {
      const t = (half - run) / d;
      half1.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      break;
    }
    run += d; half1.push(b);
  }
  r.coords = [...half1, ...half1.slice(0, -1).reverse()];
  r.length = target; r.repeat = 0.5;
  r.marks = r.marks.filter(p => half1.includes(p)); // 돌아서는 지점 너머는 뺀다
  r.crossings = r.marks.length * 2;
  return r;
}

export function recommend(g, km, { seed = 0, count = 3, onProgress = () => {} } = {}) {
  const target = km * 1000, DIRS = 24, found = [];
  for (let d = 0; d < DIRS; d++) {
    const bearing = (d + (seed * 0.382) % 1) * 2 * Math.PI / DIRS;
    let radius = target / (2 * Math.PI * 1.25), best = null;
    for (let i = 0; i < 8; i++) {
      const path = loopOnce(g, bearing, radius);
      if (!path?.length) { radius *= 1.2; continue; }
      const r = describe(g, path, 'loop');
      if (!best || score(r, target) < score(best, target)) best = r;
      const ratio = target / r.length;
      if (Math.abs(ratio - 1) < 0.02) break;
      radius = Math.min(radius * Math.max(0.6, Math.min(1.5, ratio)), searchRadius(km) / 2);
    }
    if (best && Math.abs(best.length - target) / target <= 0.1 && best.repeat < 0.35) found.push(best);
    onProgress((d + 1) / DIRS);
  }
  found.sort((a, b) => score(a, target) - score(b, target));
  const picks = [];
  for (const [limit, error] of [[0.4, 0.05], [0.7, 0.05], [0.7, 0.1]]) for (const r of found) { // 서로 많이 겹치는 코스는 하나만
    if (picks.length >= count) break;
    if (picks.includes(r) || Math.abs(r.length - target) / target > error) continue;
    const similar = picks.some(p => {
      let same = 0;
      for (const e of r.seen) if (p.seen.has(e)) same += g.edges[e].len;
      return same / r.length > limit;
    });
    if (!similar) picks.push(r);
  }
  if (picks.length < count) { const r = outAndBack(g, target); if (r) picks.push(r); }
  return picks.map(({ seen, ...r }) => r);
}
