// Campus — Service Worker
// Bump this on every deploy that changes cached files so old caches get purged.
const CACHE_VERSION = 'v2.0.0';
const CACHE_NAME = `tojm-cache-${CACHE_VERSION}`;

// Only same-origin, static "app shell" files are precached.
// Third-party scripts (Supabase, Chart.js, Google Fonts, GA/GTM/Clarity, Puter)
// are intentionally left alone so the SW never serves stale SDKs/tracking code.
// Images moved out of index.html. Served from cache with no re-download.
// Changed one? Use a new file name (or bump CACHE_VERSION).
const IMAGE_FILES = [
  '/mascot.webp',
  '/mascot-mouth.webp',
  '/uddom-logo.webp',
  '/campus-body.webp',
  '/course-mascot.webp'
];

const PRECACHE_URLS = [
  ...IMAGE_FILES,
  '/manifest.json',
  '/offline.html',
  '/favicon.ico',
  '/icon-72.png',
  '/icon-96.png',
  '/icon-128.png',
  '/icon-144.png',
  '/icon-152.png',
  '/icon-180.png',
  '/icon-192.png',
  '/icon-384.png',
  '/icon-512.png',
  '/icon-maskable-192.png',
  '/icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith('tojm-cache-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

// ---- Chat push notifications ----
// Payload shape (see the send-chat-push Edge Function):
//   { title, body, tutorNumber, url }
// The server only ever sends one of these per tutor until they open the
// Chat tab (tm_chat_push_state), so there's no de-duplication to do here —
// each push that arrives is meant to be shown.
self.addEventListener('push', (event) => {
  let payload = { title: 'Campus', body: 'You have a new message.', url: '/#pageChat' };
  try {
    if (event.data) payload = Object.assign(payload, event.data.json());
  } catch (e) {
    // Non-JSON push data (shouldn't happen from our own backend) — fall
    // back to the default text above rather than failing silently.
  }
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icon-192.png',
      badge: '/icon-72.png',
      tag: 'tojm-chat-' + Date.now() + '-' + Math.random().toString(36).slice(2), // unique per push so each shows as its own notification with sound
      renotify: true, // if a tag collision ever does happen, still alert (sound/vibrate) instead of silently updating
      data: { url: payload.url || '/#pageChat' }
    })
  );
});

// Tapping the notification opens the PWA straight to the Chat tab (see
// index.html's updateBottomNavVisibility deep-link handling for "#pageChat")
// — or focuses an already-open tab and hash-navigates it there.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/#pageChat';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      // WindowClient has no display-mode flag, so a plain same-origin
      // Chrome tab used to pass this check just as easily as the installed
      // PWA and won client.focus() first — openWindow (which is what
      // actually launches the installed app) never even ran (confirmed
      // live: tapping the notification with a Chrome tab open just
      // refocused that tab). Distinguish by client.url instead: the
      // installed app's start_url in manifest.json ("/?source=pwa") must
      // be a marker no plain browser tab's URL ever carries.
      for (const client of clientList) {
        if (client.url.indexOf('source=pwa') !== -1 && 'focus' in client) {
          client.navigate(targetUrl).catch(() => {});
          return client.focus();
        }
      }
      return clients.openWindow(targetUrl);
    })
  );
});

// Cloudflare Pages redirects /offline.html to /offline, and Chrome rejects a
// redirected response for a page load. Return a fresh copy without that flag.
async function offlinePage() {
  const saved = await caches.match('/offline.html');
  const body = saved ? await saved.blob() : 'ইন্টারনেট সংযোগ চালু করে রিফ্রেশ করুন।';
  return new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Only handle GET requests on our own origin. Everything else (Supabase API
  // calls, analytics, fonts, CDN scripts, POSTs, etc.) goes straight to the
  // network untouched.
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) {
    return;
  }

  // The paid course (/course1/) is never cached or intercepted: it needs the
  // network anyway (Supabase gate), and caching its ~13 MB of audio would bloat
  // the PWA cache and serve stale files after an update.
  if (new URL(request.url).pathname.indexOf('/course1') === 0) {
    return;
  }

  // Pages are never saved or served from cache, so nothing shows offline.
  // No answer in 10 seconds counts as offline.
  if (request.mode === 'navigate') {
    const timeout = new Promise((_, reject) => setTimeout(reject, 10000));
    event.respondWith(
      Promise.race([fetch(request, { cache: 'no-store' }), timeout])
        .catch(offlinePage)
    );
    return;
  }

  // Only the listed images and icons come from cache. Everything else uses the network.
  if (!PRECACHE_URLS.includes(new URL(request.url).pathname)) return;
  event.respondWith(caches.match(request).then((cached) => cached || fetch(request)));
});
