const {test} = require("node:test");
const assert = require("node:assert/strict");
require("./static/js/record_tools.js");
require("./static/js/sample_import.js");
const {editable, inputData} = globalThis.LabSampleImport;

test("样本清单在预览、文本编辑之间保留前导零、引号和空白行", () => {
  const table = [["编号","分组","材料短码","量","个体编号"],["001","T","s","10",'个体 "X"'],
                 ["","","","",""],["002","C","p","10",""]];
  assert.deepEqual(inputData(editable(table)), {table});
});

test("Excel 的 TSV 直接解析，CSV 和末尾缺列交给服务端逐行核对", () => {
  const tsv = "样本编号\t数量\r\nT1\t20\r\nT2\t30\r\n";
  assert.deepEqual(inputData(tsv).table, [["样本编号","数量"],["T1","20"],["T2","30"]]);
  for (const csv of ["编号,量\nT1,20", "T1\tT\ts\t20\tmL\nT2\tC\ts\t40"]) {
    assert.deepEqual(inputData(csv), {csv});
  }
  assert.throws(() => inputData("1".repeat(2_000_001)), /过长/);
});
