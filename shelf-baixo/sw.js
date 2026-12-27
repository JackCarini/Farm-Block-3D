/* Shelf Baixo — service worker: app shell em cache para uso 100% offline. */
const CACHE = "shelf-baixo-v20";
/* Leitor de etiqueta (Tesseract.js via CDN, baixado sob demanda na primeira
   leitura): cache próprio, sobrevive às atualizações do app para a leitura
   continuar funcionando offline. */
const OCR_CACHE = "shelf-baixo-ocr-v1";
const ASSETS = [
  ".",
  "index.html",
  "app.js",
  "manifest.webmanifest",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "icons/tirol-watermark.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== OCR_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const reqUrl = new URL(event.request.url);
  // Assets do leitor de etiqueta (CDN): cache-first, baixa uma vez só.
  if (reqUrl.hostname === "cdn.jsdelivr.net" && reqUrl.pathname.includes("tesseract")) {
    event.respondWith(
      caches.open(OCR_CACHE).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        const res = await fetch(event.request);
        if (res && (res.ok || res.type === "opaque")) cache.put(event.request, res.clone());
        return res;
      })
    );
    return;
  }
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      const network = fetch(event.request)
        .then((res) => {
          if (res && res.ok && new URL(event.request.url).origin === self.location.origin) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(event.request, copy));
          }
          return res;
        })
        .catch(() => cached);
      // Cache primeiro (abre instantâneo e offline); rede atualiza em segundo plano.
      return cached || network;
    })
  );
});

/* Toque na notificação: abre/foca o app. */
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) return client.focus();
      }
      return self.clients.openWindow(".");
    })
  );
});

/* Checagem em segundo plano (app instalado): shelf que caiu para ≤25%
   dispara notificação mesmo com o app fechado. */
function idbAll() {
  return new Promise((resolve) => {
    const req = indexedDB.open("shelf-baixo", 1);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("posicoes")) return resolve([]);
      const get = db.transaction("posicoes", "readonly").objectStore("posicoes").getAll();
      get.onsuccess = () => resolve(get.result || []);
      get.onerror = () => resolve([]);
    };
    req.onerror = () => resolve([]);
  });
}
function idbPut(rec) {
  return new Promise((resolve) => {
    const req = indexedDB.open("shelf-baixo", 1);
    req.onsuccess = () => {
      const put = req.result.transaction("posicoes", "readwrite").objectStore("posicoes").put(rec);
      put.onsuccess = () => resolve();
      put.onerror = () => resolve();
    };
    req.onerror = () => resolve();
  });
}
function shelfByDates(r) {
  if (!r.fabricacao || !r.validade) return r.shelf;
  const f = new Date(r.fabricacao + "T00:00:00");
  const v = new Date(r.validade + "T00:00:00");
  if (!(v > f)) return r.shelf;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.max(0, Math.min(100, Math.round(((v - today) / (v - f)) * 100)));
}
async function checkShelfInBackground() {
  const records = await idbAll();
  for (const r of records) {
    r.shelf = shelfByDates(r);
    if (r.shelf > 25 && r.alerted25) { r.alerted25 = false; await idbPut(r); }
    // vendido (e o antigo "retirado", pré-migração) não alerta: já saiu.
    if (r.status !== "vendido" && r.status !== "retirado" && !r.deleted && r.shelf <= 25 && !r.alerted25) {
      const body = [
        r.material ? `Material ${r.material}` : "",
        r.lote ? `Lote ${r.lote}` : "",
        `Shelf ${r.shelf}%`,
      ].filter(Boolean).join(" · ");
      await self.registration.showNotification(`🔴 Shelf baixo: ${r.posicao}`, {
        body, tag: `shelf-${r.id}`, icon: "icons/icon-192.png",
        badge: "icons/icon-192.png", vibrate: [200, 100, 200], renotify: true,
      });
      r.alerted25 = true;
      await idbPut(r);
    }
  }
}
self.addEventListener("periodicsync", (event) => {
  if (event.tag === "shelf-check") event.waitUntil(checkShelfInBackground());
});
