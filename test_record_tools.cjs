const test = require("node:test");
const assert = require("node:assert/strict");
require("./static/js/record_tools.js");
const {durationMs,formatDuration,repeatPlan,parseSteps,parseTable,mergeTable} = globalThis.LabRecordTools;

test("step timers require one clear duration between a second and one day", () => {
  const valid = {
    "等待 30 秒":30, "静置１分钟３０秒":90, "计时 1.5 h":5400,
    "等待 37℃5min":300, "计时 10 minutes":600, "提示 1h30min20s":5420,
    "1 小时 3 分 4 秒":3784, "1 sec":1, "24小时":86400, "等待 2.5 MIN":150,
  };
  for (const [text, seconds] of Object.entries(valid)) assert.equal(durationMs(text), seconds * 1000, text);
  for (const text of ["", "0 s", "25 h", "1 mL", "100 rpm", "100 ms", "2 h 或 1 h",
    "5~10分钟", "5 分钟至 10 分钟", "5–10 min", "10 min×3", "≥30 秒", "1.25 sec",
    "2min/次", "3 x 15 s", "1:30s", "A20S", "2 hours 90 mins", "1h 1h", "1小时后再等30秒",
    "5 min 后再等 10 min", "至少 10 min", "速度 2 mL/5 min", "10 min 以上", "持续约 5 分钟"]) {
    assert.equal(durationMs(text), null, text);
  }
  assert.equal(formatDuration(90000),"1 分 30 秒");
  assert.equal(formatDuration(3600000),"1 小时");
  assert.equal(formatDuration(null),"");
});

test("repeat creates a fresh plan with no sample, attachment, result, or SOP link", () => {
  const src = {kind:"histology",title:"旧名",record_date:"2020-01-02",status:"已完成",steps:[{text:"步骤",done:true}],
    objective:"目的",protocol:"方案",tags:"标签",sop_ref:"旧版",sop_id:2,conclusion:"旧结论",
    results:"旧结果",results_table:{columns:["编号","结果"],rows:[["001","0.3"]]},
    inputs:[{lot_id:1}],reagents:[{reagent_id:1}],attachments:["旧文件"],id:42};
  const fresh = repeatPlan(src,"新名","2026-12-01");
  assert.deepEqual(fresh, {kind:"histology",title:"新名",record_date:"2026-12-01",status:"计划中",steps:[{text:"步骤",done:false}],
    objective:"目的",protocol:"方案",tags:"标签",conclusion:"",results:"",results_table:{columns:["编号","结果"],rows:[]},
    inputs:[],reagents:[],attachments:[]});
  fresh.results_table.columns[0] = "修改";
  assert.equal(src.results_table.columns[0],"编号");
  assert.equal(src.steps[0].done,true);
  assert.throws(()=>repeatPlan(src," ","2026-12-01"),/标题/);
});

test("Excel paste preserves text, quotation, empty and zero values", () => {
  const grid=parseTable('\uFEFF编号\t结果\t备注\r\n001\t0\t"引用""文本"""\r\n002\t1E-6\t\r\n');
  assert.deepEqual(grid,[["编号","结果","备注"],["001","0",'引用"文本"'],["002","1E-6",""]]);
  const existing={columns:grid[0],rows:[["000","2",""]]}; const original=JSON.stringify(existing);
  assert.deepEqual(mergeTable(existing,grid,true,false),{columns:grid[0],rows:[existing.rows[0],...grid.slice(1)],added:2});
  assert.deepEqual(mergeTable(existing,grid,true,true).rows,grid.slice(1));
  assert.equal(JSON.stringify(existing), original);
  assert.deepEqual(parseTable('A\t"B\tC"\nD\tE'),[["A","B\tC"],["D","E"]]);
  assert.deepEqual(parseSteps(" 操作一\r\n\r\n 2. 保留原编号\n"),["操作一","2. 保留原编号"]);
});

test("unsafe column mismatches and multiline or oversized paste fail before mutation", () => {
  const source={columns:["编号","结果"],rows:[["A","B"]]};
  assert.throws(()=>mergeTable(source,[["A"]],false,false),/原表/);
  assert.throws(()=>mergeTable(source,[["结果","编号"],["B","A"]],true,false),/列名/);
  assert.throws(()=>mergeTable(source,[["编号","结果"]],true,false),/没有数据/);
  assert.throws(()=>parseTable("A\tB\nC"),/列数/);
  assert.throws(()=>parseTable('A\t"多\n行"'),/换行/);
  assert.throws(()=>parseTable("\t\n"),/粘贴/);
  assert.throws(()=>parseTable("A\t".repeat(256)+"A"),/256/);
  assert.throws(()=>parseSteps(" \n"),/步骤/);
});
