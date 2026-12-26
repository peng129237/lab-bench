const test = require("node:test");
const assert = require("node:assert/strict");
const {shift, localDay, slots, nextSlot, handoffText, calendar, count, newPlan} = require("./static/js/daily_board.js");

test("only a retry on the same plan form keeps the operation id",()=>{
  const firstForm={}, otherForm={}, input={title:"整理",date:"2026-12-26"};
  const submitted=newPlan(firstForm,input);
  assert.match(submitted.operation_id,/^[a-f0-9]{32}$/);
  assert.deepEqual(newPlan(firstForm,{...input}),submitted);
  assert.notEqual(newPlan(otherForm,input).operation_id,submitted.operation_id);
  assert.notEqual(newPlan(firstForm,{...input,count:2}).operation_id,submitted.operation_id);
  assert.ok(!Object.hasOwn(input,"operation_id"));
});

const event = {id:"abc", rev:2, title:"取样", date:"2028-02-29", start:"08:30", end:"09:30",
  state:"open", project_id:7, instrument_id:"a", handoff:"小林\n核对编号", handed:false};
const sample = items => ({date:event.date, today:event.date, items,
  projects:[{id:7, title:"项目,1;A\\B\nBEGIN:VALARM"}],
  instruments:[{id:"a", name:"分析仪,01", status:"可用"}, {id:"b", name:"分析仪02", status:"维护中"}]});

test("calendar arithmetic and local midnight do not depend on the UTC date", () => {
  assert.equal(shift("2028-02-28", 1), event.date);
  assert.equal(shift(event.date, 1), "2028-03-01");
  assert.equal(shift("2029-01-01", -1), "2028-12-31");
  assert.equal(shift("2028-03-12", 1), "2028-03-13");
  assert.equal(shift("2028-11-05", 1), "2028-11-06");
  assert.equal(localDay(new Date(2028, 1, 29, 0, 1)), event.date);
  assert.equal(localDay(new Date(2028, 1, 29, 23, 59)), event.date);
});

test("free slot suggestions stop at the first booking and skip occupied time", () => {
  const board = sample([{...event, state:"done"}, {...event, date:"2028-02-28"},
    {...event, instrument_id:"b"}, {...event, start:"09:30", end:"10:00"}, event]);
  const busy = slots(board,"a");
  assert.deepEqual(busy.map(p => p.start), ["08:30","09:30"]);
  const suggest = (h,m) => nextSlot(busy, event.date, new Date(2028,1,29,h,m));
  assert.deepEqual(suggest(8,1), {start:"08:05", end:"08:30"});
  assert.deepEqual(suggest(8,30), {start:"10:00", end:"11:00"});
  assert.deepEqual(suggest(23,56), {start:"", end:""});
});

test("handoff text distinguishes completed work, overdue tasks and unavailable machines", () => {
  const board = sample([event, {...event, title:"已经交接", handed:true},
    {...event, title:"不需交接", handoff:""}, {...event, title:"取消计划", state:"cancelled"},
    {...event, date:"2028-02-27", state:"done", title:"结果核对", instrument_id:"b"}]);
  const text = handoffText(board);
  assert.match(text,/08:30–09:30 · 取样/);
  assert.match(text,/2028-02-27 .*结果核对/);
  assert.match(text,/维护中 · 已完成/);
  assert.doesNotMatch(text,/已经交接|不需交接|取消计划/);
  assert.equal(handoffText(sample([])),"");
});

test("ICS is UTF-8 safe, escaped, floating local time; no handoff or invalid bookings exported", () => {
  const long = "复测🧪".repeat(25);
  const board = sample([{...event, title:long}, {...event, id:"def", start:"", end:"", instrument_id:null},
    {...event, id:"point", start:"16:25", end:"", instrument_id:null}, {...event, state:"done"},
    {...event, state:"cancelled"}, {...event, instrument_id:"b"}, {...event, date:"2028-02-28"}]);
  const output = calendar(board, new Date("2028-02-28T22:30:15.500Z"));
  assert.ok(output.endsWith("END:VCALENDAR\r\n"));
  assert.ok(output.split("\r\n").every(line => Buffer.byteLength(line) <= 75));
  const text = output.replace(/\r\n /g, "");
  assert.ok(text.includes("SUMMARY:" + long));
  assert.ok(text.includes("DESCRIPTION:项目\\,1\\;A\\\\B\\nBEGIN:VALARM"));
  assert.ok(text.includes("LOCATION:分析仪\\,01"));
  assert.ok(text.includes("DTSTART:20280229T083000\r\nDTEND:20280229T093000"));
  assert.ok(text.includes("DTSTART;VALUE=DATE:20280229\r\nDTEND;VALUE=DATE:20280301"));
  assert.ok(text.includes("DTSTART:20280229T162500\r\nDESCRIPTION:"));
  assert.equal(text.match(/BEGIN:VEVENT/g).length,3);
  assert.match(text,/UID:abc@daily.labbench.local\r\nDTSTAMP:20280228T223015Z\r\nSEQUENCE:2/);
  assert.doesNotMatch(text,/\r\nBEGIN:VALARM|小林|核对编号|02月28日/);
});

test("home badge requests only the count", async t => {
  const before = globalThis.LabBridge;
  t.after(() => {globalThis.LabBridge = before;});
  globalThis.LabBridge = {api:async (method,url) => {
    assert.equal(method,"GET");
    assert.equal(url,"/api/daily/count");
    return {count:4};
  }};
  assert.equal(await count(),4);
});
