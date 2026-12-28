// 달리기 기록 계산. 화면과 무관한 순수 계산이라 Node에서도 테스트할 수 있다.
import { dist } from './router.js';

const MIN_STEP = 8;     // 이보다 적게 움직이면 GPS 흔들림으로 본다 (m)
const MAX_SPEED = 9;    // 이보다 빠르면 GPS가 튄 것으로 본다 (m/s)
const MAX_ERROR = 40;   // 이보다 부정확한 위치는 버린다 (m)
const WARN = 60;        // 횡단보도를 이만큼 앞에서 알린다 (m). 초속 3m면 20초 전
const GROUP = 60;       // 이 간격 안에서 이어지는 횡단보도는 한 번에 묶어 알린다 (m)
const OFF_COURSE = 45;  // 코스에서 이만큼 멀어지면 이탈 (m)

// 점 p에서 선분 ab까지의 거리와, 선분에서 가장 가까운 지점의 비율
function toSegment(p, a, b) {
  const k = Math.cos(p[0] * Math.PI / 180);
  const ax = (a[1] - p[1]) * k * M, ay = (a[0] - p[0]) * M, dx = (b[1] - a[1]) * k * M, dy = (b[0] - a[0]) * M;
  const q = dx * dx + dy * dy, t = q ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / q)) : 0;
  return [Math.hypot(ax + t * dx, ay + t * dy), t];
}

const M = 111195;
// a에서 b로 가는 방향 (북쪽 0, 시계 방향, 도)
const heading = (a, b) => (Math.atan2((b[1] - a[1]) * Math.cos(a[0] * Math.PI / 180), b[0] - a[0]) * 180 / Math.PI + 360) % 360;
const turned = (from, to) => (to - from + 540) % 360 - 180; // -180(왼쪽) ~ 180(오른쪽)
const COMPASS = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'];
const key = p => p[0].toFixed(5) + ',' + p[1].toFixed(5);

// 코스에서 방향을 바꾸는 곳을 찾는다: [{ at: 코스의 몇 m 지점, angle, kind }]
export function findTurns(course, cum, forks) {
  const L = cum.at(-1), ARM = 15, JOIN = 25, only = forks && new Set(forks.map(key));
  const point = s => {
    s = Math.max(0, Math.min(L, s));
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
    const t = (s - cum[lo]) / (cum[hi] - cum[lo] || 1), a = course[lo], b = course[hi];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  // 짧은 꺾임에 속지 않도록 앞뒤 15m의 방향을 비교한다
  const angle = (s, e) => turned(heading(point(s - ARM), point(s)), heading(point(e), point(e + ARM)));
  const groups = [];
  course.forEach((p, i) => {
    const s = cum[i];
    if (s < 10 || s > L - 10) return;
    const a = Math.abs(angle(s, s));
    if (a < 150 && (a < (only ? 35 : 50) || (only && !only.has(key(p))))) return;
    const last = groups.at(-1);
    // 붙어 있는 꺾임은 한 번의 회전으로 본다. 복잡한 교차로가 한없이 이어지지는 않게 40m에서 끊는다
    if (last && s - last[1] <= JOIN && s - last[0] <= 40) { last[1] = s; last[2] += angle(s, s); } else groups.push([s, s, angle(s, s)]);
  });
  return groups.flatMap(([s, e, sum]) => {
    let a = angle(s, e);
    const size = Math.abs(a);
    if (size >= 150) a = Math.sign(sum || a) * size; // 급하게 꺾이면 좌우가 헷갈리므로 실제로 돈 쪽을 따른다
    const same = size >= 150 && dist(point(s - ARM), point(e + ARM)) < 4; // 같은 길로 되돌아가는가
    if (size < 35) return []; // 왼쪽으로 꺾었다가 곧바로 오른쪽: 결국 직진
    return [{ at: s, end: e, angle: a, kind: same ? 'uturn' : (size < 60 ? 'slight-' : '') + (a < 0 ? 'left' : 'right') }];
  });
}

export class Run {
  constructor(course, now, saved) {
    Object.assign(this, { began: now, dist: 0, active: 0, since: now, tracks: [[]], splits: [], progress: 0,
      marks: [], forks: null, joined: false, off: false, away: 0, strays: 0, finished: false, base: 0 }, saved); // base: 지금 코스를 시작했을 때까지 달린 거리
    this.follows(course);
    this.last = null; // 마지막으로 인정한 위치 {p, t}
  }
  follows(course) {
    this.course = course; // [[lat, lon], ...]
    this.cum = [0];
    for (let i = 1; i < course.length; i++) this.cum.push(this.cum[i - 1] + dist(course[i - 1], course[i]));
    this.zebras = this.locate(this.marks); this.warned = 0;
    this.turns = findTurns(course, this.cum, this.forks); this.told = 0; // told: 미리 안내한 회전 수
    this.turning = 0; this.offAt = 0; this.along = null; // turning: 바로 앞에서 안내한 회전 수
  }
  // 달리는 중에 남은 코스를 바꾼다. 달린 거리와 시간은 그대로 이어진다
  change({ coords, marks, forks }) {
    Object.assign(this, { marks, forks, base: this.dist, progress: 0, joined: false, off: false, away: 0, strays: 0, finished: false });
    this.follows(coords);
  }
  // 새 코스가 달리던 방향의 어느 쪽으로 시작하는지
  get startSide() {
    const t = this.tracks.at(-1), here = t.at(-1), from = here && t.findLast(p => dist(p, here) >= 10), i = this.cum.findIndex(s => s >= 30);
    if (!from) return null;
    const a = turned(heading(from, here), heading(this.course[0], this.course[i < 0 ? this.course.length - 1 : i])), side = Math.abs(a);
    return side < 45 ? '앞' : side > 135 ? '뒤' : a < 0 ? '왼쪽' : '오른쪽';
  }
  // 다음에 꺾을 곳과 남은 거리
  get nextTurn() {
    const i = this.turns.findIndex(t => t.at > this.progress - 3);
    return i < 0 ? null : { ...this.turns[i], away: Math.max(0, this.turns[i].at - this.progress), index: i };
  }
  get startHeading() {
    const i = this.cum.findIndex(s => s >= 30);
    return COMPASS[Math.round(heading(this.course[0], this.course[i < 0 ? this.course.length - 1 : i]) / 45) % 8];
  }
  // 달리던 방향을 기준으로 코스가 어느 쪽에 있는지
  get courseSide() {
    const t = this.tracks.at(-1), here = this.here, from = t.findLast(p => dist(p, here) >= 10);
    if (!from) return null;
    const a = turned(heading(from, here), heading(here, this.nearestPoint)), side = Math.abs(a);
    return side < 45 ? '앞쪽' : side > 135 ? '뒤쪽' : a < 0 ? '왼쪽' : '오른쪽';
  }
  // 횡단보도가 코스의 몇 m 지점인지 구한다. 왕복 코스처럼 두 번 지나면 두 번 들어간다
  locate(marks) {
    const at = [];
    for (const m of marks) {
      let prev = -Infinity;
      this.course.forEach((p, i) => {
        if (dist(p, m) > 3) return;
        if (this.cum[i] - prev > 30) at.push(this.cum[i]);
        prev = this.cum[i];
      });
    }
    return at.sort((a, b) => a - b);
  }
  // 곧 나올 횡단보도까지 남은 거리. 가까이에 없으면 null
  get zebra() {
    if (!this.joined || this.off) return null;
    const next = this.zebras.find(z => z > this.progress);
    return next !== undefined && next - this.progress <= WARN ? next - this.progress : null;
  }
  get length() { return this.cum.at(-1); }
  get paused() { return this.since === null; }
  get left() { return Math.max(0, this.length - this.progress); }
  elapsed(now) { return this.active + (this.paused ? 0 : now - this.since); }
  pause(now) { if (!this.paused) { this.active = this.elapsed(now); this.since = null; } }
  resume(now) {
    if (!this.paused) return;
    this.since = now; this.last = null; // 쉬는 동안 움직인 거리는 세지 않는다
    if (this.tracks.at(-1).length) this.tracks.push([]);
  }

  // 새 위치를 넣고, 알려야 할 일을 돌려준다: km | off | back | finish | zebra
  // start(코스에 들어섬) | soon(곧 꺾음) | turn(바로 꺾음)
  add(p, accuracy, now) {
    const events = [];
    if (this.paused || accuracy > MAX_ERROR) return events;
    if (!this.last) { this.last = { p, t: now }; this.tracks.at(-1).push(p); }
    else {
      const d = dist(this.last.p, p), s = (now - this.last.t) / 1000;
      if (d > MAX_SPEED * Math.max(s, 1)) return events;
      if (d >= MIN_STEP) {
        const before = this.elapsed(this.last.t), from = this.dist;
        this.dist += d;
        for (let km = Math.floor(from / 1000) + 1; km * 1000 <= this.dist; km++) {
          this.splits.push(before + (this.elapsed(now) - before) * (km * 1000 - from) / d);
          events.push('km');
        }
        this.last = { p, t: now }; this.tracks.at(-1).push(p);
      }
    }
    this.follow(p, accuracy, events, now);
    return events;
  }

  guide(events) {
    const next = this.nextTurn;
    if (!next) return;
    if (next.away <= 18 && this.turning <= next.index) { this.turning = this.told = next.index + 1; events.unshift('turn'); }
    else if (next.away <= 55 && next.away >= 30 && this.told <= next.index) { this.told = next.index + 1; events.unshift('soon'); }
  }
  // 왕복 코스처럼 같은 길이 겹치면 지금 진행 지점에서 자연스럽게 이어지는 쪽을 고른다.
  // 뒤로 가는 쪽에 벌점을 더 줘야, 반환점에서 돌아섰을 때 돌아오는 길로 넘어간다
  nearest(p, from, to, limit, back = 0.3) {
    let best = [Infinity, 0, null], least = Infinity;
    for (let i = 1; i < this.course.length; i++) {
      if (this.cum[i] < from || this.cum[i - 1] > to) continue;
      const [d, t] = toSegment(p, this.course[i - 1], this.course[i]);
      const at = this.cum[i - 1] + t * (this.cum[i] - this.cum[i - 1]), ahead = at - this.progress;
      const cost = d + (ahead < 0 ? -back : 0.1) * ahead + (d > limit ? 1e6 : 0);
      if (cost < least) { least = cost; best = [d, at, [this.course[i - 1][0] + t * (this.course[i][0] - this.course[i - 1][0]), this.course[i - 1][1] + t * (this.course[i][1] - this.course[i - 1][1])]]; }
    }
    return best;
  }
  follow(p, accuracy, events, now) {
    const fresh = !this.joined;
    this.here = p;
    const limit = OFF_COURSE + accuracy / 2;
    // 갈림길이나 겹치는 구간에서 엉뚱한 곳으로 건너뛰지 않게 지금 진행 지점 근처부터 찾는다
    let [d, at, spot] = this.nearest(p, this.progress - 60, this.progress + 250, limit);
    if (d <= limit) {
      this.strays = 0; this.along = null; this.joined = true; this.away = d;
      this.progress = Math.max(this.progress, at);
      if (this.off) { this.off = false; events.push('back'); }
    } else {
      [d, at, spot] = this.nearest(p, 0, this.length, limit, 0.1);
      this.away = d; this.nearestPoint = spot; this.strays++;
      // 지름길 등으로 코스의 다른 지점에 들어선 경우. 다른 구간을 잠깐 스치거나 가로지를 때
      // 진행 거리가 건너뛰지 않도록, 그 길을 따라 30m 넘게 앞으로 나아갔을 때만 옮겨 간다
      if (d > limit) this.along = null;
      else if (!this.along || Math.abs(at - this.along.at) > 100) this.along = { from: at, at };
      else this.along.at = at;
      if (this.along && at - this.along.from >= 30) {
        this.progress = at; this.strays = 0; this.along = null; this.joined = true;
        if (this.off) { this.off = false; events.push('back'); }
      } else if (this.strays >= 3 && this.joined && (!this.off || now - this.offAt > 45000)) { // 계속 벗어나 있으면 45초마다 다시
        this.off = true; this.offAt = now; events.push('off');
      }
    }
    if (this.joined && !this.off && !this.strays) {
      this.guide(events);
      if (fresh && this.progress < 60) events.unshift('start');
      while (this.zebras[this.warned] < this.progress + 8) this.warned++; // 이미 지났거나 코앞이면 늦었으므로 넘어간다
      if (this.zebras[this.warned] - this.progress <= WARN) {
        this.group = 1;
        while (this.zebras[++this.warned] - this.zebras[this.warned - 1] <= GROUP) this.group++;
        events.unshift('zebra'); // 안전 안내를 기록 안내보다 먼저 말한다
      }
    }
    if (!this.finished && this.left < 30 && this.dist - this.base > this.length * 0.8) { this.finished = true; events.push('finish'); }
  }

  // 앱이 닫혀도 이어 달릴 수 있게 저장하는 상태. 이어 할 때는 일시정지 상태다.
  save(now) {
    const { course, marks, forks, base, began, dist, tracks, splits, progress, joined, finished } = this;
    return { course, marks, forks, base, began, dist, tracks, splits, progress, joined, finished, active: this.elapsed(now), since: null };
  }
  static restore(s) { return new Run(s.course, s.began, s); }
}

export function clock(ms) {
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), two = n => String(n).padStart(2, '0');
  return (h ? h + ':' + two(Math.floor(s / 60) % 60) : Math.floor(s / 60)) + ':' + two(s % 60);
}
// 1km당 시간. 너무 짧게 달렸으면 의미가 없으므로 표시하지 않는다
export const pace = (ms, m) => m < 50 ? '-' : clock(ms / m * 1000);

export function weekStart(now) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (d.getDay() + 6) % 7); // 월요일부터
  return d.getTime();
}

export function gpx(name, tracks) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="LoopRun" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${name}</name>${
  tracks.map(t => '<trkseg>' + t.map(([a, b]) => `<trkpt lat="${a.toFixed(6)}" lon="${b.toFixed(6)}"/>`).join('') + '</trkseg>').join('')}</trk></gpx>`;
}
