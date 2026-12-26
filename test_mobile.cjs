"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {webcrypto} = require("node:crypto");
if (!globalThis.crypto) globalThis.crypto = webcrypto;
require("./static/mobile/transfer.js");
const transfer = globalThis.LabTransfer;
const {day, time, padTime, remaining, ordered, matchTube, queryList, progressList, replacePack} =
  require("./static/mobile/mobile.js");
const {payload} = require("./static/js/tube_labels.js");

const stamp = "2028-02-29T12:34:00+08:00";
const project = {id:7, title:"示例 A", ref:"a".repeat(24)};
function pack() {
  return {
    schema:1, kind:"pack", created:stamp, project:{...project},
    plates:[{id:11, day:"2028-02-29", title:"第一板", orientation:"strip8", workflow:"示例",
      wells:[["A10","001","T1","", "sample", 1],["B2","002","T2","", "sample", 2]]}],
    sops:[{title:"示例步骤",version:2,status:"已发布",protocol:"",steps:["核对编号","归档"]}],
    lots:[
      {id:1,code:"A-01",sample:"001",location:"东侧",material:"示例",box_id:6,box:"盒A",rows:8,cols:12,pos:"B2"},
      {id:2,code:"A-010",sample:"002",location:"西侧",material:"示例",box_id:6,box:"盒A",rows:8,cols:12,pos:"B12"},
      {id:3,code:"冻存管 #3/%:α",sample:"001",location:"仓库",material:"质检"},
    ],
    reagents:[{id:4,name:"试剂 A",lot:"Q001",storage:"区域 3",stock_qty:0,stock_unit:"mL"}],
    tasks:[{id:"b".repeat(32),title:"整理台账",date:"2028-02-29",start:"12:00",end:"13:00",status:"可用"}],
  };
}
const notes = (text="样本编号 001\n待交接") => ({
  schema:1,kind:"notes",
  events:[{id:"c".repeat(32),date:"2028-02-29",time:"12:35",text,context:"示例 A · 已核对",ref:project.ref,photo:""}],
});

test("encrypted desktop packs and return notes support formatted codes and Unicode", async () => {
  for (const input of [pack(), notes()]) {
    const {code, text} = await transfer.seal(input);
    const shown = transfer.formatCode(code);
    assert.match(shown, /^(?:[A-Z2-9]{4}-){3}[A-Z2-9]{4}$/);
    assert.match(text, /^LBP1\.[\w-]+$/);
    assert.deepEqual(await transfer.unseal(" \n" + text + "\r\n", shown.toLowerCase(), input.kind), input);
  }
});

test("wrong passphrase, wrong kind, corrupt and incomplete files stop before import", async () => {
  const {code, text} = await transfer.seal(pack(), "AAAA-BBBB-CCCC-DDDD");
  await assert.rejects(transfer.unseal(text,"AAAA-BBBB-CCCC-EEEE","pack"), /口令/);
  await assert.rejects(transfer.unseal(text,"123","pack"), /16 位/);
  await assert.rejects(transfer.unseal(text,code,"notes"), /速记回传包/);
  await assert.rejects(transfer.unseal(text.slice(0,-8),code,"pack"), /损坏|格式不完整/);
  await assert.rejects(transfer.unseal("LBP1.",code,"pack"), /无法识别/);
  await assert.rejects(transfer.unseal(text+"!",code,"pack"), /无法识别/);
  assert.deepEqual(await transfer.unseal(text,code,"pack"),pack());
});

test("out-of-order repeated QR frames report missing positions until assembly is complete", async () => {
  const input = pack();
  const {code, text} = await transfer.seal(input);
  const frames = transfer.frames(text);
  assert.ok(frames.length>=3 && frames.length<=12);
  const read = transfer.collector();
  const last = read(frames.at(-1));
  assert.equal(last.received,1);
  assert.equal(last.total,frames.length);
  assert.deepEqual(read(frames.at(-1)),last);
  let state = last;
  for (let i=frames.length-2;i>0;i--) state=read(frames[i]);
  assert.equal(state.text,null);
  assert.deepEqual(state.missing,[1]);
  const complete = read(frames[0]);
  assert.deepEqual(complete.missing,[]);
  assert.equal(complete.text,text);
  assert.deepEqual(await transfer.unseal(complete.text, code, "pack"),input);
});

test("mixed QR sets, incomplete fragments and non-transport labels do not corrupt the active set", async () => {
  const {text} = await transfer.seal(pack());
  const frames = transfer.frames(text), read = transfer.collector();
  read(frames[0]);
  const other = frames[1].replace(/^LBQ1:([0-9a-f])/, (_,first)=>"LBQ1:"+(first==="0"?"1":"0"));
  assert.throws(()=>read(other), /同一组/);
  assert.throws(()=>read(frames[0].slice(0,-3)), /资料码不完整/);
  assert.throws(()=>read("LB1:LOT:7:1:A-01"), /资料码/);
  assert.equal(frames.slice(1).map(read).at(-1).text,text);
});

test("large encrypted archives still transfer by file without unbounded QR playback", async () => {
  const input = notes(transfer.hex(3500));
  const {code,text} = await transfer.seal(input);
  assert.deepEqual(transfer.frames(text),[]);
  assert.deepEqual(await transfer.unseal(text,code,"notes"),input);
});

test("reject unsupported schemas, empty choices, duplicate or invalid wells and bad dimensions", () => {
  const p=pack();
  const check = value => transfer.validate(value,"pack");
  assert.throws(()=>check({...p,schema:2}), /版本/);
  assert.throws(()=>check({...p,lots:[],tasks:[],reagents:[],sops:[],plates:[]}), /没有内容/);
  assert.throws(()=>check({...p,created:"not-a-date"}));
  assert.throws(()=>check({...p,project:{...project,ref:""}}));
  for (const wells of [[["A1"],["A1"]],[["A0"]],[["I1"]],[["B13"]],[]]) {
    assert.throws(()=>check({...p,plates:[{...p.plates[0],wells}]}));
  }
  assert.throws(()=>check({...p,lots:[{...p.lots[0],cols:17}]}));
  assert.throws(()=>check({...p,sops:[{...p.sops[0],steps:[null]}]}));
  assert.throws(()=>transfer.validate({...notes(),events:[]},"notes"));
  assert.throws(()=>transfer.validate({...notes(),events:[{...notes().events[0],photo:"invalid"}]},"notes"));
});

test("local date and clock preserve midnight, leap dates and minute precision", () => {
  const start = new Date(2028,1,29,0,2,59);
  assert.equal(day(start),"2028-02-29");
  assert.equal(time(start),"00:02");
  const end = new Date(2028,11,31,23,59);
  assert.equal(time(end),"23:59");
  end.setMinutes(end.getMinutes()+1);
  assert.equal(day(end),"2029-01-01");
  assert.equal(time(end),"00:00");
});

test("timers use absolute deadlines, preserve pauses and round partial seconds up", () => {
  const running = {left:120000,end:200000};
  assert.equal(remaining(running,80000),120000);
  assert.equal(remaining(running,199999),1);
  assert.equal(remaining(running,345000),0);
  const paused={end:null,left:14321};
  assert.equal(remaining(paused,345000),14321);
  for (const [ms,label] of [[-1,"00:00"],[0,"00:00"],[1,"00:01"],[60001,"01:01"],
                             [3599999,"01:00:00"],[3661000,"01:01:01"],[86400000,"24:00:00"]]) {
    assert.equal(padTime(ms),label);
  }
});

test("well order follows row or column numerically without editing the source snapshot", () => {
  const cells = ["H12","A10","A2","H1","B2","A1"].map(pos=>[pos,"标签 "+pos]);
  const original=structuredClone(cells);
  assert.deepEqual(ordered(cells,"row").map(w=>w[0]),["A1","A2","A10","B2","H1","H12"]);
  assert.deepEqual(ordered(cells,"col").map(w=>w[0]),["A1","H1","A2","B2","A10","H12"]);
  assert.deepEqual(cells,original);
  assert.deepEqual(ordered([],"col"),[]);
});

test("printed desktop QR labels require the same project, lot ID and encoded lot code", () => {
  const p=pack();
  const original={...p.lots[2],project_id:p.project.id};
  const code=payload(original);
  assert.equal(matchTube(p,code),original.id);
  assert.throws(()=>matchTube(null,code),/项目/);
  assert.throws(()=>matchTube(p,payload({...original,project_id:8})),/项目/);
  assert.throws(()=>matchTube(p,payload({...original,id:99})),/批次/);
  assert.throws(()=>matchTube(p,payload({...original,code:"改名"})),/批次/);
  assert.throws(()=>matchTube(p,"https://example.invalid/"),/标签/);
});

test("single search is fuzzy, pasted lists match exact codes and retain leading zeros", () => {
  const {lots,reagents}=pack();
  const ids = query=>queryList(lots,query).rows.map(r=>r.id);
  assert.deepEqual(ids(""),[1,2,3]);
  assert.deepEqual(ids("a-01"),[1,2]);
  assert.deepEqual(ids("西侧"),[2]);
  assert.deepEqual(ids("盒a"),[1,2]);
  assert.deepEqual(ids("B12"),[2]);
  assert.deepEqual(ids("001"),[1,3]);
  assert.deepEqual(ids("a-01；A-01\t缺失"),[1]);
  assert.deepEqual(ids("001\n1，0002"),[1,3]);
  assert.deepEqual(queryList(lots,"001\n1，0002").missing,["1","0002"]);
  assert.deepEqual(queryList(reagents,"区域 3").rows,reagents);
  assert.deepEqual(queryList(reagents,"q001;试剂 A"),{rows:reagents,missing:[]});
  const special=[{id:4,code:"A,01；甲"},{id:5,code:"A"},{id:6,code:"01"}];
  assert.deepEqual(queryList(special,"A,01；甲").rows,[special[0]]);
  assert.deepEqual(queryList(special,"A,01；甲\r\n01").rows,[special[0],special[2]]);
  assert.deepEqual(queryList(special,"A,01").rows,special.slice(1));
  assert.deepEqual(ids("a-01\na-01"),[1]);
});

test("switching projects resets progress even with reused IDs and keeps notes, drafts and timers", () => {
  const first=pack();
  const state={pack:first,current:"s0",track:{p0:{done:["A10"]},s0:{done:["1"]}},checked:[0],taken:[1,2],
    notes:notes().events,draft:{text:"未保存",ref:project.ref},timers:[{end:12345,left:3000}]};
  const original=structuredClone(state);
  const second={...pack(),project:{id:8,title:"示例 B",ref:"c".repeat(24)}};
  assert.deepEqual(progressList(second).map(x=>x.key),["p0","s0"]);
  replacePack(state,second);
  assert.equal(state.pack,second);
  assert.equal(state.current,"p0");
  assert.equal(state.page,"home");
  assert.deepEqual(state.track,{});
  assert.deepEqual(state.checked,[]);
  assert.deepEqual(state.taken,[]);
  replacePack(state,{...second,plates:[]});
  assert.equal(state.current,"s0");
  replacePack(state,{...second,plates:[],sops:[]});
  assert.equal(state.page,"home");
  replacePack(state,{...second,plates:[],sops:[],tasks:[]});
  assert.equal(state.page,"find");
  replacePack(state,null);
  assert.equal(state.pack,null);
  assert.equal(state.current,"");
  assert.equal(state.page,"home");
  for (const key of ["notes","draft","timers"]) assert.deepEqual(state[key],original[key]);
});
