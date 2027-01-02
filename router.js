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

// 차도를 촘촘한 점으로 바꿔 격자에 담아 두고, 어떤 길이 차도 옆을 따라가는지 빠르게 알아낸다
function roadside(ways, pos) {
  const NEAR = 18, STEP = 10, grid = new Map();
  let k = 1;
  const xy = ([lat, lon]) => [lon * k * 111195, lat * 111195], cell = v => Math.floor(v / NEAR);
  const walk = (nodes, visit) => {
    for (let i = 1; i < nodes.length; i++) {
      const a = xy(pos.get(nodes[i - 1])), b = xy(pos.get(nodes[i])), n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / STEP));
      for (let j = 0; j < n; j++) visit(a[0] + (b[0] - a[0]) * (j + .5) / n, a[1] + (b[1] - a[1]) * (j + .5) / n);
    }
  };
  const first = ways.find(w => w.nodes.length);
  if (first) k = Math.cos(pos.get(first.nodes[0])[0] * RAD);
  for (const w of ways) if (w.road) walk(w.nodes, (x, y) => {
    const key = cell(x) + ',' + cell(y);
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(x, y);
  });
  const near = (x, y) => {
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const g = grid.get((cell(x) + i) + ',' + (cell(y) + j));
      if (g) for (let n = 0; n < g.length; n += 2) if (Math.hypot(g[n] - x, g[n + 1] - y) < NEAR) return true;
    }
    return false;
  };
  return nodes => {
    let all = 0, by = 0;
    walk(nodes, (x, y) => { all++; if (near(x, y)) by++; });
    return by > all / 2;
  };
}
const CAR = /^(residential|unclassified|service|living_street|tertiary|secondary|primary)/;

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

// 공공 자료의 횡단보도를 길 위에 표시한다. 지도(OSM)에는 실제 횡단보도의 절반 이상이 빠져 있다.
// 자료에는 점 위치만 있으므로, 가장 가까운 차도를 가로지르는 방향의 길에만 표시한다.
// 차도를 따라 옆으로 지나가는 길은 그 횡단보도를 건너지 않는다.
// 지자체마다 자료의 질이 크게 달라, 출발점 근처에서 믿을 만한지 확인하고
// 빠진 곳이 적다고 볼 수 있으면 true를 돌려준다.
function addCrosswalks(ways, pos, crossings, known, start) {
  if (!known.length) return false;
  const local = known.filter(p => dist(p, start) < 2000), mapped = [...crossings].map(id => pos.get(id)).filter(p => p && dist(p, start) < 2000);
  const both = mapped.filter(p => local.some(q => dist(p, q) < 30)).length;
  let onRoad = 0;
  const M = 111195, CELL = 30, k = Math.cos(known[0][0] * RAD), xy = p => [p[1] * k * M, p[0] * M], grid = new Map();
  const key = (i, j) => i * 1e7 + j, at = new Map();
  const place = id => { let p = at.get(id); if (!p) at.set(id, p = xy(pos.get(id))); return p; };
  const wanted = new Set(), spots = known.map(xy);
  for (const [x, y] of spots) for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) wanted.add(key(Math.floor(x / CELL) + i, Math.floor(y / CELL) + j));
  for (const w of ways) if (w.flat) for (let i = 1; i < w.nodes.length; i++) {
    const a = place(w.nodes[i - 1]), b = place(w.nodes[i]), len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!len) continue;
    const seg = { w, i, a, b, len }, n = Math.ceil(len / 15), cells = new Set();
    for (let s = 0; s <= n; s++) cells.add(key(Math.floor((a[0] + (b[0] - a[0]) * s / n) / CELL), Math.floor((a[1] + (b[1] - a[1]) * s / n) / CELL)));
    for (const c of cells) if (wanted.has(c)) { if (!grid.has(c)) grid.set(c, []); grid.get(c).push(seg); }
  }
  const added = new Map(); // 길 → 새로 넣을 점들
  let id = -1;
  for (const [n, [x, y]] of spots.entries()) {
    const near = new Set();
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const s of grid.get(key(Math.floor(x / CELL) + i, Math.floor(y / CELL) + j)) || []) near.add(s);
    const found = [...near].map(s => {
      const t = Math.max(0, Math.min(1, ((x - s.a[0]) * (s.b[0] - s.a[0]) + (y - s.a[1]) * (s.b[1] - s.a[1])) / s.len ** 2));
      const p = [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t];
      return { s, t, p, d: Math.hypot(p[0] - x, p[1] - y) };
    }).sort((a, b) => a.d - b.d);
    const road = found.find(f => f.s.w.road && f.d < 15);
    if (!road) continue;
    if (dist(known[n], start) < 2000) onRoad++;
    const done = [];
    for (const f of found) {
      const { w, a, b, len, i } = f.s, limit = !w.road ? 12 : w.c.kind === 'busy' ? 22 : 14;
      if (f.d > limit) continue;
      const cos = Math.abs((b[0] - a[0]) * (road.s.b[0] - road.s.a[0]) + (b[1] - a[1]) * (road.s.b[1] - road.s.a[1])) / len / road.s.len;
      if (cos > 0.7 || done.some(q => Math.hypot(q[0] - f.p[0], q[1] - f.p[1]) < 6)) continue;
      done.push(f.p);
      const close = c => { const q = place(c); return Math.hypot(q[0] - f.p[0], q[1] - f.p[1]) < 15; };
      if (w.nodes.some(c => crossings.has(c) && close(c))) continue; // 지도에도 이미 있다
      if (added.get(w)?.some(o => Math.hypot(o.at[0] - f.p[0], o.at[1] - f.p[1]) < 15)) continue; // 자료에 두 번 있다
      // 교차점 자체에 표시하면 꺾거나 옆으로 지나는 코스까지 세므로 2m 비켜 둔다
      const t = len > 5 ? Math.max(2 / len, Math.min(1 - 2 / len, f.t)) : 0.5;
      const from = pos.get(w.nodes[i - 1]), to = pos.get(w.nodes[i]);
      if (!added.has(w)) added.set(w, []);
      added.get(w).push({ i, t, at: f.p, p: [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t] });
    }
  }
  // 횡단보도인데 도로에서 떨어진 점이 많으면 위치가 부정확한 자료라서 쓰지 않는다
  if (local.length >= 20 && onRoad < local.length * 0.7) return false;
  for (const [w, list] of added) {
    list.sort((a, b) => b.i - a.i || b.t - a.t);
    for (const { i, p } of list) { pos.set(id, p); crossings.add(id); w.nodes.splice(i, 0, id--); }
  }
  // 지도에 표시된 횡단보도가 자료에도 대부분 있으면, 거꾸로 자료에 빠진 곳도 적다고 본다
  return mapped.length >= 10 ? both >= mapped.length * 0.7 : local.length >= 50;
}

// OSM 데이터 → 교차로를 꼭짓점으로 하는 그래프
// also: 출발점 말고도 꼭 지나갈 수 있어야 하는 지점들 (예: 돌아갈 곳)
// known: 공공 자료의 횡단보도 좌표들 [[위도, 경도], ...]. 없으면 지도에 표시된 것만 쓴다
export function buildGraph(elements, start, also = [], known = []) {
  const pos = new Map(), ways = [], crossings = new Set();
  for (const e of elements) {
    if (e.type === 'node') {
      if (e.lat === undefined) crossings.add(e.id); else pos.set(e.id, [e.lat, e.lon]);
    } else if (e.type === 'way') {
      const c = classify(e.tags);
      if (c) ways.push({ c, nodes: e.nodes, zebra: [e.tags.footway, e.tags.cycleway, e.tags.path].includes('crossing'), flat: !e.tags.bridge && !e.tags.tunnel && !+(e.tags.layer || 0), road: CAR.test(e.tags.highway), steps: e.tags.highway === 'steps' });
    }
  }
  for (const w of ways) w.nodes = w.nodes.filter(id => pos.has(id));
  const checked = addCrosswalks(ways, pos, crossings, known, start);
  const uses = new Map();
  for (const w of ways) {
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
  const snap = p => {
    let best, gap = Infinity;
    for (const id of uses.keys()) if (find(id) === main) {
      const d = dist(p, pos.get(id));
      if (d < gap) { gap = d; best = id; }
    }
    return [best, gap];
  };
  const [startId, startGap] = snap(start);
  if (startId === undefined) return null;
  const alsoIds = also.map(p => snap(p)[0]);
  for (const id of [startId, ...alsoIds]) uses.set(id, 2);

  // 큰길 위의 점. 표시가 없어도 여기를 가로지르면 멈춰야 할 수 있다
  const big = new Set();
  for (const w of ways) if (w.c.kind === 'busy') for (const id of w.nodes) big.add(id);
  const beside = roadside(ways, pos);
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
        // 산책로: 차도에서 떨어진 보행로 (공원, 강변, 숲길 등)
        const trail = w.c.kind === 'path' && !w.steps && !beside(geo);
        edges.push({ a, b, len, rate: w.c.cost, cost: len * w.c.cost, kind: w.c.kind, trail, geo,
          stops: geo.reduce((n, id, i) => n + (crossings.has(id) || (w.c.kind !== 'busy' && big.has(id)) ? (i === 0 || i === geo.length - 1 ? 0.5 : 1) : 0), 0) });
        adj[a].push(e);
        if (a !== b) adj[b].push(e);
      }
      geo = [id]; len = 0;
    }
  }
  return { points, adj, edges, pos, crossings, big, checked, start: vertex(startId), startGap, also: alsoIds.map(vertex) };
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
  const est = v => goal ? dist(g.points[v], goal) * g.floor : 0;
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
// pull: 산책로 위의 지점을 몇 배 가깝게 볼지
function nearest(g, p, pull = 1) {
  let best = 0, min = Infinity;
  const k = Math.cos(p[0] * RAD);
  for (let i = 0; i < g.points.length; i++) {
    const q = g.points[i], y = q[0] - p[0], x = (q[1] - p[1]) * k, d = (x * x + y * y) / (pull > 1 && g.onTrail.has(i) ? pull * pull : 1);
    if (d < min) { min = d; best = i; }
  }
  return best;
}

// 출발점을 지나는 원 위에 경유지 3개를 놓고 잇는다. 이미 쓴 길은 피한다.
function loopOnce(g, bearing, radius, pull) {
  const center = move(g.points[g.start], bearing, radius);
  const stops = [1, 2, 3].map(i => nearest(g, move(center, bearing + Math.PI + i * Math.PI / 2, radius), pull));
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
  const ids = [], roads = []; // roads[i]: i번째 점에서 다음 점까지가 큰길인지
  for (const e of path) {
    const E = g.edges[e], fwd = E.a === v, geo = fwd ? E.geo : [...E.geo].reverse();
    ids.push(...(ids.length ? geo.slice(1) : geo));
    for (let i = 1; i < geo.length; i++) roads.push(E.kind === 'busy');
    v = fwd ? E.b : E.a;
  }
  return [ids, roads];
}
function findCrossings(g, ids) {
  const spots = [];
  for (const id of new Set(ids)) if (g.crossings.has(id)) {
    const p = g.pos.get(id);
    if (!spots.some(q => dist(p, q) < 30)) spots.push(p); // 한 교차로의 중복 표시는 하나로
  }
  return spots;
}
// 횡단보도 표시 없이 큰길을 가로지르는 곳의 수
function countUnmarked(g, ids, roads, marks) {
  const spots = [];
  for (let i = 1; i < ids.length - 1; i++) {
    if (!g.big.has(ids[i]) || roads[i - 1] || roads[i]) continue;
    const p = g.pos.get(ids[i]);
    if (![...marks, ...spots].some(q => dist(p, q) < 30)) spots.push(p);
  }
  return spots.length;
}
// 길이 셋 이상 만나는 곳. 여기서 꺾을 때만 방향을 안내한다
function findForks(g, path) {
  const spots = new Set();
  let v = g.start;
  for (const e of path) {
    if (g.adj[v].length > 2) spots.add(g.points[v]);
    v = g.edges[e].a === v ? g.edges[e].b : g.edges[e].a;
  }
  return [...spots];
}
function describe(g, path, shape) {
  const [ids, roads] = toCoords(g, path), seen = new Set(), kinds = { path: 0, quiet: 0, busy: 0 };
  let length = 0, repeat = 0, trail = 0;
  for (const e of path) {
    const E = g.edges[e];
    length += E.len; kinds[E.kind] += E.len; if (E.trail) trail += E.len;
    if (seen.has(e)) repeat += E.len; else seen.add(e);
  }
  const marks = findCrossings(g, ids);
  return { shape, length, coords: ids.map(id => g.pos.get(id)), checked: g.checked, crossings: marks.length, marks, forks: findForks(g, path), unmarked: countUnmarked(g, ids, roads, marks),
    repeat: repeat / length, trail: trail / length, path: kinds.path / length, quiet: kinds.quiet / length, busy: kinds.busy / length, seen, once: length - repeat };
}
const score = (r, target, trails, calm) => 5 * Math.abs(r.length - target) / target + r.repeat + (calm ? 2 : 0.6) * r.busy
  - (trails ? 1.8 * r.trail : 0.2 * r.path + 0.3 * r.trail) + (calm ? 0.6 : 0.03) * (r.crossings + r.unmarked) / (r.length / 1000);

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
  r.crossings = r.marks.length * 2; r.unmarked *= 2;
  return r;
}

// 짧은 한 바퀴를 여러 번 도는 코스
function repeatLap(r, laps) {
  const coords = [...r.coords];
  for (let i = 1; i < laps; i++) coords.push(...r.coords.slice(1));
  return { ...r, shape: 'laps', laps, coords, length: r.length * laps, crossings: r.crossings * laps, unmarked: r.unmarked * laps,
    repeat: r.repeat + 0.15 * (laps - 1) }; // 여러 바퀴는 지루하므로 약간의 벌점만 준다
}

// 취향에 맞춰 길의 비용을 매기는 함수를 만든다. strong이 false면 평소 비용
function tuner(g, trails, calm) {
  g.onTrail = new Set();
  for (const E of g.edges) if (E.trail) g.onTrail.add(E.a).add(E.b);
  return strong => {
    for (const E of g.edges) E.cost = E.len * (!(strong && trails) ? E.rate : E.trail ? 0.35 : E.kind === 'path' ? Math.max(1, E.rate) : E.rate * 1.3)
      // 한 번 건너느니 200m 돌아가는 쪽을 고른다. 횡단보도를 피하려고 큰길을 따라 달리지는 않게 한다
      + (strong && calm ? E.stops * 200 + (E.kind === 'busy' ? E.len * 2 : 0) : 0);
    g.floor = strong && trails ? 0.349 : 0.699; // 가장 싼 길의 비용보다 작아야 길찾기가 정확하다
  };
}

export function recommend(g, km, { seed = 0, count = 3, trails = false, calm = false, onProgress = () => {} } = {}) {
  // 산책로 우선: 조금 돌아가더라도 산책로를 타도록 산책로는 가깝게, 차도 옆은 멀게 느끼게 한다
  const feel = tuner(g, trails, calm);
  const rank = r => score(r, km * 1000, trails, calm);
  const target = km * 1000, DIRS = 24, found = [];
  // 산책로 우선일 때는 평소 방식으로 찾은 코스 중에도 산책로가 많은 것이 있으므로 함께 견준다
  const passes = [[false, 1]];
  if (trails || calm) passes.push([true, 1]);
  // 길을 건너지 않고는 거리를 채울 수 없는 곳이 많으므로, 짧은 코스를 여러 바퀴 도는 것도 찾는다
  if (calm) for (const laps of [2, 3, 4]) if (target / laps >= 800) passes.push([true, laps]);
  for (const [n, [strong, laps]] of passes.entries()) for (let d = 0; d < DIRS; d += laps > 1 ? 2 : 1) {
    const goal = target / laps;
    if (d === 0) feel(strong);
    const bearing = (d + (seed * 0.382) % 1) * 2 * Math.PI / DIRS;
    let radius = goal / (2 * Math.PI * 1.25), best = null;
    for (let i = 0; i < 8; i++) {
      const path = loopOnce(g, bearing, radius, strong && trails ? 2.5 : 1);
      if (!path?.length) { radius *= 1.2; continue; }
      const one = describe(g, path, 'loop'), r = laps > 1 ? repeatLap(one, laps) : one;
      if (!best || rank(r) < rank(best)) best = r;
      const ratio = target / r.length;
      if (Math.abs(ratio - 1) < 0.02) break;
      radius = Math.min(radius * Math.max(0.6, Math.min(1.5, ratio)), searchRadius(km) / 2);
    }
    if (best && Math.abs(best.length - target) / target <= 0.1 && best.repeat < 0.35) found.push(best);
    onProgress((n + (d + 1) / DIRS) / passes.length);
  }
  // 강변처럼 산책로가 한 줄로 뻗은 곳은 왕복이 더 나을 수 있다
  const back = outAndBack(g, target);
  if ((trails || calm) && back) found.push(back);
  found.sort((a, b) => rank(a) - rank(b));
  const picks = [];
  for (const [limit, error] of [[0.4, 0.05], [0.7, 0.05], [0.7, 0.1]]) for (const r of found) { // 서로 많이 겹치는 코스는 하나만
    if (picks.length >= count) break;
    if (picks.includes(r) || Math.abs(r.length - target) / target > error) continue;
    const similar = picks.some(p => {
      let same = 0;
      for (const e of r.seen) if (p.seen.has(e)) same += g.edges[e].len;
      return same / Math.min(r.once, p.once) > limit;
    });
    if (!similar) picks.push(r);
  }
  if (picks.length < count && back && !picks.includes(back)) picks.push(back);
  return picks.map(({ seen, once, ...r }) => r);
}

// 이미 달린 길에 해당하는 도로 조각들
function coveredBy(g, tracks) {
  const NEAR = 15, k = Math.cos(g.points[g.start][0] * RAD), grid = new Set(), used = new Set();
  const cell = ([lat, lon]) => [Math.round(lon * k * 111195 / NEAR), Math.round(lat * 111195 / NEAR)];
  for (const t of tracks) t.forEach((p, i) => {
    const q = t[i - 1] || p, n = Math.ceil(dist(p, q) / 10) || 1;
    for (let j = 1; j <= n; j++) grid.add(cell([q[0] + (p[0] - q[0]) * j / n, q[1] + (p[1] - q[1]) * j / n]).join());
  });
  const near = p => { const [x, y] = cell(p); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (grid.has((x + i) + ',' + (y + j))) return true; return false; };
  g.edges.forEach((E, e) => {
    const c = E.geo.map(id => g.pos.get(id)), mid = c.slice(1).map((p, i) => [(p[0] + c[i][0]) / 2, (p[1] + c[i][1]) / 2]);
    if ([...c, ...mid].every(near)) used.add(e);
  });
  return used;
}

// 달리는 중에 남은 코스를 다시 짠다. g는 지금 위치에서 시작하고 g.also[0]이 돌아갈 곳이다.
// left: 남은 거리(m), off: 코스를 벗어난 상태인지
export function reroute(g, left, { trails = false, calm = false, tracks = [], off = false } = {}) {
  const home = g.also[0], feel = tuner(g, trails, calm), past = coveredBy(g, tracks), options = [];
  const strip = (r, kind) => { const { seen, once, ...rest } = r; options.push({ ...rest, kind }); };

  for (const E of g.edges) E.cost = E.len * (E.rate > 4 ? 3 : E.kind === 'busy' ? 1.3 : 1) + E.stops * 30;
  g.floor = 0.999;
  const path = home === g.start ? null : trace(g, search(g, g.start, home).via, g.start, home);
  const direct = path?.length ? describe(g, path, 'direct') : null, min = direct ? direct.length : 0;
  if (direct && min > 50 && (off || min < left - 200)) strip(direct, 'direct');

  // 경유지 하나를 거쳐 돌아가는 길을 여러 방향으로 만들어 원하는 거리에 맞춘다
  const make = target => {
    let best = null;
    const rank = r => score(r, target, trails, calm) + 0.8 * r.again;
    for (const strong of trails || calm ? [false, true] : [false]) {
      feel(strong);
      for (let d = 0; d < 12; d++) {
        let radius = Math.max(100, (target - min) / 2.6 + min * 0.3);
        for (let i = 0; i < 6; i++) {
          const stop = nearest(g, move(g.points[g.start], d * Math.PI / 6, radius), strong && trails ? 2.5 : 1), used = new Set(past), out = [];
          let at = g.start, ok = true;
          for (const to of [stop, home]) {
            if (to === at) continue;
            const leg = trace(g, search(g, at, to, used).via, at, to);
            if (!leg) { ok = false; break; }
            for (const e of leg) { used.add(e); if (out.at(-1) === e) out.pop(); else out.push(e); }
            at = to;
          }
          if (!ok || !out.length) { radius *= 1.3; continue; }
          const r = describe(g, out, 'change');
          r.again = out.reduce((s, e) => s + (past.has(e) ? g.edges[e].len : 0), 0) / r.length;
          if (!best || rank(r) < rank(best)) best = r;
          const ratio = target / r.length;
          if (Math.abs(ratio - 1) < 0.03) break;
          radius *= Math.max(0.6, Math.min(1.6, ratio));
        }
      }
    }
    return best && Math.abs(best.length - target) <= Math.max(200, target * 0.1) ? best : null;
  };
  const add = (target, kind) => { if (target > Math.max(300, min * 1.1)) { const r = make(target); if (r) strip(r, kind); } };
  if (off) add(left, 'keep');
  add(left - 1000, 'less');
  add(left + 1000, 'more');
  return options;
}
