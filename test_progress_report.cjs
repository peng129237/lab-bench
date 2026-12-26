/* Offline Chrome integration. Only a synthetic in-memory ledger and a mock clipboard are used. */
"use strict";
const test = require("node:test");
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const os = require("node:os");
const asset = name => fs.readFileSync(path.join(__dirname, "static", name), "utf8");
const python = (code, input) => execFileSync(process.env.PYTHON || "python", ["-B", "-X", "utf8", "-c", code],
  {cwd:__dirname, input, encoding:"utf8", windowsHide:true});

function api(method, url, body = {}) {
  const match = /^\/api\/(progress|daily)\/(preview|export|board)$/.exec(url);
  assert(match && ["GET", "POST"].includes(method), url);
  return JSON.parse(python([
    "from test_progress_report import *", "import sys",
    "db=sample_db()", "db.execute('PRAGMA query_only=ON')",
    "try: print(json.dumps(request(db, **json.load(sys.stdin))))",
    "except ValueError as e: print(json.dumps({'error':str(e)}))",
    "finally: db.close()"
  ].join("\n"), JSON.stringify({method, body, service:match[1], action:match[2]})));
}

test("progress report in offline Chrome", {skip: !process.env.LABBENCH_BROWSER_TESTS && "set LABBENCH_BROWSER_TESTS=1 with Playwright and Chrome installed"}, async () => {
  const {chromium} = require("playwright");
  const reportDir = fs.mkdtempSync(path.join(os.tmpdir(),"labbench-report-"));
  const browser = await chromium.launch({channel:"chrome", headless:true,
    args:["--disable-background-networking", "--disable-component-update", "--no-first-run"]});
  try {
    const page = await browser.newPage({offline:true, locale:"zh-CN", viewport:{width:1440,height:960},
      acceptDownloads:true, reducedMotion:"reduce", serviceWorkers:"block"});
    page.setDefaultTimeout(6000);
    const faults = [];
    page.on("pageerror", e => faults.push(e.message));
    page.on("request", req => { if (/^https?:/.test(req.url())) faults.push(req.url()); });
    await page.exposeFunction("fixture", api);
    const index = asset("index.html");
    const sheets = [...index.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(m => m[1]);
    if (!sheets.includes("progress_report.css")) sheets.push("progress_report.css");
    const drawer = index.slice(index.indexOf('<div id="sheet"'), index.indexOf('<div id="toast"'));
    await page.setContent('<!doctype html><html class="desktop" lang="zh-CN" data-theme="graphite"><head><style>' +
      sheets.map(asset).join("\n") + '</style></head><body><button id="entry">工作台</button>' + drawer + '</body></html>');
    await page.evaluate(() => {
      const sheet = document.getElementById("sheet");
      window.LabBridge = {
        async api(method, url, body) {
          if (window.failNext) { window.failNext = false; throw Error("模拟读取失败"); }
          const res = await window.fixture(method, url, body);
          if (res.error) throw Error(res.error);
          if (window.extreme && res.items) {
            res.items[0].title = '</strong><img src=x onerror="alert(1)">' + "A".repeat(120);
            res.projects[0].title = "很长的项目".repeat(35);
          }
          return res;
        },
        esc(s) {
          return String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",
            '"':"&quot;","'":"&#39;"}[c]));
        },
        openSheet(html) {
          document.getElementById("sheet-body").innerHTML = html;
          sheet.hidden = false;
          sheet.classList.add("open");
        },
        closeSheet() { sheet.classList.remove("open"); sheet.hidden = true; },
        toast(text) { window.statusText = text; },
        openRecord(project, record) { window.source = ["record", project, record]; },
        openEvent(project, node) {
          window.source = [node.dataset.kind, project, Number(node.dataset.id), Number(node.dataset.run)];
        }
      };
      Object.defineProperty(navigator, "clipboard", {value:{
        async writeText(s) { if (window.noClipboard) throw Error("denied"); window.copied = s; }
      }});
    });
    for (const script of ["icons", "daily_board", "progress_report"]) {
      await page.addScriptTag({content:asset("js/" + script + ".js")});
    }

    const report = page.locator("#progress-report");
    const control = key => report.locator('[data-pr="' + key + '"]').first();
    const ready = () => page.waitForSelector('#progress-report:not([aria-busy])');
    const open = async id => { await page.evaluate(id => window.LabProgress.open(id), id); await ready(); };
    const period = async id => { await report.locator('[data-value="' + id + '"]').click(); await ready(); };
    const shot = async name => page.locator("#sheet-body").screenshot({
      path:path.join(reportDir, name + ".png"), animations:"disabled"});
    const layout = () => page.evaluate(() => {
      const nodes = document.querySelectorAll("#sheet-body, #progress-report, .pr-scroll, .pr-row, .pr-periods, footer");
      return [...nodes].filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.className || n.id);
    });
    const check = report.locator("[data-pr-index]");
    const select = report.locator("select");
    await open(1);
    assert.equal(await check.count(), 10);
    assert.equal(await select.inputValue(), "1");
    assert.deepEqual(await layout(), []);
    await shot("week-graphite");
    await control("fold").click();
    assert(!await check.first().isVisible());
    assert.equal(await report.locator(".pr-count").innerText(), "已选 10 项");
    await control("fold").click();
    await check.first().uncheck();
    assert(await report.locator("[data-pr-all]").evaluate(el => el.indeterminate));
    await report.locator("[data-pr-group]").last().uncheck();
    assert.equal(await report.locator(".pr-count").innerText(), "已选 3 项");
    await control("preview").click();
    const brief = await report.locator("textarea").inputValue();
    assert(brief.includes("本期进展（3 项）") && !brief.includes("待跟进") && !brief.includes("第一批"));
    await control("copy").click();
    await ready();
    assert.equal(await page.evaluate(() => window.copied), brief);
    const downloaded = page.waitForEvent("download");
    await control("export").click();
    const file = await downloaded;
    assert.equal(file.suggestedFilename(), "项目周报_2028-02-28_2028-03-05.xlsx");
    const dest = path.join(reportDir, "synthetic-selection.xlsx");
    await file.saveAs(dest);
    const text = python([
      "from test_progress_report import *", "import sys",
      "book=ZipFile(sys.stdin.read())", "sheet=ET.fromstring(book.read('xl/worksheets/sheet1.xml'))",
      "print(json.dumps([''.join(row.itertext()) for row in sheet.iter(NS+'row')]))"
    ].join("\n"), dest);
    assert.equal(JSON.parse(text).join("\n"), brief);
    await page.evaluate(() => { window.noClipboard = true; });
    await control("copy").click();
    await ready();
    assert((await report.locator(".pr-notice").innerText()).includes("Ctrl+C"));
    assert(await report.locator("textarea").evaluate(el => el.selectionEnd === el.value.length && !el.selectionStart));
    await control("preview").click();
    await report.locator("[data-pr-all]").check();
    await report.locator("[data-pr-all]").uncheck();
    assert(await control("export").isDisabled() && await control("copy").isDisabled());
    await report.locator("[data-pr-all]").check();
    await period("previous");
    assert.equal(await check.count(), 2);
    await period("last7");
    assert.equal(await report.locator(".pr-range").innerText(), "2028-02-25 至 2028-03-02");
    await period("custom");
    await report.locator('[name="start"]').fill("2028-03-05");
    assert(await control("copy").isDisabled());
    await report.locator('[type=submit]').click();
    assert((await report.innerText()).includes("结束日期不能早于"));
    await report.locator('[name="start"]').fill("2028-02-29");
    await report.locator('[name="end"]').fill("2028-02-29");
    await report.locator('[type=submit]').click();
    await ready();
    assert.equal(await check.count(), 2);
    await check.last().uncheck();
    await control("source").click();
    assert.deepEqual(await page.evaluate(() => window.source), ["workflow",1,5,2]);
    await open(1);
    assert.equal(await check.count(), 2);
    assert(!await check.last().isChecked());
    await report.locator('[data-pr="source"]').last().click();
    await page.waitForSelector('#daily-board:not([aria-busy]) [data-daily-date]');
    await page.waitForFunction(() => document.activeElement.matches("article.daily-row"));
    assert((await page.locator("article:focus").innerText()).includes("温控记录复核"));
    assert.equal(await page.locator("[data-daily-date]").inputValue(), "2028-02-29");
    await open(1);
    await period("week");
    await report.locator('[data-pr=source]').filter({hasText:"记录 #2"}).click();
    assert.deepEqual(await page.evaluate(() => window.source), ["record",1,2]);
    await open(1);
    await report.locator('.pr-row').filter({hasText:"核对冰箱温度记录"}).getByRole("button").click();
    await page.waitForSelector("[data-daily-closed][open] article:focus");
    await open(1);
    await select.selectOption("4");
    await ready();
    assert(await report.locator(".pr-empty").isVisible() && await control("copy").isDisabled());
    await page.evaluate(() => { document.documentElement.dataset.theme = "graphite-dark"; });
    await select.selectOption("");
    await ready();
    assert.equal(await check.count(), 13);
    await page.setViewportSize({width:1366,height:768});
    await control("fold").click();
    await shot("all-graphite-dark");
    await control("preview").click();
    assert.equal(await report.locator("textarea").evaluate(el => el.scrollTop), 0);
    await shot("preview-graphite-dark");
    await control("preview").click();
    await page.evaluate(() => { window.failNext = true; });
    await control("refresh").click();
    await ready();
    assert((await report.innerText()).includes("模拟读取失败") && await control("copy").isDisabled());
    await report.getByText("重试", {exact:true}).click();
    await ready();
    assert.equal(await check.count(), 13);
    await page.setViewportSize({width:390,height:844});
    await period("custom");
    assert.deepEqual(await layout(), []);
    await shot("custom-narrow");
    await page.evaluate(() => { window.extreme = true; });
    await control("refresh").click();
    await ready();
    assert.equal(await report.locator("img").count(), 0);
    assert.deepEqual(await layout(), []);
    await page.keyboard.press("Escape");
    assert(!await report.isVisible());
    assert.deepEqual(faults, []);
    console.log("PASS: date filters, projects, selection, preview, clipboard fallback, Excel, source navigation, retry, themes and narrow layout");
  } finally {
    await browser.close();
  }
});
