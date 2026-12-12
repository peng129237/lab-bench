/* SOP 方案库，以及项目总览时间线。 */
(function (root) {
  function bridge() { return root.LabBridge; }
  function esc(value) { return bridge().esc(value); }

  let selected = null, query = "", filterKind = "";

  function render(id) {
    if (id) { selected = Number(id); query = filterKind = ""; }
    return root.LabWorkspace.screen("SOP 方案库",() => render(),async (current) => {
      const items = await bridge().api("GET", "/api/sops");
      if (!current()) return;
      root.LabSops._items = items;
      const kinds = [...new Set(items.map((item) => item.kind).filter(Boolean))];
      bridge().main().innerHTML = `<div class="page-head"><div><h1>SOP 方案库</h1><p class="lede">按类型或版本查找方案，并套用到实验。</p></div>
        <button type="button" class="btn" data-act="new-sop">新建方案</button></div>
        <div class="workbench-filter"><label>检索方案<input type="search" id="sop-query" value="${esc(query)}"></label>
        <label>类型<select id="sop-filter"><option value="">全部</option>${kinds.map((kind) => `<option value="${esc(kind)}" ${kind === filterKind ? "selected" : ""}>${esc(kindLabel(kind))}</option>`).join("")}</select></label></div>
        <div class="workbench-columns"><section class="card workbench-list" id="sop-cards"></section><section id="sop-detail" class="card stack"></section></div>`;
      const field = document.getElementById("sop-query");
      const update = () => { query = field.value; paint(); };
      field.addEventListener("input",(event) => { if (!event.isComposing) update(); });
      field.addEventListener("compositionend",update);
      document.getElementById("sop-filter").addEventListener("change",(event) => { filterKind=event.target.value;paint(); });
      paint();
    });
  }

  function paint() {
    const needle = query.trim().toLowerCase();
    const all = root.LabSops._items || [];
    const items = all.filter((item) => (!filterKind || filterKind === item.kind) &&
      [item.title,item.version,item.tags,item.objective,item.status].some((value) => String(value || "").toLowerCase().includes(needle)));
    const pane = document.getElementById("sop-cards");
    if (!pane) return;
    if (!items.some((item) => item.id === selected)) selected = items[0]?.id ?? null;
    pane.innerHTML = items.map((item) => `<button type="button" class="dash-row" data-act="select-sop" data-id="${item.id}" aria-pressed="${item.id === selected}">
      <strong>${esc(item.title)}</strong><span>${esc(kindLabel(item.kind))} · v${esc(item.version)} · ${esc(item.status)}</span></button>`).join("") || '<p class="help">没有匹配的方案。</p>';
    const item = items.find((entry) => entry.id === selected);
    const detail = document.getElementById("sop-detail");
    detail.innerHTML = item ? `<h2>${esc(item.title)}</h2><p class="help">v${esc(item.version)} · ${esc(item.status || "在用")} ${esc(item.change_note || "")}</p>
      ${item.objective ? `<p>${esc(item.objective)}</p>` : ""}${item.protocol ? `<p class="preserve-lines">${esc(item.protocol)}</p>` : ""}
      <ol>${(item.steps || []).map((step) => `<li>${esc(step.text)}</li>`).join("")}</ol>
      <p class="help">默认试剂 ${(item.default_reagents || []).length} 项</p>
      ${(item.default_reagents || []).map((entry) => {
        const reagent=bridge().state.reagents.find((r) => r.id === Number(entry.reagent_id));
        return `<div class="row"><span>${esc(reagent?.name || "已移除试剂")} · ${esc(entry.amount)} ${esc(entry.unit)}</span>
          ${reagent ? `<button class="btn-ghost small" type="button" data-act="edit-reagent" data-id="${reagent.id}">查看台账</button>` : ""}</div>`;
      }).join("")}
      <div class="row"><button type="button" class="btn-secondary" data-act="edit-sop" data-id="${item.id}">编辑</button>
      <button type="button" class="btn-secondary" data-act="copy-sop" data-id="${item.id}">复制新版本</button>
      <button type="button" class="btn-danger" data-act="delete-sop" data-id="${item.id}">移入回收站</button></div>` : '<p class="help">选择方案后查看内容。</p>';
  }

  function kindLabel(kind) {
    const types = bridge().state.options?.workflow_types || [];
    return types.find((item) => item.id === kind || item.label === kind)?.label || kind || "未分类";
  }
  function kindSelect(selected) {
    const types = bridge().state.options?.workflow_types || [];
    const known = types.some((item) => item.id === selected || item.label === selected);
    const extra = selected && !known ? `<option value="${esc(selected)}" selected>${esc(selected)}</option>` : "";
    return `<select id="sop-kind"><option value="">未分类</option>${extra}${types.map((item) => `<option value="${esc(item.id)}" ${item.id === selected || item.label === selected ? "selected" : ""}>${esc(item.label)}</option>`).join("")}</select>`;
  }
  function reagentRow(row) {
    const reagents = bridge().state.reagents || [];
    const units = bridge().state.options?.quantity_units || ["μL", "mL", "g", "份"];
    return `<div class="grid-3 option-row" data-sop-reagent>
      <label>试剂<select data-sop-reagent-id><option value="">选择</option>${reagents.map((item) => `<option value="${item.id}" ${String(item.id) === String(row?.reagent_id || "") ? "selected" : ""}>${esc(item.name)}</option>`).join("")}</select></label>
      <label>用量<input data-sop-reagent-amount type="number" min="0" step="any" value="${esc(row?.amount || "")}"></label>
      <label>单位<select data-sop-reagent-unit>${units.map((unit) => `<option ${unit === (row?.unit || "μL") ? "selected" : ""}>${esc(unit)}</option>`).join("")}</select></label>
      <button type="button" class="btn-ghost small" data-act="remove-option">移除</button>
    </div>`;
  }
  function form(item) {
    const steps = (item?.steps || [{ text: "", done: false }]).map((step) => `<div class="row option-row"><input data-sop-step value="${esc(step.text || "")}"><button type="button" class="btn-ghost small" data-act="remove-option">移除</button></div>`).join("");
    const reagents = (item?.default_reagents || []).map((row) => reagentRow(row)).join("");
    bridge().openSheet(`<div class="sheet-head"><div><h2>${item ? "编辑方案" : "新建方案"}</h2></div><button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
      <form class="stack" id="sop-form"><input type="hidden" id="sop-id" value="${item?.id || ""}">
      <label>标题<input id="sop-title" value="${esc(item?.title || "")}"></label>
      <div class="grid-2"><label>类型${kindSelect(item?.kind || "")}</label><label>版本<input id="sop-version" value="${esc(item?.version || "1")}"></label></div>
      <div class="grid-2"><label>状态<select id="sop-status">${["草稿","在用","归档"].map((value) => `<option ${value === (item?.status || "在用") ? "selected" : ""}>${value}</option>`).join("")}</select></label>
       <label>变更摘要<input id="sop-change" value="${esc(item?.change_note || "")}"></label></div>
      <label>目的<textarea id="sop-objective">${esc(item?.objective || "")}</textarea></label>
      <label>方案<textarea id="sop-protocol">${esc(item?.protocol || "")}</textarea></label>
      <div id="sop-steps">${steps}</div><button type="button" class="btn-ghost small" data-act="add-sop-step">添加步骤</button>
      <div><strong>默认试剂</strong><p class="help">套用这个方案时，会把下面的试剂和用量写进记录。</p><div id="sop-reagents">${reagents}</div>
      <button type="button" class="btn-ghost small" data-act="add-sop-reagent">添加默认试剂</button></div>
      <label>备注<input id="sop-note" value="${esc(item?.params_note || "")}"></label>
      <label>标签<input id="sop-tags" value="${esc(item?.tags || "")}"></label>
      <button type="button" class="btn" data-act="save-sop">保存</button></form>`);
  }

  async function save() {
    const steps = [...document.querySelectorAll("[data-sop-step]")].map((input) => input.value.trim()).filter(Boolean).map((text) => ({ text, done: false }));
    const body = {
      title: document.getElementById("sop-title").value,
      kind: document.getElementById("sop-kind").value,
      status: document.getElementById("sop-status").value,
      change_note: document.getElementById("sop-change").value,
      version: document.getElementById("sop-version").value,
      objective: document.getElementById("sop-objective").value,
      protocol: document.getElementById("sop-protocol").value,
      params_note: document.getElementById("sop-note").value,
      tags: document.getElementById("sop-tags").value,
      steps,
      default_reagents: [...document.querySelectorAll("[data-sop-reagent]")].map((row) => ({
        reagent_id: Number(row.querySelector("[data-sop-reagent-id]").value),
        amount: row.querySelector("[data-sop-reagent-amount]").value,
        unit: row.querySelector("[data-sop-reagent-unit]").value,
      })).filter((row) => row.reagent_id),
    };
    const id = document.getElementById("sop-id").value;
    const saved = id ? await bridge().api("PUT", `/api/sops/${id}`, body) : await bridge().api("POST", "/api/sops", body);
    selected = saved.id;
    bridge().closeSheet();
    if (bridge().state.view==="sops") await render(saved.id);
    bridge().toast("方案已保存");
  }

  async function mountRecord(record) {
    const slot = document.getElementById("sop-slot");
    if (!slot) return;
    let items;
    try { items = await bridge().api("GET", "/api/sops"); }
    catch (error) {
      if (slot.isConnected) slot.textContent = "无法读取方案库 · " + error.message;
      return;
    }
    if (!slot.isConnected) return;
    items = items.filter((item) => item.status === "在用" && (!item.kind || item.kind === record?.kind));
    slot.innerHTML = `<label>从 SOP 套用<select id="sop-pick"><option value="">不套用</option>${items.map((item) => `<option value="${item.id}">${esc(item.title)} · v${esc(item.version)}</option>`).join("")}</select></label><input id="sop-ref" type="hidden" value="${esc(bridge().state.recordDraft?.sop_ref || record?.sop_ref || "")}">`;
    document.getElementById("sop-pick").addEventListener("change", () => {
      const chosen = items.find((item) => String(item.id) === document.getElementById("sop-pick").value);
      if (!chosen) return;
      if (!confirm(`套用「${chosen.title}」v${chosen.version}？将替换目的、方案和步骤。默认试剂 ${(chosen.default_reagents || []).length} 项。`)) return;
      document.getElementById("record-objective").value = chosen.objective || "";
      document.getElementById("record-protocol").value = chosen.protocol || "";
      document.getElementById("sop-ref").value = `${chosen.title} v${chosen.version}`;
      const draft = bridge().state.recordDraft;
      if (draft) {
        draft.steps = (chosen.steps || []).map((step) => ({ text: step.text, done: false }));
        draft.sop_ref = document.getElementById("sop-ref").value;
        draft.sopId = chosen.id;
        draft.reapplySop = true;
        const box = document.getElementById("record-steps");
        if (box) box.innerHTML = draft.steps.map((step, index) => `<div class="added-row" data-step-row><label class="check"><input data-step-done type="checkbox">完成</label><input data-step-text value="${esc(step.text)}"><button type="button" class="btn-ghost small" data-act="remove-step" data-index="${index}">移除</button></div>`).join("");
        if ((chosen.default_reagents || []).length) {
          draft.reagents = chosen.default_reagents.filter((item) => item.reagent_id).map((item) => ({
            reagent_id: Number(item.reagent_id),
            amount: item.amount,
            unit: item.unit || "μL",
          }));
          bridge().refreshRecordReagents();
        }
      }
      bridge().toast(`已套用 ${chosen.title} v${chosen.version}`);
    });
  }

  async function renderOverview() {
    const rootNode = document.getElementById("overview-root");
    const project = bridge().state.project;
    if (!rootNode || !project) return;
    let data;
    try { data = await bridge().api("GET", `/api/projects/${project.project.id}/timeline`); }
    catch (error) {
      if (rootNode.isConnected) rootNode.textContent = error.message;
      return;
    }
    if (!rootNode.isConnected) return;
    const stats = data.stats || {};
    rootNode.innerHTML = `<div class="kpi-grid">
      <article class="kpi"><b>${stats.groups || 0}</b><span>分组</span></article>
      <article class="kpi"><b>${stats.lots || 0}</b><span>样本/批次</span></article>
      <article class="kpi"><b>${stats.studies || 0}</b><span>实验与记录</span></article>
      <article class="kpi"><b>${stats.done_rate || 0}%</b><span>已完成率</span></article>
    </div><section class="card stack"><h2>时间线</h2>${(data.events || []).map((item) => `<button type="button" class="dash-row" data-act="timeline-open" data-kind="${item.record_id ? "record" : item.lot_id ? "lot" : "workflow"}" data-id="${item.record_id || item.lot_id || item.workflow_id || ""}" data-run="${item.run_id || ""}"><strong>${esc(item.date || "未填日期")} · ${esc(item.title || "")}</strong><span>${esc(item.type || "")} ${esc(item.detail || "")}</span></button>`).join("") || `<p class="help">还没有入库或实验。</p>`}</section>`;
  }

  root.LabSops = {
    render, form, save, mountRecord,
    fromRecord(record) {
      if (!record) return;
      form({
        title:record.title+" · 方案",kind:record.kind,status:"草稿",objective:record.objective,
        protocol:record.protocol,steps:record.steps,default_reagents:record.reagents,tags:record.tags,
        change_note:"提取自实验记录 #"+record.id,
      });
    },
    addReagent() {
      document.getElementById("sop-reagents")?.insertAdjacentHTML("beforeend", reagentRow(null));
    },
    async copy(id) { const copy = await bridge().api("POST", `/api/sops/${id}/copy`, {}); await render(copy.id); bridge().toast("已复制新版本"); },
    async remove(id) { if (!confirm("删除这个方案？30 天内可在回收站恢复。")) return; await bridge().api("DELETE", `/api/sops/${id}`); await render(); },
    select(id) { selected=Number(id); paint(); },
    filter(kind) { filterKind=kind; paint(); },
  };
  root.LabOverview = { render: renderOverview };
})(typeof globalThis !== "undefined" ? globalThis : this);
