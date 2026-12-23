// 학급 게시판 오프라인 준비 (서비스 워커)
// - 화면 파일(HTML·JS·CSS): 인터넷이 되면 새 것을 받고, 안 되면 저장해 둔 것을 보여 줌
// - 파이어베이스·QR 라이브러리: 버전이 고정된 주소라서 한 번 받으면 저장해 둠
// - 시간표 자료: 최신 것을 받고, 안 되면 마지막으로 받은 것을 보여 줌
// - 공지·출결 같은 실시간 데이터는 여기서 다루지 않음 (파이어스토어가 기기에 따로 저장함)
// 화면 파일을 바꿀 때는 VERSION을 올려 주세요.
// 같은 주소(woorimalsam-lab.github.io)의 학급 사이트끼리 저장소를 나누기 위해 사이트 경로를 이름에 넣음
const VERSION = "v1";
const SITE = new URL(self.registration.scope).pathname.replace(/[^A-Za-z0-9]/g, "_");
const CACHE = `cb-${SITE}-${VERSION}`;
const SHELL = ["./", "./index.html", "./app.js", "./style.css", "./config.js", "./fonts.css", "./manifest.webmanifest"];
const TT_PREFIX = "https://woorimalsam-lab.github.io/timetable/data/";
const LIB_HOSTS = ["https://www.gstatic.com/firebasejs/", "https://cdnjs.cloudflare.com/", "https://cdn.jsdelivr.net/"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(`cb-${SITE}-`) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const isLib = (url) => LIB_HOSTS.some((h) => url.startsWith(h));
const isTimetable = (url) => url.startsWith(TT_PREFIX);
// 시간표 주소의 ?t=... 같은 부분은 저장할 때 떼어 냄 (그래야 오프라인에서 찾을 수 있음)
const plain = (url) => {
  const u = new URL(url);
  u.search = "";
  u.hash = "";
  return u.href;
};

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  const key = plain(req.url);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(key, res.clone());
    return res;
  } catch (e) {
    const saved = await cache.match(key);
    if (saved) return saved;
    return new Response("오프라인이고 저장된 자료가 없어요.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req.url);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === "opaque") cache.put(req.url, res.clone());
  return res;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = req.url;
  if (url.startsWith(self.location.origin) || isTimetable(url)) {
    event.respondWith(networkFirst(req));
  } else if (isLib(url)) {
    event.respondWith(cacheFirst(req));
  }
  // 그 밖(파이어베이스 데이터·급식 API 등)은 건드리지 않음
});
