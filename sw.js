// 국가유산지도 서비스 워커
//
// v4에서 바뀐 것 — 파일을 받아올 때 서버에 「바뀌었나요?」를 꼭 물어본다.
//   예전에는 브라우저가 제가 갖고 있던 사본을 그냥 내줘서, 깃허브에 새 파일을
//   올려도 앱에는 어제 것이 떴다. 세게 새로고침(Ctrl+Shift+R)을 눌러야만 바뀌었다.
//   이제는 물어보고 받는다. 안 바뀐 파일은 서버가 「그대로예요」 한 마디만 보내므로
//   24MB 짜리를 다시 받는 일은 없다. 아래 fetch 쪽 설명을 보라.
//   이름을 v4 로 바꾼 까닭 — 옛 이름(v3) 저장통에 묵은 사본이 들어 있어서,
//   한 번은 통째로 비워야 한다. activate 에서 저절로 지워진다.
//
// v3에서 바뀐 것 — 저장 범위를 우리 파일로 좁혔다.
//   예전(v2)에는 GET 요청이면 뭐든 다 저장했다. 지도 그림(타일)은 조금만 움직여도
//   수천 장이 쌓이고, 국가유산청 사진까지 전부 들어왔다. 저장공간이 넉넉한 폰은
//   버텼지만, 빠듯한 폰에서는 저장이 실패하면서 지도 그림이 통째로 안 뜨는 일이
//   생겼다(점은 코드로 그리는 원이라 그대로 보이고 지도만 사라짐).
//   이제는 우리 사이트 주소의 파일만 저장하고, 타일·사진·로그인은 손대지 않는다.
const CACHE_NAME = 'heritage-map-v4';

// 설치할 때 미리 받아두는 것은 껍데기만. 가볍게 둬야 설치가 실패하지 않는다.
// (예전에는 23MB짜리 data_map.js 를 여기서 받았는데, 저장공간이 모자라면
//  설치 자체가 통째로 실패해서 서비스 워커가 아예 안 올라왔다)
const CORE_ASSETS = [
  './index.html',
  './manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS))
      .catch(() => {})       // 하나라도 못 받으면 그냥 넘어간다. 설치는 막지 않는다.
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    // 이름이 다른 옛 캐시(heritage-map-v2)는 여기서 통째로 지워진다.
    // 타일이 가득 들어찬 옛 캐시가 이때 비워지므로, 새 버전을 한 번 열기만 하면
    // 저장공간이 저절로 정리된다.
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).catch(() => {})
  );
  self.clients.claim();
});

// 저장해도 되는 요청인지 — 우리 사이트의 GET 요청만.
function hmCacheable(request) {
  if (request.method !== 'GET') return false;
  let url;
  try { url = new URL(request.url); } catch (e) { return false; }
  // 다른 사이트 것은 건드리지 않는다:
  //   지도 타일(tile.openstreetmap.org), 국가유산청 사진(khs.go.kr),
  //   구글 로그인·Firebase(gstatic.com, googleapis.com), 라이브러리(cdnjs) 등
  if (url.origin !== self.location.origin) return false;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return true;
}

/* 받아오는 방식 — 「바뀌었나요?」를 우리가 직접 물어본다.

   왜 이렇게까지 하나
     예전에는 그냥 fetch(event.request) 만 불렀다. 그러면 브라우저가 제가 갖고 있던
     사본을 서버에 물어보지도 않고 내준다. 그래서 깃허브에 새 파일을 올려도 앱에는
     어제 것이 떴고, 세게 새로고침(Ctrl+Shift+R)을 눌러야만 바뀌었다.

   왜 cache:'no-cache' 로는 안 되나
     그것만 붙이면 될 줄 알고 재 봤더니, 열 때마다 36MB를 통째로 다시 받았다
     (data_map.js 24MB 포함). 서비스 워커가 받아온 것은 브라우저의 보통 저장통에
     남지 않아서, 견줘 볼 사본이 없어 조건부 요청이 아예 안 나간다.

   그래서 우리가 직접
     저장통(Cache Storage)에 넣어 둔 사본에서 ETag 를 꺼내 If-None-Match 로 보낸다.
     안 바뀌었으면 서버가 304 한 마디(몇백 바이트)만 보내고, 우리는 저장통 것을 내준다.
     바뀌었으면 200 으로 새 몸통이 오고, 저장통도 갈아 끼운다.
     cache:'no-store' 를 붙여 브라우저가 중간에서 가로채지 않게 한다.

   인터넷이 없으면
     fetch 가 실패하므로 저장통 사본을 그대로 내준다. 예전과 같다. */
async function hmRespond(request) {
  let cached = null;
  try { cached = await caches.match(request); } catch (e) {}

  const headers = new Headers();
  if (cached) {
    const etag = cached.headers.get('ETag');
    const lastMod = cached.headers.get('Last-Modified');
    if (etag) headers.set('If-None-Match', etag);
    else if (lastMod) headers.set('If-Modified-Since', lastMod);
  }

  let probe;
  try {
    probe = new Request(request.url, {
      method: 'GET',
      headers: headers,
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'follow'
    });
  } catch (e) { probe = request; }

  let response;
  try {
    response = await fetch(probe);
  } catch (e) {
    // 인터넷이 끊겼다 — 저장해 둔 것으로 연다
    if (cached) return cached;
    throw e;
  }

  // 「그대로예요」 — 몸통이 안 왔으니 저장통 것을 내준다
  if (response.status === 304 && cached) return cached;

  // 정상으로 받은 것만 저장한다. 404나 불투명 응답은 저장하지 않는다.
  if (response && response.status === 200 && response.type === 'basic') {
    const copy = response.clone();
    caches.open(CACHE_NAME)
      .then((cache) => cache.put(request, copy))
      // 저장공간이 모자라면 조용히 넘어간다.
      .catch(() => {});
  }
  // 서버가 304 를 줬는데 저장통에 사본이 없는 괴상한 경우 — 그냥 다시 받는다
  if (response.status === 304 && !cached) {
    try { return await fetch(request.url, { cache: 'reload' }); } catch (e) { return response; }
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  // 우리 파일이 아니면 아무것도 하지 않는다 — 브라우저가 알아서 하게 둔다.
  // respondWith 를 부르지 않는 것이 핵심이다. 서비스 워커를 거치지 않으므로
  // 타일이 서비스 워커 문제로 실패하는 일이 사라진다.
  if (!hmCacheable(event.request)) return;
  event.respondWith(hmRespond(event.request));
});
