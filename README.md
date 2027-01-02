# 루프런 (LoopRun)

현재 위치(GPS)와 거리(1~21.1km)를 넣으면 출발점으로 돌아오는 코스를 최대 3개 추천하고, 달리는 동안 기록과 음성 안내를 해 주는 웹앱입니다. 빌드 과정이나 API 키가 없습니다.

- 실행: `npm start` 후 http://localhost:8000
- 테스트: `npm test`
- 배포: 폴더 전체를 정적 호스팅에 올립니다. 휴대폰에서 GPS를 쓰려면 HTTPS 주소여야 합니다.

| 파일 | 역할 |
|---|---|
| `router.js` | 코스 생성 엔진 (길 선호도는 `TYPES`, 순위는 `score`에서 조정) |
| `worker.js` | OpenStreetMap 길 데이터(Overpass)를 받아 백그라운드에서 계산 |
| `run.js` | 달린 거리·페이스·코스 이탈 계산 (기준값은 파일 맨 위) |
| `app.js` | 지도, GPS, 화면, 기록 저장 |

지도와 길 데이터는 무료 공용 서버를 씁니다. 사용자가 많아지면 유료 지도 타일과 자체 Overpass 서버로 바꿔야 합니다.
출발 좌표는 길 데이터를 받기 위해 Overpass 서버로 전송됩니다.

저장한 코스와 달린 기록은 서버로 보내지 않고 브라우저의 localStorage에만 둡니다.

## 코스 취향

- **멈추지 않는 코스**: 횡단보도와, 표시 없이 큰길을 가로지르는 곳을 피합니다. 필요하면 짧은 코스를 여러 바퀴 돕니다. OpenStreetMap에 등록된 정보 기준입니다.
- **산책로 우선**: 차도에서 18m 넘게 떨어진 보행로를 우선합니다.

## 길 안내

`run.js`의 `findTurns`가 갈림길(`forks`)에서 꺾이는 곳을 찾고, 50m 전과 바로 앞에서 말합니다. 코스를 벗어나면 달리던 방향 기준으로 코스가 있는 쪽을 알려 줍니다.

## 달리는 중에 코스 바꾸기

`router.js`의 `reroute`가 지금 위치에서 출발점까지의 길을 다시 만듭니다: 바로 돌아가기, 1km 줄이기, 1km 늘리기, 그리고 코스를 벗어났을 때는 여기서 다시 짜기. 이미 달린 길은 되도록 피합니다. 추천받을 때 받은 길 데이터가 남아 있으면 인터넷 없이도 됩니다.

## 횡단보도 자료

OpenStreetMap에는 실제 횡단보도가 많이 빠져 있어, 서울은 [서울시 자치구 횡단보도 정보](https://data.seoul.go.kr/dataList/OA-22906/S/1/datasetView.do)(이용허락범위 제한 없음, 2026-03-20 기준 약 4만 곳)를, 그 밖의 일부 지역은 [전국횡단보도표준데이터](https://www.data.go.kr/data/15028201/standard.do)(50,000줄까지만 받은 것)를 함께 씁니다. 앱은 출발점 2km 안에서 자료의 위치가 도로와 맞는지, 지도에 있는 횡단보도가 자료에도 있는지 확인합니다. 새 자료나 다른 지역 자료는 이렇게 넣습니다.

```bash
node tools/crosswalks.mjs 서울시.csv 다른지역.csv
```

자료가 없거나 부족한 지역에서는 화면에 "횡단보도 N곳 이상"으로 표시합니다.

## 휴대폰 앱 (`app/`)

웹앱을 [Capacitor](https://capacitorjs.com)로 감싼 안드로이드·아이폰 앱입니다. 화면 코드는 웹과 같은 파일을 쓰고, `native.js`가 백그라운드 위치, 음성, 공유를 연결합니다. 화면이 꺼져도 기록합니다.

- 준비: Node 24, JDK 21, Android SDK 37. `cd app && npm ci`
- 안드로이드: `RUNNING_KEYSTORE`(키 파일 경로)와 `RUNNING_KEYSTORE_PASSWORD`를 설정하고 `npm run apk`. 새 버전은 `app/android/app/build.gradle`의 `versionCode`를 올립니다.
- 아이폰: Mac에서 `npm run sync ios` 후 `app/ios/App/App.xcodeproj`를 Xcode로 열어 실행합니다.
- `app/test/screen-off.mjs`: 에뮬레이터에서 화면을 끄고 7분간 움직여 기록이 빠지지 않는지 확인합니다. GitHub Actions에서 자동으로 돕니다.
