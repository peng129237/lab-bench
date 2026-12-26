const {test}=require("node:test");
const assert=require("node:assert/strict");
const {tubeLabel,tubeCodes}=require("./static/js/field.js");
const {payload}=require("./static/js/tube_labels.js");

test("冻存标签扫描和表格粘贴都保留内嵌空格、标点和前导零",()=>{
  const code="冻 A,01；02/%&'?";
  assert.deepEqual(tubeLabel(payload({code,project_id:8,id:30})),{project:8,id:30,code});
  assert.deepEqual(tubeCodes("  0001\t"+code+"\r\n0001\n A 2 \n"),["0001",code,"A 2"]);
});

test("只按用户明确选择拆分未命中的编号，不拆开已经命中的同名片段",()=>{
  const raw="A 1\nA 2，A3;A4  A5；A6\nA4\n";
  assert.deepEqual(tubeCodes(raw,["A 2，A3;A4  A5；A6"]),["A 1","A","2","A3","A4","A5","A6"]);
  assert.deepEqual(tubeCodes("A1, A2\nA 3"),["A1, A2","A 3"]);
});

test("错误标签不得降级为跨项目查找",()=>{
  for(const raw of ["LB1:LOT:1:0:T1","LB1:LOT:01:2:T1","LB1:LOT:3:4:%","LB1:LOT:3:4:T%0A1",
    "LB1:LOT:3:4:%20","LB1:LOT:1:9999999999999999999:A1","A1"]) assert.throws(()=>tubeLabel(raw));
});
