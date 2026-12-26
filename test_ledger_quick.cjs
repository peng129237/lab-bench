const {test} = require("node:test");
const assert = require("node:assert/strict");
require("./static/js/ledger_quick.js");
const {match, number, sheetText} = globalThis.LabLedgerQuick;

test("台账多词查询限定同一瓶，兼容全角字符与直接定位", () => {
  const item = {id: 22, name: "示例试剂", catalog_no: "AB-24", brand: "Nature Lab",
    bottle_refs: [{id: 10, lot: "M-1", location: "甲架"}, {id: 11, lot: "M-2", location: "乙架"}]};
  assert.ok(match(item, "Ｎａｔｕｒｅ 示例 ab-24").matched);
  assert.ok(match(item, "#22").matched);
  assert.ok(!match(item, "#2").matched);
  assert.ok(!match(item, "甲架 M-2").matched);
  assert.deepEqual(match(item, "m-2 乙架 Nature").bottles, [item.bottle_refs[1]]);
});

test("库存和补货差额能保留小数，不展示浮点尾差", () => {
  const order = sheetText([{name: "微量", stock_qty: .002, min_qty: .003, stock_unit: "mL"},
    {name: "溶液", stock_qty: .1, min_qty: .3, stock_unit: "mL"}]);
  assert.equal(number(0.000014), "0.000014");
  assert.equal(number(0), "0");
  assert.equal(number(null), "—");
  assert.match(order, /\t0.002\t0.003\t0.001\tmL\t/);
  assert.match(order, /\t0.1\t0.3\t0.2\tmL\t/);
});

test("CSV 及复制到 Excel 都阻止公式和跨列注入", () => {
  const data = [{name: '  =1+2', lot: '\t+3', catalog_no:'@x', supplier: 'A",B\r\n=5', location: '－2'}];
  const lines = sheetText(data).split("\r\n");
  assert.equal(lines.length,2);
  const cells = lines[1].split("\t");
  assert.equal(cells.length,12);
  for(const i of [0,2,4,9]) assert.ok(cells[i].startsWith("'"));
  assert.ok(sheetText(data, true).includes('"A"",B  =5"'));
});
