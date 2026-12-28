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
  const k = Math.cos(p[0] * Math.PI / 180), M = 111195;
  const ax = (a[1] - p[1]) * k * M, ay = (a[0] - p[0]) * M, dx = (b[1] - a[1]) * k * M, dy = (b[0] - a[0]) * M;
  const q = dx * dx + dy * dy, t = q ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / q)) : 0;
  return [Math.hypot(ax + t * dx, ay + t * dy), t];
}

export class Run {
  constructor(course, now, saved) {
    this.course = course; // [[lat, lon], ...]
    this.cum = [0];
    for (let i = 1; i < course.length; i++) this.cum.push(this.cum[i - 1] + dist(course[i - 1], course[i]));
    Object.assign(this, { began: now, dist: 0, active: 0, since: now, tracks: [[]], splits: [], progress: 0,
      marks: [], joined: false, off: false, away: 0, strays: 0, finished: false }, saved);
    this.zebras = this.locate(this.marks); this.warned = 0;
    this.last = null; // 마지막으로 인정한 위치 {p, t}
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
    this.follow(p, accuracy, events);
    return events;
  }

  // 왕복 코스처럼 같은 길이 겹치면 지금 진행 지점에서 자연스럽게 이어지는 쪽을 고른다.
  // 뒤로 가는 쪽에 벌점을 더 줘야, 반환점에서 돌아섰을 때 돌아오는 길로 넘어간다
  nearest(p, from, to, limit) {
    let best = [Infinity, 0], least = Infinity;
    for (let i = 1; i < this.course.length; i++) {
      if (this.cum[i] < from || this.cum[i - 1] > to) continue;
      const [d, t] = toSegment(p, this.course[i - 1], this.course[i]);
      const at = this.cum[i - 1] + t * (this.cum[i] - this.cum[i - 1]), ahead = at - this.progress;
      const cost = d + (ahead < 0 ? -0.3 : 0.1) * ahead + (d > limit ? 1e6 : 0);
      if (cost < least) { least = cost; best = [d, at]; }
    }
    return best;
  }
  follow(p, accuracy, events) {
    const limit = OFF_COURSE + accuracy / 2;
    // 갈림길이나 겹치는 구간에서 엉뚱한 곳으로 건너뛰지 않게 지금 진행 지점 근처부터 찾는다
    let [d, at] = this.nearest(p, this.progress - 60, this.progress + 250, limit);
    if (d <= limit) {
      this.strays = 0; this.joined = true; this.away = d;
      this.progress = Math.max(this.progress, at);
      if (this.off) { this.off = false; events.push('back'); }
    } else {
      [d, at] = this.nearest(p, 0, this.length, limit);
      this.away = d; this.strays++;
      if (this.strays >= 3) {
        if (d <= limit) { // 지름길 등으로 코스의 다른 지점에 합류
          this.progress = at; this.strays = 0; this.joined = true;
          if (this.off) { this.off = false; events.push('back'); }
        } else if (this.joined && !this.off) { this.off = true; events.push('off'); }
      }
    }
    if (this.joined && !this.off && !this.strays) {
      while (this.zebras[this.warned] < this.progress + 8) this.warned++; // 이미 지났거나 코앞이면 늦었으므로 넘어간다
      if (this.zebras[this.warned] - this.progress <= WARN) {
        this.group = 1;
        while (this.zebras[++this.warned] - this.zebras[this.warned - 1] <= GROUP) this.group++;
        events.unshift('zebra'); // 안전 안내를 기록 안내보다 먼저 말한다
      }
    }
    if (!this.finished && this.left < 30 && this.dist > this.length * 0.8) { this.finished = true; events.push('finish'); }
  }

  // 앱이 닫혀도 이어 달릴 수 있게 저장하는 상태. 이어 할 때는 일시정지 상태다.
  save(now) {
    const { course, marks, began, dist, tracks, splits, progress, joined, finished } = this;
    return { course, marks, began, dist, tracks, splits, progress, joined, finished, active: this.elapsed(now), since: null };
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
