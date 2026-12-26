/* Local optical/file transfers. The app link never contains an identifier, a key or a payload. */
(function (root) {
  "use strict";
  const utf8 = new TextEncoder(), decoder = new TextDecoder("utf-8",{fatal:true});
  const MAGIC = "LBP1.", CODE = "LBK1.", SIZE = 270, MAX_FRAMES = 12;
  const MAX_BYTES = 10_000_000;
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const bytes = n => root.crypto.getRandomValues(new Uint8Array(n));
  const hex = n => Array.from(bytes(n),x=>x.toString(16).padStart(2,"0")).join("");
  const makeCode = () => Array.from(bytes(16),x=>alphabet[x & 31]).join("");
  const clean = s => String(s||"").toUpperCase().replace(/[\s-]+/g,"");
  const formatCode = s => clean(s).match(/.{1,4}/g)?.join("-") || "";
  const codeOK = s => s.length===16 && [...s].every(c=>alphabet.includes(c));
  const secure = () => {
    if (!root.crypto?.subtle) throw Error("请通过 HTTPS 打开 LabBench，当前环境不支持加密交接");
    return root.crypto.subtle;
  };
  function base64(buffer) {
    const data = new Uint8Array(buffer);
    let s = "";
    for(let i=0;i<data.length;i+=16384) s+=String.fromCharCode(...data.subarray(i,i+16384));
    return btoa(s).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
  }
  function unbase64(s) {
    const raw = atob(s.replaceAll("-","+").replaceAll("_","/"));
    const target=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++) target[i]=raw.charCodeAt(i);
    return target;
  }
  async function derive(pass,salt) {
    const subtle = secure();
    const raw = await subtle.importKey("raw",utf8.encode(pass),"PBKDF2",false,["deriveKey"]);
    return subtle.deriveKey({name:"PBKDF2",salt,iterations:600000,hash:"SHA-256"},raw,
      {name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  }
  async function compress(data, expand=false) {
    const Type=expand ? root.DecompressionStream : root.CompressionStream;
    if (!Type) {
      if (!expand) return data;
      throw Error("此浏览器不支持打开压缩包，请使用新版 Safari 或 Chrome");
    }
    const reader=new Blob([data]).stream().pipeThrough(new Type("gzip")).getReader();
    let size=0; const chunks=[];
    for(;;) {
      const {done,value}=await reader.read();
      if (done) break;
      size+=value.length;
      if(size>MAX_BYTES) { await reader.cancel(); throw Error("数据超出随身包大小限制"); }
      chunks.push(value);
    }
    const result=new Uint8Array(size);
    let i=0;
    for(const c of chunks) { result.set(c,i); i+=c.length; }
    return result;
  }
  function validate(data, kind) {
    if (!data || data.schema!==1 || !["pack","notes"].includes(data.kind))
      throw Error("随身包版本不兼容，请更新两端应用后重试");
    if (kind && data.kind!==kind) throw Error(kind==="pack" ? "请选择电脑生成的随身包" : "请选择手机导出的速记回传包");
    if (data.kind==="notes") {
      if (!Array.isArray(data.events) || !data.events.length || data.events.length>200 ||
        data.events.some(e=>!e || !/^[a-f0-9]{32}$/.test(e.id) || typeof e.text!=="string" ||
          typeof e.date!=="string" || typeof e.time!=="string" || typeof e.context!=="string" ||
          (e.photo && (typeof e.photo!=="string" || !/^\/9j\/[a-zA-Z\d+/=]+$/.test(e.photo)))))
        throw Error("速记包格式不完整");
      return data;
    }
    for(const [key,limit] of Object.entries({plates:30,lots:2000,reagents:250,sops:24})) {
      if (!Array.isArray(data[key]) || data[key].length>limit || data[key].some(x=>!x || typeof x!=="object"))
        throw Error("随身包清单不完整");
    }
    const okId=x=>Number.isSafeInteger(x) && x>0;
    const scalar=x=>x==null||typeof x==="string"||Number.isFinite(x);
    const fields=(obj,keys)=>keys.every(k=>scalar(obj[k]));
    for (const list of [data.lots,data.reagents,data.plates]){
      if(list.some(x=>!okId(x.id)) || new Set(list.map(x=>x.id)).size!==list.length)
        throw Error("随身包清单编号无效或重复");
    }
    if(data.reagents.some(r=>typeof r.name!=="string" || !fields(r,["lot","location","storage","stock_qty","stock_unit","status","expiry_date"])))
      throw Error("随身包试剂信息不完整");
    if (data.tasks === undefined) data.tasks=[];
    if (!Array.isArray(data.tasks) || data.tasks.length>200 ||
        data.tasks.some(t=>!t || typeof t.title!=="string" || typeof t.id!=="string" || !/^[a-f0-9]{32}$/.test(t.id) ||
          !fields(t,["date","start","end","machine","status"])) ||
        new Set(data.tasks.map(t=>t.id)).size!==data.tasks.length) throw Error("随身包安排不完整");
    if (!data.plates.length && !data.sops.length && !data.lots.length && !data.reagents.length && !data.tasks.length) throw Error("随身包没有内容");
    if (typeof data.created!=="string" || !Number.isFinite(Date.parse(data.created)) ||
      ((data.lots.length || data.plates.length) && !data.project) ||
      (data.project && (typeof data.project.title!=="string" || !okId(data.project.id) ||
        typeof data.project.ref!=="string" || !/^[a-f0-9]{24}$/.test(data.project.ref)))) throw Error("随身包项目信息不完整");
    for (const p of data.plates) {
      if (!Array.isArray(p.wells) || !p.wells.length || p.wells.length>96 ||
        !fields(p,["day","title","workflow","orientation"]) ||
        !p.wells.every(w=>Array.isArray(w) && w.every(scalar) && typeof w[0]==="string" && /^[A-H](?:[1-9]|1[012])$/.test(w[0])) ||
        new Set(p.wells.map(w=>w[0])).size!==p.wells.length) throw Error("孔板位置有重复或超出范围");
    }
    if (data.sops.some(s=>typeof s.title!=="string" || !fields(s,["protocol","status","version"]) ||
          !Array.isArray(s.steps) || s.steps.length>2000 || !s.steps.every(t=>typeof t==="string")) ||
        data.lots.some(l=>typeof l.code!=="string" || !fields(l,["sample","location","pos","box","material","status"]) ||
          (l.box_id!=null && (!okId(l.box_id) || !Number.isInteger(l.rows) || !Number.isInteger(l.cols) ||
           l.rows<1 || l.rows>16 || l.cols<1 || l.cols>16 || (l.pos && (!/^[A-P](?:[1-9]|1[0-6])$/.test(l.pos) ||
           l.pos.charCodeAt(0)-64>l.rows || Number(l.pos.slice(1))>l.cols))))))
      throw Error("请在电脑端检查步骤和冻存位置后重新生成");
    return data;
  }
  async function seal(data, input=makeCode()) {
    validate(data);
    const code=clean(input);
    if (!codeOK(code)) throw Error("口令格式无效");
    const bytesIn=utf8.encode(JSON.stringify(data));
    if (bytesIn.length>MAX_BYTES) throw Error("内容超过 10 MB，请分批传输");
    const small=await compress(bytesIn), compressed=small.length<bytesIn.length;
    const header=bytes(29);
    header[0]=Number(compressed);
    const key=await derive(code,header.slice(1,17));
    const cipher=await secure().encrypt({name:"AES-GCM",iv:header.slice(17),additionalData:header},key,compressed?small:bytesIn);
    const out=new Uint8Array(header.length+cipher.byteLength);
    out.set(header); out.set(new Uint8Array(cipher),header.length);
    return {code, text:MAGIC+base64(out)};
  }
  function packet(text) {
    const s=String(text||"").trim();
    if (s.length>14_000_000 || !s.startsWith(MAGIC) || s.length<65 || !/^[\w-]+$/.test(s.slice(MAGIC.length)))
      throw Error("无法识别 v1 加密包，请检查文件、版本或完整复制传输文本");
    return s;
  }
  async function unseal(text,input,kind) {
    const code=clean(input);
    if(!codeOK(code)) throw Error("请输入 16 位口令，可省略分隔符");
    const s=packet(text);
    let blob;
    try { blob=unbase64(s.slice(MAGIC.length)); } catch { throw Error("加密包格式不完整"); }
    if (blob[0]>1 || blob.length<46) throw Error("加密包格式不兼容");
    const key=await derive(code,blob.slice(1,17));
    let data;
    try {
      data=new Uint8Array(await secure().decrypt({name:"AES-GCM",iv:blob.slice(17,29),additionalData:blob.slice(0,29)},key,blob.slice(29)));
    } catch { throw Error("口令不匹配或文件已损坏。请核对发送端的口令后重试"); }
    const raw=blob[0] ? await compress(data,true) : data;
    if (raw.length>MAX_BYTES) throw Error("数据包过大，请分批传输");
    return validate(JSON.parse(decoder.decode(raw)),kind);
  }
  function frames(text) {
    const s=packet(text);
    const n=Math.ceil(s.length/SIZE);
    if (n>MAX_FRAMES) return [];
    const id=hex(5);
    return Array.from({length:n},(_,i)=>`LBQ1:${id}:${i+1}:${n}:${s.slice(i*SIZE,(i+1)*SIZE)}`);
  }
  function collector() {
    const seen=new Map();
    let total=0, id;
    return code=>{
      const m=/^LBQ1:([0-9a-f]{10}):(\d{1,2}):(\d{1,2}):([a-zA-Z\d._-]{1,270})$/.exec(code);
      if (!m) throw Error("请对准发送端的资料码");
      const [,tag,pos,count,segment]=m, index=Number(pos), n=Number(count);
      if (!index || index>n || n>MAX_FRAMES || (index<n && segment.length!==SIZE)) throw Error("资料码不完整");
      if (id && (id!==tag || total!==n || (seen.has(index) && seen.get(index)!==segment))) throw Error("请继续扫描同一组资料码，或重新开始");
      id=tag; total=n;
      seen.set(index,segment);
      const parts=Array.from({length:n},(_,i)=>seen.get(i+1));
      return {received:seen.size,total,missing:parts.flatMap((s,i)=>s?[]:[i+1]), text:seen.size===n?packet(parts.join("")):null};
    };
  }
  function qr(text) {
    const q=root.qrcode(0,"M");
    q.addData(text,"Byte"); q.make();
    const dim=q.getModuleCount(), size=(dim+8)*6;
    const canvas=document.createElement("canvas");
    canvas.width=canvas.height=size;
    canvas.setAttribute("role","img");
    canvas.setAttribute("aria-label","本地二维码");
    const ctx=canvas.getContext("2d");
    ctx.fillStyle="#fff"; ctx.fillRect(0,0,size,size); ctx.fillStyle="#101114";
    for(let r=0;r<dim;r++) for(let c=0;c<dim;c++) if(q.isDark(r,c)) ctx.fillRect((c+4)*6,(r+4)*6,6,6);
    return canvas;
  }
  function saveBlob(blob,name) {
    const a=document.createElement("a");
    a.href=URL.createObjectURL(blob); a.download=name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  }
  function shell(title,html) {
    const win=document.createElement("dialog");
    win.className="lb-transfer";
    win.setAttribute("aria-label",title);
    win.innerHTML=`<header><h2></h2><button type="button" class="tx-close">关闭</button></header><section>${html}</section><p class="tx-info" role="status"></p>`;
    win.querySelector("h2").textContent=title;
    win.querySelector(".tx-close").onclick=()=>win.close();
    for (const label of win.querySelectorAll(".tx-file")) {
      label.tabIndex=0;
      label.setAttribute("role","button");
      label.onkeydown=e=>{
        if(!e.isComposing && (e.key==="Enter" || e.key===" ")){
          e.preventDefault();
          label.querySelector("input").click();
        }
      };
    }
    win.addEventListener("close",()=>win.remove(),{once:true});
    document.body.append(win);
    win.showModal();
    return win;
  }
  function report(win,msg,error=false) {
    const field=win.querySelector(".tx-info");
    field.textContent=msg;
    field.classList.toggle("error",error);
  }
  async function send(data) {
    const isNotes=data.kind==="notes";
    const win=shell(isNotes?"回传电脑":"发送到手机",`<p class="tx-hint">正在加密…</p>`);
    let loop;
    win.addEventListener("close",()=>clearInterval(loop),{once:true});
    try {
      const {code,text}=await seal(data);
      if (!win.open) return false;
      const fileName=`LabBench-${isNotes?"速记":"随身包"}-${new Date().toISOString().slice(0,10)}.labpack`;
      const file=new File([text],fileName,{type:"application/octet-stream"});
      const slides=frames(text), share=!!navigator.canShare?.({files:[file]});
      const $=s=>win.querySelector(s);
      const target=isNotes ? "电脑端「手机助手 → 接收速记」" : "手机端「收发 → 接收随身包」";
      $("section").innerHTML=`<p class="tx-hint">在${target}扫码或打开文件，再核对口令。</p>
        <div class="tx-paper" ${slides.length?"":"hidden"}></div>
        <div class="tx-row tx-transport" ${slides.length>1?"":"hidden"}>
          <button type="button" data-prev>上一帧</button><button type="button" data-play>暂停</button>
          <span class="tx-index"></span><button type="button" data-next>下一帧</button></div>
        <div class="tx-row"><button type="button" data-save class="tx-primary">保存加密文件</button>
          ${share?'<button type="button" data-share>分享文件</button>':""}
          ${text.length<60000?'<button type="button" data-copy>复制密文</button>':""}</div>
        <div class="tx-key"><span>独立口令</span><strong></strong>
          <button type="button" data-key>显示口令码</button></div>
        <p class="tx-hint">口令与文件分开保管。关闭后无法找回此口令，可回到清单重新生成。${isNotes?"本次导出不会删除手机记录。":""}</p>`;
      const stage=$(".tx-paper"), play=$("[data-play]");
      const canvases=slides.map(qr);
      let index=0, keyMode=false;
      $(".tx-key strong").textContent=formatCode(code);
      function draw() {
        stage.hidden=!keyMode && !slides.length;
        stage.replaceChildren(...(keyMode?[qr(CODE+code)]:slides.length?[canvases[index]]:[]));
        $(".tx-index").textContent=`${index+1} / ${slides.length}`;
        $(".tx-transport").hidden=keyMode || slides.length<2;
      }
      function pause(){ clearInterval(loop); loop=null; play.textContent="播放"; }
      function start(){ if(slides.length<2 || keyMode) return; loop=setInterval(()=>step(1),850); play.textContent="暂停"; }
      function step(n){ index=(index+n+slides.length)%slides.length; draw(); }
      play.onclick=()=>loop ? pause() : start();
      $("[data-prev]").onclick=()=>{pause();step(-1);};
      $("[data-next]").onclick=()=>{pause();step(1);};
      $("[data-key]").onclick=e=>{
        pause();keyMode=!keyMode;draw();
        e.target.textContent=keyMode ? (slides.length?"返回资料码":"隐藏口令码") : "显示口令码";
        if(!keyMode) start();
      };
      $("[data-save]").onclick=()=>saveBlob(file,fileName);
      if (share) $("[data-share]").onclick=async()=>{
        try {await navigator.share({files:[file]});} catch(e) {if(e.name!=="AbortError") report(win,"请改用保存加密文件。",true);}
      };
      if ($("[data-copy]")) $("[data-copy]").onclick=async()=>{
        try {await navigator.clipboard.writeText(text); report(win,"已复制密文。请在另一端粘贴。");}
        catch {report(win,"无法访问剪贴板，请保存文件。",true);}
      };
      if (!slides.length) report(win,"本次内容较大，请通过加密文件交接。");
      draw();
      if(!matchMedia("(prefers-reduced-motion: reduce)").matches) start(); else pause();
    } catch(e) {
      win.querySelector("section").replaceChildren();
      report(win,e.message,true);
      return false;
    }
    return win;
  }


  function scan(onCode, label="扫描资料码") {
    const win=shell(label,`<div class="tx-scan"><video playsinline muted autoplay></video>
      <p>将二维码放在画面中央</p></div>
      <div class="tx-row"><label class="tx-file">读取图片<input type="file" accept="image/png,image/jpeg,image/webp" hidden></label>
      <button type="button" data-enable>打开相机</button></div>`);
    const video=win.querySelector("video"), enable=win.querySelector("[data-enable]");
    let stream, timer, pending=false;
    const canvas=document.createElement("canvas"), ctx=canvas.getContext("2d",{willReadFrequently:true});
    function stop() {
      clearTimeout(timer);
      stream?.getTracks().forEach(t=>t.stop());
      stream=null; video.srcObject=null;
      enable.hidden=false;
    }
    function watch() { if (document.hidden) stop(); }
    document.addEventListener("visibilitychange",watch);
    win.addEventListener("close",()=>{stop();document.removeEventListener("visibilitychange",watch);},{once:true});
    function read(source,w,h,manual=false) {
      if (!w || !h || !win.open) return;
      const scale=Math.min(1,1300/Math.max(w,h));
      canvas.width=Math.round(w*scale); canvas.height=Math.round(h*scale);
      ctx.drawImage(source,0,0,canvas.width,canvas.height);
      const p=ctx.getImageData(0,0,canvas.width,canvas.height);
      const hit=root.jsQR(p.data,p.width,p.height,{inversionAttempts:"dontInvert"});
      if (!hit) {
        if (manual) report(win,"没有识别到二维码，请选择清晰的正面图片",true);
        return;
      }
      const status=onCode(hit.data);
      if (status===true) { stop(); win.close(); }
      else if (status) report(win,status);
    }
    function loop(){
      if (!win.open || !stream) return;
      try { if(video.readyState>=2) read(video,video.videoWidth,video.videoHeight); }
      catch(e){report(win,e.message,true);}
      if(win.open && stream) timer=setTimeout(loop,155);
    }
    async function start(){
      if(pending || stream) return;
      pending=true;
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw Error();
        stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"},width:{ideal:1280},height:{ideal:960}},audio:false});
        if (!win.open || document.hidden) { stop(); return; }
        video.srcObject=stream;
        await video.play();
        enable.hidden=true; loop();
      } catch {
        stop();
        if (win.open) report(win,"相机暂不可用。可从图片识别，或关闭后选文件、粘贴文本。",true);
      } finally { pending=false; }
    }
    enable.onclick=start;
    win.querySelector("input").onchange=async e=>{
      const file=e.target.files?.[0];
      e.target.value="";
      if (!file) return;
      stop();
      try {
        if (file.size>15_000_000 || !/^image\/(jpeg|png|webp)$/.test(file.type)) throw Error("请选择 15 MB 以内的 JPEG、PNG 或 WebP 图片");
        const picture=await createImageBitmap(file);
        try {read(picture,picture.width,picture.height,true);} finally {picture.close();}
      } catch(e) { report(win,e.message,true); }
    };
    void start();
    return win;
  }
  function receive(kind, apply, initialFile) {
    const mobile=kind==="pack";
    const win=shell(mobile?"接收随身包":"接收速记",`<p class="tx-hint">${mobile?"打开电脑生成的随身包，仅带入已选项目内容。":"先解密核对，再选中要追加到项目的速记。不会自动扣减库存。"}</p>
      <div class="tx-row"><button type="button" data-scan class="tx-primary">扫描资料码</button>
        <label class="tx-file">选择加密文件<input type="file" class="tx-file-input" accept=".labpack,.txt,application/octet-stream" hidden></label>
        <button type="button" data-paste>粘贴密文</button></div>
      <textarea class="tx-payload" rows="3" placeholder="在这里粘贴 LBP1. 开头的密文" aria-label="传输密文" spellcheck="false" hidden></textarea>
      <p class="tx-picked" role="status">尚未选择资料</p>
      <label class="tx-caption">16 位独立口令
        <input class="tx-pass" type="text" inputmode="text" maxlength="30" placeholder="XXXX-XXXX-XXXX-XXXX" autocapitalize="characters" spellcheck="false" autocomplete="off">
      </label><div class="tx-row">
        <button type="button" data-code>扫描口令码</button>
        <button type="button" data-read class="tx-primary">解密并核对</button></div>`);
    const $=s=>win.querySelector(s), field=$(".tx-pass"), input=$(".tx-payload"), unlock=$("[data-read]");
    const status=$(".tx-picked");
    let text="", ticket=0;
    function reset(){
      text=""; input.value=""; input.hidden=true; ticket++;
      status.textContent="尚未选择资料"; report(win,"");
    }
    function setData(s,name) {
      text=packet(s);
      status.textContent=name;
      input.hidden=true;
      report(win,"");
      field.focus();
    }
    async function load(file){
      if (!file) return;
      reset();
      const at=ticket;
      try {
        if(file.size>14_000_000) throw Error("文件太大，请分批传输");
        const payload=await file.text();
        if (ticket===at && win.open) setData(payload,file.name);
      } catch(e) { if(ticket===at) report(win,e.message,true); }
    }
    $(".tx-file-input").onchange=e=>{void load(e.target.files?.[0]);e.target.value="";};
    $("[data-paste]").onclick=()=>{
      reset(); input.hidden=false;input.focus();
    };
    input.oninput=()=>{ status.textContent=input.value.trim()?"已输入密文":"尚未选择资料"; };
    $("[data-scan]").onclick=()=>{
      reset();
      const collect=collector();
      scan(s=>{
        const batch=collect(s);
        if (batch.text) { setData(batch.text,"已扫齐 "+batch.total+" 帧资料码"); return true; }
        return `已接收 ${batch.received} / ${batch.total} 帧，还缺 ${batch.missing.join("、")}`;
      });
    };
    $("[data-code]").onclick=()=>scan(s=>{
      if (!s.startsWith(CODE) || !codeOK(s.slice(CODE.length))) throw Error("请先在发送端选择「显示口令码」");
      field.value=formatCode(s.slice(CODE.length)); report(win,"已读取口令");
      return true;
    },"扫描独立口令");
    unlock.onclick=async()=>{
      if (unlock.disabled) return;
      const value=input.hidden ? text : input.value;
      if(!value.trim()) {report(win,"请先选择文件、扫描资料码或粘贴密文",true);return;}
      const at=ticket;
      unlock.disabled=true;
      report(win,"正在校验…");
      try {
        const data=await unseal(value,field.value,kind);
        if (!win.open || at!==ticket) return;
        if(await apply(data)!==false) win.close(); else report(win,"已取消，原内容仍保留");
      } catch(e) { report(win,e.message,true); }
      finally {unlock.disabled=false;}
    };
    field.onkeydown=e=>{ if(e.key==="Enter" && !e.isComposing) unlock.click(); };
    if(initialFile) void load(initialFile);
    return win;
  }
  root.LabTransfer={send,receive,scan,saveBlob,qr,packet,validate,frames,collector,seal,unseal,makeCode,formatCode,hex,derive,bytes};
})(globalThis);
