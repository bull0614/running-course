// 공공 횡단보도 자료(CSV, cp949 또는 utf-8)를 앱이 읽는 crosswalks.bin으로 바꾼다.
// 형식: Int32(리틀 엔디언) [위도 × 1e5, 경도 × 1e5] 반복, 위도순.
// 사용법: node tools/crosswalks.mjs 서울시.csv [다른지역.csv ...]
import fs from 'node:fs';
const cells = line => [...line.matchAll(/("([^"]*)"|[^,]*)(,|$)/g)].map(m => m[2] ?? m[1]);
const all = new Set();
for (const file of process.argv.slice(2)) {
  const raw = fs.readFileSync(file);
  let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { text = new TextDecoder('euc-kr').decode(raw); }
  const [head, ...rows] = text.split(/\r?\n/), names = cells(head.replace(/^\uFEFF/, '')), y = names.indexOf('위도'), x = names.indexOf('경도');
  if (y < 0 || x < 0) throw new Error(file + ': 위도, 경도 항목이 없습니다');
  let bad = 0;
  for (const row of rows) if (row) {
    const c = cells(row), lat = +c[y], lon = +c[x];
    if (lat > 33 && lat < 39 && lon > 124 && lon < 132) all.add(Math.round(lat * 1e5) + ',' + Math.round(lon * 1e5)); else bad++;
  }
  console.log(`${file}: ${rows.length}줄, 좌표가 잘못된 줄 ${bad}`);
}
const points = [...all].map(s => s.split(',').map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
fs.writeFileSync(new URL('../crosswalks.bin', import.meta.url), Buffer.from(Int32Array.from(points.flat()).buffer));
console.log(`crosswalks.bin: ${points.length}곳`);
