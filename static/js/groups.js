/* Shared project group index, tile filters and the local batch picker. */
(function(root) {
  const bridge = () => root.LabBridge;
  const esc = value => bridge().esc(value);
  const compare = new Intl.Collator("zh-CN",{numeric:true,sensitivity:"base"}).compare;
  const scope = new Map(), indices = new WeakMap();
  const title = g => [g.code,g.name].filter(Boolean).join(" · ") || "未分组";
  const groupKey = sample => String(sample?.group_id || "loose");
  const matches = (value,query) => query.toLowerCase().trim().split(/\s+/).every(t => value.includes(t));
  function projectIndex(data) {
    if (indices.has(data)) return indices.get(data);
    const groups = new Map(data.groups.map(g=>[String(g.id),{label:title(g),samples:[],lots:[],studies:[]}]));
    const sampleMap = new Map(data.samples.map(s=>[s.id,s]));
    const lots = new Map(), bySample = new Map(), studies = new Map();
    for (const sample of data.samples) {
      const key = groupKey(sample);
      if (!groups.has(key)) groups.set(key,{label:"未分组",samples:[],lots:[],studies:[]});
      groups.get(key).samples.push(sample);
    }
    for (const lot of data.lots) {
      lots.set(lot.id,lot);
      if (!bySample.has(lot.sample_id)) bySample.set(lot.sample_id,[]);
      bySample.get(lot.sample_id).push(lot);
      if ((lot.status || "在库")==="在库") groups.get(groupKey(sampleMap.get(lot.sample_id)))?.lots.push(lot);
    }
    function indexStudy(item,entity) {
      const keys = new Set();
      function add(ref) {
        const sample = sampleMap.get(Number(ref.sample_id)) || sampleMap.get(lots.get(Number(ref.lot_id))?.sample_id);
        if (sample) keys.add(groupKey(sample));
      }
      for (const input of item.inputs || []) if (input.applied!==0) add(input);
      for (const run of item.runs || []) {
        for (const ref of [...(run.inputs||[]),...(run.outputs||[]),...(run.wells||[])]) add(ref);
        const draft = run.calc?.draft;
        const fields = {elisa:"elisa",bca:"bca",wb:"wb",cell_culture:"cell"};
        const plate = draft?.[fields[item.kind]];
        for (const well of Object.values(plate?.layout?.wells || {})) if (well?.lot_id) add(well);
      }
      const id = entity+"-"+item.id;
      if (!keys.size) keys.add("unlinked");
      for (const key of keys) groups.get(key)?.studies.push(id);
      studies.set(id,keys);
    }
    for (const item of data.workflows) indexStudy(item,"workflow");
    for (const item of data.records || []) indexStudy(item,"record");
    const result = {groups,studies,sampleMap,bySample,lots};
    indices.set(data,result);
    return result;
  }

  function projectScope() {
    const data = bridge().state.project;
    const id = data.project.id;
    if (!scope.has(id)) scope.set(id,{group:"",sampleQuery:"",studyQuery:"",studyType:""});
    const result = scope.get(id);
    if (!projectIndex(data).groups.has(result.group)) result.group="";
    return result;
  }

  // "Unlinked" belongs to the experiment list only. Never infer a group from a name.
  function tiles(host,options,current,action,allCount) {
    const button = (id,label,count) => `<button type="button" data-facet="${esc(id)}"
      title="${esc(label)}" aria-pressed="${id===current}"><span>${esc(label)}</span><b>${count}</b></button>`;
    host.classList.add("group-tiles");
    host.innerHTML = button("","全部",allCount)+options.map(([id,label,count])=>button(id,label,count)).join("");
    host.onclick = e => {
      const item = e.target.closest("[data-facet]");
      if (item) action(item.dataset.facet);
    };
    const active = host.querySelector("[aria-pressed=true]");
    if (active && host.clientHeight) host.scrollTop = Math.max(0,active.offsetTop - 4);
  }
  function groupFilter(host,mode,count,change,local="") {
    const data = bridge().state.project;
    const {groups,studies} = projectIndex(data);
    const view = projectScope();
    const entries = Array.from(groups,([key,g])=>[key,g.label,g[mode].length]);
    if (mode==="studies") {
      const missing = [...studies.values()].filter(keys=>keys.has("unlinked")).length;
      if (missing) entries.push(["unlinked","未关联样本",missing]);
    }
    tiles(host,entries,local || view.group,key=>{
      view.group=key==="unlinked"?"":key;
      change(key);
    },count);
  }

  function pager(host,length,page,move,size=24) {
    const pages = Math.ceil(length/size);
    page = Math.min(Math.max(0,page),Math.max(0,pages-1));
    host.hidden = pages<2;
    host.innerHTML = pages<2 ? "" : `<button type="button" class="btn-secondary small" data-page="-1" ${!page?"disabled":""}>上一页</button>
      <span class="mono">${page+1} / ${pages}</span>
      <button type="button" class="btn-secondary small" data-page="1" ${page===pages-1?"disabled":""}>下一页</button>`;
    host.onclick = e=>{
      const dir = e.target.closest("[data-page]")?.dataset.page;
      if (dir) move(page+Number(dir));
    };
    return page*size;
  }

  function deck(host,mode,items,render,types=[]) {
    const view=projectScope(), studies=mode==="studies";
    const field=studies?"studyQuery":"sampleQuery";
    const noun=studies?"实验":"样本";
    const typeSelect = !studies ? "" : `<select data-deck-type aria-label="实验类型"><option value="">全部实验类型</option>${types.map(t=>`<option ${view.studyType===t?"selected":""}>${esc(t)}</option>`).join("")}</select>`;
    host.innerHTML=`<div data-deck-groups></div><div class="row">
      <input type="search" data-deck-query aria-label="检索${noun}" placeholder="${studies?"名称、类型、标签":"样本号、分组、批次或材料"}" value="${esc(view[field])}">
      ${typeSelect}<button type="button" class="btn-ghost small" data-deck-reset>重置</button>
      <span class="help" data-count></span><div class="row right" data-pages></div>
      </div><div class="${studies?"cards study-deck":"sample-grid"}" data-deck-results></div>`;
    const q = sel=>host.querySelector(sel);
    let page=0,local="";
    function paint() {
      const rows=items.filter(item=>(!(local||view.group) || item.groups.has(local||view.group)) &&
        (!studies || !q("select").value || item.kind===q("select").value) && matches(item.search,view[field]));
      q("[data-count]").textContent=`${rows.length} 项`;
      const start=pager(q("[data-pages]"),rows.length,page,n=>{page=n;paint();},24);
      q("[data-deck-results]").innerHTML=rows.length ? render(rows.slice(start,start+24)) :
        `<p class="help">当前范围没有${noun}，可切换分组或重置筛选。</p>`;
    }
    function refresh() {
      page=0;
      groupFilter(q("[data-deck-groups]"),mode,items.length,key=>{
        local=key==="unlinked"?key:"";
        refresh();
      },local);
      paint();
    }
    function filter() {
      view[field]=q("input").value;
      if (studies) view.studyType=q("select").value;
      page=0;paint();
    }
    q("input").oninput=e=>{if(!e.isComposing) filter();};
    q("input").oncompositionend=filter;
    if (studies) q("select").onchange=filter;
    q("[data-deck-reset]").onclick=()=>{
      view.group=local=view[field]=q("input").value="";
      if (studies) view.studyType=q("select").value="";
      refresh();
    };
    refresh();
  }

  function sampleDeck() {
    const data = bridge().state.project;
    const index = projectIndex(data);
    const items=data.samples.map(sample=>{
      const lots=index.bySample.get(sample.id)||[];
      const kind = lots.map(l=>[l.lot_code,bridge().lotKindName(l)].join(" ")).join(" ");
      const label=index.groups.get(groupKey(sample))?.label || "未分组";
      return {sample,lots,label,groups:new Set([groupKey(sample)]),search:[sample.code,label,kind].join(" ").toLowerCase()};
    }).sort((a,b)=>compare(a.sample.code,b.sample.code));
    deck(document.getElementById("sample-deck"),"samples",items,list=>list.map(({sample,lots,label})=>{
      const stocks=lots.filter(l=>l.level==="stock");
      const lines=stocks.map(l=>bridge().lotKindName(l)+" "+bridge().qty(l.remaining_ul,l.unit));
      return `<button type="button" class="sample-tile" data-act="open-sample" data-id="${sample.id}" title="${esc([sample.code,...lines].join(" · "))}">
        <em>${esc(label)}</em><strong>${esc(sample.code)}</strong>
        <span>${esc(sample.received_date || "未填日期")}</span>
        <span>${esc(lines[0] || "尚未入库")}</span>
        ${lots.length>1 ? `<span>共 ${lots.length} 批次</span>` : ""}</button>`;
    }).join(""));
  }

  function lotRows(lots,global=false) {
    const data = bridge().state.project;
    const index = global ? null : projectIndex(data);
    return lots.map(lot=>{
      const sample=global ? lot : index.sampleMap.get(lot.sample_id);
      const label=global ? (lot.sample_code || lot.lot_code) : (sample?.code || lot.lot_code);
      const group=[sample?.group_code,sample?.group_name].filter(Boolean).join(" · ") || "未分组";
      const groupId = (global ? lot.project_id+"/":"")+groupKey(sample);
      const material=global ? ({rna:"RNA",cdna:"cDNA"}[lot.level] ||
        [lot.material_name || "材料",{aliquot:"分装",derived:"派生"}[lot.level]].filter(Boolean).join(" · ")) : bridge().lotKindName(lot);
      const search=[label,lot.lot_code,lot.location,lot.project_title,group,material].join(" ").toLowerCase();
      return {...lot,label,group,groupId,material,search};
    }).sort((a,b)=>compare(a.project_title||"",b.project_title||"") || compare(a.group,b.group) ||
      compare(a.label,b.label) || compare(a.lot_code,b.lot_code));
  }

  function choose({lots,selected=[],single=false,global=false,heading="选择样本",button="用这些样本",apply,preview,available}) {
    const rows=lotRows(lots,global);
    const ids=new Set(selected.map(Number));
    const lookup=new Map(rows.map(r=>[r.id,r]));
    const projectOptions=new Map(rows.map(r=>[String(r.project_id),r.project_title]));
    const body=document.getElementById("picker-body");
    let group=global ? "" : projectScope().group;
    let only=false,page=0,busy=false;
    body.innerHTML=`<div class="sheet-head"><h2>${esc(heading)}</h2>
      <button type="button" class="icon-close" data-act="close-picker" aria-label="关闭">×</button></div>
      <div class="group-browser">
        <div class="filters">
          ${global?`<label>项目<select data-project-filter><option value="">全部项目</option>${Array.from(projectOptions,([key,name])=>`<option value="${key}">${esc(name)} #${key}</option>`).join("")}</select></label>`:""}
          <label>材料<select data-material-filter><option value="">全部材料</option>${[...new Set(rows.map(r=>r.material))].map(m=>`<option>${esc(m)}</option>`).join("")}</select></label>
          <label class="search-label">搜索<input id="picker-search" type="search" placeholder="编号、批次、分组、位置" autocomplete="off"></label>
          <button type="button" class="btn-ghost small" data-pick="reset">重置</button>
        </div>
        <div data-pick-groups></div>
        <div class="row">
          <span class="help" data-pick-size></span>
          ${single?"":`<button type="button" class="btn-ghost small" data-pick="all">全选筛选结果</button>`}
          <button type="button" class="btn-ghost small" data-pick="clear">清空已选</button>
          <button type="button" class="btn-ghost small" data-pick="only">只看已选</button>
          <div class="row right" data-pages></div>
        </div>
        <div id="pick-board" class="tile-list"></div>
        <div class="row pick-bottom"><strong id="pick-count" aria-live="polite"></strong>
          <button type="button" class="btn right" data-pick="apply">${esc(button)}</button></div>
      </div><div class="stack" data-placement hidden></div>`;
    const host=body.querySelector(".group-browser");
    const q=sel=>body.querySelector(sel);
    const project=q("[data-project-filter]"), material=q("[data-material-filter]"), search=q("#picker-search");
    let visible=[];
    function paint() {
      if (!ids.size) only=false;
      const candidates=rows.filter(row=>(!project?.value || project.value===String(row.project_id)) &&
        (!material.value || row.material===material.value) && matches(row.search,search.value));
      const groups=new Map();
      for (const row of candidates) {
        if (!groups.has(row.groupId)) groups.set(row.groupId,[row.groupId,
          (global && !project.value ? row.project_title+" / ":"")+row.group,0]);
        groups.get(row.groupId)[2]++;
      }
      if (group && !groups.has(group)) {
        const original=rows.find(row=>row.groupId===group);
        if (original) groups.set(group,[group,original.group,0]); else group="";
      }
      const groupHost=q("[data-pick-groups]");
      groupHost.hidden=only;
      q(".filters").hidden=only;
      tiles(groupHost,[...groups.values()],group,key=>{group=key;page=0;paint();},candidates.length);
      visible=only ? [...ids].map(id=>lookup.get(id)).filter(Boolean) :
        candidates.filter(row=>!group||row.groupId===group);
      const start=pager(q("[data-pages]"),visible.length,page,n=>{page=n;paint();});
      const board=q("#pick-board");
      board.innerHTML=visible.slice(start,start+24).map(r=>{
        const meta=[r.project_title,r.group,r.location].filter(Boolean).join(" / ");
        const amount=available ? available(r) : r.remaining_ul;
        return `<button type="button" class="pick-lot" data-pick="lot" data-id="${r.id}" aria-pressed="${ids.has(r.id)}"
          title="${esc([r.label,r.lot_code,r.material,meta].join(" · "))}">
          <strong>${esc(r.label)}</strong><span>${esc(r.lot_code)} · ${esc(r.material)}</span>
          <span>${esc(bridge().qty(amount,r.unit))}${r.concentration!=null ? " · 浓度 "+esc(r.concentration):""}</span>
          <span>${esc(meta)}</span></button>`;
      }).join("") || '<p class="help">当前范围没有可选批次，请切换分组或重置筛选。</p>';
      board.scrollTop=0;
      update();
    }
    function update() {
      const hidden=ids.size-visible.filter(r=>ids.has(r.id)).length;
      q("#pick-count").textContent=`已选 ${ids.size} 项${hidden?` · 含 ${hidden} 项筛选外批次`:""}`;
      q("[data-pick-size]").textContent=`${visible.length} 项`;
      q("[data-pick=only]").textContent=only?"返回筛选":"只看已选";
      q("[data-pick=only]").disabled=!ids.size;
      if (!single) q("[data-pick=all]").hidden=only;
      q("[data-pick=apply]").disabled=busy || (!!preview&&!ids.size);
    }
    async function submit(confirming) {
      const chosen=[...ids].map(id=>lookup.get(id));
      if (chosen.some(item=>!item)) throw new Error("部分已选批次已不可用，请清空已选后重新选择");
      if (preview && !confirming) {
        const plan=await preview(chosen);
        if (!host.isConnected || document.getElementById("picker").hidden) return;
        const pane=q("[data-placement]");
        host.hidden=true;
        pane.hidden=false;
        pane.innerHTML=plan.html+'<div class="row"><button type="button" class="btn-secondary" data-back>返回修改</button><button type="button" class="btn right" data-confirm>确认放入</button></div>';
        pane.querySelector("[data-back]").onclick=()=>{pane.hidden=true;host.hidden=false;};
        pane.querySelector("[data-confirm]").onclick=()=>execute(()=>submit(plan));
        return;
      }
      await apply(chosen,confirming);
      if (host.isConnected) bridge().closePicker();
    }
    async function execute(fn) {
      if (busy) return;
      busy=true;
      body.inert=true;
      try {await fn();}
      catch(error) {bridge().toast(error.message,true);}
      finally {busy=false;body.inert=false;}
    }
    host.onclick=e=>{
      const node=e.target.closest("[data-pick]");
      if (!node||busy) return;
      const action=node.dataset.pick;
      if (action==="apply") return execute(()=>submit(null));
      if (action==="lot") {
        const id=Number(node.dataset.id);
        if (ids.has(id)) ids.delete(id);
        else { if(single) ids.clear(); ids.add(id); }
        if (only) {page=0;paint();return;}
        host.querySelectorAll(".pick-lot").forEach(el=>el.setAttribute("aria-pressed",String(ids.has(Number(el.dataset.id)))));
        update();return;
      }
      if (action==="only") only=!only;
      if (action==="clear") ids.clear();
      if (action==="all") visible.forEach(row=>ids.add(row.id));
      if (action==="reset") {if(project) project.value="";material.value=search.value=group="";only=false;}
      page=0;paint();
    };
    if (project) project.onchange=()=>{group="";page=0;paint();};
    material.onchange=()=>{page=0;paint();};
    search.oninput=e=>{if (!e.isComposing) {page=0;paint();}};
    search.oncompositionend=()=>{page=0;paint();};
    paint();
    bridge().showPicker();
    search.focus();
  }
  root.LabGroups={choose,projectIndex,projectScope,groupFilter,pager,deck,sampleDeck};
})(globalThis);
