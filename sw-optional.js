/* ─────────────────────────────────────────────────────────────────────────────
 * OPCIONÁLIS — alapból NINCS használatban.
 *
 * Az app szándékosan egyetlen index.html, ezért az offline mód ki van kapcsolva.
 * Ha később mégis kell:
 *   1. nevezd át ezt a fájlt `sw.js`-re, és tedd az index.html mellé
 *   2. az index.html-ben állítsd `ENABLE_SW=true`-ra
 * Több változtatás nem kell.
 *
 * Miért nem lehet ezt az index.html-be ágyazni: a Service Worker spec szerint a
 * script URL sémájának http vagy https-nek kell lennie. A korábbi kód egy blob:
 * URL-ről próbálta regisztrálni, amit minden böngésző visszautasít — ezért nem
 * működött soha az offline mód.
 * ───────────────────────────────────────────────────────────────────────────── */

const CACHE = 'vipach-v9';
const FONT_CACHE = 'vipach-fonts-v1';

// Az app egyetlen fájl, tehát a gyökér elég. A betűtípusok külön cache-be mennek,
// mert cross-origin kérések és nem szabad őket a verzióváltáskor eldobni.
const ASSETS = ['./', './index.html'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.allSettled(ASSETS.map((a) => c.add(a))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE && k !== FONT_CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = e.request.url;

  // Google Fonts: külön, tartós cache. Ezek ritkán változnak, és offline
  // enélkül a feliratok a tartalék betűkészletre esnének vissza.
  if (url.includes('fonts.googleapis.com') || url.includes('fonts.gstatic.com')) {
    e.respondWith(
      caches.open(FONT_CACHE).then((cache) =>
        cache.match(e.request).then((hit) =>
          hit || fetch(e.request, { mode: 'cors', credentials: 'omit' })
            .then((res) => {
              if (res && res.status === 200) cache.put(e.request, res.clone());
              return res;
            })
            .catch(() => hit || new Response('', { status: 408 }))
        )
      )
    );
    return;
  }

  // A látogatásszámláló sosem mehet cache-ből, és offline se akadjon el.
  if (url.includes('api.counterapi.dev')) {
    e.respondWith(fetch(e.request).catch(() => new Response('{}', {
      status: 200, headers: { 'Content-Type': 'application/json' }
    })));
    return;
  }

  // Navigáció: hálózat először, hogy frissítés után ne ragadjon be a régi
  // verzió; ha nincs hálózat, a cache-elt app indul.
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('./', copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('./').then((hit) => hit || caches.match('./index.html')))
    );
    return;
  }

  // Minden más: cache-first, háttérben frissítve.
  e.respondWith(
    caches.match(e.request).then((hit) => {
      const fresh = fetch(e.request).then((r) => {
        if (r.ok) {
          const copy = r.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        }
        return r;
      }).catch(() => hit);
      return hit || fresh;
    })
  );
});
