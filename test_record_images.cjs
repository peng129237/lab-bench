const {test} = require("node:test");
const assert = require("node:assert/strict");
const {inspect} = require("./static/js/record_images.js");

// These buffers contain only the headers used to reject invalid selections
// before bitmap allocation. The browser and Pillow still decode actual files.
function png(width, height, animated=false) {
  const bytes=Buffer.alloc(64);
  bytes.set(Buffer.from("89504e470d0a1a0a0000000d49484452","hex"));
  bytes.writeUInt32BE(width,16);
  bytes.writeUInt32BE(height,20);
  bytes.write(animated?"acTL":"IDAT",37);
  return bytes;
}

function webp(kind) {
  const bytes=Buffer.alloc(40);
  bytes.write("RIFF",0);bytes.write("WEBP"+kind,8);
  bytes[24]=20;bytes[26]=4;bytes[27]=0;bytes[28]=2;bytes[21]=12;
  return bytes;
}

test("PNG 的尺寸上限和动画在解码前检查",()=>{
  assert.equal(inspect(png(6000,4000)),"image/png");
  assert.throws(()=>inspect(png(6001,4000)),/2400 万/);
  assert.throws(()=>inspect(png(12001,1)),/12000/);
  assert.throws(()=>inspect(png(1,0)));
  assert.throws(()=>inspect(png(640,480,true)),/静态/);
});

test("JPEG 的 APP 段与可变长度须正确跳过",()=>{
  const jpeg=Buffer.alloc(64);
  jpeg.set(Buffer.from("ffd8ffe000100000000000000000000000000000ffc2001108032001c2","hex"));
  assert.equal(inspect(jpeg),"image/jpeg");
  jpeg[4]=jpeg[5]=0;
  assert.throws(()=>inspect(jpeg));
});

test("WebP 的三种头部与动画标志",()=>{
  for(const kind of ["VP8 ","VP8L","VP8X"]){
    const bytes=webp(kind);
    bytes[26]=kind==="VP8X"?0:4;
    bytes[28]=kind==="VP8L"?0:2;
    assert.equal(inspect(bytes),"image/webp");
  }
  const animated=webp("VP8X");
  animated[20]=2;
  assert.throws(()=>inspect(animated),/静态/);
});

test("空数据、伪装 SVG、GIF 和截断的图片均不可预览",()=>{
  for(const input of [Buffer.alloc(0),Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"),
    Buffer.from("GIF89a".repeat(9)), Buffer.from("ffd8ffe1ffff"+"00".repeat(32),"hex")]){
    assert.throws(()=>inspect(input));
  }
});
