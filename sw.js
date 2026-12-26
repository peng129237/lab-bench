/* Only the application shell is cached. No dynamic or runtime request is stored. */
"use strict";
const RELEASE = "2.3.0";
const REVISION = "a5d40ad10ebeec8af453";
const INTEGRITY = {"./apple-touch-icon.png": "sha256-q60tDTdGGWU8fW9gt1i+ahcbw64WTKPkglDP/WufKJs=", "./icon-192.png": "sha256-86RBrmuaLefSl//lK5npFyLfYMAVGBQ7/G7vA+85wlY=", "./icon-512.png": "sha256-wradozsEyCRSZ6HpHjUzHio/vP31tpJmlpQnp3SXkOQ=", "./icon-maskable.png": "sha256-RphhEzwC9UmDk7Z4hazbZgN6q6UKUBZ9p+8D454g4Fc=", "./icons.js": "sha256-cB1Fhe11oN4Gi+vsFzf2CpVKSGSDS+8NRq8fKdBFiAQ=", "./index.html": "sha256-phsbW8qylLpA/kLog2uFrP5+E1mG2U/tOJIdL7fDbas=", "./manifest.webmanifest": "sha256-784+FYiHFq3ivHlpss3tU+71eafwH7SxR48HiZ+/330=", "./math_tools.css": "sha256-GCgYGrscqNZhu+cvNLbLk0lksvwFVUGE3c3wz7v2NoM=", "./math_tools.js": "sha256-9egvhoC7L1i0pWfaCbg2HoAxYLvaksLe9EviTrncSFk=", "./mobile.css": "sha256-npDisDEzttMnLxSwrtbvEFiOzokqK5rgxJNcL3Ni7aM=", "./mobile.js": "sha256-5iZw7Mr3tk/b7zvlKVBFgfSfnTw6LSiN+FYhA7pqMLc=", "./record_tools.js": "sha256-GEyTv8MhXkc8Qo99eJHtk8aq8GAZBgV364FmA6AP7Yk=", "./transfer.css": "sha256-dkOIbYTcIHXtpXpOpqJVcZS5kqgaOv6fHsMs9N7T84w=", "./transfer.js": "sha256-BHypfeoFelGHrERxO/qIaRYKqSGWbZd3rfrgC7/AfJA=", "./vault.js": "sha256-SecJxg3aMmDK+GsPW/R+IAxgwcwoX4/8aVJmo51/y98=", "./vendor/jsQR-LICENSE.txt": "sha256-xllut76FgcGL5zbIRvuRc7aezPbvlMUTWJPsVr2Sugg=", "./vendor/jsQR.js": "sha256-vEDIoVGWI2sjFNsIVvcsoLSZgM1UE7jIUqc0n1/uCFk=", "./vendor/qrcode-LICENSE.txt": "sha256-rcd4m2Tnbt83ZfCCgOMUVJoik/2rdq0+L4UJLynpo5s=", "./vendor/qrcode.js": "sha256-eeyG+ChWAFsciHkFz8z8++w4Icphx/1alS+qX3ePeRw="}; // build_mobile.py embeds per-file SRI for the standalone site.
const SHELL = [
  "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png",
  "./apple-touch-icon.png", "./icon-maskable.png",
  "./mobile.css", "./transfer.css", "./math_tools.css",
  "./vendor/qrcode.js", "./vendor/jsQR.js",
  "./vendor/qrcode-LICENSE.txt", "./vendor/jsQR-LICENSE.txt",
  "./icons.js", "./record_tools.js",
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
