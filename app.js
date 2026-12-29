import { dist } from './router.js';
import { Run, clock, pace, gpx, weekStart } from './run.js';
import { native } from './native.js';
const $ = id => document.getElementById(id);
const ERRORS = {
  network: '지도 데이터를 받지 못했어요. 인터넷 연결을 확인하고 잠시 뒤 다시 눌러 주세요.',
  noroad: '근처에 달릴 만한 길이 없어요. 지도를 눌러 출발 위치를 길 가까이로 옮겨 주세요.',
  noroute: '이 거리에 맞는 코스를 찾지 못했어요. 거리를 줄이거나 출발 위치를 옮겨 주세요.',
  internal: '코스를 만드는 중 문제가 생겼어요. 다시 눌러 주세요.',
};
const PICK = '지도를 눌러 출발 위치를 정해 주세요.';

const map = L.map('map', { zoomControl: false }).setView([37.5665, 126.978], 13);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);
new ResizeObserver(() => map.invalidateSize()).observe($('map'));
const icon = (cls, size, html = '') => L.divIcon({ className: cls, iconSize: [size, size], html });
const layer = L.layerGroup().addTo(map);
const ZEBRA = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 4v12M8.3 4v12M11.7 4v12M15 4v12" stroke="#fff" stroke-width="2"/></svg>';
// 멀리서 볼 때는 횡단보도를 작은 점으로 줄여 코스를 가리지 않게 한다
const zoomed = () => $('map').classList.toggle('far', map.getZoom() < 15);
map.on('zoomend', zoomed); zoomed();

let start = null, me = null, meDot = null, pinned = false, pin = null;
function load(k, or) { try { return JSON.parse(localStorage.getItem(k)) ?? or; } catch { return or; } }
let saved = load('courses', []), runs = load('runs', []);
let run = null, follow = true;
let routes = [], chosen = 0, seed = 0, job = 0, busy = false;

function setStart(p, text) {
  start = p;
  if (pin) pin.setLatLng(p); else pin = L.marker(p, { icon: icon('pin', 20), interactive: false, zIndexOffset: 500 }).addTo(map);
  $('where').textContent = text;
  clearRoutes();
}
function clearRoutes() {
  job++; busy = false; routes = []; layer.clearLayers();
  $('results').hidden = $('status').hidden = true;
  $('go').disabled = !start;
}

// GPS: 첫 위치를 출발점으로 삼고, 이후엔 달리는 동안 파란 점만 따라 움직인다
let watch = null;
function showMe() {
  if (meDot) meDot.setLatLng(me); else meDot = L.marker(me, { icon: icon('me', 18), interactive: false, zIndexOffset: 1000 }).addTo(map);
}
function locate() {
  if (!navigator.geolocation) { $('where').textContent = '이 브라우저는 위치를 쓸 수 없어요. ' + PICK; return; }
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  let first = true;
  watch = navigator.geolocation.watchPosition(({ coords: c }) => {
    me = [c.latitude, c.longitude];
    showMe();
    if (run) { onMove(c); return; }
    // 코스를 고르기 전이라면 더 정확한 위치가 잡힐 때 출발점도 고친다
    if (!pinned && !routes.length && !busy && (!start || dist(start, me) > 20)) {
      setStart(me, `현재 위치에서 출발해요 (오차 약 ${Math.round(c.accuracy)}m).`);
      if (first) map.setView(me, 15);
    }
    first = false;
  }, e => {
    if (me) return;
    $('where').textContent = (e.code === 1 ? '위치 권한이 꺼져 있어요. ' : '위치를 찾지 못했어요. ') + PICK;
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
}
$('locate').onclick = () => {
  if (!me) { $('where').textContent = '내 위치를 찾고 있어요.'; return locate(); }
  map.setView(me, Math.max(map.getZoom(), 15));
  if (run) { follow = true; return; }
  if (pinned) { pinned = false; setStart(me, '현재 위치에서 출발해요.'); }
};
map.on('dragstart', () => { follow = false; });
map.on('click', e => {
  if (run || $('find').hidden) return;
  pinned = true; setStart([e.latlng.lat, e.latlng.wrap().lng], '지도에서 고른 위치에서 출발해요.');
});

const worker = new Worker('worker.js', { type: 'module' });
function find() {
  if (!start || !$('form').reportValidity()) return;
  clearRoutes();
  busy = true; $('go').disabled = true; $('status').hidden = false;
  worker.postMessage({ id: job, start, km: +$('km').value, seed, trails: $('trails').checked, calm: $('calm').checked });
}
worker.onmessage = ({ data: m }) => {
  if (m.change) return showChoices(m);
  if (m.id !== job) return;
  if (m.step) {
    $('status').textContent = m.step === 'load' ? '주변 길을 불러오고 있어요. 긴 거리는 조금 더 걸려요.' : `코스를 만들고 있어요. ${Math.round(m.progress * 100)}%`;
    return;
  }
  busy = false; $('go').disabled = false;
  if (m.error) { $('status').textContent = ERRORS[m.error]; return; }
  show(m.routes);
  if ($('trails').checked && !m.routes.some(r => r.trail >= 0.2)) $('note').textContent = '근처에 산책로가 많지 않아요. 가장 달리기 좋은 길로 골랐어요.';
};
worker.onerror = () => { busy = false; $('go').disabled = !start; $('status').hidden = false; $('status').textContent = ERRORS.internal; };
$('form').onsubmit = e => { e.preventDefault(); seed = 0; $('km').blur(); find(); };
$('again').onclick = () => { seed++; find(); };

function show(list) {
  $('status').hidden = true; $('results').hidden = false; $('note').textContent = '';
  routes = list; chosen = 0; render();
  $('results').scrollIntoView({ block: 'start' });
}
const shape = r => r.shape === 'loop' ? '한 바퀴 코스' : r.shape === 'laps' ? `${r.laps}바퀴 코스` : '왕복 코스';
// 지도에 표시된 횡단보도도, 표시 없이 큰길을 건너는 곳도 없을 때만 붙인다
const nonstop = r => r.checked && r.crossings + r.unmarked === 0 && r.busy < 0.05;
// 공공 횡단보도 자료가 없는 지역(또는 예전에 저장한 코스)은 지도에 빠진 횡단보도가 많다
const zebraText = r => `횡단보도 ${r.crossings}곳${r.checked ? '' : ' 이상'}`;
const pct = x => Math.round(x * 100) + '%';
function time(m) {
  const min = Math.round(m / 1000 * $('pace').value / 60);
  return min < 60 ? `약 ${min}분` : `약 ${Math.floor(min / 60)}시간 ${min % 60}분`;
}
function render() {
  $('cards').innerHTML = routes.map((r, i) => `<button type="button" data-i="${i}" aria-pressed="${i === chosen}">
    <b>${(r.length / 1000).toFixed(1)}km</b>${time(r.length)}, ${shape(r)}${nonstop(r) ? '<em>멈춤 없음</em>' : ''}
    <small>${r.trail === undefined ? `보행로 ${pct(r.path)}` : `산책로 ${pct(r.trail)}`}, 큰길 ${pct(r.busy)}, <span class="key">${ZEBRA}</span>${zebraText(r)}${r.unmarked ? `, 표시 없는 큰길 건너기 ${r.unmarked}곳` : ''}${r.shape === 'loop' && r.repeat >= 0.05 ? `, 겹치는 길 ${pct(r.repeat)}` : ''}</small></button>`).join('');
  $('keep').textContent = saved.some(r => same(r, routes[chosen])) ? '저장했어요' : '코스 저장';
  layer.clearLayers();
  routes.forEach((r, i) => { if (i !== chosen) L.polyline(r.coords, { color: '#6a6260', weight: 4, opacity: .45, interactive: false }).addTo(layer); });
  draw(routes[chosen].coords, routes[chosen].length, routes[chosen].marks);
}
function draw(coords, length, marks = [], done = 0) {
  L.polyline(coords, { color: '#fff', weight: 9, interactive: false }).addTo(layer);
  const line = L.polyline(coords, { color: '#c43e25', weight: 5, interactive: false }).addTo(layer);
  for (const p of marks) L.marker(p, { icon: icon('zebra', 22, ZEBRA), interactive: false, zIndexOffset: -500 }).addTo(layer);
  // 1km마다 숫자를 찍어 방향과 진행 정도를 알려 준다
  for (let i = 1, run = done, km = Math.floor(done / 1000) + 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i], d = dist(a, b);
    for (; run + d >= km * 1000 && km * 1000 < done + length - 200; km++) {
      const t = (km * 1000 - run) / d;
      L.marker([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], { icon: icon('mark', 22, km), interactive: false }).addTo(layer);
    }
    run += d;
  }
  map.invalidateSize();
  map.fitBounds(line.getBounds(), { padding: [30, 30] });
}
$('cards').onclick = e => { const b = e.target.closest('button'); if (b) { chosen = +b.dataset.i; $('note').textContent = ''; render(); $('cards').children[chosen].focus({ preventScroll: true }); } };

$('chips').innerHTML = [3, 5, 7, 10, 15].map(k => `<button type="button" value="${k}">${k}km</button>`).join('');
const sync = () => [...$('chips').children].forEach(b => b.setAttribute('aria-pressed', b.value === String(+$('km').value)));
$('chips').onclick = e => { if (e.target.value) { $('km').value = e.target.value; changed(); } };
$('km').oninput = changed;
function save(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } }
function read(k) { try { return localStorage.getItem(k); } catch { return null; } }
function changed() { sync(); clearRoutes(); if ($('km').checkValidity()) save('km', $('km').value); }
for (let s = 240; s <= 540; s += 15) $('pace').add(new Option(`${Math.floor(s / 60)}분 ${String(s % 60).padStart(2, '0')}초/km`, s));
$('pace').value = read('pace') || 360;
if ($('pace').selectedIndex < 0) $('pace').value = 360;
$('pace').onchange = () => { save('pace', $('pace').value); if (routes.length) render(); };
for (const id of ['trails', 'calm']) {
  $(id).checked = read(id) !== 'off';
  $(id).onchange = () => { save(id, $(id).checked ? 'on' : 'off'); clearRoutes(); };
}
if (read('km')) $('km').value = read('km');
sync(); locate();

// ---- 파일로 내보내기 ----
const day = t => new Date(t).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' });
async function exportGpx(name, tracks) {
  if (native) return native.share(name + '.gpx', gpx(name, tracks));
  const file = new File([gpx(name, tracks)], name + '.gpx', { type: 'application/gpx+xml' });
  // 휴대폰은 공유 창으로 시계 앱이나 Strava에 바로 넘기고, 안 되면 내려받는다
  if (matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { return await navigator.share({ files: [file] }); } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = file.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

// ---- 저장한 코스와 달린 기록 (이 휴대폰 안에만 저장) ----
const FULL = '저장 공간이 부족해요. 오래된 기록을 지우고 다시 시도해 주세요.';
const same = (a, b) => a.length === b.length && a.coords.length === b.coords.length;
const slim = c => c.map(p => [+p[0].toFixed(5), +p[1].toFixed(5)]);
$('keep').onclick = () => {
  const r = routes[chosen];
  if (saved.some(s => same(s, r))) return;
  const next = [{ ...r, coords: slim(r.coords), marks: slim(r.marks || []), ...(r.forks && { forks: slim(r.forks) }), id: Date.now() }, ...saved];
  if (!save('courses', JSON.stringify(next))) { $('note').textContent = FULL; return; }
  saved = next; navigator.storage?.persist?.();
  render(); $('note').textContent = "'저장한 코스'에서 다시 볼 수 있어요.";
};
$('flip').onclick = () => { const r = routes[chosen]; routes[chosen] = { ...r, coords: [...r.coords].reverse() }; render(); $('note').textContent = '도는 방향을 바꿨어요. 숫자 순서대로 달리세요.'; };
$('gpx').onclick = () => { const r = routes[chosen]; exportGpx(`running-course-${(r.length / 1000).toFixed(1)}km`, [r.coords]); };

function tab(name) {
  for (const b of $('tabs').children) b.setAttribute('aria-pressed', b.dataset.tab === name);
  for (const id of ['find', 'saved', 'log']) $(id).hidden = id !== name;
  layer.clearLayers();
  if (pin) pin.setOpacity(name === 'find' ? 1 : 0);
  document.querySelector('main').scrollTop = 0;
  if (name === 'find' && routes.length) render();
  if (name === 'saved') renderSaved();
  if (name === 'log') renderLog();
}
$('tabs').onclick = e => { if (e.target.dataset.tab) tab(e.target.dataset.tab); };
// 실수로 지우지 않게 두 번 눌러야 지운다
function sure(b) {
  if (b.dataset.sure) return true;
  b.dataset.sure = 1; b.textContent = '한 번 더 누르면 삭제';
  return false;
}
function renderSaved() {
  $('saved').innerHTML = saved.map(r => {
    const away = me ? dist(me, r.coords[0]) : null;
    return `<article><button type="button" class="card" data-open="${r.id}"><b>${(r.length / 1000).toFixed(1)}km</b>${shape(r)}${nonstop(r) ? '<em>멈춤 없음</em>' : ''}
    <small>${day(r.id)} 저장${away === null ? '' : `, 출발점까지 ${away < 1000 ? Math.round(away) + 'm' : (away / 1000).toFixed(1) + 'km'}`}</small></button><button type="button" class="del" data-del="${r.id}">삭제</button></article>`;
  }).join('') || '<p class="empty">아직 저장한 코스가 없어요. 코스를 추천받은 뒤 <strong>코스 저장</strong>을 누르면 여기에 모여요.</p>';
}
$('saved').onclick = e => {
  const { open, del } = e.target.closest('button')?.dataset || {};
  if (open) {
    const r = saved.find(r => r.id === +open);
    clearRoutes(); tab('find'); show([r]);
  } else if (del && sure(e.target)) {
    saved = saved.filter(r => r.id !== +del); save('courses', JSON.stringify(saved)); renderSaved();
  }
};

let opened = null;
function renderLog() {
  const from = weekStart(Date.now()), week = runs.filter(r => r.began >= from), km = week.reduce((s, r) => s + r.dist, 0) / 1000;
  $('log').innerHTML = !runs.length ? '<p class="empty">아직 달린 기록이 없어요. 코스를 고르고 <strong>이 코스로 달리기</strong>를 눌러 보세요.</p>'
    : `<p class="week">이번 주 <b>${km.toFixed(1)}km</b> ${week.length}번 달렸어요</p>` + runs.map(r => {
      const on = r.began === opened;
      return `<article><button type="button" class="card" data-open="${r.began}" aria-pressed="${on}"><b>${(r.dist / 1000).toFixed(2)}km</b>${clock(r.time)}
      <small>${day(r.began)}, 1km당 ${pace(r.time, r.dist)}</small></button>${on ? `
      ${r.splits.length ? `<ol>${r.splits.map((t, i) => { const d = t - (r.splits[i - 1] || 0), max = Math.max(...r.splits.map((t, i) => t - (r.splits[i - 1] || 0)));
        return `<li><span>${i + 1}km</span><i style="width:${Math.round(d / max * 100)}%"></i><span>${clock(d)}</span></li>`; }).join('')}</ol>` : ''}
      <div class="tools"><button type="button" data-gpx="${r.began}">GPX 파일</button><button type="button" data-del="${r.began}">삭제</button></div>` : ''}</article>`;
    }).join('');
}
function openRun(id) {
  opened = opened === id ? null : id; renderLog(); layer.clearLayers();
  const r = runs.find(r => r.began === opened);
  if (!r) return;
  const line = L.polyline(r.tracks, { color: '#c43e25', weight: 5, interactive: false }).addTo(layer);
  if (line.getBounds().isValid()) map.fitBounds(line.getBounds(), { padding: [30, 30], maxZoom: 17 });
}
$('log').onclick = e => {
  const d = e.target.closest('button')?.dataset || {};
  if (d.open) openRun(+d.open);
  if (d.gpx) { const r = runs.find(r => r.began === +d.gpx); exportGpx(`run-${new Date(r.began).toLocaleDateString('sv')}`, r.tracks); }
  if (d.del && sure(e.target)) { runs = runs.filter(r => r.began !== +d.del); save('runs', JSON.stringify(runs)); opened = null; layer.clearLayers(); renderLog(); }
};

// ---- 달리기 모드 ----
let trail = null, ticker = null, lock = null, lastFix = 0, savedAt = 0, notice = '', voice = read('voice') !== 'off', denied = false;
function say(text) {
  if (!voice) return;
  if (native) return native.say(text);
  if (!window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'ko-KR'; speechSynthesis.speak(u);
}
const spoken = ms => { const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return `${h ? h + '시간 ' : ''}${m ? m + '분 ' : ''}${s % 60}초`; };
async function keepAwake() {
  if (native) return; // 앱은 화면이 꺼져도 기록한다
  try { if (run && !run.paused && !document.hidden) lock = await navigator.wakeLock?.request('screen'); } catch {}
}
function keepRun() { savedAt = Date.now(); save('running', JSON.stringify(run.save(savedAt))); }
document.addEventListener('visibilitychange', () => {
  if (!run) return;
  if (document.hidden) keepRun(); else { keepAwake(); tick(); }
});
addEventListener('pagehide', () => { if (run) keepRun(); });

function enter(r) {
  run = r; follow = true; notice = ''; lastFix = Date.now();
  document.querySelector('main').hidden = true; $('resume').hidden = true; $('live').hidden = false;
  if (pin) pin.setOpacity(0);
  drawRun(); closeChoices();
  if (me) map.setView(me, 17);
  ticker = setInterval(tick, 1000);
  if (native) {
    if (watch !== null) navigator.geolocation.clearWatch(watch);
    watch = null; denied = false;
    native.track((p, t) => {
      denied = false; me = [p.latitude, p.longitude];
      showMe(); onMove(p, t);
    }, e => { denied = e.code === 'NOT_AUTHORIZED'; tick(); });
  }
  keepAwake(); keepRun(); tick();
}
$('run').onclick = () => {
  if (!me) { $('note').textContent = '달리려면 GPS가 필요해요. 위치 권한을 허용한 뒤 다시 눌러 주세요.'; locate(); return; }
  enter(new Run(routes[chosen].coords, Date.now(), { marks: routes[chosen].marks || [], forks: routes[chosen].forks || null }));
  // 아이폰은 버튼을 누른 순간 한 번 말해야 이후 음성이 나온다
  say(`${(run.length / 1000).toFixed(1)}킬로미터 달리기를 시작합니다.`);
};
function drawRun() {
  layer.clearLayers(); draw(run.course, run.length, run.marks, run.base);
  trail = L.polyline(run.tracks, { color: '#1a73e8', weight: 5, interactive: false }).addTo(layer);
}

// ---- 달리는 중에 코스 바꾸기 ----
const CHANGE = { direct: '바로 돌아가기', keep: '여기서 다시 짜기', less: '1km 줄이기', more: '1km 늘리기' };
let asking = 0, choices = [];
$('change').onclick = () => {
  $('choices').hidden = false; $('controls').hidden = true;
  $('options').innerHTML = ''; choices = [];
  if (!run.tracks.at(-1).length || !me) { $('chooseMsg').textContent = '아직 GPS 위치를 찾고 있어요. 잠시 뒤 다시 눌러 주세요.'; return; }
  $('chooseMsg').textContent = '지금 위치에서 갈 수 있는 길을 찾고 있어요.';
  worker.postMessage({ change: true, id: ++asking, here: me, home: run.course.at(-1), left: run.left, off: run.off || !run.joined, tracks: run.tracks, trails: $('trails').checked, calm: $('calm').checked });
};
function closeChoices() { asking++; $('choices').hidden = true; $('controls').hidden = false; }
$('keepOld').onclick = closeChoices;
function showChoices(m) {
  if (!run || m.id !== asking) return;
  choices = m.options || [];
  $('chooseMsg').textContent = m.error ? '길 데이터를 받지 못했어요. 인터넷 연결을 확인해 주세요.' : choices.length ? `남은 거리 ${short(run.left)}. 바꿀 코스를 고르세요.` : '여기서는 바꿀 만한 길을 찾지 못했어요.';
  $('options').innerHTML = choices.map((c, i) => `<button type="button" data-i="${i}"><b>${CHANGE[c.kind]}</b><span>남은 ${(c.length / 1000).toFixed(1)}km, 총 ${((run.dist + c.length) / 1000).toFixed(1)}km</span></button>`).join('');
}
$('options').onclick = e => {
  const c = choices[e.target.closest('button')?.dataset.i];
  if (!c) return;
  run.change({ ...c, coords: c.coords, marks: c.marks, forks: c.forks });
  notice = ''; follow = true;
  const side = run.startSide;
  say(`코스를 바꿨어요. 도착까지 ${meters(run.length)}입니다. ${side === '뒤' ? '뒤로 돌아서 가세요.' : side === '앞' ? '앞으로 계속 가세요.' : side ? side + '으로 가세요.' : ''}`);
  closeChoices(); drawRun(); keepRun(); tick();
};

// ---- 길 안내 ----
const TURN = { left: '좌회전', right: '우회전', 'slight-left': '왼쪽 길', 'slight-right': '오른쪽 길', uturn: '되돌아가기' };
const ORDER = { left: '좌회전하세요', right: '우회전하세요', 'slight-left': '왼쪽 길로 가세요', 'slight-right': '오른쪽 길로 가세요', uturn: '왔던 길로 되돌아가세요' };
const ARROW = {
  left: 'M17 20V11H6M10 6 5 11l5 5', right: 'M7 20V11h11M14 6l5 5-5 5', 'slight-left': 'M16 20v-6L7 5M7 12V5h7', 'slight-right': 'M8 20v-6l9-9M17 12V5h-7',
  uturn: 'M17 20V10a5 5 0 0 0-10 0v8M3 14l4 4 4-4', straight: 'M12 20V5M6 11l6-6 6 6',
};
const meters = m => m >= 1000 ? (m / 1000).toFixed(1) + '킬로미터' : Math.max(10, Math.round(m / 10) * 10) + '미터';
const short = m => m >= 1000 ? (m / 1000).toFixed(1) + 'km' : Math.round(m / 10) * 10 + 'm';
function sayTurn(event) {
  const t = run.nextTurn, after = run.turns[t.index + 1], gap = after ? after.at - t.end : null;
  if (event === 'soon') return say(`${meters(t.away)} 앞에서 ${ORDER[t.kind]}.`);
  // 곧바로 또 꺾으면 이어서 알려 주고, 한참 직진이면 얼마나 가는지 알려 준다
  say(ORDER[t.kind] + '.' + (gap !== null && gap < 40 ? ` 이어서 바로 ${ORDER[after.kind]}.` : gap === null ? ` 그다음 ${meters(run.length - t.end)} 가면 도착이에요.` : gap > 300 ? ` 그다음 ${meters(gap)} 직진입니다.` : ''));
}
function showNav() {
  const on = run && run.joined && !run.off && !run.paused && !run.finished;
  $('nav').hidden = !on;
  if (!on) return;
  const t = run.nextTurn;
  $('nav').querySelector('path').setAttribute('d', ARROW[t && t.away <= 300 ? t.kind : 'straight']);
  $('navAway').textContent = t && t.away < 10 ? '지금' : short(t ? t.away : run.left);
  $('navText').textContent = t ? (t.away <= 300 ? TURN[t.kind] : '직진') : '도착까지 직진';
}
function onMove({ accuracy }, at = Date.now()) {
  lastFix = Date.now();
  for (const e of run.add(me, accuracy, at)) {
    if (e === 'km') {
      const n = run.splits.length, t = run.splits[n - 1];
      say(`${n}킬로미터. 이번 1킬로미터는 ${spoken(t - (run.splits[n - 2] || 0))}, 전체 시간은 ${spoken(t)}입니다.`);
    }
    if (e === 'zebra') {
      say(`${Math.round(run.zebra / 10) * 10}미터 앞에 횡단보도가 ${run.group > 1 ? run.group + '개 이어져요' : '있어요'}.`);
      navigator.vibrate?.(200);
    }
    if (e === 'start' && !run.base) { const t = run.nextTurn; say(`${run.startHeading}쪽으로 출발하세요. ${t && t.away > 60 ? meters(t.away) + ' 직진입니다.' : ''}`); }
    if (e === 'soon' || e === 'turn') sayTurn(e);
    if (e === 'off') { const side = run.courseSide; say(`코스를 벗어났어요. 코스는 ${side ? side + ' ' : ''}${meters(run.away)} 거리에 있어요.`); navigator.vibrate?.([300, 150, 300]); }
    if (e === 'back') say('코스로 돌아왔어요.');
    if (e === 'finish') { notice = '코스를 완주했어요. 일시정지를 누르면 기록을 저장할 수 있어요.'; say('코스를 완주했어요. 수고하셨습니다.'); navigator.vibrate?.(600); }
  }
  trail.setLatLngs(run.tracks);
  if (follow) map.panTo(me);
  if (lastFix - savedAt > 10000) keepRun();
  tick();
}
function tick() {
  const now = Date.now(), t = run.elapsed(now);
  $('lDist').textContent = (run.dist / 1000).toFixed(2);
  $('lTime').textContent = clock(t); $('lPace').textContent = pace(t, run.dist);
  $('lLeft').textContent = (run.left / 1000).toFixed(2) + 'km';
  showNav();
  $('pause').textContent = run.paused ? '계속 달리기' : '일시정지'; $('end').hidden = !run.paused; $('voice').hidden = run.paused;
  const lost = !run.paused && now - lastFix > 20000;
  $('live').classList.toggle('alert', run.off || lost || denied);
  const m = denied ? '위치 권한이 꺼져 있어 기록할 수 없어요. 여기를 눌러 허용해 주세요.' : lost ? 'GPS 신호를 기다리고 있어요.' : run.off ? `코스에서 약 ${Math.round(run.away)}m 벗어났어요.` : run.zebra !== null && !run.paused ? `약 ${Math.max(10, Math.round(run.zebra / 10) * 10)}m 앞에 횡단보도가 있어요.` : notice ||
    (run.paused ? '잠시 멈췄어요.' : !run.joined && run.away > 60 ? `코스까지 약 ${Math.round(run.away)}m 남았어요. 빨간 선으로 이동하세요.` : native ? '화면을 꺼도 계속 기록해요.' : '화면을 켜 둔 채로 달려 주세요. 화면이 꺼지면 기록이 멈춰요.');
  if ($('liveMsg').textContent !== m) $('liveMsg').textContent = m;
}
$('pause').onclick = () => {
  const now = Date.now();
  if (run.paused) { run.resume(now); lastFix = now; keepAwake(); say('다시 시작합니다.'); } else { run.pause(now); lock?.release?.(); lock = null; }
  keepRun(); tick();
};
$('liveMsg').onclick = () => { if (denied) native.settings(); };
$('voice').onclick = () => { voice = !voice; save('voice', voice ? 'on' : 'off'); if (!voice) native ? native.hush() : window.speechSynthesis?.cancel(); showVoice(); };
function showVoice() { $('voice').textContent = voice ? '음성 켜짐' : '음성 꺼짐'; $('voice').setAttribute('aria-pressed', voice); }

// 기록을 저장한다. 공간이 부족하면 false를 돌려주고 진행 중 기록은 그대로 둔다
function record(r) {
  if (r.dist >= 50) {
    const next = [{ began: r.began, dist: Math.round(r.dist), time: Math.round(r.elapsed(Date.now())), splits: r.splits.map(Math.round), tracks: r.tracks.filter(t => t.length > 1).map(slim) }, ...runs];
    if (!save('runs', JSON.stringify(next))) return false;
    runs = next; navigator.storage?.persist?.();
  }
  try { localStorage.removeItem('running'); } catch {}
  return true;
}
$('end').onclick = () => {
  if (!record(run)) { notice = FULL; tick(); return; }
  const done = run;
  clearInterval(ticker); run = null;
  if (native) { native.stop(); locate(); }
  lock?.release?.(); lock = null;
  $('live').hidden = $('nav').hidden = true; document.querySelector('main').hidden = false;
  clearRoutes(); pinned = false; // 다음 코스는 지금 있는 곳에서 찾는다
  if (done.dist >= 50) { opened = null; tab('log'); openRun(done.began); }
  else { tab('find'); $('status').hidden = false; $('status').textContent = '50m보다 짧아서 기록하지 않았어요.'; }
};

const half = load('running', null);
if (half?.course) {
  $('resume').hidden = false;
  $('resumeGo').onclick = () => enter(Run.restore(half));
  $('resumeEnd').onclick = () => { if (record(Run.restore(half))) { $('resume').hidden = true; tab('log'); } else $('resume').firstElementChild.textContent = FULL; };
}
showVoice();
