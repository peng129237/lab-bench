const test = require("node:test");
const assert = require("node:assert/strict");
const {calculate} = require("./static/mobile/math_tools.js");

const convert = (amount, from, to, digits) =>
  calculate("convert", {amount, from, to}, digits)[0];
const ratio = (overrides = {}, digits) => calculate("ratio", {
  c1: "4", unit1: "同单位", c2: "1", unit2: "同单位",
  total: "3", volumeUnit: "mL", outputUnit: "μL", ...overrides,
}, digits);
const batch = (overrides = {}, digits) => calculate("batch", {
  each: "0.1", count: "3", extra: "10", unit: "mg", ...overrides,
}, digits);
const split = (overrides = {}, digits) => calculate("split", {
  total: "0.3", totalUnit: "mL", each: "0.1", eachUnit: "mL", ...overrides,
}, digits);
const values = rows => rows.map(row => row.value);

test("换算按量纲处理常见单位，允许同单位、零和全角数值", () => {
  for (const [input, a, b, expected] of [
    ["2.5", "mL", "μL", "2500"], ["1", "L", "nL", "1000000000"],
    ["0.000000000001", "ng", "kg", "0.000000000000000000000001"],
    ["999999999999999", "kg", "ng", "999999999999999000000000000"],
    [" ０．０１ ", "g", "mg", "10"], [".5", "mg", "μg", "500"],
    ["0", "nL", "mL", "0"], ["001.250", "mg", "mg", "1.25"],
    ["1", "μg/μL", "mg/mL", "1"], ["1", "ng/μL", "mg/L", "1"],
    ["1", "μg/mL", "ng/mL", "1000"], ["2", "mg/mL", "g/L", "2"],
    ["1", "mol/L", "nmol/L", "1000000000"], ["2", "μmol/L", "mmol/L", "0.002"],
  ]) {
    assert.deepEqual(convert(input, a, b), {label: "换算结果", value: expected, unit: b, approximate: false});
  }
});

test("拒绝模糊数值、非有限数、过长数字和未知单位", () => {
  for (const bad of ["", " ", "-", "-1", "+2", "0xFF", "1e5", "1e309", "Infinity", Infinity,
    NaN, null, undefined, true, "1.", "..1", "1,5", "1 000", "3.1 mg", "<script>", "0.0000000000001",
    "1234567890123456", "9".repeat(5000)]) {
    assert.throws(() => convert(bad, "mL", "L"), /数值/);
  }
  for (const [a, b] of [["mL", "mg"], ["μg/L", "μmol/L"], ["kg", "g/L"],
    ["__proto__", "g"], ["g", "constructor"], ["同单位", "同单位"], ["mL", "ml"], ["μL", null]]) {
    assert.throws(() => convert("1", a, b), /单位/);
  }
  assert.throws(() => calculate("unknown", {}), /计算类型/);
});

test("十进制半入不丢尾数，显示精度不会悄悄将正数舍为零", () => {
  assert.equal(convert("1.005", "g", "g", "2").value, "1.01");
  assert.equal(convert("1.005", "g", "g", "2").approximate, true);
  assert.equal(convert("0.5", "g", "g", "0").value, "1");
  assert.equal(convert("12", "mL", "mL", "3").value, "12.000");
  assert.equal(convert("0", "mg", "g", "2").value, "0.00");
  assert.throws(() => convert(".00001", "mL", "mL", "2"), /舍为 0/);
  for (const bad of ["-1", "1.5", "13", 4, "1e9", NaN, null]) {
    assert.throws(() => convert("1", "mL", "L", bad), /小数位/);
  }
});

test("比例先统一 C 和 V 的单位，保留相等边界及循环小数标记", () => {
  assert.deepEqual(values(ratio()), ["750", "2250"]);
  assert.deepEqual(values(ratio({c1:"2", unit1:"mg/mL", c2:"500", unit2:"μg/mL"})), ["750", "2250"]);
  assert.deepEqual(values(ratio({c1:"2", unit1:"mmol/L", c2:"2000", unit2:"μmol/L"})), ["3000", "0"]);
  assert.deepEqual(values(ratio({c1:"3", total:"1", outputUnit:"mL"}, "2")), ["0.33", "0.67"]);
  assert.ok(ratio({c1:"3", total:"1", outputUnit:"mL"}).every(row => row.approximate));
  assert.deepEqual(values(ratio({c1:"2", total:"0.00001"}, "3")), ["0.005", "0.005"]);
  assert.throws(() => ratio({c1:"2", total:"0.00001"}, "2"), /分项之和/);
  assert.throws(() => ratio({c1:"999999999999999", c2:".000000000001", total:".000000000001",
    volumeUnit:"nL", outputUnit:"L"}), /超出自动显示精度/);
});

test("比例拒绝混用、零、超过总体积和非法输出单位", () => {
  for (const invalid of [{c1:"0"}, {c2:"0"}, {total:"0"}, {unit1:"mg/mL"},
    {unit1:"ng/L", unit2:"nmol/L"}, {unit1:"μg/mL", unit2:"mg/mL"},
    {c2:"4.000000000001"}, {volumeUnit:"g"}, {outputUnit:"g"}]) {
    assert.throws(() => ratio(invalid), /单位|大于/);
  }
});

test("汇总按基础量追加余量，份数为正整数，余量可以为空或为零", () => {
  assert.deepEqual(values(batch()), ["0.33", "0.3", "0.03"]);
  assert.deepEqual(values(batch({extra:""})), ["0.3", "0.3", "0"]);
  assert.deepEqual(values(batch({extra:"0", count:"1", unit:"nL"}, "2")), ["0.10", "0.10", "0.00"]);
  assert.deepEqual(values(batch({each:"1.25", count:"4", extra:"2.5"})), ["5.125", "5", "0.125"]);
  assert.deepEqual(values(batch({each:"0.000000000001", count:"1", extra:"0.000000000001"})).slice(2),
    ["0.00000000000000000000000001"]);
  for (const invalid of [{each:"0"}, {count:"1.5"}, {count:"0"}, {extra:"-1"}, {unit:"mg/L"}]) {
    assert.throws(() => batch(invalid), /正整数|大于|非负数|单位/);
  }
  assert.throws(() => batch({each:"1.005", count:"1", extra:"100"}, "2"), /分项之和/);
});

test("分装按精确商和余数处理，整份数不受小数位影响", () => {
  assert.deepEqual(values(split()), ["3", "0"]);
  assert.deepEqual(values(split({each:"120", eachUnit:"μL"})), ["2", "0.06"]);
  assert.deepEqual(values(split({total:"1", totalUnit:"g", each:"333", eachUnit:"mg"}, "3")), ["3", "0.001"]);
  assert.deepEqual(values(split({each:"0.100000000001"})), ["2", "0.099999999998"]);
  assert.throws(() => split({each:"0.100000000001"}, "2"), /达到每份/);
  assert.throws(() => split({each:"0.099999999999"}, "2"), /舍为 0/);
  assert.throws(() => split({each:"0.31"}), /不足一份/);
  assert.throws(() => split({eachUnit:"g"}), /单位类型/);
  assert.throws(() => split({each:"0"}), /大于/);
  assert.throws(() => split({total:"0"}), /大于/);
});
