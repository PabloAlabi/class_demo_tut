/* Keeps a copy of the app on the device, so it opens without a connection. Lessons are not kept here:
   see lessons.js. All files are updated together, so a half-finished download can never mix two versions. */
const FILES = ['./', 'accounts.js', 'pictures.js', 'lessons.js', 'schools.js', 'vendor/supabase.js'];   // everything the app needs to open
const WAIT = 2500;   // on a slow connection, open the copy we have and use the new version next time
const at = (file) => new URL(file, self.registration.scope).href;

let downloading = null;
const download = () => (downloading ||= (async () => {
  const files = await Promise.all(FILES.map(async (file) => {
    const r = await fetch(at(file), { cache: 'no-cache' });
    if (!r.ok || r.redirected) throw new Error(`${file}: ${r.status}`);
    return [file, r];
  }));
  await caches.delete('next');
  const next = await caches.open('next');
  await Promise.all(files.map(([file, r]) => next.put(at(file), r)));
  await next.put(at('complete'), new Response(''));
})().finally(() => { downloading = null; }));

async function useNewest() {
  const next = await caches.open('next');
  if (!await next.match(at('complete'))) return;
  const app = await caches.open('app');
  await Promise.all(FILES.map(async (file) => app.put(at(file), await next.match(at(file)))));
  await caches.delete('next');
}

self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(download().then(useNewest)); });
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url), page = url.origin + url.pathname;
  if (e.request.method === 'GET' && page.startsWith(at('logos/'))) {   // accounts.js keeps the school's logo in this cache
    e.respondWith((async () => (await (await caches.open('logos')).match(page)) || fetch(e.request))());
    return;
  }
  if (e.request.method !== 'GET' || !FILES.some((file) => at(file) === page)) return;   // sign-in and lessons go straight to the school
  if (e.request.mode === 'navigate') {
    const update = download().catch(() => { /* no connection: the copy will do */ });
    e.waitUntil(update);
    e.respondWith((async () => {
      await Promise.race([update, new Promise((done) => setTimeout(done, WAIT))]);
      await useNewest();
      return (await (await caches.open('app')).match(page)) || fetch(e.request);
    })());
  } else e.respondWith((async () => (await (await caches.open('app')).match(page)) || fetch(e.request))());
});
