/* Desktop end of the mobile workflow. No pairing listener, no remote data service. */
(function(root) {
  "use strict";
  const MOBILE_URL="https://peng129237.github.io/lab-bench/";
  const T=root.LabTransfer;
  const bridge=()=>root.LabBridge, esc=value=>bridge().esc(value);
  const icon=(name,size=16)=>root.LabIcons.icon(name,size);
  const post=(key,body)=>bridge().api("POST","/api/field/"+key,body);
  const heading=title=>root.LabShortcuts.head(title);
  const alert=error=>bridge().toast(error.message,true);
  const label=(...fields)=>fields.filter(Boolean).join(" · ");
  const one=id=>document.getElementById(id);
  const active=slot=>slot.isConnected && !one("sheet").hidden;
  function tubeCodes(text,splitMissing=[]) {
    // An identifier can itself contain a space, a comma or a semicolon.
    const split=new Set(splitMissing);
    const parts=String(text).split(/[\r\n\t]+/).map(s=>s.trim()).filter(Boolean);
    return [...new Set(parts.flatMap(code=>split.has(code)?code.split(/[ ,，;；\u3000]+/).filter(Boolean):[code]))];
  }
  function tubeLabel(raw) {
    const m=/^LB1:LOT:([1-9]\d*):([1-9]\d*):(.+)$/.exec(raw);
    if (!m || !Number.isSafeInteger(+m[1]) || !Number.isSafeInteger(+m[2])) throw Error("请扫描 LabBench 批次标签");
    let code;
    try {code=decodeURIComponent(m[3]);} catch {throw Error("批次编号无法识别，请核对标签");}
    if (!code.trim() || /[\r\n\t]/.test(code) || code.length>160) throw Error("批次编号无效，请核对标签");
    return {project:+m[1],id:+m[2],code};
  }
  if (typeof module!=="undefined" && module.exports && typeof document==="undefined") {
    module.exports={tubeCodes,tubeLabel};return;
  }
  const projectSelect=(id,empty="请选择项目")=>`<select id="field-project" aria-label="选择项目">
    <option value="">${empty}</option>${bridge().state.projects.map(p=>`<option value="${p.id}" ${p.id===id?"selected":""}>${esc(p.title)} · #${p.id}</option>`).join("")}</select>`;
  function warn(slot,error) {
    slot.textContent=error?.message||String(error); slot.classList.add("field-error");
  }
  function row(key,id,title,detail,selected=false) {
    return `<label class="field-select"><input type="checkbox" data-set="${key}" value="${id}" ${selected?"checked":""}>
      <span><strong>${esc(title)}</strong><small>${esc(detail)}</small></span></label>`;
  }
  function group(key,title,rows,expanded=false) {
    if (!rows.length) return "";
    return `<details data-field-group="${key}" ${expanded?"open":""}><summary>${title}<span>${rows.length}</span></summary>
      ${rows.length>6 ? '<input type="search" placeholder="在此组筛选" aria-label="筛选条目" autocomplete="off">':""}
      <div class="field-list">${rows.join("")}</div></details>`;
  }
  function open({project,plate,sop,lots=[],file,receive=false}={}) {
    const b=bridge(), s=b.state;
    const pid=project || s.project?.project.id || (s.projects.length===1 ? s.projects[0].id : null);
    b.openSheet(heading("手机助手")+`<div id="field-desktop">
      <div class="field-install"><div id="field-app-code"></div><div><strong>在手机上打开 LabBench</strong>
        <p>用手机相机扫码，在浏览器添加到主屏幕。首次打开需联网。此码仅含应用地址。</p>
        <button type="button" class="btn-ghost small" id="field-address">复制网址</button>
        <a target="_blank" rel="noopener noreferrer" href="${MOBILE_URL}">${MOBILE_URL.replace("https://","")}</a></div></div>
      <div class="field-tabs" role="group" aria-label="交接方式">
        <button type="button" data-dir="send">带到手机</button>
        <button type="button" data-dir="receive">接收速记</button>
      </div>
      <div id="field-body"></div></div>`);
    const host=one("field-desktop"), area=one("field-body");
    one("field-app-code").append(T.qr(MOBILE_URL));
    one("field-address").onclick=async()=>{
      try {await navigator.clipboard.writeText(MOBILE_URL); b.toast("已复制手机端网址");}
      catch {b.toast("请选中右侧网址复制");}
    };
    function activate(dir) {
      host.querySelectorAll("[data-dir]").forEach(el=>el.setAttribute("aria-pressed",String(el.dataset.dir===dir)));
      if(dir==="receive") receiveNotes(area,pid);
      else sendChoices(area,pid,{plate,sop,lots});
    }
    host.querySelectorAll("[data-dir]").forEach(el=>el.onclick=()=>activate(el.dataset.dir));
    activate(file || receive ? "receive" : "send");
    if (file) one("field-receive").start(file);
  }
  function sendChoices(area,pid,pre) {
    const s=bridge().state;
    area.innerHTML=`<div class="stack"><label>所属项目 ${projectSelect(pid,"仅全局 SOP 和试剂")}</label>
      <p class="help">仅发送勾选内容及所选项目名称。孔板含样本标签，冻存清单含编号和位置。请检查自填文字中的身份信息。</p>
      <div id="field-groups"></div><div role="status" id="field-status"></div>
      <div class="field-bottom"><span class="help" id="field-count"></span>
      <button type="button" class="btn" id="field-send" disabled>${icon("phone")} 生成随身包</button></div>
      <p class="help">手机显示发送时的快照，无法实时反映后续移位和库存变化。交接无需开放电脑端口。</p></div>`;
    const groups=one("field-groups"), projects=one("field-project"), status=one("field-status");
    const submit=one("field-send"), count=one("field-count");
    let generation=0, source=null;
    const ids=key=>[...groups.querySelectorAll(`[data-set="${key}"]:checked`)].map(c=>Number(c.value));
    function summary() {
      const n=groups.querySelectorAll("[data-set]:checked").length;
      submit.disabled=!n;
      count.textContent=n?`已选 ${n} 项`:"勾选要带走的内容";
      for(const el of groups.querySelectorAll("[data-field-group]")) {
        const selected=el.querySelectorAll("input:checked").length, total=el.querySelectorAll("[data-set]").length;
        el.querySelector("summary span").textContent=selected?`${selected} / ${total}`:total;
      }
    }
    async function load(initial=false) {
      const at=++generation;
      const selected=Number(projects.value)||null;
      count.textContent=""; status.textContent="正在读取清单…"; status.classList.remove("field-error"); submit.disabled=true;
      groups.replaceChildren();
      try {
        const cat=await post("catalog",{project_id:selected});
        if (at!==generation || !active(groups)) return;
        source=cat.project;
        const p=initial ? pre : {lots:[]};
        const list=[];
        list.push(group("tasks","今日及逾期安排",cat.tasks.map(t=>row("tasks",t.id,t.title,
          label(t.date,[t.start,t.end].filter(Boolean).join("–"),t.machine,t.status))),!p.plate && !p.sop && !p.lots.length));
        if (p.lots.length) list.push(group("lots","选中的批次",[`<label class="field-select"><input data-set="lots" type="checkbox" value="1" checked>
          <span><strong>仅携带已选 ${p.lots.length} 个批次</strong><small>无需再勾选整盒</small></span></label>`],true));
        list.push(group("plates","qPCR 孔板",cat.plates.map(w=>row("plates",w.id,w.title||"未命名孔板",
          label(w.workflow,w.day,w.count+" 孔","#"+w.id),w.id===p.plate)),!!p.plate || !p.sop && !p.lots.length));
        list.push(group("boxes","冻存盒 · 限所选项目",cat.boxes.map(box=>row("boxes",box.id,box.name,label(box.temp,box.freezer,box.shelf,box.rack,box.count+" 管","#"+box.id))),!cat.plates.length&&!p.sop&&!p.lots.length));
        list.push(group("sops","SOP 方案",cat.sops.map(item=>row("sops",item.id,item.title,
          label("v"+item.version,item.status),item.id===p.sop)),!!p.sop||!selected));
        list.push(group("reagents","试剂位置与库存",[...s.reagents].sort((a,b)=>Number(!!b.favorite)-Number(!!a.favorite))
          .map(r=>row("reagents",r.id,r.name,label(r.lot,r.location,r.storage,r.status,"#"+r.id))),!cat.sops.length&&!cat.plates.length));
        groups.innerHTML=list.join("") || '<p class="help">当前没有可带走的内容。可先在手机上使用计时或速记。</p>';
        status.textContent="";
        if (p.plate && !ids("plates").length || p.sop && !ids("sops").length) throw Error("所选条目已经变化，请重新核对");
        summary();
      } catch(e) { if(at===generation) warn(status,e); }
    }
    groups.addEventListener("change",summary);
    groups.addEventListener("input",e=>{
      if(!e.target.matches('[type="search"]')) return;
      const term=e.target.value.trim().toLowerCase();
      e.target.closest("details").querySelectorAll(".field-select").forEach(el=>el.hidden=!el.textContent.toLowerCase().includes(term));
    });
    projects.onchange=()=>load();
    submit.onclick=async()=>{
      if (submit.disabled) return;
      const at=generation;
      submit.disabled=true;projects.disabled=true;status.textContent="";
      try {
        const input={project_id:source?.id || null,lots:ids("lots").length?pre.lots:[],plates:ids("plates"),boxes:ids("boxes"),sops:ids("sops"),reagents:ids("reagents")};
        input.tasks=[...groups.querySelectorAll('[data-set="tasks"]:checked')].map(el=>el.value);
        const pack=await post("pack",input);
        if(!active(groups) || generation!==at) return;
        if(pack.project?.ref!==source?.ref) throw Error("项目信息已经变化，请重选");
        await T.send(pack);
      } catch(e) {warn(status,e);}
      finally {projects.disabled=false;summary();}
    };
    void load(true);
  }
  function receiveNotes(area,pid) {
    const b=bridge();
    area.innerHTML=`<div class="stack"><label>存入项目 ${projectSelect(pid)}</label>
      <p class="help">在手机「速记」勾选需要回传的记录，打开回传包进行核对。仅新增进行中的通用记录，原实验和库存保持不变。</p>
      <div><button type="button" class="btn" id="field-receive">${icon("scan")} 扫码或打开回传包</button></div>
      <div id="field-review" aria-live="polite"></div></div>`;
    const projects=one("field-project"), start=one("field-receive"), preview=one("field-review");
    let data, generation=0;
    async function render() {
      const at=++generation;
      if (!data) return;
      const target=Number(projects.value);
      if (!target) {
        preview.textContent=`已解密 ${data.events.length} 条速记，请先选择存入项目。`;
        return;
      }
      preview.textContent="正在核对重复记录…";
      const input={schema:1,kind:"notes",events:data.events,project_id:target};
      try {
        const details=await post("review",input);
        if (at!==generation || !active(preview)) return;
        const newItems=details.items.filter(i=>i.state==="new");
        const moved=newItems.some(i=>i.mismatch);
        preview.innerHTML=`<p class="help">共 ${details.items.length} 条 · 可新增 ${newItems.length} 条 · ${esc(details.project.title)}</p>
          <div class="field-review-list">${details.items.map((it,i)=>{
            const note=data.events[i], can=it.state==="new";
            const state=it.state==="duplicate"?"已入账，跳过":it.state==="conflict"?"编号相同但内容不同，未导入":it.mismatch?"项目不符，需重新指派":"待确认";
            return `<label class="field-select"><input type="checkbox" data-event="${i}" ${can ? it.mismatch?"":"checked" : "disabled"}>
              <span><small>${esc(note.date+" "+note.time)} · ${state}</small>
              ${note.context?`<small>${esc(note.context)}</small>`:""}<strong>${esc(note.text || "现场照片")}</strong>
              ${note.photo?`<img src="data:image/jpeg;base64,${esc(note.photo)}" alt="现场照片预览" loading="lazy">`:""}</span></label>`;
          }).join("")}</div>
          ${moved ? `<label class="check"><input type="checkbox" id="field-reassign">将所选异项目速记重新指派给「${esc(details.project.title)}」</label>`:""}
          <div class="field-bottom"><span role="status" class="help"></span>
          <button type="button" class="btn" id="field-confirm">确认新增</button></div>`;
        const action=one("field-confirm"), msg=preview.querySelector("[role=status]");
        const chosen=()=>[...preview.querySelectorAll("input[data-event]:checked")].map(x=>Number(x.dataset.event));
        const update=()=>{
          const ids=chosen();
          action.disabled=!ids.length || (ids.some(i=>details.items[i].mismatch) && !one("field-reassign")?.checked);
          action.textContent=`确认新增 ${ids.length} 条`;
        };
        preview.onchange=update;
        update();
        action.onclick=async()=>{
          if (action.disabled) return;
          const picks=chosen();
          action.disabled=true; start.disabled=true; projects.disabled=true;
          const checkboxes=preview.querySelectorAll("input:not(:disabled)");
          checkboxes.forEach(el=>el.disabled=true);
          try {
            const saved=await post("accept",{...input,events:picks.map(i=>data.events[i]),project_ref:details.project.ref,reassign:!!one("field-reassign")?.checked});
            const created=saved.items.filter(i=>i.state==="saved");
            if (created.length) {
              try { await b.refreshStockViews(); if(b.state.project?.project.id===target) await b.reloadProject(); }
              catch { b.toast("记录已保存，请重新打开项目刷新列表"); }
            }
            if (!active(preview)) return;
            if (picks.length<newItems.length) {
              await render(); b.toast(`已新增 ${created.length} 条，其余速记可继续核对`);return;
            }
            data=null;
            preview.innerHTML=`<p>已新增 ${created.length} 条记录。重复项已跳过。</p>`+(created.length?
              '<button type="button" class="btn-secondary" id="field-show-record">查看新增记录</button>':"");
            if (created.length) one("field-show-record").onclick=async()=>{ b.closeSheet(); await b.openRecord(target,created[0].record_id); };
          } catch(e) {
            checkboxes.forEach(el=>el.disabled=false); update(); warn(msg,e);
          } finally {projects.disabled=false; start.disabled=false;}
        };
      } catch(e) {warn(preview,e);}
    }
    start.start=file=>T.receive("notes", async notes=>{
      data=notes;
      await render();
      preview.scrollIntoView({block:"nearest"});
    },file);
    start.onclick=()=>start.start();
    projects.onchange=render;
  }

  function lookup(query="",pid=null) {
    const b=bridge(), s=b.state;
    const current=pid||s.project?.project.id||null;
    b.openSheet(heading("批量找管")+`<div class="stack" id="field-pick">
      <p class="help">从 Excel 粘贴编号，每格一个。按冰箱、架、盒和孔位列出，保留前导零和编号内的空格。</p>
      ${projectSelect(current,"全部项目")}
      <textarea id="tube-codes" aria-label="样本或批次编号" rows="4" placeholder="T01&#10;T02&#10;T03" spellcheck="false"></textarea>
      <div class="row"><button type="button" class="btn" id="tube-match">查找位置</button>
        <button type="button" class="btn-secondary" id="tube-scan">${icon("scan")} 扫标签</button>
        <span class="help">Ctrl + Enter</span></div>
      <div class="field-matches"></div></div>`);
    const area=one("field-pick"), text=one("tube-codes"), projects=one("field-project");
    const button=one("tube-match"), output=area.querySelector(".field-matches");
    let generation=0, scanID=0;
    function reset(){generation++;output.replaceChildren();scanID=0;button.disabled=false;}
    text.oninput=projects.onchange=reset;
    text.onkeydown=e=>{if(!e.isComposing && e.ctrlKey && e.key==="Enter") button.click();};
    async function match(){
      if (button.disabled) return;
      const at=++generation;
      const codes=scanID?[text.value]:tubeCodes(text.value);
      output.classList.remove("field-error");
      if (!codes.length) { warn(output,"请先输入样本或批次编号");text.focus();return; }
      button.disabled=true;
      try {
        const result=await post("lookup",{project_id:Number(projects.value)||null,codes});
        if (at!==generation || !active(output)) return;
        const rows=scanID?result.lots.filter(r=>r.id===scanID && r.code===codes[0]):result.lots;
        if (scanID && !rows.length) throw Error("标签与当前台账不符，请核对项目及批次");
        const count=new Set(rows.map(r=>r.project_id)).size;
        output.innerHTML=`<div class="field-summary"><strong>匹配 ${rows.length} 管</strong>
          <span>${count} 个项目 · ${rows.filter(r=>!r.box_id).length} 管未关联盒位</span></div>
          ${result.missing.length?`<p class="field-error">未找到 ${result.missing.length} 个 · ${esc(result.missing.join("、"))}</p>`:""}
          ${rows.length?`<label class="check"><input type="checkbox" id="pick-all">选择全部在库批次</label>
          <div class="pick-list">${rows.map((r,i)=>`<div><label class="field-select">
            <input type="checkbox" value="${i}" ${r.status==="在库"||!r.status?"checked":""}>
            <span><small>${esc(label(r.project,r.material,r.status))}</small>
              <strong>${esc(r.code)}${r.sample!==r.code?` <small>${esc(r.sample)}</small>`:""}</strong>
              <small>${esc(r.location||"未登记位置")} ${r.box_id?` · 盒 #${r.box_id}`:""}</small></span></label>
            <button type="button" class="btn-secondary small" data-spot="${i}">${esc(r.pos || "详情")}</button></div>`).join("")}</div>
            <div class="row field-bottom"><span id="pick-count"></span>
            <button type="button" class="btn-ghost" id="pick-copy">复制位置</button>
            <button type="button" class="btn-secondary" id="pick-print">二维码标签</button>
            <button type="button" class="btn" id="pick-phone">带到手机</button></div>`:""}`;
        if (!scanID && result.missing.some(code=>tubeCodes(code,[code]).length>1)) {
          const split=document.createElement("button");
          split.type="button";split.className="btn-secondary small";
          split.textContent="按空格、逗号或分号拆分未找到的编号再查";
          split.onclick=()=>{
            const expanded=tubeCodes(text.value,result.missing);
            reset();text.value=expanded.join("\n");void match();
          };
          output.querySelector(".field-error").append(document.createElement("br"),split);
        }
        if (!rows.length) return;
        const boxes=[...output.querySelectorAll(".pick-list input")];
        const picked=()=>boxes.filter(i=>i.checked).map(i=>rows[Number(i.value)]);
        const all=one("pick-all");
        function update(){
          const list=picked();
          one("pick-count").textContent=`已选 ${list.length} 管`;
          all.checked=boxes.every((el,i)=>el.checked===(!rows[i].status||rows[i].status==="在库"));
          all.indeterminate=!all.checked && !!list.length;
          for(const btn of output.querySelectorAll(".field-bottom button")) btn.disabled=!list.length;
        }
        output.onchange=update;
        all.onchange=()=>boxes.forEach((el,i)=>{el.checked=all.checked && (!rows[i].status||rows[i].status==="在库");});
        update();
        output.onclick=e=>{
          const spot=e.target.closest("[data-spot]");
          if (!spot) return;
          const r=rows[Number(spot.dataset.spot)];
          b.closeSheet();
          if (r.box_id) b.openView("boxes",{boxId:r.box_id,lotId:r.id});
          else b.openSample(r.project_id,r.sample_id,r.id).catch(alert);
        };
        one("pick-copy").onclick=async()=>{
          const cell=x=>String(x??"").replace(/[\t\n\r]/g," ").replace(/^(\s*[=+@-])/,"'$1");
          const csv=["项目\t样本\t批次\t材料\t位置\t状态",...picked().map(r=>[r.project,r.sample,r.code,r.material,r.location,r.status].map(cell).join("\t"))].join("\r\n");
          try { await navigator.clipboard.writeText(csv); b.toast("已复制位置，可粘贴到 Excel"); }
          catch { const fallback=document.createElement("textarea");fallback.value=csv;output.append(fallback);fallback.select();b.toast("请按 Ctrl+C 复制位置"); }
        };
        one("pick-print").onclick=()=>root.LabTubeLabels.open(picked());
        one("pick-phone").onclick=()=>{
          const list=picked(), projects=new Set(list.map(r=>r.project_id));
          if(projects.size!==1) return b.toast("手机随身包按项目隔离，请只选择一个项目的批次",true);
          open({project:list[0].project_id,lots:list.map(r=>r.id)});
        };
      } catch(error){if (at===generation) warn(output,error);}
      finally {if(at===generation) button.disabled=false;}
    }
    button.onclick=match;
    one("tube-scan").onclick=()=>T.scan(s=>{
      const lot=tubeLabel(s);
      if(!b.state.projects.some(p=>p.id===lot.project)) throw Error("标签来自另一个台账或项目已移除");
      reset();projects.value=String(lot.project);scanID=lot.id;text.value=lot.code;void match();return true;
    },"扫描冻存管标签");
    text.value=query;
    if(query) void match(); else text.focus();
  }
  document.addEventListener("click", async event=>{
    const el=event.target.closest("[data-pair-plate],[data-pair-sop],[data-field-photo]");
    if (!el) return;
    try {
      const item=el.dataset;
      if (item.pairPlate) return open({plate:Number(item.pairPlate)});
      if (item.pairSop) return open({sop:Number(item.pairSop)});
      if (item.fieldPhoto) {
        const {jpeg}=await post("photo",{id:Number(item.fieldPhoto)});
        if (!el.isConnected) return;
        bridge().openSheet(heading("现场照片")+`<div class="stack"><p class="help">手机压缩副本，原始照片请另行保存。</p>
          <img class="field-image" src="data:image/jpeg;base64,${esc(jpeg)}" alt="现场照片">
          <div><button id="field-save-photo" class="btn-secondary">保存 JPEG</button></div></div>`);
        one("field-save-photo").onclick=()=>T.saveBlob(new Blob([Uint8Array.from(atob(jpeg),c=>c.charCodeAt(0))],{type:"image/jpeg"}),"LabBench-"+item.fieldPhoto+".jpg");
      }
    } catch(error) {alert(error);}
  });
  root.LabField={open,lookup};
})(globalThis);
