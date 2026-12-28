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
  assert.deepEqual(ev, ['start']); assert.ok(run.left > 1850);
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
  assert.deepEqual(ev, ['start']); assert.ok(run.joined);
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
test('길 안내: 갈림길에서만, 50m 전과 바로 앞에서 한 번씩 말한다', () => {
  // 동쪽 300m → 북쪽(좌회전) 200m → 동쪽(우회전) 200m, 갈림길이 아닌 곳에서 북쪽으로 굽음 → 200m
  const xy = [[0, 0], [150, 0], [300, 0], [300, 200], [500, 200], [500, 400]], path = xy.map(p => at(...p));
  const run = new Run(path, 0, { forks: [path[1], path[2], path[3]] }), said = [];
  assert.deepEqual(run.turns.map(t => [Math.round(t.at), t.kind]), [[300, 'left'], [500, 'right']]);
  assert.equal(run.startHeading, '동');
  let t = 0, r = 5; const rnd = () => (r = r * 16807 % 2147483647) / 2147483647 - .5;
  for (let s = 0; s <= 900; s += 3) {
    let i = 1, q = s; const len = i => Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]);
    while (i < 5 && q > len(i)) q -= len(i++);
    const f = Math.min(1, q / len(i)), x = xy[i - 1][0] + (xy[i][0] - xy[i - 1][0]) * f, y = xy[i - 1][1] + (xy[i][1] - xy[i - 1][1]) * f;
    for (const e of run.add(at(x + rnd() * 6, y + rnd() * 6), 10, t += 1000)) if (/start|soon|turn/.test(e)) said.push([e, s, run.nextTurn?.kind]);
  }
  assert.deepEqual(said.map(a => a[0]), ['start', 'soon', 'turn', 'soon', 'turn']);
  assert.deepEqual(said.slice(1).map(a => a[2]), ['left', 'left', 'right', 'right'], '안내하는 순간의 다음 회전이 맞다');
  assert.ok(Math.abs(said[1][1] - 248) < 12 && Math.abs(said[2][1] - 284) < 12, JSON.stringify(said));
});
test('길 안내: 되돌아가기, 급커브, 지그재그를 구분한다', () => {
  const turns = (...xy) => new Run(xy.map(p => at(...p)), 0, { forks: xy.slice(1, -1).map(p => at(...p)) }).turns.map(t => t.kind);
  assert.deepEqual(turns([0, 0], [200, 0], [0, 0]), ['uturn']);
  assert.deepEqual(turns([0, 0], [200, 0], [200, 12], [0, 12]), ['left']);
  assert.deepEqual(turns([0, 0], [200, 0], [200, -12], [0, -12]), ['right']);
  assert.deepEqual(turns([0, 0], [200, 0], [200, 8], [400, 8]), []);
  assert.deepEqual(turns([0, 0], [200, 0], [350, 130]), ['slight-left']);
});
test('이탈하면 달리던 방향을 기준으로 코스가 있는 쪽을 알려 준다', () => {
  const side = (dx, dy) => { // 동쪽으로 달리다가 (dx, dy) 방향으로 벗어난다
    const run = new Run([at(0, 0), at(1000, 0)], 0, {}); let t = 0, got;
    for (let x = 0; x <= 200; x += 3) run.add(at(x, 0), 10, t += 1000);
    for (let i = 1; i < 60 && !got; i++) if (run.add(at(200 + dx * i, dy * i), 10, t += 1000).includes('off')) got = run.courseSide;
    return got;
  };
  assert.equal(side(0, 3), '뒤쪽'); assert.equal(side(2.6, 1.2), '오른쪽'); assert.equal(side(2.6, -1.2), '왼쪽');
});
test('두 바퀴 코스에서 다른 구간을 가로질러도 바퀴를 건너뛰지 않는다', () => {
  const lap = [0, 250, 500, 750, 1000, 1500, 2000].map(s => at(...point(s))), run = new Run([...lap, ...lap.slice(1)], 0, {});
  let t = 0;
  for (let s = 0; s <= 250; s += 3) run.add(at(...point(s)), 10, t += 1000);
  // 250m 지점에서 북쪽으로 사각형을 가로질러 맞은편(1250m) 길을 넘어갔다가 되돌아온다
  for (let y = 0; y <= 560; y += 3) run.add(at(250, y), 10, t += 1000);
  assert.ok(run.off); assert.ok(run.progress < 320, run.progress);
  // 맞은편 길을 실제로 따라 달리기 시작하면 첫 바퀴의 그 지점으로 옮겨 간다
  for (let x = 250; x >= 150; x -= 3) run.add(at(x, 500), 10, t += 1000);
  assert.ok(!run.off); assert.ok(Math.abs(run.progress - 1350) < 40, run.progress);
});
test('표시 형식', () => {
  assert.equal(clock(65000), '1:05'); assert.equal(clock(3725000), '1:02:05');
  assert.equal(pace(1800000, 5000), '6:00'); assert.equal(pace(1000, 10), '-');
  assert.equal(new Date(weekStart(new Date(2026, 11, 27, 9))).getDate(), 21);
  assert.match(gpx('x', [course]), /<trkpt lat="37.550000"/);
});

test('달리는 중에 코스를 바꿔도 거리와 시간이 이어지고, 새 코스로 안내하고 완주한다', () => {
  let run = new Run([at(0, 0), at(3000, 0)], 0, {}), t = 0;
  for (let x = 0; x <= 1200; x += 3) run.add(at(x, 0), 10, t += 1000);
  const before = run.dist, splits = run.splits.length;
  // 왔던 길로 600m 되돌아가다 왼쪽(남쪽)으로 꺾는다
  const coords = [at(1200, 0), at(900, 0), at(600, 0), at(600, -400)];
  run.change({ coords, marks: [at(900, 0)], forks: [coords[2]] });
  assert.equal(run.dist, before); assert.equal(run.splits.length, splits); assert.equal(run.startSide, '뒤');
  assert.ok(Math.abs(run.left - 1000) < 5); assert.ok(!run.finished);
  // 앱이 꺼졌다 켜져도 바꾼 코스가 남는다
  const kept = JSON.parse(JSON.stringify(run.save(t))); run = new Run(kept.course, t, kept); run.resume?.(t);
  const ev = [];
  for (let x = 1200; x > 600; x -= 3) ev.push(...run.add(at(x, 0), 10, t += 1000));
  for (let y = 0; y >= -400; y -= 3) ev.push(...run.add(at(600, y), 10, t += 1000));
  assert.deepEqual(ev.filter(e => e !== 'km'), ['start', 'zebra', 'soon', 'turn', 'finish']);
  assert.ok(Math.abs(run.dist - 2200) < 30, run.dist);
});
