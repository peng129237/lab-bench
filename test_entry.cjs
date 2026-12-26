const test = require("node:test");
const assert = require("node:assert/strict");
require("./static/js/record_tools.js");
require("./static/js/entry.js");
const {align,matchList,plateSettings,reactionSettings,commitPlate} = globalThis.LabEntry;
const {plateGenes, choosePrimer} = globalThis.LabEntry;

const lots = [
  {id:11,sample:"T2",lot:"T2b",conc:"42"},
  {id:12,sample:"T1",lot:"T1b",conc:""},
  {id:13,sample:"C1",lot:"C1b",conc:""},
];

test("TSV aligns sample/lot identifiers in arbitrary order and preserves unspecified rows",()=>{
  const before=structuredClone(lots);
  const input="\uFEFF样本编号\tRNA 浓度（ng/μL）\r\nC1\t0.75\r\nT1b\t85.1\r\n";
  assert.deepEqual(align(input,lots),{byOrder:false,values:[{index:2,value:"0.75"},{index:1,value:"85.1"}]});
  assert.deepEqual(lots,before);
});

test("a single concentration column never shifts after an omitted or invalid row",()=>{
  assert.deepEqual(align("浓度\n1.\n.2\n3.5e1\n",lots).values.map(v=>v.value),["1",".2","3.5e1"]);
  for (const input of ["42\n21","1\n\n3","1\n2\n3\n4","1\n2\n0","1\n2\n-1","NaN\n2\n3","1e999\n2\n3"]) {
    assert.throws(()=>align(input,lots));
  }
  assert.throws(()=>align("S1\t浓度\nT2\t22",lots),/第一行/);
  assert.throws(()=>align("T2\t2\nT1",lots),/列/);
  assert.throws(()=>align("T2\t2\t额外",lots),/两列/);
  assert.throws(()=>align("42",[]),/选择样本/);
});

test("comma-separated data accepts named columns and refuses ambiguous numeric CSV without a header",()=>{
  const numeric=[{id:1,lot:"1b",sample:"1"}];
  assert.equal(align("Sample ID,concentration\n1,100",numeric).values[0].value,"100");
  assert.equal(align("T1，120",lots).values[0].index,1);
  assert.throws(()=>align("1,100",numeric),/纯数字编号/);
});

test("duplicate codes, aliases, and missing materials cannot partially apply",()=>{
  for (const input of ["T1\t20\nT1\t23", "T2\t20\nT2b\t23", "T2\t20\nC9\t23", "\t23"]) {
    assert.throws(()=>align(input,lots));
  }
  const ambiguous=[...lots,{id:14,sample:"T2",lot:"T2c"}];
  assert.throws(()=>align("T2\t100",ambiguous),/多个批次/);
  assert.equal(align("T2c\t100",ambiguous).values[0].index,3);
  assert.throws(()=>matchList("T2",ambiguous),/多个批次/);
  assert.throws(()=>matchList("T1\nT1b",lots),/同一批次/);
  assert.throws(()=>matchList("T1,missing",lots),/没有找到/);
});

test("bulk lot matching preserves pasted order and never consumes a real ID as a column heading",()=>{
  assert.deepEqual(matchList("样本编号\nC1b\nT2\nT1",lots).map(r=>r.id),[13,11,12]);
  const special=[...lots,{id:15,sample:"ID",lot:"IDx"}];
  assert.deepEqual(matchList("ID;T1；T2b",special).map(r=>r.id),[15,12,11]);
  assert.throws(()=>matchList("",lots));
  assert.throws(()=>matchList("T1\n".repeat(1001),lots),/1,000/);
});

test("RNA settings preserve a shared unit and do not guess a common amount from different inputs",()=>{
  const run={step:"rna",inputs:[{unit:"g",volume_used_ul:0.2},{unit:"g",volume_used_ul:0.2}],
    outputs:[{volume_ul:50,concentration:41},{volume_ul:50,concentration:70}]};
  assert.deepEqual(reactionSettings(run),{used:0.2,used_unit:"g",out_volume:50});
  run.inputs[1].volume_used_ul=0.5;
  assert.equal(reactionSettings(run).used,"");
  run.inputs[1]={unit:"μL",volume_used_ul:0.2};
  run.outputs[0].volume_ul=75;
  assert.equal(reactionSettings(run).used,"");
  assert.equal(reactionSettings(run).out_volume,"");
});

test("RT settings never copy source identifiers, old volumes consumed, reagent use, or notes",()=>{
  const run={step:"rt",volume_ul:30,mass_ug:0.9,extra_reactions:0,outputs:[{volume_ul:27,sample_id:18}],
    inputs:[{volume_used_ul:8,lot_id:7}],reagent_amount:5,note:"original"};
  assert.deepEqual(reactionSettings(run),{volume_ul:30,mass_ug:0.9,extra_reactions:0,cdna_volume:27});
});

test("plate settings never bring over wells, sample/primer IDs, IRC lots, or usage",()=>{
  const run={orientation:"strip8",block_order:"sample",replicates:3,extra_wells:2,sybr_reagent_id:42,
    wells:[{gene:"A",dilution:"20倍",sample_id:1,primer_id:2},{gene:"B",dilution:"10倍",lot_id:3},
      {gene:"A",dilution:"20倍",role:"irc",lot_id:4}]};
  assert.deepEqual(plateSettings(run),{orientation:"strip8",blockOrder:"sample",replicates:3,
    extra:2,geneText:"A\nB",dilutions:["20倍","10倍"]});
});

test("ambiguous primers never pick a stock row by position, and manual choices persist through re-checks",()=>{
  const primers = [{id:1,gene:"G1",name:"One"},{id:2,gene:"g1",name:"Two"},
    {id:3,gene:"G2",status:"用完"},{id:4,gene:"G2",status:"已过期"},{id:5,gene:"G2",name:"Five"},
    {id:6,gene:"G2",deleted_at:"2026-02-01"}];
  const draft = {genes:plateGenes(["G1","G2"],primers),
    wells:[{gene:"G1",primer_id:null},{gene:"G1",primer_id:null},{gene:"G2",primer_id:5}]};
  assert.deepEqual(draft.genes.map(g=>g.primer_id),[null,5]);
  assert.throws(()=>choosePrimer(draft,0,5,primers),/重新核对/);
  assert.throws(()=>choosePrimer(draft,1,3,primers),/重新核对/);
  choosePrimer(draft,0,2,primers);
  assert.deepEqual(draft.wells.map(w=>w.primer_id),[2,2,5]);
  const verified=plateGenes("G2\nG1",primers.slice().reverse(),draft.genes);
  assert.deepEqual(verified.map(g=>g.primer_id),[5,2]);
  assert.equal(plateGenes("G1",primers.filter(r=>r.id!==2),verified)[0].primer_id,null);
  choosePrimer(draft,0,null,primers);
  assert.deepEqual(draft.wells.map(w=>w.primer_id),[null,null,5]);
});

test("regeneration respects edited gene text and historical names containing spaces",()=>{
  const before=plateGenes(["G 1","G2"],[]);
  assert.deepEqual(plateGenes("G 1\nG2",[],before).map(g=>g.gene),["G 1","G2"]);
  assert.deepEqual(plateGenes("G3，G4;G5",[],before).map(g=>g.gene),["G3","G4","G5"]);
  assert.deepEqual(plateGenes("",[],before),[]);
});

test("an in-flight plate cannot be submitted twice; a failed submission can be retried",async()=>{
  globalThis.LabBridge={state:{editRun:null}};
  const d={lines:[{lot_id:12}],wells:[{lot_id:11}]};
  let called=0;
  await assert.rejects(commitPlate(d,()=>{called++;}),/取消选择/);
  d.lines[0].lot_id=11;
  await assert.rejects(commitPlate(d,async()=>{throw Error("failed");}),/failed/);
  let finish;
  const pending=commitPlate(d,()=>new Promise(resolve=>{called++;finish=resolve;}));
  await assert.rejects(commitPlate(d,()=>{called++;}),/提交中/);
  finish({id:2});
  assert.deepEqual(await pending,{id:2});
  await assert.rejects(commitPlate(d,()=>{called++;}),/已经保存/);
  assert.equal(called,1);
});
