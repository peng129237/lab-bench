/* The workbench and Ctrl+K share a single catalogue of actions. */
(function (root) {
  "use strict";
  const b = () => root.LabBridge;
  const esc = value => b().esc(value);
  const icon = (name, n=17) => root.LabIcons.icon(name,n);
  const commands = [
    ["cq","upload","导入 qPCR 结果","批量导入 Excel 文件夹 拖放 Cq Ct 分析 孔板"],
    ["pick","pin","批量找管","冻存盒 位置 批次 查找 样本 冰箱 拿管 取样 标签 扫码"],
    ["use","flask","试剂领用","扣减 领料 用量 库存 开封 到货 新瓶"],
    ["daily","calendar","今日安排","仪器预约 日程 计划 清单 交接 任务"],
    ["progress","chart","项目周报","进展 汇报 组会 复盘 整理 导出"],
    ["math","calculator","实验计算器","稀释 单位换算 算量 分装 配量 计算"],
    ["drafts","rotate","继续草稿","暂存 恢复 未完成"],
    ["mobile","phone","手机助手","随身包 回传 速记 扫码 跟读 离线"],
    ["samples","layers","导入样本清单","粘贴表格 批量入库 清单 Excel"],
    ["new-study","book","新建实验","创建 新增 登记 记录"],
    ["restock","box","补货清单","采购 低库存 试剂导出 不足"],
    ["new-reagent","plus","登记试剂","新建 试剂台账 增加"],
    ["stock","grid","批量入库","批量生成编号 材料"],
    ["open-project-dialog","folder","新建项目","创建 新增"],
    ["sop","book","新建 SOP","步骤 方案"],
    ["clock","clock","计时器","定时 倒计时 提醒 分钟"],
    ["backup-now","download","立即备份","保存台账"],
    ["safety","check","备份体检","校验 安全 恢复 快照"],
    ["settings","sliders","选项与数据","回收站 历史 导出 更新 数据管理 设置"],
  ];
  const recent = [];
  const pinLabels={
    daily:"今日安排",pick:"找管",use:"领用",math:"计算",mobile:"手机助手",progress:"周报",
    drafts:"草稿",samples:"导样本","new-study":"建实验",restock:"补货","new-reagent":"记试剂",
    stock:"入库",sop:"建 SOP",clock:"计时",safety:"备份体检"
  };
  const defaults=["daily","pick","use","math","mobile"];
  const pinned=()=>Array.isArray(b().state.toolbar) ? b().state.toolbar : defaults;
  const titleOf = key => commands.find(c => c[0] === key)?.[2];
  const info = () => b().api("GET","/api/bench/summary");
  const row = (title,meta="",sign="chevron-right") => `<span><strong>${esc(title)}</strong>
    ${meta ? `<small>${esc(meta)}</small>` : ""}</span>${icon(sign,16)}`;
  const head = (title) => `<div class="sheet-head"><h2>${esc(title)}</h2>
    <button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">${icon("x")}</button></div>`;
  function toolbar() {
    const empty = !b().state.projects.length;
    function tool(id, label, attrs="") {
      const item = commands.find(c=>c[0]===id);
      return `<button type="button" data-quick="${id}" ${attrs} title="${item[2]}">${icon(item[1])} <span>${label}</span></button>`;
    }
    return `<nav class="desk-tools" aria-label="常用操作">
      ${pinned().filter(id=>pinLabels[id] && !(empty && id==="pick")).map(id=>tool(id,pinLabels[id],
        id==="daily"?'id="desk-today"':"")).join("")}
      <button type="button" data-quick="more" title="所有操作与自定义工作台" aria-label="所有操作与草稿">${icon("more")}</button>
      ${empty ? "" : tool("cq","批量导入 qPCR", 'class="main-quick"')}
      <button type="button" class="desk-create ${empty?"main-quick":""}" data-quick="${empty?"open-project-dialog":"create"}">${icon("plus")} <span>${empty?"新建项目":"新建"}</span></button>
    </nav>`;
  }
  function draftHit(d) {
    const title = d.title || b().workflowLabel(d.kind);
    const type = d.kind === "record" ? "记录" : root.LabDashboard.steps[d.step] || b().workflowLabel(d.kind);
    return {kind:d.kind === "record" ? "record" : "workflow", step:d.step, id:d.id, project_id:d.project_id,
      title, meta:[d.project,type,d.updated].filter(Boolean).join(" · ")};
  }
  function remember(hit) {
    if (!hit || hit.kind === "command") return;
    const same = recent.findIndex(r => r.kind === hit.kind && r.id === hit.id && r.run_id === hit.run_id);
    if (same >= 0) recent.splice(same,1);
    recent.unshift({...hit});
    recent.splice(6);
  }
  function recentItems() {
    const active = new Set(b().state.projects.map(p=>p.id));
    return recent.filter(h=> (!h.project_id || active.has(h.project_id)) &&
      (h.kind!=="project" || active.has(h.id)) &&
      (h.kind!=="reagent" || b().state.reagents.some(r=>r.id===h.id)));
  }
  function matches(term, all=false) {
    const keys = term.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return commands.filter(c=>keys.every(k=>c.slice(2).join(" ").toLowerCase().includes(k)))
      .slice(0,keys.length || all ? commands.length : 8)
      .map(([id,sign,title])=>({kind:"command",id,sign,title}));
  }
  function menu(keys, title) {
    const section=list=>`<div class="quick-menu">${list.map(key => {
      const c=commands.find(c=>c[0]===key);
      return `<button type="button" data-quick="${key}">${icon(c[1],18)} ${esc(c[2])}</button>`;
    }).join("")}</div>`;
    if(keys)return b().openSheet(head(title)+section(keys));
    const groups=[
      ["计划与汇报",["daily","progress","drafts","mobile"]],
      ["实验与计算",["new-study","cq","math","clock","sop","open-project-dialog"]],
      ["材料与试剂",["samples","stock","pick","use","new-reagent","restock"]],
      ["本机数据",["backup-now","safety","settings"]]
    ];
    b().openSheet(head(title)+`<div class="quick-groups">
      <div class="row"><span class="help">按 Ctrl + K 搜索操作或编号</span>
      <button id="edit-pins" type="button" class="btn-secondary small right">${icon("sliders")} 自定义常用操作</button></div>
      ${groups.map(([label,items])=>`<section><h3>${label}</h3>${section(items)}</section>`).join("")}
      </div>`);
    document.getElementById("edit-pins").onclick=customize;
  }
  function customize(){
    const doc=document, chosen=[...pinned()];
    b().openSheet(head("常用操作")+`<div class="pin-editor">
      <p class="help">按使用顺序选取至多 5 项，点已选项可以移除。批量导入 qPCR 和新建入口始终保留。</p>
      <div id="pin-preview"></div><div class="quick-menu">
      ${Object.keys(pinLabels).map(key=>`<button type="button" data-pin="${key}">
        ${icon(commands.find(c=>c[0]===key)[1])}${titleOf(key)}<b></b></button>`).join("")}
      </div><div class="row"><button type="button" id="pin-reset" class="btn-ghost">恢复默认</button>
      <button type="button" id="pin-save" class="btn right">应用到工作台</button></div></div>`);
    const editor=doc.querySelector(".pin-editor");
    function paint(){
      doc.getElementById("pin-preview").textContent=chosen.map(id=>pinLabels[id]).join("　/　")||"仅保留固定入口";
      editor.querySelectorAll("[data-pin]").forEach(el=>{
        const n=chosen.indexOf(el.dataset.pin);
        el.setAttribute("aria-pressed",String(n>=0));
        el.querySelector("b").textContent=n<0?"":n+1;
      });
    }
    editor.onclick=e=>{
      const button=e.target.closest("[data-pin]");
      if(!button)return;
      const id=button.dataset.pin,n=chosen.indexOf(id);
      if(n>=0)chosen.splice(n,1);
      else if(chosen.length>=5){b().toast("已选满 5 项，请先移除一项");return;}
      else chosen.push(id);
      paint();
    };
    doc.getElementById("pin-reset").onclick=()=>{chosen.splice(0,chosen.length,...defaults);paint();};
    doc.getElementById("pin-save").onclick=async e=>{
      const submit=e.currentTarget;submit.disabled=true;
      try{
        const result=await b().api("PUT","/api/bench/toolbar",{keys:chosen});
        b().state.toolbar=result.keys;
        if(editor.isConnected)b().closeSheet();
        if(b().state.view==="dashboard")root.LabDashboard.render();
        b().toast("已更新工作台常用操作");
      }catch(err){b().toast(err.message,true);}
      finally{submit.disabled=false;}
    };
    paint();
  }
  function choose(title, rows, apply, hint="") {
    const bridge = b();
    bridge.openSheet(head(title)+`<div class="stack quick-picker">
      ${hint?`<p class="help">${esc(hint)}</p>`:""}
      ${rows.length>5?'<input type="search" placeholder="输入名称、编号或位置" aria-label="筛选列表" autocomplete="off">':""}
      <div class="quick-rows"></div></div>`);
    const wrap = document.querySelector("#sheet-body .quick-picker");
    const field = wrap.querySelector("input"), target = wrap.querySelector(".quick-rows");
    function paint() {
      const q=(field?.value||"").trim().toLowerCase().split(/\s+/);
      const hits=rows.map((r,i)=>({r,i})).filter(({r})=>q.every(s=>[r.title,r.meta,r.filter].join(" ").toLowerCase().includes(s)));
      target.innerHTML = hits.slice(0,120).map(({r,i})=>`<button type="button" data-pick-row="${i}">${row(r.title,r.meta)}</button>`).join("") ||
        '<p class="help">没有找到匹配项。</p>';
      if(hits.length>120) target.insertAdjacentHTML("beforeend",'<p class="help">已显示前 120 项，请继续筛选。</p>');
    }
    field?.addEventListener("input",paint);
    field?.addEventListener("keydown",e=>{ if (!e.isComposing && e.key==="Enter") target.querySelector("button:only-child")?.click(); });
    target.addEventListener("click",async e=>{
      const el=e.target.closest("[data-pick-row]");
      if (!el || el.disabled) return;
      el.disabled = true;
      try { bridge.closeSheet(); await apply(rows[Number(el.dataset.pickRow)]); }
      catch(error) { bridge.toast(error.message,true); }
      finally { el.disabled = false; }
    });
    paint();
    (field||target.querySelector("button"))?.focus({preventScroll:true});
  }
  async function selectProject(key) {
    const s = b().state;
    const rows = s.projects.map(p=>({title:p.title,meta:p.project_type,id:p.id}));
    if (!rows.length) { b().toast("先建立项目，再登记实验或材料"); return b().quickAction("open-project-dialog"); }
    async function start(p) {
      if (key === "new-study") {
        if (!await b().openProject(p.id,"studies")) return;
        const form = document.getElementById("study-create");
        if (form?.hidden) document.querySelector('[aria-controls="study-create"]')?.click();
        document.getElementById("workflow-kind")?.focus();
        form?.scrollIntoView({block:"nearest"});
      } else {
        await b().openProject(p.id,"samples",{mode:key === "samples" ? "import" : "batch"});
        document.querySelector('[data-stock-page]:not([hidden])')?.scrollIntoView({block:"nearest"});
      }
    }
    const p = rows.find(p=>p.id===s.project?.project.id);
    if (p || rows.length===1) return start(p || rows[0]);
    choose(titleOf(key)+" · 选择项目",rows,start);
  }
  async function importCq(target={}, files=[]) {
    if (target.flow) return root.LabQpcrBatch.open(target.project,target.flow,target.run||null,files);
    const {workflows} = await info();
    const active = workflows.filter(w=>w.plates);
    const run = w=>root.LabQpcrBatch.open(w.project_id,w.id,null,files);
    const current = active.find(w=>w.id === b().state.workflowId);
    if (current || active.length===1) return run(current||active[0]);
    if (!active.length) {
      if (files.length) b().toast("当前还没有已保存的孔板，文件未导入",true);
      const list = workflows.map(w=>({title:w.name,meta:w.project,...w}));
      if (!list.length) {
        b().openSheet(head("导入 qPCR 结果") + `<div class="stack"><p>请先建立 qPCR 实验并保存孔板，才能按孔位核对仪器结果。</p>
          <div><button type="button" class="btn" data-quick="new-study">新建实验</button></div></div>`);
      } else choose("选择实验并设计孔板",list,w=>b().openWorkflow(w.project_id,w.id,"qpcr"),"这些实验还没有已保存的孔板。请先保存排板，再导入结果。");
      return;
    }
    choose("导入 qPCR · 选择实验",active.map(w=>({...w,title:w.name,meta:`${w.project} · ${w.plates} 块板 · ${w.day||"未填日期"}`})),
      run, files.length ? `已接收 ${files.length} 份文件，选择对应实验后集中核对。` : "只列出已有孔板的 qPCR 实验。");
  }
  function useReagent() {
    const data=[...b().state.reagents].sort((a,b)=>Number(!!b.favorite)-Number(!!a.favorite));
    if (!data.length) return b().quickAction("new-reagent");
    choose("领用或到货",data.map(r=>({id:r.id,title:r.name,
      meta:[r.favorite?"常用":"",r.lot,r.location,r.stock_qty==null ? "" : `${r.stock_qty} ${r.stock_unit||""}`].filter(Boolean).join(" · "),
      filter:[r.brand,r.catalog_no,r.gene,...(r.bottle_refs||[]).flatMap(b=>[b.location,b.lot])].join(" ")})),
      r=>root.LabLedgerQuick.openUse(r.id));
  }
  async function drafts() {
    const data=await info();
    const items=data.drafts.map(draftHit);
    if (!items.length) { b().toast("当前台账没有未完成的草稿"); return; }
    choose("继续草稿",items,item=>item.kind==="record" ? b().openRecord(item.project_id,item.id) :
      b().openWorkflow(item.project_id,item.id,item.step),"打开后可核对暂存内容，再决定是否恢复。");
  }
  async function run(key, target={}) {
    if (key === "more") return menu(null,"全部操作");
    if (key === "create") return menu(["new-study","samples","stock","new-reagent","sop","open-project-dialog"],"新建或导入");
    if (key === "cq") return importCq(target);
    if (key === "pick") return root.LabField.lookup(target.query || "");
    if (key === "daily") return root.LabDaily.open();
    if (key === "progress") return root.LabProgress.open(b().state.project?.project.id || null);
    if (key === "math") return root.LabMath.open();
    if (key === "drafts") return drafts();
    if (key === "mobile") return root.LabField.open();
    if (key === "use") return target.id ? root.LabLedgerQuick.openUse(target.id) : useReagent();
    if (key === "restock") return root.LabLedgerQuick.openRestock();
    if (key === "safety") return root.LabBackupHealth.open();
    if (key === "clock") return setTimeout(()=>document.getElementById("timer-open").click(),0);
    if (key === "settings") return b().openView("settings");
    if (key === "sop") return root.LabSops.form();
    if (["new-study","stock","samples"].includes(key)) return selectProject(key);
    return b().quickAction(key);
  }
  function mount(host) {
    const bar = host.querySelector(".desk-tools"), overview = host.querySelector(".desk-overview");
    const date = host.querySelector(".desk-top time");
    info().then(data=>{
      if (!bar.isConnected || !data.drafts.length) return;
      date.insertAdjacentHTML("afterend",`<button class="draft-count" type="button" data-quick="drafts">${icon("rotate",14)} 草稿 ${data.drafts.length}</button>`);
    }).catch(()=>{});
    if (root.LabDaily) Promise.resolve(root.LabDaily.count()).then(n=>{
      if (bar.isConnected && n>0) bar.querySelector("#desk-today")?.insertAdjacentHTML("beforeend",`<b>${Number(n)}</b>`);
    }).catch(()=>{});
    const page = host.querySelector(".desk-top");
    // Scope listeners to live dashboard nodes, never intercept file inputs on another screen.
    for (const area of [page,overview,host.querySelector(".desk-panels")]) {
      area.addEventListener("dragover", e=>{
        if (!e.dataTransfer?.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect="copy";
        page.classList.add("cq-dragging");
      });
      area.addEventListener("dragleave",e=>{ if (!area.contains(e.relatedTarget)) page.classList.remove("cq-dragging"); });
      area.addEventListener("drop", async e=>{
        e.preventDefault();
        page.classList.remove("cq-dragging");
        try {
          const files=await root.LabQpcrBatch.droppedFiles(e.dataTransfer);
          if (!page.isConnected) return;
          if (files.length===1 && /\.labpack$/i.test(files[0].name)) return await root.LabField.open({file:files[0]});
          if (!files.length) {
            b().toast("未读到文件，请在分析页选择文件夹",true);
            return await importCq();
          }
          if (!files.some(f=>/\.(xlsx|xls|txt|csv|tsv)$/i.test(f.name))) throw Error("请拖入 qPCR 结果表或手机回传包");
          await importCq({},files);
        } catch(error) { b().toast(error.message,true); }
      });
    }
  }
  root.LabShortcuts={toolbar,mount,run,info,remember,recentItems,matches,draftHit,head};
  // Never let a misplaced file navigate the WebView away from the notebook.
  for(const name of ["dragover","drop"]) document.addEventListener(name,event=>{
    if(event.dataTransfer?.types.includes("Files") && !event.target.closest('input[type="file"]'))event.preventDefault();
  });
  document.addEventListener("click",async e=>{
    const button = e.target.closest("[data-quick]");
    if (!button || button.disabled || button.getAttribute("aria-busy")==="true") return;
    if (button.closest("#sheet")) b().closeSheet();
    button.setAttribute("aria-busy","true");
    try { await run(button.dataset.quick,button.dataset); }
    catch(error) { b().toast(error.message,true); }
    finally { button.removeAttribute("aria-busy"); }
  });
})(globalThis);
