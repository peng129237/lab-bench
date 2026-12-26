const {test} = require("node:test");
const assert = require("node:assert/strict");
globalThis.qrcode = require("./static/mobile/vendor/qrcode.js");
const jsQR = require("./static/mobile/vendor/jsQR.js");
const {payload, layout, textLines, makeQR, labelArt, pageSVG, offlineHTML} = require("./static/js/tube_labels.js");

globalThis.LabBridge = {esc:s => s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")};
const lot = {project_id:7, id:29, code:"冻 A:01/%&'?", sample:"PRIVATE", material:"血清", box:"B3", pos:"A01", location:"SECRET", status:"在库"};
const defaults = {width:30, height:15, marginX:10, marginY:10, gapX:2, gapY:2, columns:6};
const context = {measureText:s => ({width:Array.from(s).length*67})};

test("二维码仅编码项目、批次 ID 和逐字转义的批次编号", () => {
  assert.equal(payload(lot), "LB1:LOT:7:29:%E5%86%BB%20A%3A01%2F%25%26'%3F");
  for (const patch of [{code:" "}, {id:0}, {project_id:"7:8"}, {id:1.5}, {id:NaN}]) {
    assert.throws(() => payload({...lot, ...patch}));
  }
});

test("本地 jsQR 能回读实际矢量路径，四周保留四个模块", () => {
  for (const code of ["F-013", lot.code, "B<\">+🙂"]) {
    const item = {...lot, code};
    const {path, size} = makeQR(item);
    const scale = 5, side = scale * size;
    const rgba = new Uint8ClampedArray(side*side*4).fill(255);
    for (const match of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\3Z/g)) {
      const [,x,y,length] = match.map(Number);
      assert.ok(x>=4 && y>=4 && x+length<=size-4 && y<size-4);
      for(let row=y*scale; row<(y+1)*scale; row++) {
        for(let col=x*scale; col<(x+length)*scale; col++) {
          const p=(row*side+col)*4;
          rgba.fill(0,p,p+3);
        }
      }
    }
    assert.equal(jsQR(rgba,side,side)?.data, payload(item));
  }
});

test("A4 排版按 0.1 mm 计算，整页无多余空页，下一张从新页原点开始", () => {
  const spec = layout(defaults,193);
  assert.deepEqual([spec.capacity,spec.rows,spec.pages],[96,16,3]);
  assert.equal(layout(defaults,192).pages,2);
  const labels = Array.from({length:193}, (_,i) => ({art:`<text>${i+1}</text>`}));
  const page = pageSVG(labels,spec,2);
  assert.match(page,/translate\(100 100\).*<text>193<\/text>/);
  assert.equal((page.match(/<g /g)||[]).length,1);
  assert.doesNotMatch(page,/data-tl-|<rect|stroke=/);
  assert.match(pageSVG(labels,spec,0),/translate\(1700 2650\).*<text>96<\/text>/);
  const exact = layout({...defaults,width:30.5, gapX:1.4, height:12, marginY:9.5},120);
  assert.equal(exact.capacity,120);
  for(const patch of [{width:30.6,gapX:1.4},{height:9.9},{columns:3.5},{gapX:NaN},{gapY:-1},{marginX:95},{marginY:140,height:20}]) {
    assert.throws(()=>layout({...defaults,...patch},1));
  }
});

test("未选字段和空值不写进单文件，文字转义，离线稿不含可执行脚本", () => {
  const item = {...lot, code:"A</text><script>", material:"<b>&"};
  assert.deepEqual(textLines({...item,box:null},["box","status"]).map(x=>x.text),["A01","在库"]);
  const spec = layout({...defaults, width:60, height:25, columns:3},1);
  const qr = makeQR(item);
  const label = labelArt(item,qr,spec,["code","material"],context);
  const html = offlineHTML(pageSVG([label],spec,0),1);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/&lt;b&gt;&amp;/);
  assert.doesNotMatch(html,/PRIVATE|SECRET|在库|<script|<link|src=|href=/);
  assert.doesNotMatch(labelArt(item,qr,spec,[],context).art, /<text/);
});

test("文本过长或行数过多会明确提示，原始二维码仍完整", () => {
  const item = {...lot, code:"ALONGCODE".repeat(10)};
  const spec = layout({...defaults,width:20,height:10},1);
  const qr = makeQR(item);
  const label = labelArt(item,qr,spec,["code","sample","material","box","location","status"],context);
  assert.ok(label.clipped.includes("批次编号") && label.clipped.includes("批次状态"));
  assert.match(label.art,/…/);
  assert.ok(label.dense && label.art.includes(qr.path));
});
