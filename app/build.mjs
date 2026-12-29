// 웹앱 파일을 앱 안에 넣는다. 화면 코드는 웹과 앱이 함께 쓴다.
import fs from 'node:fs';
const root = new URL('../', import.meta.url), www = new URL('www/', import.meta.url);
fs.rmSync(www, { recursive: true, force: true });
fs.mkdirSync(www);
for (const f of ['app.js', 'run.js', 'native.js', 'router.js', 'worker.js', 'crosswalks.bin', 'style.css', 'icon-192.png', 'vendor'])
  fs.cpSync(new URL(f, root), new URL(f, www), { recursive: true });
fs.copyFileSync(new URL('node_modules/@capacitor/core/dist/capacitor.js', import.meta.url), new URL('capacitor.js', www));
const html = fs.readFileSync(new URL('index.html', root), 'utf8'), at = '<script src="vendor/leaflet.js">';
if (!html.includes(at)) throw new Error('index.html에서 스크립트 위치를 찾지 못했습니다');
fs.writeFileSync(new URL('index.html', www), html.replace(/<link rel="manifest".*\n/, '').replace(at, '<script src="capacitor.js"></script>\n' + at));
