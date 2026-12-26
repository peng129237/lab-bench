/* Only the application shell is cached. No dynamic or runtime request is stored. */
"use strict";
const RELEASE = "2.3.0";
const REVISION = "source";
const INTEGRITY = null; // build_mobile.py embeds per-file SRI for the standalone site.
const SHELL = [
  "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png",
  "./apple-touch-icon.png", "./icon-maskable.png",
  "./mobile.css", "./transfer.css", "./math_tools.css",
  "./vendor/qrcode.js", "./vendor/jsQR.js",
  "./vendor/qrcode-LICENSE.txt", "./vendor/jsQR-LICENSE.txt",
  "../js/icons.js", "../js/record_tools.js",
  "./transfer.js", "./math_tools.js", "./vault.js", "./mobile.js"
];
const scope = self.registration.scope;
if (scope !== new URL("./", self.location.href).href) throw Error("Unexpected LabBench scope");
const prefix = "labbench.mobile:" + encodeURIComponent(scope) + ":";
const version = prefix + RELEASE + "-" + REVISION;
const absolute = path => new URL(path, scope).href;
const allowed = new Set(SHELL.map(absolute));

self.addEventListener("install", event => {
  // A partial or mixed deployment must not replace a working version.
  // Let active pages finish normally before switching to the next version.
  event.waitUntil((async () => {
    const cache = await caches.open(version);
    await cache.addAll(SHELL.map(path => new Request(absolute(path), {
      method:"GET", mode:"same-origin", credentials:"omit", redirect:"error",
      cache:"reload", integrity:INTEGRITY ? INTEGRITY[path] : ""
    })));
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter(name => name.startsWith(prefix) && name !== version);
    await Promise.all(old.map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || request.headers.has("range")) return;
  const url = request.url === scope ? absolute("./index.html") : request.url;
  if (!allowed.has(url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(version);
    const stored = await cache.match(url);
    return stored || fetch(request);
  })());
});
