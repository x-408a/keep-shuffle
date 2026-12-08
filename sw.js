/* オフラインでも開けるように、アプリ本体をキャッシュする（メモのデータは IndexedDB にある） */
const CACHE = 'keep-shuffle-v13';
const FILES = ['./', 'index.html', 'app.js', 'zip.js', 'style.css', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'bg/credits.json',
  'bg/001.jpg', 'bg/002.jpg', 'bg/003.jpg', 'bg/004.jpg', 'bg/005.jpg', 'bg/006.jpg', 'bg/007.jpg', 'bg/008.jpg', 'bg/009.jpg', 'bg/010.jpg', 'bg/011.jpg', 'bg/012.jpg', 'bg/013.jpg', 'bg/014.jpg', 'bg/015.jpg', 'bg/016.jpg', 'bg/017.jpg', 'bg/018.jpg', 'bg/019.jpg', 'bg/020.jpg', 'bg/021.jpg', 'bg/022.jpg', 'bg/023.jpg', 'bg/024.jpg', 'bg/025.jpg', 'bg/026.jpg', 'bg/027.jpg', 'bg/028.jpg', 'bg/029.jpg', 'bg/030.jpg', 'bg/031.jpg', 'bg/032.jpg', 'bg/033.jpg', 'bg/034.jpg', 'bg/035.jpg', 'bg/036.jpg', 'bg/037.jpg', 'bg/038.jpg', 'bg/039.jpg', 'bg/040.jpg', 'bg/041.jpg', 'bg/042.jpg', 'bg/043.jpg', 'bg/044.jpg', 'bg/045.jpg', 'bg/046.jpg', 'bg/047.jpg', 'bg/048.jpg', 'bg/049.jpg', 'bg/050.jpg', 'bg/051.jpg', 'bg/052.jpg', 'bg/053.jpg', 'bg/054.jpg', 'bg/055.jpg', 'bg/056.jpg', 'bg/057.jpg', 'bg/058.jpg', 'bg/059.jpg', 'bg/060.jpg', 'bg/061.jpg', 'bg/062.jpg', 'bg/063.jpg', 'bg/064.jpg', 'bg/065.jpg', 'bg/066.jpg', 'bg/067.jpg', 'bg/068.jpg', 'bg/069.jpg', 'bg/070.jpg', 'bg/071.jpg', 'bg/072.jpg', 'bg/073.jpg', 'bg/074.jpg', 'bg/075.jpg', 'bg/076.jpg', 'bg/077.jpg', 'bg/078.jpg', 'bg/079.jpg', 'bg/080.jpg', 'bg/081.jpg', 'bg/082.jpg', 'bg/083.jpg', 'bg/084.jpg', 'bg/085.jpg', 'bg/086.jpg', 'bg/087.jpg', 'bg/088.jpg', 'bg/089.jpg', 'bg/090.jpg', 'bg/091.jpg', 'bg/092.jpg', 'bg/093.jpg', 'bg/094.jpg', 'bg/095.jpg', 'bg/096.jpg', 'bg/097.jpg', 'bg/098.jpg', 'bg/099.jpg', 'bg/100.jpg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// ネットにつながるときは最新を取り、つながらないときはキャッシュを使う
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }))
  );
});
