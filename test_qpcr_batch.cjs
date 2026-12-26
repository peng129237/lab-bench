const test = require("node:test");
const assert = require("node:assert/strict");
const {plan, prefill, compare, exclusionSet, clipboardTables, droppedFiles, sourceOf} = require("./static/js/qpcr_batch.js");

function plate(id, samples=["S1","S2"], title="孔板 "+id, date="2026-11-04") {
  return {id, title, run_date:date, wells:samples.map((label,i) => ({
    row_letter:"A", col_num:i+1, label, gene:"GAPDH",
  }))};
}
function result(name, sampleHints=[], cq=20) {
  return {name, points:[1,2].map(col => ({row:"A",col,cq:cq+col/10,sample_hint:sampleHints[col-1]||""}))};
}
function draft() { return {plateIds:[], files:{}, stored:{}, unmatched:[]}; }
const same = [plate(1),plate(2)];
const ids = response => response.assigned.map(([id])=>id).sort((a,b)=>a-b);

test("time stamps and a common layout cannot identify same-day plates",()=>{
  const files = [result("20261104_102133.xlsx",["S1","S2"]),result("2026-11-04_10.22.35.xlsx",["S1","S2"],22)];
  const out=plan(files,draft(),same);
  assert.deepEqual(ids(out),[]);
  assert.equal(out.pending.length,2);
  assert.ok(out.pending.every(item=>!item.target));
});

test("explicit plate numbers distinguish 1, 10, and 12 without depending on file order",()=>{
  const plates=[plate(12),plate(1),plate(10)];
  const items=[result("plate12.csv"), result("20261104_孔板1.csv",[],22), result("P010.xlsx",[],23)];
  for(const order of [items,items.slice().reverse()]) {
    const out=plan(order,draft(),plates);
    assert.deepEqual(ids(out),[1,10,12]);
    assert.equal(out.assigned.find(([id])=>id===1)[1].name,"20261104_孔板1.csv");
  }
  assert.deepEqual(ids(plan([result("板12.csv")],draft(),[plate(1)])),[]);
  const explicit={...result("板12.csv"),intended:1};
  assert.deepEqual(ids(plan([explicit],draft(),[plate(1)])),[]);
  const ambiguous=[plate(1),plate(2,undefined,"孔板 1")];
  assert.deepEqual(ids(plan([result("板1.csv")],draft(),ambiguous)),[]);
});

test("single file and single plate remain convenient without guessing from a date alone",()=>{
  assert.deepEqual(ids(plan([result("Report.xlsx")],draft(),[plate(1)])),[1]);
  const days=[plate(1),plate(2,undefined,"不同日期","2026-11-05")];
  assert.deepEqual(ids(plan([result("20261104.xlsx")],draft(),days)),[]);
  assert.deepEqual(ids(plan([result("20261105_plate1.xlsx")],draft(),days)),[]);
});

test("multiple worksheets, a named subfolder, and a complete custom title can identify plates",()=>{
  const files=[
    {...result("workbook.xlsx · 板1"),sourceName:"workbook.xlsx",sheet:"板1"},
    {...result("workbook.xlsx · 板2",[],23),sourceName:"workbook.xlsx",sheet:"板2"},
    result("孔板 3/Results.xlsx",[],24), result("Results_RNA-A_2026-11-04.tsv",[],26),
  ];
  assert.deepEqual(ids(plan(files,draft(),[...same,plate(3),plate(4,undefined,"RNA A")])),[1,2,3,4]);
});

test("sample hints can disambiguate an unnamed file, but conflicts and no data stay for review",()=>{
  const distinct=[plate(1),plate(2,["T1","T2"])];
  assert.deepEqual(ids(plan([result("run.xlsx",["T1","T2"])],draft(),distinct)),[2]);
  const mismatch=result("plate1.xlsx",["T1","T2"]);
  assert.equal(compare(mismatch,distinct[0]).conflicts.length,2);
  assert.deepEqual(ids(plan([mismatch],draft(),distinct)),[]);
  const targetMismatch=result("plate1.xlsx");
  targetMismatch.points[0].target_hint="IL6";
  assert.equal(plan([targetMismatch],draft(),distinct).pending.length,1);
  const off=result("plate1.xlsx");
  off.points.forEach(p=>p.row="H");
  assert.equal(plan([off],draft(),distinct).pending[0].target,null);
  const missing=result("plate1.xlsx");
  missing.points.forEach(p=>p.cq=null);
  assert.equal(plan([missing],draft(),distinct).pending.length,1);
});

test("two incoming files for the same plate never silently choose a winner",()=>{
  const files=[result("P1_A.xlsx"),result("P1_B.xlsx",[],22),result("P2.xlsx",[],25)];
  const out=plan(files,draft(),same);
  assert.deepEqual(ids(out),[2]);
  assert.equal(out.pending.length,2);
});

test("existing saved records and selected draft files are immutable until confirmation",()=>{
  const d=draft();
  d.stored[1]={filename:"stored.xlsx",points:result("old").points};
  d.files[2]=result("new.csv",[],25);
  const before=structuredClone(d);
  const out=plan([result("P1.csv",[],26),result("P2.tsv",[],27)],d,same);
  assert.equal(out.pending.length,2);
  assert.deepEqual(ids(out),[]);
  assert.deepEqual(d,before);
});

test("exact repetitions are skipped, renamed identical data require explicit review",()=>{
  const d=draft(), first=result("plate1.xlsx");
  const out=plan([first,structuredClone(first)],d,same);
  assert.deepEqual(ids(out),[1]);
  assert.equal(out.skipped.length,1);
  d.files[1]=first;
  assert.equal(plan([first],d,same).skipped.length,1);
  const copied=result("plate2.xlsx");
  assert.equal(plan([copied],d,same).pending[0].duplicate,"plate1.xlsx");
  for (const order of [[first,copied],[copied,first]]) {
    const both=plan(order,draft(),same);
    assert.equal(both.pending.length,2);
    assert.deepEqual(ids(both),[]);
  }
});

test("same filename and values on different sheets require review regardless of arrival order",()=>{
  const one={...result("Results.xlsx"),sheet:"Plate1",sourceName:"Results.xlsx"};
  const two={...result("Results.xlsx"),sheet:"Plate2",sourceName:"Results.xlsx"};
  for (const items of [[one,two],[two,one]]) {
    const out=plan(items,draft(),same);
    assert.deepEqual(ids(out),[]);
    assert.deepEqual(out.skipped,[]);
    assert.deepEqual(out.pending.map(i=>i.name).sort(),["Results.xlsx · Plate1","Results.xlsx · Plate2"]);
    assert.ok(out.pending.every(i=>i.duplicate && !i.target));
    const again=plan(items,{...draft(),unmatched:out.pending},same);
    assert.equal(again.skipped.length,2);
    assert.equal(again.pending.length,0);
  }
  const first=plan([one],draft(),same);
  assert.deepEqual(ids(first),[1]);
  const assigned=first.assigned[0][1];
  assert.equal(assigned.name,"Results.xlsx · Plate1");
  for(const d of [
    {...draft(),files:{1:assigned}},
    {...draft(),files:{1:{name:assigned.name,points:assigned.points}}},
    {...draft(),stored:{1:{filename:assigned.name,points:assigned.points}}}
  ]) {
    const next=plan([one,two],d,same);
    assert.deepEqual(ids(next),[]);
    assert.equal(next.skipped.length,1);
    assert.equal(next.pending[0].name,"Results.xlsx · Plate2");
    assert.equal(next.pending[0].duplicate,assigned.name);
  }
  const other={...two,points:result("new",[],25).points};
  assert.deepEqual(ids(plan([one,other],draft(),same)),[1,2]);
});

test("an identical result explicitly intended for a different plate is not silently skipped",()=>{
  const one={...result("Results.xlsx"),intended:1}, two={...one,intended:2};
  const together=plan([one,two],draft(),same);
  assert.deepEqual(ids(together),[]);
  assert.equal(together.pending.length,2);
  const d={...draft(),files:{1:one}};
  assert.equal(plan([one],d,same).skipped.length,1);
  assert.equal(plan([two],d,same).pending.length,1);
  assert.equal(plan([result("Results.xlsx")],d,same).skipped.length,1);
});

test("relative folder paths preserve collisions without turning ancestor names into plate hints",()=>{
  const file=path=>({name:"Results.xlsx",webkitRelativePath:path});
  const one=sourceOf(file("批 A/同一目录/Results.xlsx"));
  const two=sourceOf(file("批 B/同一目录/Results.xlsx"));
  assert.notEqual(one,two);
  const sameData=[one,two].map(sourceName=>({...result("Results.xlsx"),sourceName,sheet:"Results"}));
  const out=plan(sameData,draft(),same);
  assert.deepEqual(ids(out),[]);
  assert.equal(out.pending.length,2);
  assert.equal(out.skipped.length,0);
  const separate=["Plate1/Results.xlsx","Plate2/Results.xlsx"].map((path,i)=>({
    ...result("Results.xlsx",[],20+i),sourceName:sourceOf(file(path)),sheet:"Results",
  }));
  assert.deepEqual(ids(plan(separate,draft(),same)),[1,2]);
  assert.deepEqual(ids(plan([{...separate[0],sourceName:"Plate2/Plate1/Results.xlsx"}],draft(),same)),[1]);
  for(const path of ["/private/Results.xlsx","C:/private/Results.xlsx","../Results.xlsx","..\\Results.xlsx"]) {
    assert.equal(sourceOf(file(path)),"Results.xlsx");
  }
});

test("sample and target labels preserve punctuation while case and outer spaces remain tolerant",()=>{
  const plates=[plate(1,["A11","A12"]),plate(2,["A1-1","A1-2"])];
  const wanted=result("P1.csv",["A1-1","A1-2"]);
  assert.equal(compare(wanted,plates[0]).conflicts.length,2);
  const mismatch=plan([wanted],draft(),plates);
  assert.deepEqual(ids(mismatch),[]);
  assert.match(mismatch.pending[0].reason,/不符/);
  assert.deepEqual(ids(plan([{...wanted,name:"run.csv"}],draft(),plates)),[2]);
  assert.deepEqual(ids(plan([result("run.csv",[" a1-1 ","a1-2"])],draft(),plates)),[2]);
  for(const label of ["A1.1","A1 1","A1_1","A1/1","A1－1"]) {
    assert.equal(plan([result("P1.csv",[label,"A12"])],draft(),plates).pending.length,1);
  }
  const target=result("P1.csv");
  target.points[0].target_hint="GAP-DH";
  assert.equal(plan([target],draft(),plates).pending.length,1);
});

test("natural-order suggestions only touch vacant selected plates and never commit data",()=>{
  const d=draft();
  d.plateIds=[10,2];
  d.unmatched=[result("run_10.csv"),result("run_2.csv",[],25),{name:"broken",error:"invalid"}];
  prefill(d,[plate(10),plate(1),plate(2)]);
  assert.deepEqual(d.unmatched.map(f=>f.target),[10,2,undefined]);
  assert.deepEqual(d.files,{});
  assert.ok(d.unmatched[0].byOrder && d.unmatched[1].byOrder);
  const unavailable=draft();
  unavailable.plateIds=[1];
  unavailable.unmatched=[result("a"),result("b")];
  assert.throws(()=>prefill(unavailable,same),/同等数量/);
  assert.ok(unavailable.unmatched.every(f=>!f.target));
});

test("broken files stay isolated and manual exclusions normalize A01, A1 and H012",()=>{
  const out=plan([{name:"bad",error:"invalid"},result("plate1.csv")],draft(),same);
  assert.deepEqual(ids(out),[1]);
  assert.equal(out.pending[0].error,"invalid");
  assert.deepEqual([...exclusionSet("A01、A1； h012,H12 B03")],["A1","H12","B3"]);
});

test("paste routes complete, vertically stacked Excel tables without rewriting values",()=>{
  const first="Well\tWell Position\tCq\tSample\n1\tA01\t22.450\tS1\n2\tB02\tUndetermined\tS2";
  const second="孔位\t靶标\tCt 值\nC01\tG\t19.80";
  const third='"Well_ID"\t"C(q)"\nD01\t0';
  const raw="\uFEFF\r\n"+[first,second,third].join("\n\n").replace(/\n/g,"\r\n");
  assert.deepEqual(clipboardTables(raw).map(s=>s.trimEnd()),[first,second,third]);
  assert.deepEqual(clipboardTables(first+"\n"+second),[first+"\n",second]);
  const quotes='Well\tCq\tSample\nA1\t20\t"multiline ""note""\nWell\tCq\nend"';
  assert.deepEqual(clipboardTables(quotes),[quotes]);
  const valuesNamedLikeHeaders="Well\tCq\tSample\tGene\nH1\t21\tWell\tCt";
  assert.deepEqual(clipboardTables(valuesNamedLikeHeaders),[valuesNamedLikeHeaders]);
});

test("paste ignores unrelated clipboard data and rejects ambiguous columns or malformed quoting",()=>{
  for(const text of ["",undefined,"Well,CT\nA1,23","编号\t浓度\nT1\t240","A1\t23","Well\tCq Mean\nA1\t20"]) {
    assert.deepEqual(clipboardTables(text),[]);
  }
  for(const text of ["Well\tCq\tWell\tCq","Well\tCq\tCT","孔号\t孔位\tCq"]) {
    assert.throws(()=>clipboardTables(text),/多组/);
  }
  assert.throws(()=>clipboardTables('Well\tCq\nA01\t"21'),/引号/);
  assert.throws(()=>clipboardTables("Well\tCq\nA1\t20\n\nWell\tWrong\nB1\t30"),/表头不完整/);
  assert.throws(()=>clipboardTables("Well\tCq\n"+"汉".repeat(2700000)),/8 MB/);
});

test("sequential clipboard names carry no plate identity, content and duplicates follow file rules",()=>{
  const paste={...result("粘贴 01.tsv"),fromClipboard:true};
  const renamed=[plate(1,undefined,"粘贴 01"),plate(2)];
  const outcome=plan([paste],draft(),renamed);
  assert.deepEqual(ids(outcome),[]);
  assert.equal(outcome.pending.length,1);
  const distinct=[plate(1),plate(2,["T1","T2"])];
  const identified={...result("粘贴 02.tsv",["T1","T2"]),fromClipboard:true};
  assert.deepEqual(ids(plan([identified],draft(),distinct)),[2]);
  const sameBatch=plan([identified,{...identified,name:"粘贴 03.tsv"}],draft(),distinct);
  assert.deepEqual(ids(sameBatch),[]);
  assert.ok(sameBatch.pending.length===2 && sameBatch.pending.every(r=>!!r.duplicate));
  const existing=draft();
  existing.files[1]=result("plate1.xlsx");
  const repeated=plan([paste],existing,same);
  assert.equal(repeated.pending[0].duplicate,"plate1.xlsx");
  assert.deepEqual(ids(repeated),[]);
});

test("nested directory drops page through entries and isolate unavailable files",async()=>{
  const a={name:"results.xlsx"}, b={name:"results.xlsx"};
  const leaf=(file,path)=>({isFile:true,fullPath:path,name:file.name,file(ok){ok(file);}});
  const dir=children=>({isDirectory:true,createReader(){
    let offset=0;
    return {readEntries(ok){ok(children.slice(offset,++offset));}};
  }});
  const broken={isFile:true,name:"bad.txt",file(ok,fail){fail(Error("removed"));}};
  const parent=dir([dir([leaf(a,"/entry/板1/results.xlsx")]),dir([leaf(b,"/entry/板2/results.xlsx")]),broken]);
  const outcome=await droppedFiles({files:[],items:[{webkitGetAsEntry:()=>parent}]});
  assert.equal(outcome[0],a);assert.equal(outcome[1],b);
  assert.equal(sourceOf(a),"entry/板1/results.xlsx");
  assert.equal(sourceOf(b),"entry/板2/results.xlsx");
  assert.match(outcome[2].error,/无法读取/);
  assert.deepEqual(await droppedFiles({files:[a,b]}),[a,b]);
});
