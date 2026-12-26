/* Projects, stock warnings and recent records share the same local navigation. */
(function (root) {
  const bridge = () => root.LabBridge;
  const esc = s => bridge().esc(s);
  const icon = (id,size=16) => root.LabIcons.icon(id,size);
  const num = n => String(n).padStart(2,"0");
  const groupIcons = {人群:"users",动物:"paw",细胞:"cell"};
  const warnings = {expired:"已过期",low:"低库存",opened:"开封超期",expiring:"30 天内到期"};
  const steps = {rna:"RNA 提取",rt:"反转录",qpcr:"孔板",analysis:"表达分析",elisa_plate:"孔板与标曲",
    elisa_analysis:"定量分析", bca_extract:"裂解派生", bca_quant:"定量与配平", wb_gel:"上样",
    wb_blot:"抗体与曝光",wb_quant:"灰度定量",animal_plan:"给药方案",animal_series:"纵表与曲线",cell_log:"处理与收获"};
  let query = "";

  const kinds = {qpcr:"qPCR",elisa:"ELISA",wb:"Western blot",bca:"BCA",animal_study:"动物实验",cell_culture:"细胞培养"};
  const empty = text => `<p class="desk-empty">${esc(text)}</p>`;
  const arrow = '<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none" aria-hidden="true"><path d="M5 19 19 5M6 5h13v13"/></svg>';

  function showProjects(host,projects) {
    const total = field => projects.reduce((sum,p)=>sum+(p.counts?.[field]||0),0);
    const metric = (n,label) => `<div><b>${num(n)}</b><span>${label}</span></div>`;
    if (projects.length < 2) query = "";
    if (projects.length === 1) {
      const p = projects[0];
      host.innerHTML = `<div class="solo-project">
        <div class="solo-type">${icon(groupIcons[p.project_type] || "folder")} ${esc(p.project_type)}项目</div>
        <h2>${esc(p.title)}</h2>
        <div class="desk-stats">${metric(total("groups"),"分组")}${metric(total("samples"),"样本")}${metric(total("workflows")+total("records"),"实验与记录")}</div>
        <div class="project-line">
          <button type="button" data-act="project-task" data-id="${p.id}" data-section="samples" data-mode="batch">批量入库</button>
          <button type="button" data-act="project-task" data-id="${p.id}" data-section="studies">实验记录</button>
          <button type="button" class="solo-enter" data-act="open-project" data-id="${p.id}">进入项目 ${arrow}</button>
        </div></div>`;
      return;
    }
    host.innerHTML = `<div class="desk-stats">
      ${metric(projects.length,"项目")}${metric(total("samples"),"样本")}${metric(total("workflows")+total("records"),"实验与记录")}
      <button type="button" class="filter-projects" aria-controls="project-find" aria-expanded="${!!query}" aria-label="筛选项目" title="按项目名称、类型或备注筛选" ${projects.length?"":"hidden"}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M3 6h18M6 12h12M10 18h4"/></svg>
      </button>
    </div>
    <input type="search" id="project-find" aria-label="项目筛选条件" placeholder="项目名称、类型或备注" value="${esc(query)}" ${query?"":"hidden"}>
    <div id="project-rows"></div>`;
    const toggle = host.querySelector(".filter-projects");
    const input = host.querySelector("input");
    const list = host.querySelector("#project-rows");
    function filter() {
      query = input.value;
      const matched = projects.filter(p=>[p.title,p.project_type,p.note].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
      list.innerHTML = matched.map(p=>`<div class="project-line">
        <button type="button" class="project-link" data-act="open-project" data-id="${p.id}" title="${esc(p.title)} · ${p.counts?.samples || 0} 个样本">
          ${icon(groupIcons[p.project_type] || "folder",17)}<span>${esc(p.title)}</span>
        </button>
        <button type="button" data-act="project-task" data-id="${p.id}" data-section="samples" data-mode="batch">入库</button>
        <button type="button" data-act="project-task" data-id="${p.id}" data-section="studies">实验 ${icon("chevron-right",14)}</button>
      </div>`).join("") || empty(projects.length ? "未找到匹配项目" : "新建项目后，可以登记样本和实验。");
    }
    toggle.addEventListener("click", () => {
      input.hidden = !input.hidden;
      toggle.setAttribute("aria-expanded", String(!input.hidden));
      if (input.hidden) { input.value=""; filter(); toggle.focus(); }
      else input.focus();
    });
    input.addEventListener("keydown",e=>{ if (!e.isComposing && e.key==="Escape") toggle.click(); });
    input.addEventListener("input",e=>{ if (!e.isComposing) filter(); });
    input.addEventListener("compositionend",filter);
    filter();
  }

  function inventory() {
    const reagents = bridge().visibleReagents();
    const attention = reagents.map(item=>({...item,flags:bridge().reagentAlerts(item)})).filter(r=>r.flags.length);
    if (!reagents.length) return `<div class="desk-heading"><h2>试剂监测</h2></div>
      ${empty("登记试剂的库存下限或有效期后，这里会显示预警。")}`;
    if (!attention.length) {
      const counts = new Map();
      for (const r of reagents) counts.set(r.category, (counts.get(r.category)||0)+1);
      const known = new Set(bridge().state.options?.reagent_categories?.map(r=>r.label || r));
      const groups = [...counts].sort((a,b)=>b[1]-a[1]);
      return `<div class="desk-heading"><h2>试剂监测</h2><span class="calm">暂无预警</span></div>
        <div class="category-summary"><b>${reagents.length}</b> 项试剂</div>
        <div class="category-list">${groups.map(([category,count])=>
          `<button type="button" data-act="dash-category" data-category="${esc(category)}" ${known.has(category) ? "" : "disabled"}>
            <span>${esc(category || "未分类")}</span>
            <span class="count-track" aria-hidden="true"><i style="width:${100*count/reagents.length}%"></i></span>
            <b>${count}</b>${known.has(category)?icon("chevron-right",15):""}
          </button>`).join("")}</div>
        <div class="ledger-foot">仅按已登记的库存和日期检查预警</div>`;
    }
    attention.sort((a,b)=>Number(b.flags.includes("expired"))-Number(a.flags.includes("expired")) ||
      (a.expiry_date || "9999").localeCompare(b.expiry_date || "9999"));
    return `<div class="desk-heading"><h2>试剂监测</h2>
      <button type="button" data-act="dash-alerts" class="see-alerts">${attention.length} 项需关注 ${arrow}</button>
    </div>
    <div class="warning-toggles">${Object.entries(warnings).map(([flag,label])=>{
      const count = attention.filter(r=>r.flags.includes(flag)).length;
      return `<button type="button" data-act="dash-alerts" data-alert="${flag}" ${count?"":"disabled"}><b>${count}</b><span>${label}</span></button>`;
    }).join("")}</div>
    <div class="alert-list">${attention.slice(0,4).map(r=>`<button type="button" class="alert-line" data-act="edit-reagent" data-id="${r.id}">
      <span title="${esc(r.name)}">${esc(r.name)}</span><small>${esc(r.flags.map(f=>warnings[f]||f).join(" · "))}</small>
      ${icon("chevron-right",15)}</button>`).join("")}</div>
    <div class="ledger-foot"><span>台账共 <b>${reagents.length}</b> 项</span>
      ${attention.some(r=>r.flags.length>1) ? '<span>同一试剂可有多项预警</span>' : ""}</div>`;
  }

  const caret = '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const focusIcon = '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M7 3H4a1 1 0 0 0-1 1v3m10-4h3a1 1 0 0 1 1 1v3M7 17H4a1 1 0 0 1-1-1v-3m10 4h3a1 1 0 0 0 1-1v-3"/><circle cx="10" cy="10" r="2.8"/></svg>';
  const modeNames = {plate:"qPCR 孔板", calendar:"实验日历", box:"冻存盒"};
  const dateValid = date => /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10)===date;
  const uniq = arr => [...new Set(arr)];
  const kindLabel = kind => kinds[kind] || bridge().workflowLabel(kind);
  let saving = Promise.resolve();

  function selectView(key, description, text, options, value, prefix="") {
    const list = options.map(([id,label]) =>
      `<option value="${esc(id)}"${id===value?" selected":""}>${esc(label)}</option>`).join("");
    return `<label class="choose-view" title="${esc(description)}">${prefix}<strong>${esc(text)}</strong>${caret}
      <select data-switch="${key}" aria-label="${esc(description)}">${list}</select></label>`;
  }

  function calendar(month, events, selected) {
    const [year,m] = month.split("-").map(Number);
    const offset = (new Date(year,m-1,1).getDay()+6)%7;
    const days = new Date(year,m,0).getDate();
    const daily = new Map();
    for(const r of events) daily.set(r.date,(daily.get(r.date)||0)+1);
    const cells = Array.from({length:days},(_,i)=>{
      const date=month+"-"+num(i+1), count=daily.get(date);
      const start = i===0 ? ` style="grid-column-start:${offset+1}"` : "";
      if(!count) return `<span${start}>${i+1}</span>`;
      const label=date+" · "+count+" 条记录";
      return `<button${start} type="button" data-day="${date}" aria-pressed="${selected===date}" title="${label}" aria-label="${label}">
        ${i+1}<i>${count}</i></button>`;
    }).join("");
    return `<div class="month-grid" role="group" aria-label="${month} 最近记录分布">
      ${Array.from("一二三四五六日",d=>`<b>${d}</b>`).join("")}${cells}</div>`;
  }

  function showRecent(host,stage,data) {
    let {recent:rows, boxes=[], choices={mode:"auto",limit:8}}=data;
    const list = host.querySelector("#recent-list");
    const tabs = host.querySelector(".rec-tabs");
    const selector = host.querySelector(".rec-scope");
    const boxCache = new Map(), selectedSlots = new Map();
    let type="", active, gene="", mode, day="", month="", selected, boxId=boxes[0]?.id;
    let plates, dated, months, filtered;
    function scope() {
      filtered = rows.filter(r=>!type || r.kind===type);
      plates = filtered.filter(r=>r.wells?.length);
      dated = filtered.filter(r=>dateValid(r.date));
      months = uniq(dated.map(r=>r.date.slice(0,7)));
      selected = plates[0];
      month = months[0] || "";
      day = gene = "";
      active = null;
      mode = (choices.mode==="box" && boxes.length) ? "box" :
        (choices.mode==="calendar" && month) ? "calendar" :
        plates.length ? "plate" : month ? "calendar" : boxes.length ? "box" : "plate";
    }
    function save(change) {
      choices={...choices,...change};
      const payload={...choices};
      saving=saving.then(()=>bridge().api("PUT","/api/dashboard",payload))
        .catch(error=>{ bridge().toast("工作台偏好未保存 · "+error.message,true); });
      return saving;
    }
    function renderHeader() {
      selector.innerHTML = selectView("limit","最近实验显示范围","近 "+choices.limit+" 条",
        [8,24,48].map(n=>[n,"最近 "+n+" 条"]),choices.limit);
      const types=uniq(rows.map(r=>r.kind));
      tabs.hidden=types.length<2;
      if(tabs.hidden) return;
      const options=[["","全部"],...types.map(k=>[k,kindLabel(k)])];
      tabs.innerHTML = types.length>3 ? selectView("kind","按实验类型筛选",type?kindLabel(type):"全部类型",options,type) :
        options.map(([kind,name])=>`<button type="button" data-kind-filter="${esc(kind)}"
        aria-pressed="${kind===type}">${esc(name)}</button>`).join("");
    }
    function renderList(reveal=false) {
      host.querySelector(".rec-cols").hidden=!rows.length;
      host.classList.toggle("single-list",bridge().state.projects.length===1);
      const visible=day ? filtered.filter(r=>r.date===day) : filtered;
      const previous=list.scrollTop;
      list.innerHTML=visible.map(item=>{
        const kind = item.record_id ? "record" : "workflow";
        const linked = item===active || (!!day && day===item.date);
        const detail = linked && gene ? gene+" · "+item.wells.filter(w=>w.gene===gene).length+" 孔" :
          [kindLabel(item.kind),steps[item.step]].filter(Boolean).join(" · ");
        const title=esc(item.title || detail);
        const tip=item.wells?.length?"预览孔板":"在实验日历中定位";
        return `<div class="event-row${linked?" previewing":""}">
          <button type="button" class="event-preview" data-preview="${rows.indexOf(item)}" title="${tip}"
            aria-label="${tip} · ${title}" aria-pressed="${linked}" ${item.wells?.length||dateValid(item.date)?"":"disabled"}>${focusIcon}</button>
          <button type="button" class="recent-line${linked?" linked":""}" data-act="dash-open" data-kind="${kind}"
            data-id="${item.record_id || item.workflow_id}" data-run="${item.run_id || ""}" data-project="${item.project_id}">
            <span title="${title}">${title}</span>
            <span title="${esc(item.project_title)}">${esc(item.project_title)}</span>
            <span title="${esc(detail)}">${esc(detail)}</span>
            <time>${esc(item.date || "未填日期")}</time>${icon("chevron-right",15)}
          </button></div>`;
      }).join("") || empty(`保存后，这里会按日期显示最近的 ${choices.limit} 条实验与记录。`);
      const target=list.querySelector(".previewing");
      list.scrollTop = reveal ? target?.offsetTop || 0 : previous;
    }
    function restoreFocus(node) {
      if(node) node.focus({preventScroll:true});
    }
    function controls() {
      const available=[["plate","qPCR 孔板",plates.length],["calendar","实验日历",months.length],["box","冻存盒",boxes.length]];
      const options = available.filter(v=>v[2]);
      const title=modeNames[mode];
      const view = options.length>1 ? selectView("mode","切换工作台视图",title,options,mode,icon("layers",16)) :
        `<span class="fixed-view">${icon("layers",16)}${title}</span>`;
      let counter="";
      if(mode==="plate" && selected) counter=`<button type="button" class="plate-pin"
        title="在最近实验中定位这块孔板" aria-pressed="${active===selected}"><i></i>${selected.wells.length} / 96</button>`;
      return `<div class="map-pin mode-pin">${view}${counter}</div>`;
    }
    function drawPlate() {
      const wells=selected?.wells || [];
      if(!selected) {
        stage.innerHTML=root.LabPlatePreview.drawing([])+'<div class="map-note empty-map">96 孔板示意图</div>';
        return;
      }
      const genes = uniq(wells.map(w=>w.gene).filter(Boolean));
      const label=gene || "全部靶标 · "+genes.length;
      const title=plates.length>1 ? selectView("plate","切换近期排板",selected.title,
        plates.map((item,i)=>[i,[item.title,item.date,item.project_title].filter(Boolean).join(" · ")]),plates.indexOf(selected)) :
        `<strong title="${esc(selected.title)}">${esc(selected.title)}</strong>`;
      stage.innerHTML=root.LabPlatePreview.drawing(wells)+controls()+
        (genes.length ? `<div class="map-pin gene-pin">${selectView("gene","按靶标查看孔位",label,
          [["","全部靶标"],...genes.map(g=>[g,g+" · "+wells.filter(w=>w.gene===g).length+" 孔"])],gene)}</div>` : "")+
        `<div class="map-note" aria-live="polite">${title}<span></span></div>
          <button type="button" class="plate-import" data-quick="cq" data-project="${selected.project_id}" data-flow="${selected.workflow_id}" data-run="${selected.run_id}" title="给这块孔板导入结果">${icon("upload",15)} 导入本板</button>`;
      highlight();
    }
    function highlight() {
      const matching=selected.wells.filter(w=>!gene || w.gene===gene);
      const positions=new Set(matching.map(w=>w.position));
      stage.querySelectorAll(".placed").forEach(w=>w.classList.toggle("dimmed",!positions.has(w.dataset.well)));
      stage.querySelector(".plate-pin").setAttribute("aria-pressed",String(active===selected));
      const name=stage.querySelector(".gene-pin strong");
      if(name) name.textContent=gene || "全部靶标 · "+uniq(selected.wells.map(w=>w.gene).filter(Boolean)).length;
      const note=stage.querySelector(".map-note>span");
      note.dataset.summary=note.textContent=gene ? gene+" · "+matching.length+" 孔" : selected.date||"未填日期";
    }
    function calendarCaption(events) {
      const count=day ? events.filter(r=>r.date===day).length : events.length;
      return day ? `<button type="button" class="reset-date" aria-label="清除日期筛选">${day.slice(5)} · ${count} 条 ${icon("x",14)}</button>` :
        `<strong>本月匹配 ${count} 条</strong><span>最近 ${choices.limit} 条内</span>`;
    }
    function drawCalendar() {
      const events=dated.filter(r=>r.date.startsWith(month));
      const dateTitle=m=>m.slice(0,4)+" 年 "+Number(m.slice(-2))+" 月";
      const monthView=months.length>1 ? selectView("month","选择有实验记录的月份",dateTitle(month),months.map(m=>[m,dateTitle(m)]),month) :
        `<strong>${dateTitle(month)}</strong>`;
      stage.innerHTML=controls()+`<div class="map-pin gene-pin">${monthView}</div>`+
        calendar(month,events,day || active?.date)+`<div class="map-note" aria-live="polite">${calendarCaption(events)}</div>`;
    }
    function mountBox(slot,box) {
      const byPosition=new Map(box.lots.map(lot=>[lot.box_pos,lot]));
      const cells=new Map([...slot.querySelectorAll("[data-slot]")].map(cell=>[cell.dataset.slot,cell]));
      const label=stage.querySelector(".cryo-label");
      const details=label.querySelector(".cryo-fields");
      const summary=label.querySelector(".cryo-summary");
      const address=[box.temp,box.freezer,box.shelf,box.rack].filter(Boolean).join(" · ");
      const field=(name,value)=>`<div><dt>${name}</dt><dd title="${esc(value||"—")}">${esc(value||"—")}</dd></div>`;
      const quantity=lot=>bridge().qty(lot.remaining_ul,lot.unit);
      let current;
      function choose(cell,focus=false) {
        if(!cell) return;
        if(focus) cell.focus({preventScroll:true});
        if(current===cell) return;
        if(current) {
          current.setAttribute("aria-pressed","false");
          current.setAttribute("tabindex","-1");
        }
        const pos=cell.dataset.slot, lot=byPosition.get(pos);
        selectedSlots.set(box.id,pos);
        current=cell;
        cell.setAttribute("tabindex","0");
        cell.setAttribute("aria-pressed","true");
        const status=lot?.project_in_trash ? "回收站" : lot ? lot.status||"已占用" : "空位";
        label.classList.toggle("in-stock",status==="在库");
        summary.innerHTML=`<b>${pos}</b><span>${esc(status)}</span>`;
        details.innerHTML=lot ?
          field("样本",lot.sample_code)+field("批次",lot.lot_code)+field("材料",lot.material_name)+
          field("余量",quantity(lot))+field("项目",lot.project_title)+field("位置",address) :
          field("位置",address)+field("规格",box.rows+" × "+box.cols)+field("空余",(box.capacity-box.occupied)+" 个孔位");
        label.querySelector(".go-box").title=lot ? "在冻存盒中查看该批次" : "打开此冻存盒";
      }
      slot.addEventListener("click",e=>choose(e.target.closest("[data-slot]"),true));
      slot.addEventListener("keydown",e=>{
        const cell=e.target.closest("[data-slot]");
        if(!cell || e.altKey || e.ctrlKey || e.metaKey) return;
        const pos=cell.dataset.slot;
        let row=pos.charCodeAt(0)-65,col=Number(pos.slice(1));
        switch(e.key) {
          case "Enter": case " ": break;
          case "ArrowLeft": col--; break;
          case "ArrowRight": col++; break;
          case "ArrowUp": row--; break;
          case "ArrowDown": row++; break;
          case "Home": col=1; break;
          case "End": col=box.cols; break;
          default: return;
        }
        e.preventDefault();
        choose(cells.get(String.fromCharCode(65+row)+col),true);
      });
      const first=box.lots.find(lot=>!lot.project_in_trash) || box.lots[0];
      choose(cells.get(selectedSlots.get(box.id)) || cells.get(first?.box_pos) || cells.get("A1"));
    }
    async function drawBox() {
      const names=new Map();
      for(const {name} of boxes) names.set(name,(names.get(name)||0)+1);
      const options=boxes.map(b=>[b.id,names.get(b.name)>1 ? b.name+" · #"+b.id : b.name]);
      const title=options.find(([id])=>id===boxId)?.[1];
      const pick=boxes.length>1 ? selectView("box","选择冻存盒",title,options,boxId) :
        `<strong title="${esc(title)}">${esc(title)}</strong>`;
      stage.innerHTML=controls()+`<div class="cryo-stage">
        <div class="model-slot"><span role="status">正在读取孔位…</span></div>
        <section class="cryo-label" aria-label="冻存标签">
          <div class="cryo-title">${icon("box",17)}${pick}</div>
          <div class="cryo-values" aria-live="polite" aria-atomic="true">
            <div class="cryo-summary"></div><dl class="cryo-fields"></dl>
          </div>
          <div class="cryo-foot"></div>
        </section></div>`;
      const slot=stage.querySelector(".model-slot");
      try {
        const box=boxCache.get(boxId) || await bridge().api("GET","/api/boxes/"+boxId);
        if(!slot.isConnected) return;
        boxCache.set(box.id,box);
        slot.innerHTML=root.LabPlatePreview.storage(box);
        stage.querySelector(".cryo-foot").innerHTML=`<span>已占 ${box.occupied} / ${box.capacity}</span>
          <button type="button" class="go-box">打开盒子 ${arrow}</button>`;
        mountBox(slot,box);
      } catch(error) {
        if(slot.isConnected) {
          slot.innerHTML=`<span role="alert">${esc(error.message)} <button type="button" class="retry-box">重试</button></span>`;
        }
      }
    }
    function draw(focus) {
      stage.dataset.mode=mode;
      stage.setAttribute("aria-label",modeNames[mode]+"预览");
      if(mode==="plate") drawPlate();
      else if(mode==="calendar") drawCalendar();
      else void drawBox();
      if(focus) restoreFocus(stage.querySelector(`[data-switch="${focus}"]`));
    }
    function chooseType(kind) {
      type=kind;
      scope();
      if (type && dated.length && !plates.length) mode="calendar";
      renderHeader();
      renderList(true);
      draw();
      restoreFocus([...tabs.querySelectorAll("button")].find(b=>b.dataset.kindFilter===type) || tabs.querySelector("select"));
    }
    host.addEventListener("change",async event=>{
      const control=event.target;
      if(control.dataset.switch==="kind") return chooseType(control.value);
      if(control.dataset.switch!=="limit") return;
      control.disabled=true;
      try {
        await save({limit:Number(control.value)});
        const result=await bridge().api("GET","/api/dashboard");
        if(!host.isConnected) return;
        rows=result.recent;
        choices.limit=result.choices.limit;
        if(!rows.some(r=>r.kind===type)) type="";
        scope();
        renderHeader();
        renderList(true);
        draw();
        restoreFocus(selector.querySelector("select"));
      } catch(err) {
        if(host.isConnected) bridge().toast("读取最近实验失败 · "+err.message,true);
      } finally { control.disabled=false; }
    });
    tabs.addEventListener("click",e=>{
      const button=e.target.closest("[data-kind-filter]");
      if(button) chooseType(button.dataset.kindFilter);
    });
    list.addEventListener("click",e=>{
      const button=e.target.closest("[data-preview]");
      if(!button) return;
      const item=rows[Number(button.dataset.preview)];
      if(!item) return;
      const fromDay=Boolean(day);
      day=gene="";
      active=item===active ? null : item;
      if(item.wells?.length) {
        mode="plate";
        selected=item;
      } else {
        mode="calendar";
        month=item.date.slice(0,7);
      }
      draw();
      renderList(fromDay);
      restoreFocus(list.querySelector('[data-preview="'+button.dataset.preview+'"]'));
      if(stage.getBoundingClientRect().bottom<130) stage.scrollIntoView({block:"center",behavior:"auto"});
    });
    stage.addEventListener("change",e=>{
      const key=e.target.dataset.switch, value=e.target.value;
      day="";
      switch(key) {
        case "mode":
          mode=value;
          active=null;
          gene="";
          void save({mode});
          break;
        case "box":
          boxId=Number(value);
          break;
        case "month":
          month=value;
          active=null;
          break;
        case "plate":
          active=selected=plates[Number(value)];
          gene="";
          break;
        case "gene":
          gene=value;
          active=selected;
          highlight();
          renderList(true);
          return;
        default: return;
      }
      draw(key);
      renderList(true);
    });
    // Use the existing caption as a live legend, so it never obscures a neighbour.
    stage.addEventListener("pointerover",e=>{
      const well=e.target.closest(".map-well");
      if(!well || !selected || well.contains(e.relatedTarget)) return;
      const position=well.dataset.well;
      const hit=selected.wells.find(w=>w.position===position);
      stage.querySelector(".map-note>span").textContent=position+" · "+(hit ? hit.gene||"已排布" : "空孔");
    });
    stage.addEventListener("pointerout",e=>{
      const well=e.target.closest(".map-well");
      if(!well || !selected || well.contains(e.relatedTarget)) return;
      const note=stage.querySelector(".map-note>span");
      if(note) note.textContent=note.dataset.summary;
    });
    stage.addEventListener("click",e=>{
      const well=e.target.closest(".map-well.placed");
      if(well && selected) {
        const hit=selected.wells.find(w=>w.position===well.dataset.well);
        gene=hit?.gene===gene ? "" : hit?.gene || "";
        active=selected;
        const chooser=stage.querySelector("[data-switch=gene]");
        if(chooser) chooser.value=gene;
        highlight();
        renderList(true);
        return;
      }
      const button=e.target.closest("button");
      if(!button) return;
      if(button.matches(".plate-pin")) {
        active=gene || active!==selected ? selected : null;
        gene="";
        const chooser=stage.querySelector("[data-switch=gene]");
        if(chooser) chooser.value="";
        highlight();
        renderList(true);
      } else if(button.matches("[data-day],.reset-date")) {
        const selectedDay=button.dataset.day||day;
        day=day===selectedDay ? "" : selectedDay;
        active=null;
        stage.querySelectorAll("[data-day]").forEach(d=>d.setAttribute("aria-pressed",String(d.dataset.day===day)));
        stage.querySelector(".map-note").innerHTML=calendarCaption(dated.filter(r=>r.date.startsWith(month)));
        renderList(true);
        restoreFocus(stage.querySelector('[data-day="'+selectedDay+'"]'));
      } else if(button.matches(".retry-box")) {
        void drawBox();
      } else if(button.matches(".go-box")) {
        const lot=boxCache.get(boxId)?.lots.find(item=>item.box_pos===selectedSlots.get(boxId));
        bridge().openView("boxes",{boxId,lotId:lot?.id||null});
      }
    });
    scope();
    renderHeader();
    renderList();
    draw();
  }

  function render() {
    const host = bridge().main(), date = new Date();
    const stamp = `${date.getFullYear()}.${num(date.getMonth()+1)}.${num(date.getDate())}　星期${"日一二三四五六"[date.getDay()]}`;
    host.innerHTML = `<div class="desk-top page-head">
        <div><h1>项目工作台</h1><time>${stamp}</time></div>
        ${root.LabShortcuts.toolbar()}
      </div>
      <div class="desk-overview">
        <section class="desk-projects" aria-label="项目概览"></section>
        <div class="plate-stage" role="group" aria-label="最近实验中的 qPCR 排板"></div>
      </div>
      <div class="desk-panels">
        <section class="card desk-panel recent-panel">
          <div class="desk-heading"><h2>最近实验</h2><div class="rec-scope"></div><div class="rec-tabs" role="group" aria-label="按实验类型筛选"></div></div>
          <div class="rec-cols" aria-hidden="true"><span>实验名称</span><span>所属项目</span><span>类型与步骤</span><span>日期</span></div>
          <div id="recent-list">${empty("正在读取…")}</div>
        </section>
        <section class="card desk-panel monitor-panel">${inventory()}</section>
      </div>`;
    showProjects(host.querySelector(".desk-projects"),bridge().state.projects);
    root.LabShortcuts.mount(host);
    const recent = host.querySelector(".recent-panel"), stage = host.querySelector(".plate-stage");
    saving.then(()=>bridge().api("GET","/api/dashboard")).then(data=>{
      if (recent.isConnected) showRecent(recent,stage,data);
    }).catch(error=>{
      if (!recent.isConnected) return;
      recent.querySelector("#recent-list").innerHTML = `<p role="alert" class="desk-empty">${esc(error.message)}
        <button type="button" class="btn-secondary">重试</button></p>`;
      recent.querySelector(".btn-secondary").addEventListener("click",render);
      stage.innerHTML=root.LabPlatePreview.drawing([]);
    });
  }
  root.LabDashboard = {render, steps};
})(globalThis);
