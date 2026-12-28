import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph, recommend, classify, dist } from '../router.js';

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
