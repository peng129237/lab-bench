/* The checklist is a view over active project lots. Only the current window holds check marks. */
(function (root) {
  const views = new Map();
  const bridge = () => root.LabBridge;
  const esc = value => bridge().esc(value);
  const collate = new Intl.Collator("zh-CN", {numeric:true,sensitivity:"base"});
  const byPlace = (a,b) => Number(!a.box_id) - Number(!b.box_id) ||
    collate.compare(a.location || "",b.location || "") || collate.compare(a.lot_code,b.lot_code);

  function mount() {
    const workspace = document.getElementById("stock-workspace");
    const slot = document.getElementById("inventory-slot");
    if (!workspace || !slot) return;
    const state = bridge().state;
    const {project, samples, lots} = state.project;
    const view = views.get(project.id) || {selected:new Set(),query:"",kind:"",place:"",only:false};
    views.set(project.id,view);
    const lookup = new Map(samples.map(sample => [sample.id,sample]));
    const rows = lots.filter(lot => (lot.status || "在库") === "在库").map(lot => {
      const sample = lookup.get(lot.sample_id) || {};
      const kind = bridge().lotKindName(lot);
      const group = [sample.group_code,sample.group_name].filter(Boolean).join(" ");
      const match = [lot.lot_code,sample.code,kind,group,lot.location,lot.box_pos].join(" ").toLowerCase();
      return {...lot,groupKey:String(sample.group_id || "loose"),code:sample.code,kind,group,match,remaining:bridge().qty(lot.remaining_ul,lot.unit)};
    }).sort(byPlace);
    const valid = new Map(rows.map(r => [r.id, r.lot_code]));
    for (const id of view.selected) {
      if (!valid.has(id) || view.codes?.get(id) !== valid.get(id)) view.selected.delete(id);
    }
    view.codes = valid;
    if (!view.selected.size) view.only = false;
    const kinds = [...new Set(rows.map(r=>r.kind))].sort(collate.compare);
    if (!kinds.includes(view.kind)) view.kind = "";

    let page=0;
    function switchTo(mode) {
      state.sampleMode = mode;
      for (const tab of workspace.querySelectorAll("[data-stock-mode]")) {
        tab.setAttribute("aria-pressed",String(tab.dataset.stockMode === mode));
      }
      for (const page of workspace.querySelectorAll("[data-stock-page]")) {
        page.hidden = page.dataset.stockPage !== mode;
      }
      if (mode==="board") root.LabGroups.sampleDeck();
      if (mode==="inventory") {page=0;paint();}
    }
    workspace.querySelectorAll("[data-stock-mode]").forEach(tab =>
      tab.addEventListener("click",() => switchTo(tab.dataset.stockMode)));
    slot.innerHTML = `<div data-inventory-groups aria-label="按分组查看" role="group"></div>
      <div class="stack inventory-body">
      <div class="filters">
        <input type="search" aria-label="筛选在库批次" id="lot-query" placeholder="样本、批次、分组或位置" value="${esc(view.query)}">
        <select id="lot-kind" aria-label="按材料筛选"><option value="">全部材料</option>${kinds.map(k=>`<option ${k===view.kind?"selected":""}>${esc(k)}</option>`).join("")}</select>
        <select id="lot-place" aria-label="按冻存孔位筛选"><option value="">全部位置</option><option value="yes">已定位</option><option value="no">未关联孔位</option></select>
        <button type="button" class="btn-ghost small" data-inventory="reset">重置</button>
        <button type="button" class="btn-secondary small right" data-inventory="tiles"></button>
      </div><div class="row inventory-selection">
        <span id="lot-count" class="help" aria-live="polite"></span>
        <button type="button" class="btn-secondary small" data-inventory="all">全选筛选结果</button>
        <button type="button" class="btn-ghost small" data-inventory="only">只看已选</button>
        <button type="button" class="btn-ghost small" data-inventory="clear">清空勾选</button>
        <button type="button" class="btn-secondary small right" data-inventory="list">核对单</button>
        <button type="button" class="btn small" data-inventory="labels">预览标签</button>
      </div>
      <div class="row right" data-pages></div>
      <div class="sample-grid" data-lot-tiles></div>
      <div class="table-wrap lot-scroll"><table><thead><tr>
        <th><input type="checkbox" id="lot-all" aria-label="全选当前筛选结果" title="全选当前筛选结果"></th>
        <th>样本 / 分组</th><th>批次</th><th>材料</th><th>余量</th><th>存放位置</th>
      </tr></thead><tbody></tbody></table></div></div>`;
    const find = css => slot.querySelector(css);
    find("#lot-place").value = view.place;
    const chosen = () => rows.filter(r => view.selected.has(r.id));
    let visible = [];
    function update() {
      const count = visible.filter(r => view.selected.has(r.id)).length;
      find("#lot-all").checked = !!count && count === visible.length;
      find("#lot-all").disabled = !visible.length;
      find("#lot-all").indeterminate = !!count && count < visible.length;
      const chosenText = view.selected.size ? `　已选 ${view.selected.size}${count < view.selected.size ? `（含 ${view.selected.size-count} 项筛选外批次）` : ""}` : "　按位置排序 · 勾选后可核对和打印";
      find("#lot-count").textContent = `在库 ${visible.length} / ${rows.length}${chosenText}`;
      for (const action of ["only","clear","list","labels"]) find(`[data-inventory=${action}]`).hidden = !view.selected.size;
      const only = find("[data-inventory=only]");
      only.setAttribute("aria-pressed",String(view.only));
      only.textContent = view.only ? "返回筛选结果" : "只看已选";
      const toggle = find("[data-inventory=tiles]");
      const toolbar = find(view.only ? ".inventory-selection" : ".filters");
      if (toggle.parentElement !== toolbar) toolbar.append(toggle);
      find(".filters").hidden = view.only;
      find("[data-inventory-groups]").hidden = view.only;
      find("[data-inventory=all]").hidden = !view.tiles || view.only;
      find("[data-inventory=all]").disabled = !visible.length;
      toggle.textContent = view.tiles ? "切换至表格" : "切换至方块";
    }
    function paint() {
      if (!view.selected.size) view.only = false;
      const terms = view.query.toLowerCase().trim().split(/\s+/);
      const group = root.LabGroups.projectScope().group;
      root.LabGroups.groupFilter(find("[data-inventory-groups]"),"lots",rows.length,()=>{page=0;paint();});
      visible = rows.filter(r => view.only ? view.selected.has(r.id) :
        (!group || group === r.groupKey) && (!view.place || (view.place==="yes") === Boolean(r.box_id)) &&
        (!view.kind || r.kind === view.kind) && terms.every(t => r.match.includes(t)));
      const start=root.LabGroups.pager(find("[data-pages]"),visible.length,page,n=>{page=n;paint();});
      const slice=visible.slice(start,start+24);
      const grid=find("[data-lot-tiles]");
      grid.hidden=!view.tiles;
      find(".lot-scroll").hidden=!!view.tiles;
      grid.innerHTML=!view.tiles ? "" : slice.map(r=>`<label class="sample-tile lot-tile"
        title="${esc([r.code,r.group,r.lot_code,r.kind,r.remaining,r.location].join(" · "))}">
        <input type="checkbox" data-lot="${r.id}" aria-label="选择 ${esc(r.lot_code)}" ${view.selected.has(r.id)?"checked":""}>
        <em>${esc(r.group||"未分组")}</em><strong>${esc(r.lot_code)}</strong>
        <span>${esc(r.code)} · ${esc(r.kind)}</span><span>${esc(r.remaining)}</span>
        <span>${esc(r.location || r.box_pos || "未关联孔位")}</span></label>`).join("") || '<p class="help">没有匹配批次，可重置筛选。</p>';
      find("tbody").innerHTML = view.tiles ? "" : slice.map(r=>`<tr>
        <td><input type="checkbox" data-lot="${r.id}" aria-label="选择 ${esc(r.lot_code)}" ${view.selected.has(r.id)?"checked":""}></td>
        <td><button type="button" class="text-action mono" data-act="open-sample" data-id="${r.sample_id}">${esc(r.code)}</button><div class="help">${esc(r.group)}</div></td>
        <td class="mono">${esc(r.lot_code)}</td><td>${esc(r.kind)}</td><td class="mono">${esc(r.remaining)}</td>
        <td>${r.box_id ? `<button type="button" class="text-action" data-act="locate-box-lot" data-id="${r.id}" data-box="${r.box_id}">${esc(r.location || r.box_pos)}</button>` :
          `${esc(r.location)} <span class="pill">未关联孔位</span>`}</td>
      </tr>`).join("") || '<tr><td colspan="6">没有匹配的在库批次。可重置筛选，或从「样本卡片」查看全部样本。</td></tr>';
      update();
    }
    function reset() {
      root.LabGroups.projectScope().group="";
      view.query = view.kind = view.place = "";
      find("#lot-query").value = find("#lot-kind").value = find("#lot-place").value = "";
      view.only = false;
      page=0;paint();
    }
    function filter() {
      view.query = find("#lot-query").value;
      view.kind = find("#lot-kind").value;
      view.place = find("#lot-place").value;
      view.only = false;
      page=0;paint();
    }
    find("#lot-query").addEventListener("input",e=>{ if (!e.isComposing) filter(); });
    find("#lot-query").addEventListener("compositionend",filter);
    slot.addEventListener("change",e=>{
      if (e.target.matches("select")) return filter();
      const mark = id => e.target.checked ? view.selected.add(id) : view.selected.delete(id);
      if (e.target.id === "lot-all") { visible.forEach(r=>mark(r.id)); paint(); }
      else if (e.target.dataset.lot) {
        mark(Number(e.target.dataset.lot));
        if (view.only) paint(); else update();
      }
    });
    slot.addEventListener("click",async e=>{
      const action = e.target.closest("[data-inventory]")?.dataset.inventory;
      if (action === "tiles") { view.tiles=!view.tiles; paint(); }
      if (action === "all") { visible.forEach(r=>view.selected.add(r.id)); paint(); }
      if (action === "only") { page=0;view.only = !view.only; paint(); }
      if (action === "reset") reset();
      if (action === "clear") { view.selected.clear(); paint(); }
      if (action !== "list" && action !== "labels") return;
      const selected = chosen();
      if (!selected.length) return;
      const labels = action === "labels";
      const title = labels ? "冻存管标签" : "批次核对单";
      try {
        const html = labels ? (await bridge().api("POST","/api/labels",{lot_ids:selected.map(r=>r.id)})).html :
          checklist(project.title,selected);
        if (!slot.isConnected) return;
        bridge().openSheet(`<div class="sheet-head"><div><h2>${title} · ${selected.length} 项</h2>
          <p class="help">${esc(project.title)} · 不改变库存或孔位</p></div>
          <button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
          <div class="row"><button type="button" class="btn" id="lot-print">打印</button>
          <button type="button" class="btn-secondary" id="lot-pdf">导出 PDF</button>
          <button type="button" class="btn-secondary" id="lot-qr-labels">二维码标签</button>
          <button type="button" class="btn-secondary" id="lot-phone">带到手机</button></div>
          <div class="lot-preview">${html}</div>`);
        document.getElementById("lot-phone").onclick = () => root.LabField.open({project:project.id,lots:selected.map(r=>r.id)});
        document.getElementById("lot-qr-labels").onclick = () => root.LabTubeLabels.open(selected.map(r=>({
          id:r.id,project_id:project.id,code:r.lot_code,sample:r.code,material:r.kind,pos:r.box_pos,
          box:r.box_name,location:r.location,status:r.status
        })));
        document.getElementById("lot-print").onclick = () => {
          const target = document.getElementById("print-root");
          target.className = "";
          target.innerHTML = html;
          window.print();
        };
        document.getElementById("lot-pdf").onclick = async event => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            const saved = await bridge().api("POST","/api/export-pdf",{name:project.title+"_"+title,orientation:"portrait",html});
            bridge().toast("已保存到 " + saved.folder);
          } catch(error) { bridge().toast(error.message,true); }
          finally { button.disabled = false; }
        };
      } catch(error) { bridge().toast(error.message,true); }
    });
    switchTo(state.sampleMode);
  }
  function checklist(title,rows) {
    return `<style>.lot-list table{border-collapse:collapse;width:100%;font-size:10pt}
      .lot-list td,.lot-list th{border:1px solid #888;padding:5px;overflow-wrap:anywhere;color:#111}
      .lot-list tr{break-inside:avoid}.lot-list h1{font-size:14pt}</style>
      <div class="lot-list"><h1>${esc(title)} · 批次核对单</h1>
      <p>${bridge().today()}　共 ${rows.length} 项　未关联孔位 ${rows.filter(r=>!r.box_id).length} 项</p>
      <table><thead><tr><th>核对</th><th>位置</th><th>样本 / 批次</th><th>材料</th><th>余量</th></tr></thead>
      <tbody>${rows.map(r=>`<tr><td>□</td><td>${esc(r.location || r.box_pos)}${r.box_id?"":"（未关联孔位）"}</td>
        <td>${esc(r.code)} / ${esc(r.lot_code)}</td><td>${esc(r.kind)}</td><td>${esc(r.remaining)}</td></tr>`).join("")}</tbody></table></div>`;
  }
  root.LabInventory = {mount,resetFilters(id) {
    const view=views.get(id);
    if (view) Object.assign(view,{query:"",kind:"",place:"",only:false});
  }};
})(globalThis);
