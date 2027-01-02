import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph, recommend, reroute, classify, dist } from '../router.js';

const S = [37.55, 126.99];
const at = (x, y) => [S[0] + y / 111195, S[1] + x / (111195 * Math.cos(S[0] * Math.PI / 180))];
// 불규칙한 격자 도시. 가운데 세로로 강(다리 몇 개뿐)이 흐른다
export function city(n = 45, gap = 110) {
  let r = 7; const rnd = () => (r = r * 16807 % 2147483647) / 2147483647;
  const els = [], id = (i, j) => i * 1000 + j + 1; let w = 1e7;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const [lat, lon] = at((i - n / 2) * gap + rnd() * 50, (j - n / 2) * gap + rnd() * 50);
    els.push({ type: 'node', id: id(i, j), lat, lon });
    if (rnd() < .2) els.push({ type: 'node', id: id(i, j) });
  }
  const add = (a, b, highway) => els.push({ type: 'way', id: w++, nodes: [a, b], tags: { highway } });
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (i + 1 < n && rnd() > .15 && (i !== 28 || j % 12 === 0)) add(id(i, j), id(i + 1, j), j % 8 ? 'residential' : 'primary');
    if (j + 1 < n && rnd() > .15) add(id(i, j), id(i, j + 1), i === 28 ? 'footway' : i % 8 ? 'residential' : 'secondary');
  }
  return els;
}
const length = c => c.slice(1).reduce((s, p, i) => s + dist(c[i], p), 0);

for (const km of [1, 3, 5, 10]) test(`${km}km 순환 코스`, () => {
  const g = buildGraph(city(), S), routes = recommend(g, km);
  assert.equal(routes.length, 3);
  for (const r of routes) {
    assert.ok(Math.abs(r.length / 1000 - km) / km <= .1, `길이 ${r.length}`);
    assert.ok(Math.abs(length(r.coords) - r.length) < 2, '표시 길이와 실제 선 길이 일치');
    assert.deepEqual(r.coords[0], r.coords.at(-1));
    assert.ok(dist(r.coords[0], S) < 120);
    assert.equal(r.marks.length, r.crossings);
    assert.ok(r.marks.every(p => r.coords.includes(p)), '횡단보도는 코스 위에 있다');
  }
});
test('외길뿐이면 정확한 거리의 왕복 코스', () => {
  const els = Array.from({ length: 50 }, (_, i) => { const [lat, lon] = at(i * 100, 0); return { type: 'node', id: i + 1, lat, lon }; });
  els.push({ type: 'way', id: 99, nodes: els.map(e => e.id), tags: { highway: 'path' } });
  const [r, ...rest] = recommend(buildGraph(els, S), 5);
  assert.equal(rest.length, 0); assert.equal(r.shape, 'back');
  assert.ok(Math.abs(length(r.coords) - 5000) < 2);
});
test('왕복 코스의 횡단보도: 선으로만 그려진 곳도 찾고, 돌아서는 곳 너머는 뺀다', () => {
  const els = Array.from({ length: 50 }, (_, i) => { const [lat, lon] = at(i * 100, 0); return { type: 'node', id: i + 1, lat, lon }; });
  const ids = els.map(e => e.id), way = (id, nodes, tags) => els.push({ type: 'way', id, nodes, tags });
  way(90, ids.slice(0, 11), { highway: 'path' }); way(91, ids.slice(10, 12), { highway: 'footway', footway: 'crossing' });
  way(92, ids.slice(11), { highway: 'path' }); els.push({ type: 'node', id: 45 });
  const [r] = recommend(buildGraph(els, S), 5);
  assert.equal(r.marks.length, 1); assert.equal(r.crossings, 2);
});
test('산책로 우선: 차도 옆 인도가 아니라 떨어진 산책로를 고른다', () => {
  // 도시 옆 200m 떨어진 강변길. 강변길과 도시는 곳곳에서 이어진다
  const els = city(), base = els.filter(e => e.lat), row = i => at((i - 22) * 110, -350);
  const river = Array.from({ length: 45 }, (_, i) => { const [lat, lon] = row(i); els.push({ type: 'node', id: 5e6 + i, lat, lon }); return 5e6 + i; });
  els.push({ type: 'way', id: 1, nodes: river, tags: { highway: 'footway' } });
  for (let i = 2; i < 45; i += 6) {
    const near = base.reduce((a, b) => dist([a.lat, a.lon], row(i)) < dist([b.lat, b.lon], row(i)) ? a : b);
    els.push({ type: 'way', id: 100 + i, nodes: [near.id, river[i]], tags: { highway: 'footway' } });
  }
  // 차도 바로 옆 인도는 산책로로 세지 않는다
  const [a, b] = [at(-300, 8), at(300, 8)];
  const road = [{ type: 'node', id: 1, lat: S[0], lon: S[1] - .003 }, { type: 'node', id: 2, lat: S[0], lon: S[1] + .003 },
    { type: 'node', id: 3, lat: a[0], lon: a[1] }, { type: 'node', id: 4, lat: b[0], lon: b[1] },
    { type: 'way', id: 7, nodes: [1, 2], tags: { highway: 'primary' } }, { type: 'way', id: 8, nodes: [1, 3, 4, 2], tags: { highway: 'footway' } }];
  assert.ok(buildGraph(road, S).edges.every(e => !e.trail));
  const avg = trails => { const r = recommend(buildGraph(els, S), 5, { trails }); return r.reduce((s, x) => s + x.trail, 0) / r.length; };
  assert.ok(avg(true) > avg(false) + .1, `${avg(true)} > ${avg(false)}`);
});
test('멈추지 않는 코스: 길을 건너지 않도록 공원 안을 여러 바퀴 돈다', () => {
  // 큰길로 둘러싸인 약 900 x 600m 공원. 공원 밖 도시로 나가려면 횡단보도나 큰길을 건너야 한다
  const els = [], node = (id, x, y) => { const [lat, lon] = at(x, y); els.push({ type: 'node', id, lat, lon }); return id; };
  const way = (id, nodes, tags) => els.push({ type: 'way', id, nodes, tags });
  const ring = (base, w, h, n = 40) => { const r = Array.from({ length: n }, (_, i) => node(base + i, w * Math.cos(i * 2 * Math.PI / n), h * Math.sin(i * 2 * Math.PI / n))); return [...r, r[0]]; };
  const park = ring(100, 300, 200), road = ring(200, 380, 280), city1 = ring(300, 460, 360), city2 = ring(400, 800, 700);
  way(1, park, { highway: 'footway' }); way(2, road, { highway: 'primary' });
  way(3, city1, { highway: 'residential' }); way(4, city2, { highway: 'residential' });
  for (let i = 0; i < 40; i += 5) { way(10 + i, [100 + i, 200 + i, 300 + i, 400 + i], { highway: 'footway' }); if (i % 10) els.push({ type: 'node', id: 200 + i }); }
  const g = buildGraph(els, at(300, 0)), [r] = recommend(g, 5, { calm: true });
  assert.equal(r.crossings + r.unmarked, 0); assert.equal(r.shape, 'laps'); assert.ok(r.laps >= 2);
  assert.ok(Math.abs(length(r.coords) - r.length) < 2); assert.deepEqual(r.coords[0], r.coords.at(-1));
  assert.ok(Math.abs(r.length - 5000) <= 500, r.length);
  assert.deepEqual(recommend(g, 5), [], '좁은 곳이라 한 바퀴로는 5km를 채울 수 없다');
});
test('표시 없이 큰길을 가로지르는 곳을 센다. 큰길을 따라가다 빠지는 것은 세지 않는다', () => {
  const els = Array.from({ length: 50 }, (_, i) => { const [lat, lon] = at(i * 100, 0); return { type: 'node', id: i + 1, lat, lon }; });
  const [a, b] = [at(1000, -200), at(1000, 200)], ids = els.map(e => e.id);
  els.push({ type: 'node', id: 900, lat: a[0], lon: a[1] }, { type: 'node', id: 901, lat: b[0], lon: b[1] });
  els.push({ type: 'way', id: 1, nodes: ids.slice(0, 16), tags: { highway: 'path' } }, { type: 'way', id: 2, nodes: ids.slice(15, 18), tags: { highway: 'tertiary' } },
    { type: 'way', id: 3, nodes: ids.slice(17), tags: { highway: 'path' } }, { type: 'way', id: 4, nodes: [900, 11, 901], tags: { highway: 'primary' } });
  const [r] = recommend(buildGraph(els, S), 5);
  assert.equal(r.crossings, 0); assert.equal(r.unmarked, 2); // 갈 때와 올 때
});
test('외딴 길이 더 가까워도 본 도로망에서 출발', () => {
  const [a, b] = [at(1, 1), at(20, 1)];
  const els = [...city(), { type: 'node', id: 9e6, lat: a[0], lon: a[1] }, { type: 'node', id: 9e6 + 1, lat: b[0], lon: b[1] },
    { type: 'way', id: 9, nodes: [9e6, 9e6 + 1], tags: { highway: 'footway' } }];
  assert.equal(recommend(buildGraph(els, S), 3).length, 3);
});
test('다른 코스 보기는 다른 결과', () => {
  const g = buildGraph(city(), S);
  assert.notDeepEqual(recommend(g, 5, { seed: 0 })[0].coords, recommend(g, 5, { seed: 1 })[0].coords);
});
test('데이터가 없으면 null', () => assert.equal(buildGraph([], S), null));
test('달릴 수 없는 길 제외', () => {
  assert.equal(classify({ highway: 'motorway' }), null);
  assert.equal(classify({ highway: 'footway', access: 'private' }), null);
  assert.ok(classify({ highway: 'path', access: 'no', foot: 'yes' }));
});

test('달리는 중에 코스 바꾸기: 출발점으로 돌아오고, 거리를 맞추고, 달린 길을 피한다', () => {
  const els = city(), first = recommend(buildGraph(els, S), 5)[0], home = first.coords[0];
  let s = 0, i = 0; while (s < 2000) s += dist(first.coords[i], first.coords[++i]);
  const here = first.coords[i], left = first.length - s, g = buildGraph(els, here, [home]);
  const o = reroute(g, left, { tracks: [first.coords.slice(0, i + 1)] });
  assert.deepEqual(o.map(r => r.kind), ['direct', 'less', 'more']);
  for (const r of o) {
    assert.ok(dist(r.coords[0], here) < 1 && dist(r.coords.at(-1), home) < 1, '지금 위치에서 출발점까지');
    assert.ok(Math.abs(length(r.coords) - r.length) < 2);
  }
  const [direct, less, more] = o;
  assert.ok(direct.length < less.length);
  assert.ok(Math.abs(less.length - (left - 1000)) <= 260, less.length); assert.ok(Math.abs(more.length - (left + 1000)) <= 450, more.length);
  assert.ok(less.again < 0.2 && more.again < 0.2, `${less.again} ${more.again}`);
  // 코스를 벗어났으면 남은 거리를 유지하는 길도 권한다
  const keep = reroute(g, left, { off: true }).find(r => r.kind === 'keep');
  assert.ok(Math.abs(keep.length - left) <= 350, keep.length);
  // 출발점에 서 있어도 멈추지 않는다
  assert.ok(reroute(buildGraph(els, home, [home]), 3000).every(r => r.kind !== 'direct'));
});

test('공공 자료의 횡단보도는 그 차도를 가로지르는 코스에만 센다', () => {
  // 동서로 난 산책로(0m 줄)와 그것을 가로지르는 골목(x=1000), 골목 옆 나란한 산책로는 없음
  const els = [], node = (id, x, y) => { const [lat, lon] = at(x, y); els.push({ type: 'node', id, lat, lon }); return id; };
  const line = Array.from({ length: 41 }, (_, i) => node(i + 1, i * 100, 0));
  els.push({ type: 'way', id: 1, nodes: line, tags: { highway: 'residential' } });
  els.push({ type: 'way', id: 2, nodes: [node(100, 1000, -300), 11, node(101, 1000, 300)], tags: { highway: 'residential' } });
  const count = (known, km = 5) => { const [r] = recommend(buildGraph(els, S, [], known), km); assert.ok(r.marks.every(m => r.coords.some(c => dist(c, m) < 1))); return r.crossings; };
  assert.equal(count([]), 0);
  assert.equal(count([at(1001, 8)]), 2, '골목 입구의 횡단보도: 갈 때와 올 때 건넌다');
  assert.equal(count([at(1001, 8), at(999, -8)]), 2, '같은 교차로의 양쪽은 한 번으로 센다');
  assert.equal(count([at(500, 1)]), 0, '지금 달리는 길을 가로지르는 횡단보도는 건너지 않는다');
  assert.equal(count([at(1001, 40)]), 0, '멀리 떨어진 횡단보도');
 
  // 자료가 충분하고 위치가 정확할 때만 '확인됨'으로 본다
  const many = (n, gap) => Array.from({ length: n }, (_, i) => at(i * 30, gap)), checked = known => recommend(buildGraph(els, S, [], known), 5)[0].checked;
  assert.equal(checked([]), false); assert.equal(checked([at(1001, 8)]), false, '몇 곳만 등록한 지역');
  assert.equal(checked(many(60, 1)), true); assert.equal(checked(many(60, 25)), false, '위치가 도로에서 벗어난 자료');
  assert.equal(count([at(1001, 8), ...many(60, 25)]), 0, '위치가 부정확한 자료는 쓰지 않는다');
  // 다리나 굴다리로 지나가면 건너지 않는다
  els.find(e => e.id === 1 && e.type === 'way').tags.bridge = 'yes';
  assert.equal(count([at(1001, 8)]), 0);
});
