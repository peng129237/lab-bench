/* A local, explicitly confirmed gallery, independent of the record form. */
(function (root) {
  "use strict";
  const MAX_BATCH = 8, MAX_IMAGES = 24, EDGE = 2048, MAX_BYTES = 1280 * 1024;
  const accept = "image/png,image/jpeg,image/webp";
  const receive = Symbol("receive-record-images");
  const icon = (key, n=16) => root.LabIcons.icon(key,n);
  const esc = value => root.LabBridge.esc(value);
  const size = bytes => bytes < 1024*1024 ? Math.max(1,Math.round(bytes/1024))+" KB" : (bytes/(1024*1024)).toFixed(1)+" MB";
  const jpeg = data => "data:image/jpeg;base64,"+data;
  const unsupported = "仅接受 PNG、JPEG 和 WebP 静态图片";
  const hiddenByPanel = () => !!document.querySelector("dialog[open], #sheet:not([hidden]), #picker:not([hidden]), #project-dialog:not([hidden]), #cmdk:not([hidden])");

  // Check dimensions before decoding a large bitmap. The server independently
  // verifies and decodes every image, including these browser-generated copies.
  function inspect(bytes) {
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    const section = pos => String.fromCharCode(...bytes.slice(pos,pos+4));
    const u16 = pos => view.getUint16(pos);
    const u24 = pos => bytes[pos] + (bytes[pos+1]<<8) + (bytes[pos+2]<<16);
    let mime = "", width, height, animated = false;
    if (bytes.length < 30) throw new Error(unsupported);
    if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a && section(12)==="IHDR") {
      mime = "image/png";
      width=view.getUint32(16); height=view.getUint32(20);
      for (let p=8;p+12<=bytes.length;p+=12+view.getUint32(p)) {
        if (section(p+4)==="IDAT") break;
        if (section(p+4)==="acTL") { animated=true; break; }
      }
    } else if (u16(0)===0xffd8) {
      mime="image/jpeg";
      let pos=2;
      while (pos+8<bytes.length && bytes[pos]===255) {
        while (bytes[pos]===255) pos++;
        const mark=bytes[pos++];
        if (pos+7>bytes.length || mark===0xda || mark===0xd9) break;
        if ([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(mark)) {
          height=u16(pos+3); width=u16(pos+5); break;
        }
        const length=u16(pos);
        if (length<2) break;
        pos+=length;
      }
    } else if (section(0)==="RIFF" && section(8)==="WEBP") {
      mime="image/webp";
      if (section(12)==="VP8X") {
        animated=!!(bytes[20]&2); width=u24(24)+1; height=u24(27)+1;
      } else if (section(12)==="VP8L") {
        const bits=view.getUint32(21,true);
        width=1+(bits&0x3fff); height=1+((bits>>>14)&0x3fff);
      } else if (section(12)==="VP8 ") {
        width=view.getUint16(26,true)&0x3fff; height=view.getUint16(28,true)&0x3fff;
      }
    }
    if (!width || !height || animated) throw new Error(unsupported);
    if (width>12000 || height>12000 || width*height>24000000) throw new Error("请先缩小到 2400 万像素以内，单边不超过 12000 像素");
    return mime;
  }

  async function prepare(file) {
    if (!file.size || file.size>16*1024*1024) throw new Error("请选择 16 MB 以内的图片");
    const mime=inspect(new Uint8Array(await file.arrayBuffer()));
    if (file.type && file.type!==mime && file.type!=="application/octet-stream") throw new Error("图片内容与文件格式不符");
    let bitmap;
    try { bitmap=await createImageBitmap(file,{imageOrientation:"from-image"}); }
    catch { throw new Error("无法读取图片，请检查文件是否完整"); }
    try {
      const scale=Math.min(1,EDGE/Math.max(bitmap.width,bitmap.height));
      const width=Math.max(1,Math.round(bitmap.width*scale)), height=Math.max(1,Math.round(bitmap.height*scale));
      if (scale===1 && file.size<=MAX_BYTES) return {blob:file,mime,width,height};
      const canvas=document.createElement("canvas");
      canvas.width=width; canvas.height=height;
      const ctx=canvas.getContext("2d",{alpha:false});
      ctx.fillStyle="#fff"; ctx.fillRect(0,0,width,height);
      ctx.imageSmoothingQuality="high";
      ctx.drawImage(bitmap,0,0,width,height);
      for (const quality of [.93,.82,.69,.55]) {
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",quality));
        if (blob && blob.size<=MAX_BYTES) return {blob,mime:"image/jpeg",width,height};
      }
      throw new Error("压缩后仍太大，请先缩小");
    } finally { bitmap.close(); }
  }

  function encode(blob) {
    return new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onerror=()=>reject(new Error("无法读取图片，请重新选择"));
      reader.onload=()=>resolve(reader.result.split(",")[1]);
      reader.readAsDataURL(blob);
    });
  }

  function popup(title,owner,content) {
    const dialog=document.createElement("dialog");
    dialog.className="ri-dialog";
    dialog.setAttribute("aria-label",title);
    dialog.innerHTML=`<header><div><h2>${esc(title)}</h2><p>${esc(owner)}</p></div>
      <button type="button" data-ri-close class="icon-close" aria-label="关闭">${icon("x")}</button></header>
      ${content}<p role="status" class="ri-error"></p>`;
    dialog.querySelector("[data-ri-close]").onclick=()=>dialog.close();
    for (const type of ["dragover","drop"]) dialog.addEventListener(type,event=>{
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect="none";
    });
    dialog.addEventListener("cancel",e=>{if(dialog.hasAttribute("aria-busy")) e.preventDefault();});
    dialog.addEventListener("keydown",e=>{if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==="s") e.preventDefault();});
    dialog.addEventListener("close",()=>dialog.remove(),{once:true});
    document.body.append(dialog);
    dialog.showModal();
    return dialog;
  }

  async function perform(dialog,task) {
    if (!dialog.open || dialog.hasAttribute("aria-busy")) return;
    const controls=[...dialog.querySelectorAll("button:enabled,input:enabled")];
    const previous=document.activeElement;
    dialog.setAttribute("aria-busy","true");
    controls.forEach(el=>el.disabled=true);
    const message=dialog.querySelector(".ri-error");
    message.textContent="";
    try { await task(); }
    catch(error) { message.textContent=error.message; }
    finally {
      dialog.removeAttribute("aria-busy");
      controls.forEach(el=>el.disabled=false);
      if (dialog.open && previous?.isConnected) previous.focus({preventScroll:true});
    }
  }

  function mount(host,record) {
    if (!host || !record?.id || !record.project_id || !record.record_revision) return;
    const target={record_id:record.id,project_id:record.project_id,record_revision:record.record_revision};
    const owner="已保存记录 · "+(record.title||"未命名记录");
    const here=()=>host.isConnected && host[receive]===stage;
    const api=(action,body={})=>root.LabBridge.api("POST","/api/record-images/"+action,{...target,...body});
    host.innerHTML=`<div class="ri-heading"><strong>图片副本 <span data-ri-count></span></strong>
      <button type="button" class="btn-ghost small" data-ri-refresh>${icon("rotate",14)} 刷新图片</button></div>
      <button type="button" class="ri-drop" data-ri-select disabled>
        ${icon("upload",19)}<span>拖入图片或 <kbd>Ctrl+V</kbd> 粘贴截图</span><b>选择图片</b>
      </button>
      <input type="file" multiple hidden accept="${accept}">
      <p class="help">确认后仅在本机保存压缩预览副本，原图请另存。支持 PNG、JPEG、WebP，每次最多 8 张。</p>
      <p role="status" class="ri-error"></p><div class="ri-gallery"></div>`;
    const input=host.querySelector("input"), select=host.querySelector("[data-ri-select]");
    const gallery=host.querySelector(".ri-gallery"), refresh=host.querySelector("[data-ri-refresh]");
    const error=host.querySelector(".ri-error");
    let page=null, loading=false;
    function paint(next) {
      if (!here()) return;
      page=next;
      error.textContent="";
      host.querySelector("[data-ri-count]").textContent=page.items.length+" / "+MAX_IMAGES;
      gallery.innerHTML=page.items.map(item=>`<button type="button" data-ri-id="${item.id}" title="查看图片 · ${esc(item.caption||item.created_at)}">
        <img alt="" src="${jpeg(item.thumbnail)}"><span>${esc(item.caption||"图片 "+item.id)}</span>
        <small>${item.width} × ${item.height} · ${size(item.size)}</small></button>`).join("");
      select.disabled=page.items.length>=MAX_IMAGES;
    }
    async function reload() {
      if (loading) return;
      loading=true; refresh.disabled=select.disabled=true;
      try { paint(await api("list")); }
      catch(e) { error.textContent=e.message; }
      finally { refresh.disabled=false; loading=false; }
    }
    async function write(action,payload,revision,dialog) {
      if (!here()) throw new Error("当前记录已切换，请重新打开原记录");
      const next=await api(action,{...payload,revision,confirmed:true});
      if (!here()) { dialog.close(); return; }
      paint(next);
      dialog.close();
      const count=(payload.images?.length||0)-next.skipped;
      const text=action==="delete"?"已删除图片副本":action==="caption"?"已保存图片说明":
        (count?"已归档 "+count+" 张图片副本":"没有新增副本")+(next.skipped?"，跳过 "+next.skipped+" 张重复图片":"");
      root.LabBridge.toast(text);
      if (action==="add" && document.activeElement!==document.body) return;
      const focus=gallery.querySelector('[data-ri-id="'+payload.image_id+'"]')||(!select.disabled?select:refresh);
      focus.focus({preventScroll:true});
    }

    async function stage(files) {
      if (!here() || !files.length || hiddenByPanel()) return;
      if (!page || loading) { root.LabBridge.toast("请等图片列表加载完成后重试",true); return; }
      if (files.length>MAX_BATCH || page.items.length+files.length>MAX_IMAGES) {
        root.LabBridge.toast("每次最多 8 张，这条记录还可归档 "+(MAX_IMAGES-page.items.length)+" 张",true);return;
      }
      const revision=page.revision;
      const dialog=popup("核对图片",owner,`<div class="ri-stage"></div>
        <p class="ri-note">仅归档压缩预览副本，最长边 2048 像素。请保留原图。此操作不会保存实验表单或扣减库存。</p>
        <footer><span class="ri-progress" role="status"></span>
        <button type="button" class="btn-secondary" data-ri-cancel>取消</button>
        <button type="button" class="btn" data-ri-commit disabled>确认归档</button></footer>`);
      const staged=[], urls=[];
      const list=dialog.querySelector(".ri-stage"), commit=dialog.querySelector("[data-ri-commit]");
      const progress=dialog.querySelector(".ri-progress");
      dialog.querySelector("[data-ri-cancel]").onclick=()=>dialog.close();
      dialog.addEventListener("close",()=>urls.forEach(url=>URL.revokeObjectURL(url)),{once:true});
      let ready=false, rejected=0;
      function count() {
        if (!ready) return;
        commit.disabled=!staged.length;
        commit.textContent=staged.length?"确认归档 "+staged.length+" 张":"确认归档";
        progress.textContent=rejected?rejected+" 个文件无法加入":staged.length?"点击图片放大核对":"没有可归档的图片";
        progress.classList.toggle("ri-warning",rejected>0);
      }
      for (const [i,file] of files.entries()) {
        if (!dialog.open) return;
        progress.textContent=`读取图片 ${i+1} / ${files.length}`;
        const row=document.createElement("div");
        const name=file.name||("截图 "+(i+1));
        try {
          const item=await prepare(file);
          if (!dialog.open) return;
          const url=URL.createObjectURL(item.blob);urls.push(url);
          row.className="ri-row";
          row.innerHTML=`<button class="ri-photo" type="button" aria-label="放大预览" aria-expanded="false"><img src="${url}" alt=""></button>
            <div><strong>${esc(name)}</strong><small>${item.width} × ${item.height}</small>
            <input aria-label="图片 ${i+1} 的说明" maxlength="100" placeholder="添加说明（可选）"></div>
            <button type="button" class="btn-ghost small" data-ri-remove>移除</button>`;
          item.input=row.querySelector("input");
          staged.push(item);
          const zoom=row.querySelector(".ri-photo");
          zoom.onclick=()=>{const expanded=row.classList.toggle("expanded");zoom.setAttribute("aria-expanded",String(expanded));
            zoom.setAttribute("aria-label",expanded?"收起预览":"放大预览");};
          row.querySelector("[data-ri-remove]").onclick=()=>{
            staged.splice(staged.indexOf(item),1);row.remove();count();
            (list.querySelector("[data-ri-remove]")||dialog.querySelector("[data-ri-cancel]")).focus();
          };
        } catch(e) {
          rejected++;
          row.className="ri-error";row.textContent=name+" · "+e.message;
          list.prepend(row);
          continue;
        }
        list.append(row);
      }
      ready=true;count();
      commit.onclick=()=>perform(dialog,async()=>{
        const images=[];
        for (const item of staged) images.push({mime:item.mime,data:await encode(item.blob),caption:item.input.value.trim()});
        await write("add",{images},revision,dialog);
      });
    }

    async function view(item) {
      const revision=page.revision, image_id=item.id;
      const dialog=popup("图片预览",owner,`<div class="ri-large" role="status">正在读取本机副本…</div>
        <p class="ri-note">压缩预览副本 · ${item.width} × ${item.height} · ${size(item.size)} · ${esc(item.created_at)}</p>
        <label>图片说明<input type="text" maxlength="100" placeholder="添加说明（可选）"></label>
        <footer><button type="button" class="btn-danger small" data-ri-delete>删除副本</button>
        <button type="button" class="btn-secondary" data-ri-download disabled>${icon("download")} 下载副本</button>
        <button type="button" class="btn" data-ri-save disabled>保存说明</button></footer>`);
      const note=dialog.querySelector("input"), save=dialog.querySelector("[data-ri-save]");
      const download=dialog.querySelector("[data-ri-download]"), area=dialog.querySelector(".ri-large");
      note.value=item.caption;
      note.oninput=()=>{save.disabled=note.value.trim()===item.caption;};
      save.onclick=()=>perform(dialog,()=>write("caption",{image_id,caption:note.value.trim()},revision,dialog));
      dialog.querySelector("[data-ri-delete]").onclick=()=>perform(dialog,async()=>{
        const ok=await root.LabDialogs.ask({title:"删除这张图片副本？",message:"只删除本条记录中的压缩副本，无法从回收站恢复。原图和附件路径保留。",
          details:item.caption||item.created_at,accept:"删除副本",destructive:true});
        if (ok && dialog.open) await write("delete",{image_id},revision,dialog);
      });
      try {
        const result=await api("get",{image_id,revision});
        if (!dialog.open) return;
        const image=new Image();
        image.src=jpeg(result.data);image.alt=item.caption||"归档图片";
        const zoom=document.createElement("button");
        zoom.type="button";
        function fit(actual) {
          area.classList.toggle("actual",actual);
          zoom.setAttribute("aria-pressed",String(actual));
          zoom.title=actual?"适应窗口":"查看实际尺寸";
          zoom.setAttribute("aria-label",zoom.title);
        }
        fit(false);
        zoom.append(image);
        zoom.onclick=()=>fit(!area.classList.contains("actual"));
        area.replaceChildren(zoom);
        download.disabled=false;
        download.onclick=()=>{
          const bytes=Uint8Array.from(atob(result.data),c=>c.charCodeAt(0));
          root.LabTransfer.saveBlob(new Blob([bytes],{type:"image/jpeg"}),"记录-"+record.id+"-预览副本-"+image_id+".jpg");
        };
      } catch(e) { area.textContent=e.message; }
    }

    host[receive]=stage;
    input.onchange=()=>{const files=Array.from(input.files);input.value="";void stage(files);};
    select.onclick=()=>input.click();
    refresh.onclick=reload;
    gallery.onclick=e=>{
      const node=e.target.closest("[data-ri-id]");
      const item=page?.items.find(it=>it.id===Number(node?.dataset.riId));
      if (item && !loading && !hiddenByPanel()) void view(item);
    };
    const area=host.closest("#record-form")||host;
    area.addEventListener("dragover",e=>{
      if (!here() || hiddenByPanel() || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();e.dataTransfer.dropEffect="copy";select.classList.add("dragging");
    });
    area.addEventListener("dragleave",e=>{if(!area.contains(e.relatedTarget))select.classList.remove("dragging");});
    area.addEventListener("drop",e=>{
      if (!here() || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();select.classList.remove("dragging");
      void stage(Array.from(e.dataTransfer.files));
    });
    void reload();
  }

  // Excel also places an image on the clipboard. Let any accompanying text,
  // especially TSV, reach the record editor. No clipboard polling or reads.
  if (typeof document!=="undefined") document.addEventListener("paste",event=>{
    const host=document.getElementById("record-images"), data=event.clipboardData;
    if (!host?.[receive] || event.defaultPrevented || !data || hiddenByPanel()) return;
    if (!host.contains(event.target) && (data.getData("text/plain") || event.target.closest?.("#record-table,[contenteditable=true]"))) return;
    const files=Array.from(data.files||[]).filter(file=>file.type.startsWith("image/"));
    if (!files.length) return;
    event.preventDefault();
    void host[receive](files);
  });
  root.LabRecordImages={mount};
  if (typeof module==="object" && module.exports) module.exports={inspect};
})(globalThis);
