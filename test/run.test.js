import test from 'node:test';
import assert from 'node:assert/strict';
import { Run, clock, pace, gpx, weekStart } from '../run.js';

const at = (x, y) => [37.55 + y / 111195, 126.99 + x / (111195 * Math.cos(37.55 * Math.PI / 180))];
const course = [at(0, 0), at(500, 0), at(500, 500), at(0, 500), at(0, 0)]; // 2km 사각형
function point(s) {
  s = Math.min(s, 2000);
  return s < 500 ? [s, 0] : s < 1000 ? [500, s - 500] : s < 1500 ? [1500 - s, 500] : [0, 2000 - s];
}
// 초속 3m, 1초마다 위치 수신, 흔들림 ±noise
function go(run, from, to, t, { noise = 3, shift = 0 } = {}) {
  let r = 5; const rnd = () => (r = r * 16807 % 2147483647) / 2147483647 - .5, ev = [];
  for (let s = from; s <= to; s += 3, t += 1000) {
    const [x, y] = point(s);
    ev.push(...run.add(at(x + rnd() * 2 * noise, y + shift + rnd() * 2 * noise), 10, t));
  }
  return [t, ev];
}
test('한 바퀴: 거리, km 알림, 완주', () => {
  const run = new Run(course, 0), [t, ev] = go(run, 0, 2000, 0);
  assert.ok(Math.abs(run.dist - 2000) < 160, run.dist);
  assert.equal(ev.filter(e => e === 'finish').length, 1);
  assert.ok(ev.includes('km')); assert.ok(!ev.includes('off'));
  assert.ok(Math.abs(run.splits[0] / 1000 - 333) < 30);
  assert.ok(run.left < 30); assert.equal(run.elapsed(t), t);
});
test('출발 직후 완주로 처리하지 않는다', () => {
  const run = new Run(course, 0), [, ev] = go(run, 0, 90, 0);
  assert.deepEqual(ev, []); assert.ok(run.left > 1850);
});
test('가만히 있으면 거리가 늘지 않는다', () => {
  const run = new Run(course, 0);
  for (let i = 0; i < 300; i++) run.add(at(Math.sin(i) * 3, Math.cos(i * 1.7) * 3), 10, i * 1000);
  assert.ok(run.dist < 20, run.dist);
});
test('GPS 튐과 부정확한 위치는 무시', () => {
  const run = new Run(course, 0); let [t] = go(run, 0, 300, 0); const d = run.dist;
  run.add(at(900, 900), 10, t); run.add(at(320, 0), 120, t + 1000);
  assert.equal(run.dist, d);
});
test('코스 이탈과 복귀를 한 번씩만 알린다', () => {
  const run = new Run(course, 0); let ev, t; [t] = go(run, 0, 300, 0);
  for (let y = 0; y >= -120; y -= 3, t += 1000) (ev ??= []).push(...run.add(at(300, y), 10, t));
  for (let y = -120; y <= 0; y += 3, t += 1000) ev.push(...run.add(at(300, y), 10, t));
  assert.deepEqual(ev, ['off', 'back']);
});
test('출발점에 닿기 전에는 이탈 알림이 없다', () => {
  const run = new Run(course, 0), ev = [];
  for (let i = 0; i <= 100; i++) ev.push(...run.add(at(-300 + i * 3, 0), 10, i * 1000));
  assert.deepEqual(ev, []); assert.ok(run.joined);
});
test('쉬는 동안의 시간과 이동은 빼고, 저장 후 이어 달린다', () => {
  let run = new Run(course, 0); let [t] = go(run, 0, 300, 0); const d = run.dist;
  run.pause(t); const e = run.elapsed(t); run.add(at(400, 0), 10, t + 5000);
  assert.equal(run.dist, d); assert.equal(run.elapsed(t + 60000), e);
  run = Run.restore(JSON.parse(JSON.stringify(run.save(t + 60000))));
  assert.ok(run.paused); run.resume(t + 90000); go(run, 450, 600, t + 90000);
  assert.ok(Math.abs(run.dist - d - 150) < 25); assert.equal(run.tracks.length, 2);
  assert.ok(run.elapsed(t + 100000) - e === 10000);
});
test('횡단보도: 60m 전에 한 번, 이어진 것은 묶어서 알린다', () => {
  // 300m에 하나, 700·740·790m에 이어서 셋, 바로 옆 길(코스 밖)에 하나
  const path = [0, 100, 200, 300, 400, 500, 600, 700, 740, 790, 900, 1100, 1500, 2000].map(s => at(...point(s))).concat([at(0, 0)]).slice(0, -1);
  const marks = [300, 700, 740, 790].map(s => at(...point(s))).concat([at(150, 15)]);
  let r = 5; const rnd = () => (r = r * 16807 % 2147483647) / 2147483647 - .5;
  const run = new Run(path, 0, { marks }), said = [];
  for (let s = 0, t = 0; s <= 1400; s += 3, t += 1000) {
    const [x, y] = point(s);
    for (const e of run.add(at(x + rnd() * 6, y + rnd() * 6), 10, t)) if (e === 'zebra') said.push([s, run.group, run.zebra]);
  }
  assert.deepEqual(said.map(a => a[1]), [1, 3], JSON.stringify(said));
  assert.ok(Math.abs(said[0][0] - 240) < 12 && Math.abs(said[1][0] - 640) < 12);
  assert.ok(said.every(a => a[2] > 45 && a[2] <= 60));
});
test('횡단보도: 왕복은 갈 때와 올 때 모두, 이탈 중에는 알리지 않는다', () => {
  const path = [0, 200, 400, 200, 0].map(x => at(x, 0)), run = new Run(path, 0, { marks: [at(200, 0)] });
  assert.deepEqual(run.zebras.map(Math.round), [200, 600]);
  let n = 0, t = 0;
  for (let s = 0; s <= 800; s += 3) n += run.add(at(s < 400 ? s : 800 - s, 0), 10, t += 1000).filter(e => e === 'zebra').length;
  assert.equal(n, 2);
  // 반환점 앞에서 조금 일찍 돌아서도 진행 지점이 실제와 맞는다
  const back = new Run(path, 0, {}); let r = 5; const rnd = () => (r = r * 16807 % 2147483647) / 2147483647 - .5; t = 0;
  for (let s = 0; s <= 780; s += 3) {
    back.add(at(Math.min(390, s < 390 ? s : 780 - s) + rnd() * 6, rnd() * 10), 10, t += 1000);
    const truth = s < 390 ? s : s + 20;
    assert.ok(Math.abs(back.progress - truth) < 30, `${s}m: ${back.progress}`);
  }
  const away = new Run(path, 0, { marks: [at(200, 0)] }); t = 0; n = 0;
  for (let x = 0; x <= 100; x += 3) away.add(at(x, 0), 10, t += 1000);
  for (let i = 0; i <= 60; i++) n += away.add(at(100 + i * 2, 50 + i * 2), 10, t += 1000).filter(e => e === 'zebra').length;
  assert.equal(n, 0);
});
test('두 바퀴 코스: 진행 거리와 횡단보도 안내가 바퀴마다 맞는다', () => {
  const lap = [0, 250, 500, 750, 1000, 1500, 2000].map(s => at(...point(s))), run = new Run([...lap, ...lap.slice(1)], 0, { marks: [at(...point(750))] });
  let t = 0, n = 0, end = 0, r = 5; const rnd = () => (r = r * 16807 % 2147483647) / 2147483647 - .5;
  for (let s = 0; s <= 4000; s += 3) {
    const [x, y] = point(s % 2000);
    for (const e of run.add(at(x + rnd() * 6, y + rnd() * 6), 10, t += 1000)) { if (e === 'zebra') n++; if (e === 'finish') end = s; }
    assert.ok(Math.abs(run.progress - s) < 40, `${s}m: ${run.progress}`);
  }
  assert.equal(n, 2); assert.ok(end > 3900);
});
test('표시 형식', () => {
  assert.equal(clock(65000), '1:05'); assert.equal(clock(3725000), '1:02:05');
  assert.equal(pace(1800000, 5000), '6:00'); assert.equal(pace(1000, 10), '-');
  assert.equal(new Date(weekStart(new Date(2026, 11, 27, 9))).getDate(), 21);
  assert.match(gpx('x', [course]), /<trkpt lat="37.550000"/);
});
