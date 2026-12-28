// 정식 앱(Capacitor)으로 실행될 때만 휴대폰 기능을 연결한다. 웹에서는 native가 null이다.
const C = globalThis.capacitorExports;

function connect() {
  const get = C.registerPlugin;
  const Geo = get('BackgroundGeolocation'), Speech = get('TextToSpeech'), Share = get('Share'),
    Files = get('Filesystem'), Notice = get('LocalNotifications');
  let watcher = null, stopped = true;
  return {
    // 화면이 꺼져도 위치를 계속 받는다. 안드로이드는 그동안 알림이 떠 있어야 한다
    async track(onPlace, onError) {
      stopped = false;
      try { await Notice.requestPermissions(); } catch {}
      if (stopped) return;
      // 위치가 몰려서 늦게 도착해도 실제로 지나간 시각으로 계산하도록, GPS 시계와 휴대폰 시계의 차이를 맞춘다
      let skew = Infinity;
      try {
        const id = await Geo.addWatcher({
          backgroundTitle: '달리기 기록 중', backgroundMessage: '화면을 꺼도 계속 기록해요.',
          requestPermissions: true, stale: false, distanceFilter: 0,
        }, (p, error) => {
          if (stopped) return;
          if (error) return onError(error);
          if (!p) return;
          const now = Date.now();
          skew = Math.min(skew, now - p.time);
          onPlace(p, Math.min(now, p.time + skew));
        });
        if (stopped) Geo.removeWatcher({ id }); else watcher = id;
      } catch (e) { onError(e); }
    },
    stop() {
      stopped = true;
      if (watcher) Geo.removeWatcher({ id: watcher });
      watcher = null;
    },
    settings: () => Geo.openSettings(),
    say: text => Speech.speak({ text, lang: 'ko-KR', category: 'playback', queueStrategy: 1 }).catch(() => {}),
    hush: () => Speech.stop().catch(() => {}),
    async share(name, text) {
      const { uri } = await Files.writeFile({ path: name, data: text, directory: 'CACHE', encoding: 'utf8' });
      try { await Share.share({ title: name, files: [uri] }); } catch {} // 공유 창을 닫은 경우
    },
  };
}
export const native = C?.Capacitor.isNativePlatform() ? connect() : null;
