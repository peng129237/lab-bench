// Run mobile.js unmodified with in-memory storage and a controllable camera.
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "static/mobile/mobile.js"), "utf8");
const flush = () => new Promise(resolve => setImmediate(resolve));
const jpeg = "/9j/AAAA";

async function phone() {
  const handlers = {}, elements = {};
  let disk = null, suspended = null, now = Date.now(), decode, serial = 0;
  const el = id => elements[id] ||= {
    id, dataset: {}, style: {}, classList: {toggle() {}},
    focus() {}, replaceChildren() {},
    addEventListener(name, fn) { handlers[id + "-" + name] = fn; },
    querySelector: () => el("save-button")
  };
  const document = {
    body: el("body"), documentElement: el("html"), getElementById: el,
    querySelector: () => el("meta"), querySelectorAll: () => [],
    addEventListener(name, fn) { handlers[name] = fn; },
    createElement: () => ({
      getContext: () => ({fillRect() {}, drawImage() {}}),
      toDataURL: () => "data:image/jpeg;base64," + jpeg
    })
  };
  const vault = {
    protected: true,
    async load() { this.locked = false; return structuredClone(suspended || disk); },
    async save(data) { disk = structuredClone(data); },
    async suspend(data) { this.locked = true; suspended = structuredClone(data); },
    async clear() { disk = suspended = null; }
  };
  const ctx = {
    document, navigator: {onLine: false}, matchMedia: () => ({matches: false}),
    location: {protocol: "https:", reload() {}}, history: {replaceState() {}, pushState() {}},
    LabVault: vault, LabIcons: {icon: () => ""}, LabTransfer: {hex: () => String(++serial)},
    Date: class extends Date { static now() { return now; } },
    URL: {createObjectURL: () => "blob:test", revokeObjectURL() {}},
    Image: class {
      naturalWidth = 80;
      naturalHeight = 80;
      decode() { return new Promise((resolve, reject) => { decode = {resolve, reject}; }); }
    },
    confirm: () => true, scrollTo() {}, addEventListener() {},
    setTimeout: () => 1, clearTimeout() {}, setInterval() {}
  };
  ctx.self = ctx.top = ctx.window = ctx;
  vm.runInNewContext(source, ctx, {filename: "mobile.js"});
  await flush();
  function click(action, eventId) {
    const dataset = action.startsWith("/") ? {jump: action.slice(1)} : {do: action};
    const button = {dataset, closest: () => eventId ? {dataset: {event: eventId}} : null};
    handlers["pocket-click"]({target: {closest: () => button}});
  }
  function type(text) {
    el("body-text").value = text;
    el("note-day").value = "2026-12-26";
    el("note-time").value = "08:40";
    handlers["page-input"]({target: el("body-text")});
  }
  function attach() {
    const done = handlers["page-change"]({
      target: {id: "camera", dataset: {}, files: [{size: 100, type: "image/jpeg"}]}
    });
    return {...decode, done};
  }
  function hide(hidden, elapsed = 0) {
    now += elapsed;
    document.hidden = hidden;
    return handlers.visibilitychange();
  }
  click("note");
  type("sample");
  return {click, type, attach, hide, el, ctx, disk: () => disk, suspended: () => suspended};
}

test("return after five minutes conceals the page before waiting for the camera", async () => {
  const p = await phone(), shot = p.attach();
  await p.hide(true);
  const lock = p.hide(false, 301000);
  assert.equal(p.el("body").style.visibility, "hidden");
  assert.equal(p.suspended(), null);
  shot.resolve();
  await Promise.all([shot.done, lock]);
  assert.equal(p.suspended().draft.photo, jpeg);
  assert.equal(p.disk().draft.photo, jpeg);
  assert.equal(p.disk().draft.text, "sample");
  p.click("unlock");
  await flush();
  assert.match(p.el("page").innerHTML, /data:image\/jpeg;base64,\/9j\/AAAA/);
});

test("lock defers a decode error until unlock and keeps the previous photo", async () => {
  const p = await phone(), first = p.attach();
  first.resolve();
  await first.done;
  const retry = p.attach();
  p.click("lock");
  retry.reject(new Error("bad image"));
  await retry.done;
  await flush();
  assert.equal(p.suspended().draft.photo, jpeg);
  p.click("unlock");
  await flush();
  assert.equal(p.el("notice").hidden, false);
  assert.match(p.el("notice").textContent, /无法读取照片/);
});

test("a failed background decode is reported when the app is visible again", async () => {
  const p = await phone(), shot = p.attach();
  await p.hide(true);
  shot.reject(new Error("bad image"));
  await shot.done;
  assert.equal(p.el("notice").textContent, undefined);
  await p.hide(false, 60000);
  assert.equal(p.suspended(), null);
  assert.match(p.el("notice").textContent, /无法读取照片/);
  assert.equal(p.disk().draft.text, "sample");
});

test("declining to discard a photo-only draft preserves the pending attachment", async () => {
  const p = await phone();
  p.type("");
  p.ctx.confirm = () => false;
  const shot = p.attach();
  p.click("reset-note");
  shot.resolve();
  await shot.done;
  assert.equal(p.disk().draft.photo, jpeg);
});

test("switching tabs keeps the pending draft and blocks premature save", async () => {
  const p = await phone(), shot = p.attach();
  p.click("save-note");
  p.click("/home");
  shot.resolve();
  await shot.done;
  assert.equal(p.disk().page, "home");
  assert.equal(p.disk().notes.length, 0);
  assert.equal(p.disk().draft.photo, jpeg);
  p.click("/notes");
  p.click("save-note");
  assert.equal(p.disk().notes[0].photo, jpeg);
});

test("an abandoned photo cannot replace or unblock another draft's pending photo", async () => {
  const p = await phone(), old = p.attach();
  p.click("reset-note");
  p.type("next");
  const next = p.attach();
  old.resolve();
  await old.done;
  p.click("save-note");
  assert.equal(p.disk().notes.length, 0);
  next.reject(new Error("bad image"));
  await next.done;
  assert.equal(p.disk().draft.text, "next");
  assert.equal(p.disk().draft.photo, "");
});

test("replacing with an edit, removing a photo or clearing cancels late writes", async () => {
  const p = await phone();
  p.click("save-note");
  const old = p.attach();
  p.click("edit-note", p.disk().notes[0].id);
  old.resolve();
  await old.done;
  assert.equal(p.disk().draft.photo, "");
  const first = p.attach();
  first.resolve();
  await first.done;
  const replacement = p.attach();
  p.click("unphoto");
  replacement.resolve();
  await replacement.done;
  assert.equal(p.disk().draft.photo, "");
  const last = p.attach();
  p.click("clear");
  last.resolve();
  await last.done;
  assert.equal(p.disk(), null);
});
