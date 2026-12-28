import { dist } from './router.js';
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

let start = null, me = null, meDot = null, pinned = false, pin = null;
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
function locate() {
  if (!navigator.geolocation) { $('where').textContent = '이 브라우저는 위치를 쓸 수 없어요. ' + PICK; return; }
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  let first = true;
  watch = navigator.geolocation.watchPosition(({ coords: c }) => {
    me = [c.latitude, c.longitude];
    if (meDot) meDot.setLatLng(me); else meDot = L.marker(me, { icon: icon('me', 18), interactive: false, zIndexOffset: 1000 }).addTo(map);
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
  if (pinned) { pinned = false; setStart(me, '현재 위치에서 출발해요.'); }
};
map.on('click', e => { pinned = true; setStart([e.latlng.lat, e.latlng.wrap().lng], '지도에서 고른 위치에서 출발해요.'); });

const worker = new Worker('worker.js', { type: 'module' });
function find() {
  if (!start || !$('form').reportValidity()) return;
  clearRoutes();
  busy = true; $('go').disabled = true; $('status').hidden = false;
  worker.postMessage({ id: job, start, km: +$('km').value, seed });
}
worker.onmessage = ({ data: m }) => {
  if (m.id !== job) return;
  if (m.step) {
    $('status').textContent = m.step === 'load' ? '주변 길을 불러오고 있어요. 긴 거리는 조금 더 걸려요.' : `코스를 만들고 있어요. ${Math.round(m.progress * 100)}%`;
    return;
  }
  busy = false; $('go').disabled = false;
  if (m.error) { $('status').textContent = ERRORS[m.error]; return; }
  $('status').hidden = true; $('results').hidden = false;
  routes = m.routes; chosen = 0; render();
};
worker.onerror = () => { busy = false; $('go').disabled = !start; $('status').hidden = false; $('status').textContent = ERRORS.internal; };
$('form').onsubmit = e => { e.preventDefault(); seed = 0; $('km').blur(); find(); };
$('again').onclick = () => { seed++; find(); };

const pct = x => Math.round(x * 100) + '%';
function time(m) {
  const min = Math.round(m / 1000 * $('pace').value / 60);
  return min < 60 ? `약 ${min}분` : `약 ${Math.floor(min / 60)}시간 ${min % 60}분`;
}
function render() {
  $('cards').innerHTML = routes.map((r, i) => `<button type="button" data-i="${i}" aria-pressed="${i === chosen}">
    <b>${(r.length / 1000).toFixed(1)}km</b>${time(r.length)}, ${r.shape === 'loop' ? '한 바퀴 코스' : '왕복 코스'}
    <small>보행로 ${pct(r.path)}, 큰길 ${pct(r.busy)}, 횡단보도 ${r.crossings}곳${r.shape === 'loop' && r.repeat >= 0.05 ? `, 겹치는 길 ${pct(r.repeat)}` : ''}</small></button>`).join('');
  layer.clearLayers();
  routes.forEach((r, i) => { if (i !== chosen) L.polyline(r.coords, { color: '#6a6260', weight: 4, opacity: .45, interactive: false }).addTo(layer); });
  const { coords } = routes[chosen];
  L.polyline(coords, { color: '#fff', weight: 9, interactive: false }).addTo(layer);
  const line = L.polyline(coords, { color: '#c43e25', weight: 5, interactive: false }).addTo(layer);
  // 1km마다 숫자를 찍어 방향과 진행 정도를 알려 준다
  for (let i = 1, run = 0, km = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i], d = dist(a, b);
    for (; run + d >= km * 1000 && km * 1000 < routes[chosen].length - 200; km++) {
      const t = (km * 1000 - run) / d;
      L.marker([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], { icon: icon('mark', 22, km), interactive: false }).addTo(layer);
    }
    run += d;
  }
  map.invalidateSize();
  map.fitBounds(line.getBounds(), { padding: [30, 30] });
}
$('cards').onclick = e => { const b = e.target.closest('button'); if (b) { chosen = +b.dataset.i; render(); $('cards').children[chosen].focus({ preventScroll: true }); } };

$('chips').innerHTML = [3, 5, 7, 10, 15].map(k => `<button type="button" value="${k}">${k}km</button>`).join('');
const sync = () => [...$('chips').children].forEach(b => b.setAttribute('aria-pressed', b.value === String(+$('km').value)));
$('chips').onclick = e => { if (e.target.value) { $('km').value = e.target.value; changed(); } };
$('km').oninput = changed;
function save(k, v) { try { localStorage.setItem(k, v); } catch {} }
function read(k) { try { return localStorage.getItem(k); } catch { return null; } }
function changed() { sync(); clearRoutes(); if ($('km').checkValidity()) save('km', $('km').value); }
for (let s = 240; s <= 540; s += 15) $('pace').add(new Option(`${Math.floor(s / 60)}분 ${String(s % 60).padStart(2, '0')}초/km`, s));
$('pace').value = read('pace') || 360;
if ($('pace').selectedIndex < 0) $('pace').value = 360;
$('pace').onchange = () => { save('pace', $('pace').value); if (routes.length) render(); };
if (read('km')) $('km').value = read('km');
sync(); locate();
