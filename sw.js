// Service worker: precaches the app shell so the app opens offline.
// Quran text/translations/tafsir and audio are cached by the app itself (Cache Storage
// "qurrah-data-v1" / "qurrah-audio-v1") when you open or save a passage.
//
// Updates: every version is one complete, consistent set of files. Bump VERSION when files
// change. The new worker downloads the whole set fresh (bypassing the HTTP cache), takes over,
// deletes the old set and reloads open pages once, so old and new files are never mixed
// (mixing them breaks ES module imports). Files are served cache-first from the current set
// and never refreshed one by one.

const VERSION = 'v3.1.0';
const SHELL_CACHE = `qurrah-shell-${VERSION}`;

const SHELL = [
  './', './index.html', './manifest.webmanifest', './css/app.css',
  './js/main.js',
  './js/core/access.js', './js/core/api.js', './js/core/relay.js', './js/core/audio.js', './js/core/dom.js', './js/core/i18n.js', './js/core/notify.js', './js/core/store.js',
  './js/logic/dates.js', './js/logic/people.js', './js/logic/ics.js', './js/logic/planner.js', './js/logic/prayer.js', './js/logic/qibla.js', './js/logic/srs.js', './js/logic/suggest.js',
  './js/data/adhkar.js', './js/data/catalog.js', './js/data/cities.js', './js/data/daily.js', './js/data/fiqh.js', './js/data/khushu.js', './js/data/meta.js', './js/data/refs.js', './js/data/virtues.js',
  './js/i18n/en.js', './js/i18n/ar.js', './js/i18n/he.js',
  './js/views/gate.js', './js/views/inbox.js', './js/views/item.js', './js/views/msg-ui.js', './js/views/send.js', './js/views/learn.js', './js/views/me.js', './js/views/passage.js', './js/views/people-ui.js', './js/views/setup.js', './js/views/pray.js', './js/views/qibla.js',
  './js/views/review.js', './js/views/settings.js', './js/views/sources.js', './js/views/times.js', './js/views/today.js', './js/views/ui.js', './js/views/viz.js', './js/views/welcome.js',
  './vendor/adhan.esm.min.js',
  './fonts/amiri-quran-arabic.woff2', './fonts/amiri-quran-latin.woff2',
  './fonts/amiri-400.woff2', './fonts/amiri-700.woff2', './fonts/noto-naskh-arabic-400.woff2',
  './fonts/plex-arabic-400.woff2', './fonts/plex-arabic-500.woff2', './fonts/plex-arabic-600.woff2', './fonts/plex-arabic-700.woff2',
  './fonts/plex-arabic-latin-400.woff2', './fonts/plex-arabic-latin-600.woff2', './fonts/plex-arabic-latin-700.woff2',
  './fonts/noto-sans-hebrew-400.woff2', './fonts/noto-sans-hebrew-600.woff2', './fonts/noto-sans-hebrew-700.woff2',
  './icons/icon.svg', './icons/icon-mono.svg', './icons/icon-maskable.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png', './icons/badge-96.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter((k) => k.startsWith('qurrah-shell-') && k !== SHELL_CACHE);
    for (const key of old) await caches.delete(key);
    await self.clients.claim();
    if (!old.length) return; // first install: nothing old is running
    // Ask pages that were running the previous version to reload, so they load one consistent
    // set (the page also reloads on 'controllerchange'). Not WindowClient.navigate(): for a URL
    // with a #route it is a same-page jump that cancels the page's own reload.
    for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage({ type: 'reload' });
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // APIs/audio: handled by the app's own cache

  // Cache-first from this version's set; navigations get this version's index.html.
  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const cached = await cache.match(req.mode === 'navigate' ? './index.html' : req, { ignoreSearch: true });
    if (cached) return cached;
    try {
      return await fetch(req);
    } catch {
      return new Response('Offline', { status: 503, headers: { 'content-type': 'text/plain' } });
    }
  })());
});

// A message or dhikr from family (sent through the Qurrah relay). Show it, keep a copy for the
// in-app inbox (Cache Storage, so it is there even offline), and tell open windows.
const INBOX_CACHE = 'qurrah-inbox';
self.addEventListener('push', (event) => {
  let m = {};
  try { m = event.data ? event.data.json() : {}; } catch { m = { text: event.data ? event.data.text() : '' }; }
  event.waitUntil((async () => {
    if (m.id) {
      const cache = await caches.open(INBOX_CACHE);
      const key = new Request(new URL(`./__inbox/${m.ts || Date.now()}-${m.id}`, self.registration.scope).href);
      await cache.put(key, new Response(JSON.stringify(m), { headers: { 'content-type': 'application/json' } }));
      const keys = await cache.keys(); // keep the newest 100
      for (const k of keys.slice(0, Math.max(0, keys.length - 100))) await cache.delete(k);
    }
    for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) c.postMessage({ type: 'inbox' });
    await self.registration.showNotification(m.title || 'قُرّة', {
      body: m.text || '',
      icon: './icons/icon-192.png',
      badge: './icons/badge-96.png',
      tag: m.id || undefined,
      lang: m.lang || 'ar',
      dir: 'auto',
      data: { url: './#/inbox' },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || './#/', self.registration.scope).href;
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if (c.url.startsWith(self.registration.scope)) { await c.focus(); c.navigate?.(target); return; }
    }
    await self.clients.openWindow(target);
  })());
});
