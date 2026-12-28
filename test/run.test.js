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
test('표시 형식', () => {
  assert.equal(clock(65000), '1:05'); assert.equal(clock(3725000), '1:02:05');
  assert.equal(pace(1800000, 5000), '6:00'); assert.equal(pace(1000, 10), '-');
  assert.equal(new Date(weekStart(new Date(2026, 11, 27, 9))).getDate(), 21);
  assert.match(gpx('x', [course]), /<trkpt lat="37.550000"/);
});
