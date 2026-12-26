const assert = require("node:assert/strict");
const test = require("node:test");
require("./static/js/record_tools.js");
require("./static/js/assay_tools.js");
require("./static/js/layout_editor.js");
const {parse}=globalThis.LabAssayTools;
const {template,create}=globalThis.LabLayout;

test("named and portable templates carry fixed controls only and remain independently editable", () => {
  const saved={...create("strip8"),strips:"3",signal:3,rawFile:{data:"sensitive"},wells:{
    A1:{role:"sample",lot_id:22},B1:{role:"standard",concentration:0,signal:44},H3:{role:"blank",note:"old"},
  }};
  const clean=template(saved);
  assert.deepEqual(clean,{...create("strip8"),strips:3,wells:{B1:{role:"standard",concentration:0},H3:{role:"blank"}}});
  clean.wells.B1.concentration=111;
  assert.equal(saved.wells.B1.concentration,0);
  assert.throws(()=>template(saved,["strip8"],false),/孔位/);
  assert.throws(()=>template(saved,["lanes"]),/规格/);
  assert.throws(()=>template({...saved,strips:2}),/H3/);
  assert.throws(()=>template({...saved,strips:2.5}),/整数/);
  assert.throws(()=>template({...saved,wells:{A1:{role:"standard",concentration:NaN}}}),/浓度/);
});

test("plate paste reads 96 numeric positions and physical row/column labels without guessing", () => {
  const block=Array.from({length:8},(_,i)=>Array.from({length:12},(_,j)=>i*12+j).join("\t")).join("\r\n");
  const grid=parse("signals",block);
  assert.equal(grid.rows.length,96);
  assert.deepEqual(grid.rows[0],["A1","0"]);
  assert.deepEqual(grid.rows.at(-1),["H12","95"]);
  const partial=parse("signals","\t3\t5\t7\nB\t0\t\t1\nH\t0.2\t0.3\t0.4");
  assert.equal(partial.omitted,1);
  assert.equal(partial.changes.signalsText,"B3,0\nB7,1\nH3,0.2\nH5,0.3\nH7,0.4");
  assert.equal(parse("signals","Well\tOD\na01\t0.10\nB12\t1e-4").changes.signalsText,"A1,0.10\nB12,1e-4");
  assert.throws(()=>parse("signals","A01\t1\nA1\t0"),/重复/);
  assert.throws(()=>parse("signals","A1\t1\nB13\t0"),/孔位/);
  assert.throws(()=>parse("signals","A\t1\t2\nB\t0\t1"),/局部矩阵/);
  assert.throws(()=>parse("signals","\t2\t2\nA\t0\t1"),/重复/);
  assert.throws(()=>parse("signals","\t1\t2\nA\t0\tN/A"),/A2/);
});

test("ELISA and BCA paste does not drop invalid rows or implicitly replace numeric zero", () => {
  assert.equal(parse("standards","浓度\tOD\n0\t0\n0.5\t0.388").changes.standardsText,"0,0\n0.5,0.388");
  assert.equal(parse("elisa","Sample\tGroup\tSignal\nT01\tT\t0").changes.samplesText,"T01,T,0,1");
  assert.equal(parse("bca","批次\tOD\t稀释倍数\nP1\t0.32\t2").changes.samplesText,"P1,0.32,2");
  assert.throws(()=>parse("standards","0\t1\n0.5\t?"),/第 2 行/);
  assert.throws(()=>parse("bca","P1\t0.32\t0"),/稀释/);
  assert.throws(()=>parse("elisa","T01\t\t0.32\t1"),/分组/);
  assert.throws(()=>parse("elisa","T01\tT\t0.32\t1\tA1"),/5 列/);
  assert.throws(()=>parse("elisa","T,01\tT\t0.32"),/分隔符/);
});

test("animal series accepts wide and long formats and preserves all planned time columns", () => {
  const result=parse("series","个体\t分组\t0\t15\t30\nA\tT\t0\t1\t\nB\tC\t0.12\t0.45\t");
  assert.equal(result.changes.times,"0,15,30");
  assert.equal(result.omitted,2);
  assert.equal(result.changes.rowsText,"A,T,0,0\nA,T,15,1\nB,C,0,0.12\nB,C,15,0.45");
  assert.equal(parse("series","subject\tgroup\ttime\tvalue\nA\tT\t0\t1").changes.rowsText,"A,T,0,1");
  assert.throws(()=>parse("series","A\tT\t0\t0\nA\tC\t5\t1"),/分组/);
  assert.throws(()=>parse("series","A\tT\t0\t1\nA\tT\t0.0\t2"),/重复/);
  assert.throws(()=>parse("series","个体\t分组\t0\t0.0\nA\tT\t1\t2"),/重复/);
});

test("WB and roster paste reject ambiguous lane, missing reference and unknown groups", () => {
  assert.equal(parse("wb","泳道\t分组\t目的灰度\t内参灰度\n1\tC\t0\t3").changes.rowsText,"1,C,0,3");
  assert.throws(()=>parse("wb","1\tT\t20\t0"),/内参/);
  assert.throws(()=>parse("wb","1\tT\t20\t5\n1\tT\t10\t2"),/重复/);
  const groups=new Set(["T","C"]);
  assert.equal(parse("roster","编号\t分组\nA01\tT",groups).changes.samplesText,"A01,T");
  assert.throws(()=>parse("roster","A01\tG",groups),/分组/);
  assert.throws(()=>parse("roster","A01\tT\nA01\tC",groups),/重复/);
});

test("ELISA batch creation recognizes repeated readings even after reordering or renaming", () => {
  function file(name, values) {
    return {raw:{name},parsed:{format:"wells",signals:values.map(([well,signal])=>({well,signal}))}};
  }
  const plate = {
    plateName:"原板",signalsText:"A1,0\nA2,0.1",others:{second:{name:"Plate B",signalsText:"B1,0.9"}},
    pendingFiles:[
      file("原板.csv",[["C1",0.3],["C02",0.7]]),
      file("重排.csv",[["c2",0.70],["c1",0.3]]),
      file("误选.xlsx",[["A2",0.10],["A01",0]]),
      file("存档.csv",[["B1",0.9]]),
      file("Plate B.xlsx",[["A1",2],["A2",1]]),
      file("重复孔.csv",[["A1",2],["A01",3]]),
      {raw:{name:"标曲.csv"},parsed:{format:"standards",standards:[]}},
    ],
  };
  const initial=JSON.stringify(plate);
  const plan=LabAssayTools.planPlates(plate);
  assert.equal(plan[0].name,"原板 (2)");
  assert.equal(plan[0].signalsText,"C1,0.3\nC2,0.7");
  assert.match(plan[1].reason,/相同/); assert.match(plan[2].reason,/相同/); assert.match(plan[3].reason,/相同/);
  assert.equal(plan[4].name,"Plate B (2)");
  assert.match(plan[5].reason,/重复/); assert.match(plan[6].reason,/单独绑定/);
  assert.equal(JSON.stringify(plate),initial);
});
