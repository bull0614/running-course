// 에뮬레이터에서 화면을 끈 채 7분 동안 GPS를 움직여, 앱이 그 거리를 모두 기록하는지 확인한다.
// (안드로이드는 백그라운드 5분이 지나면 웹 화면을 늦추므로 그보다 길게 시험한다)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const APP = 'io.github.bull0614.runningcourse', OUT = new URL('out/', import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', maxBuffer: 1 << 26 });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const at = m => [37.5285 + m / 111195, 126.933]; // 출발점에서 북쪽으로 m미터
const fix = m => { const [lat, lon] = at(m); adb('emu', 'geo', 'fix', String(lon), lat.toFixed(7)); };
const shot = n => fs.writeFileSync(OUT + n + '.png', execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 26 }));

async function connect() {
  for (let i = 0; i < 40; i++) {
    try {
      const pid = adb('shell', 'pidof', APP).trim();
      adb('forward', 'tcp:9222', `localabstract:webview_devtools_remote_${pid}`);
      const [page] = await (await fetch('http://localhost:9222/json')).json();
      const ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; setTimeout(no, 10000, new Error('연결 시간 초과')); });
      let n = 0; const wait = new Map();
      // 화면이 바뀌어 연결이 끊기거나 답이 없으면 끝없이 기다리지 않고 오류를 낸다
      ws.onclose = () => { for (const done of wait.values()) done({ error: '연결이 끊김' }); wait.clear(); };
      ws.onmessage = e => { const m = JSON.parse(e.data); wait.get(m.id)?.(m); wait.delete(m.id); };
      const js = expression => new Promise((ok, no) => {
        const id = ++n; setTimeout(() => { wait.get(id)?.({ error: '20초 동안 답이 없음' }); wait.delete(id); }, 20000).unref();
        if (ws.readyState !== 1) return no(new Error('연결이 끊김'));
        wait.set(id, m => m.result?.exceptionDetails || m.error ? no(new Error(JSON.stringify(m))) : ok(m.result.result.value));
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      });
      if (!await js(`document.readyState === 'complete' && !!document.querySelector('#go')`)) throw new Error('아직 화면이 뜨지 않음');
      return js;
    } catch { await sleep(1500); }
  }
  throw new Error('앱에 연결하지 못했습니다');
}

try {
  adb('install', '-r', process.argv[2]);
  for (const p of ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'POST_NOTIFICATIONS']) adb('shell', 'pm', 'grant', APP, 'android.permission.' + p);
  fix(0);
  adb('shell', 'am', 'start', '-n', APP + '/.MainActivity');
  let js = await connect();
  for (let i = 0; i < 40 && await js(`document.querySelector('#go').disabled`); i++) { fix(0); await sleep(1500); }
  console.log('위치:', await js(`document.querySelector('#where').textContent`));
  // 참고용: 앱 안에서 실제 서버로 코스 추천 (서버가 붐빌 수 있어 실패해도 시험은 계속)
  await js(`document.querySelector('#go').click()`);
  for (let i = 0; i < 30 && !await js(`!!document.querySelector('#cards button')`); i++) await sleep(2000);
  console.log('추천:', await js(`document.querySelector('#cards').innerText || document.querySelector('#status').textContent`));
  await sleep(3000); shot('1-recommend');

  // 3km 직선 코스를 '이어서 달리기'로 불러온다
  const course = Array.from({ length: 31 }, (_, i) => at(i * 100));
  await js(`localStorage.setItem('running', ${JSON.stringify(JSON.stringify({ course, marks: [at(600)], began: Date.now(), dist: 0, tracks: [[]], splits: [], progress: 0, joined: false, finished: false, active: 0, since: null }))}); setTimeout(() => location.reload(), 100); 1`);
  await sleep(4000); js = await connect();
  // 새로고침 직전에 덮어쓰지 않았는지 확인하고 시작한다
  await js(`document.querySelector('#resumeGo').click(); document.querySelector('#pause').click()`);
  await sleep(3000);
  for (let i = 0; i < 5; i++) { fix(0); await sleep(1000); }
  shot('2-running');
  const first = await js(`+document.querySelector('#lDist').textContent`);
  if (first > 0.05) throw new Error('출발 전 거리가 0이 아닙니다: ' + first);

  adb('shell', 'input', 'keyevent', '223');
  await sleep(2000);
  const power = adb('shell', 'dumpsys', 'power').match(/mWakefulness=\w+/)?.[0];
  console.log('화면:', power);
  if (/Awake/.test(power)) throw new Error('화면이 꺼지지 않았습니다');
  const began = Date.now(); let m = 0, logged = 0;
  while (Date.now() - began < 7 * 60000) {
    m = 3 * (Date.now() - began) / 1000; fix(m); // 초속 3m
    const min = Math.floor((Date.now() - began) / 60000);
    if (min > logged) { logged = min; console.log(`${min}분: 실제 ${m.toFixed(0)}m, 저장된 기록 ${await js(`JSON.parse(localStorage.running).dist.toFixed(0)`)}m`); }
    await sleep(1000);
  }
  await sleep(2000);
  const got = await js(`+document.querySelector('#lDist').textContent * 1000`), km = await js(`JSON.parse(localStorage.running).splits`);
  console.log(`화면 끈 상태 결과: 실제 ${m.toFixed(0)}m, 기록 ${got}m, 1km 기록 ${km}`);
  console.log(adb('shell', 'dumpsys', 'notification', '--noredact').match(/android\.title=String \(달리기[^)]*\)/)?.[0] || '알림 없음');
  if (Math.abs(got - m) > m * 0.06) throw new Error('화면이 꺼진 동안 기록이 빠졌습니다');
  const said = [...adb('logcat', '-d').matchAll(/methodName: speak, methodData: \{"text":"([^"]*)"/g)].map(m => m[1]);
  console.log('음성:', said.join(' / '));
  if (said.filter(t => t.includes('앞에 횡단보도')).length !== 1) throw new Error('횡단보도 음성 안내가 한 번 나와야 합니다');
  if (km.length !== 1) throw new Error('1km 기록이 없습니다');

  adb('shell', 'input', 'keyevent', '224'); adb('shell', 'wm', 'dismiss-keyguard');
  await sleep(3000); shot('3-after');
  adb('shell', 'input', 'keyevent', '4'); await sleep(1500);
  if (!adb('shell', 'pidof', APP).trim()) throw new Error('뒤로 가기로 앱이 종료됐습니다');
  adb('shell', 'am', 'start', '-n', APP + '/.MainActivity'); await sleep(1500);
  await js(`document.querySelector('#pause').click(); document.querySelector('#end').click()`);
  await sleep(2500); shot('4-log');
  const runs = await js(`JSON.parse(localStorage.runs)`);
  if (runs.length !== 1 || Math.abs(runs[0].dist - m) > m * 0.08) throw new Error('기록이 저장되지 않았습니다');
  if (/BackgroundGeolocationService[\s\S]{0,400}isForeground=true/.test(adb('shell', 'dumpsys', 'activity', 'services', APP))) throw new Error('끝낸 뒤에도 위치 서비스가 켜져 있습니다');
  console.log('성공');
} catch (e) {
  console.error(e); process.exitCode = 1;
  try { shot('fail'); } catch {}
} finally {
  fs.writeFileSync(OUT + 'logcat.txt', adb('logcat', '-d'));
  process.exit();
}
