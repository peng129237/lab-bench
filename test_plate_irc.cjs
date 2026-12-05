const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "static", "app.js"), "utf8");
const core = source.slice(0, source.indexOf('document.body.addEventListener("click"'));
const nodes = new Map();
const context = vm.createContext({ document: { querySelector: (key) => nodes.get(key) }, console });
const api = vm.runInContext(core + "\n({state, ircFields, expandPlateLines, moveIrcWell, inspectorFields, isPoolWell})", context);
api.state.project = { lots: [{id: 91, sample_id: 15, lot_code: "C07"}] };
const clone = (value) => JSON.parse(JSON.stringify(value));
function draft(settings) {
  return {
    ircLotId: "pooled", ircPoolName: " Batch 7 ", ircPlacement: "last",
    dilutions: ["10倍", " 20倍 ", "10倍"], blockOrder: "dilution",
    lines: [{lot_id: 91, sample_id: 15, label: "C07", group_name: "C"}],
    genes: [{gene: "Target", primer_id: 22}],
    wells: [], selected: null, ...settings,
  };
}
test("pool has no stock or biological sample and the batch label is kept", () => {
  assert.deepEqual(clone(api.ircFields(draft())), {lot_id: null, sample_id: null, role: "irc", label: "IRC · Batch 7", group_name: "IRC"});
  assert.equal(api.ircFields(draft({ircPoolName: " "})).label, "IRC · 混合样本");
  assert.equal(api.ircFields(draft({ircLotId: "91"})).sample_id, 15);
});
test("IRC can precede samples, follow all samples, or be left for manual wells", () => {
  const signature = (x) => clone(api.expandPlateLines(x)).map((v) => (v.role || "sample") + v.dilution);
  assert.deepEqual(signature(draft()), ["sample10倍", "sample20倍", "irc10倍", "irc20倍"]);
  assert.deepEqual(signature(draft({ircPlacement: "first"})), ["irc10倍", "sample10倍", "irc20倍", "sample20倍"]);
  assert.deepEqual(signature(draft({ircPlacement: "manual"})), ["sample10倍", "sample20倍"]);
  assert.deepEqual(signature(draft({ircPlacement: "first", blockOrder: "sample"})), ["irc10倍", "irc20倍", "sample10倍", "sample20倍"]);
});
test("manual IRC keeps its chosen gene and moves to H12 without shifting ordinary wells", () => {
  const d = draft({ircPlacement: "manual", selected: "A:1", wells: [{row:"A",col:2,label:"C07"}]});
  api.state.qpcrDraft = d;
  nodes.set("#insp-sample", {value:"irc-selected"});
  nodes.set("#insp-gene", {value:"Target"});
  nodes.set("#insp-dilution", {value:"20倍"});
  const well = clone(api.inspectorFields());
  assert.equal(well.gene, "Target");
  assert.equal(well.dilution, "20倍");
  assert.equal(well.primer_id, 22);
  assert.equal(api.isPoolWell(well), true);
  d.wells.push({row:"A", col:1, ...well, rep: 2});
  assert.throws(() => api.moveIrcWell(d, "A:1", "A:2"), /已有内容/);
  assert.throws(() => api.moveIrcWell(d, "A:1", "H:13"), /空孔/);
  api.moveIrcWell(d, "A:1", "H:12");
  assert.deepEqual(clone(d.wells), [{row:"A",col:2,label:"C07"}, {row:"H",col:12,...well,rep:2}]);
  assert.equal(d.selected,"H:12");
});