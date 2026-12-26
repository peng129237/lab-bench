const assert = require("node:assert/strict");
const test = require("node:test");
const {readFileSync} = require("node:fs");
const {runInNewContext} = require("node:vm");
const script = readFileSync(require.resolve("./static/js/assays.js"), "utf8");
const settle = () => new Promise(resolve => setImmediate(resolve));

// Exercise the same public form events, debounce and navigation hooks as the desktop.
async function session({draft=null, runs=[], fail=false}={}) {
  const item={id:7, kind:"elisa", runs};
  const state={project:{workflows:[item]}, workflowId:item.id, step:"elisa_plate"};
  const handlers={}, writes=[], timers=new Set();
  const form={addEventListener(type, fn){handlers[type]=fn;}, querySelectorAll:()=>[]};
  const field={
    id:"elisa-analyte", value:draft?.elisa?.analyte || "GLP-1",
    closest:selector=>selector==="#assay-form" ? form : null,
    matches:selector=>selector.includes("input[type=text]"),
  };
  const fields={"assay-form":form, "elisa-analyte":field};
  const context={
    window:{},
    document:{getElementById:id=>fields[id], querySelectorAll:()=>[]},
    setTimeout(fn){ timers.add(fn); return fn; },
    clearTimeout(fn){ timers.delete(fn); },
    LabAssayTools:{bindPaste(){}},
    LabBridge:{
      state, esc:String, main:()=>({}), toast(){},
      async api(method, path, body){
        assert.equal(path,"/api/workflows/7/draft");
        if (method==="GET") return {draft};
        assert.equal(method,"PUT");
        writes.push(body.draft);
        if (fail) { fail=false; throw Error("暂存失败"); }
      },
    },
  };
  runInNewContext(script,context);
  const assays=context.LabAssays;
  assays.render(item);
  await settle();
  assert.ok(handlers.input);
  return {
    assays, writes, timers,
    edit(value, type="input") { field.value=value; handlers[type]({target:field,type}); },
    async tick() { for(const fn of [...timers]) fn(); await settle(); },
  };
}

test("browsing an empty workflow, history or a saved draft never writes, even across steps", async () => {
  const draft={elisa:{analyte:"已有数据"}};
  for (const options of [{}, {draft}, {runs:[{step:"elisa_plate", calc:{draft}}]}]) {
    const {assays,writes,tick}=await session(options);
    assays.leave();
    assays.step("elisa_analysis");
    assays.step("elisa_plate");
    assays.leave();
    await tick();
    assert.equal(writes.length,0);
  }
});

test("leaving immediately flushes the latest edit exactly once", async () => {
  const {assays,writes,timers,edit,tick}=await session({draft:{elisa:{analyte:"旧值"}}});
  edit("第一次");
  edit("第二次");
  assert.equal(timers.size,1);
  assays.leave();
  assays.leave();
  assert.equal(timers.size,0);
  await tick();
  assert.deepEqual(writes.map(row=>row.elisa.analyte),["第二次"]);
});

test("blur and navigation do not write a second copy after an auto-save", async () => {
  const {assays,writes,edit,tick}=await session();
  edit("一次");
  await tick();
  edit("一次","change");
  assays.leave();
  await tick();
  assert.equal(writes.length,1);
});

test("failed auto-save stays pending and is retried on leave", async () => {
  const {assays,writes,edit,tick}=await session({fail:true});
  edit("待重试");
  await tick();
  assays.leave();
  await tick();
  assert.deepEqual(writes.map(row=>row.elisa.analyte),["待重试","待重试"]);
});

test("explicit save remains available on first open and forget cancels pending edits", async () => {
  const {assays,writes,edit,tick}=await session();
  await assays.saveDraft();
  assert.equal(writes.length,1);
  edit("已删除");
  assays.forget(7);
  assays.leave();
  await tick();
  assert.equal(writes.length,1);
});
