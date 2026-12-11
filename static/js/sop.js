/* SOP 方案库，以及项目总览时间线。 */
(function (root) {
  function bridge() { return root.LabBridge; }
  function esc(value) { return bridge().esc(value); }

  async function render() {
    const items = await bridge().api("GET", "/api/sops");
    const kinds = [...new Set(items.map((item) => item.kind).filter(Boolean))];
    bridge().main().innerHTML = `<div class="page-head"><div><h1>SOP 方案库</h1><p class="lede">把常用目的、步骤和试剂存成方案。做记录时可以一键套用，并记下版本。</p></div>
      <button type="button" class="btn" data-act="new-sop">新建方案</button></div>
      <div class="row">${["", ...kinds].map((kind) => `<button type="button" class="btn-ghost small" data-act="filter-sop" data-kind="${esc(kind)}">${esc(kind || "全部")}</button>`).join("")}</div>
      <div class="cards" id="sop-cards">${cards(items)}</div>`;
    root.LabSops._items = items;
  }

  function cards(items) {
    return items.map((item) => `<article class="card stack"><strong>${esc(item.title)}</strong><span class="help">${esc(item.kind || "未分类")} · v${esc(item.version || "1")}</span><p class="help">${esc(item.objective || "")}</p>
      <div class="row"><button type="button" class="btn-ghost small" data-act="edit-sop" data-id="${item.id}">编辑</button>
      <button type="button" class="btn-ghost small" data-act="copy-sop" data-id="${item.id}">复制新版本</button>
      <button type="button" class="btn-danger small" data-act="delete-sop" data-id="${item.id}">删除</button></div></article>`).join("") || `<p class="help">还没有方案。</p>`;
  }

  function form(item) {
    const steps = (item?.steps || [{ text: "", done: false }]).map((step, index) => `<div class="row"><input data-sop-step value="${esc(step.text || "")}"><button type="button" class="btn-ghost small" data-act="remove-option">移除</button></div>`).join("");
    const html = `<div class="sheet-head"><div><h2>${item ? "编辑方案" : "新建方案"}</h2></div><button type="button" class="icon-close" data-act="close-sheet">×</button></div>
      <form class="stack" id="sop-form"><input type="hidden" id="sop-id" value="${item?.id || ""}">
      <label>标题<input id="sop-title" value="${esc(item?.title || "")}"></label>
      <div class="grid-2"><label>类型<input id="sop-kind" value="${esc(item?.kind || "")}" placeholder="elisa"></label><label>版本<input id="sop-version" value="${esc(item?.version || "1")}"></label></div>
      <label>目的<textarea id="sop-objective">${esc(item?.objective || "")}</textarea></label>
      <label>方案<textarea id="sop-protocol">${esc(item?.protocol || "")}</textarea></label>
      <div id="sop-steps">${steps}</div><button type="button" class="btn-ghost small" data-act="add-sop-step">添加步骤</button>
      <label>备注<input id="sop-note" value="${esc(item?.params_note || "")}"></label>
      <label>标签<input id="sop-tags" value="${esc(item?.tags || "")}"></label>
      <button type="button" class="btn" data-act="save-sop">保存</button></form>`;
    document.getElementById("sheet-body").innerHTML = html;
    const sheet = document.getElementById("sheet");
    sheet.hidden = false;
    requestAnimationFrame(() => sheet.classList.add("open"));
  }

  async function save() {
    const steps = [...document.querySelectorAll("[data-sop-step]")].map((input) => input.value.trim()).filter(Boolean).map((text) => ({ text, done: false }));
    const body = {
      title: document.getElementById("sop-title").value,
      kind: document.getElementById("sop-kind").value,
      version: document.getElementById("sop-version").value,
      objective: document.getElementById("sop-objective").value,
      protocol: document.getElementById("sop-protocol").value,
      params_note: document.getElementById("sop-note").value,
      tags: document.getElementById("sop-tags").value,
      steps,
    };
    const id = document.getElementById("sop-id").value;
    if (id) await bridge().api("PUT", `/api/sops/${id}`, body);
    else await bridge().api("POST", "/api/sops", body);
    document.getElementById("sheet").hidden = true;
    await render();
    bridge().toast("方案已保存");
  }

  async function mountRecord(record) {
    const slot = document.getElementById("sop-slot");
    if (!slot) return;
    const items = await bridge().api("GET", "/api/sops");
    slot.innerHTML = `<label>从 SOP 套用<select id="sop-pick"><option value="">不套用</option>${items.map((item) => `<option value="${item.id}">${esc(item.title)} · v${esc(item.version)}</option>`).join("")}</select></label><input id="sop-ref" type="hidden" value="${esc(record?.sop_ref || "")}">`;
    document.getElementById("sop-pick").addEventListener("change", () => {
      const chosen = items.find((item) => String(item.id) === document.getElementById("sop-pick").value);
      if (!chosen) return;
      document.getElementById("record-objective").value = chosen.objective || "";
      document.getElementById("record-protocol").value = chosen.protocol || "";
      document.getElementById("sop-ref").value = `${chosen.title} v${chosen.version}`;
      const draft = bridge().state.recordDraft;
      if (draft) {
        draft.steps = (chosen.steps || []).map((step) => ({ text: step.text, done: false }));
        draft.sop_ref = document.getElementById("sop-ref").value;
        const box = document.getElementById("record-steps");
        if (box) box.innerHTML = draft.steps.map((step, index) => `<div class="added-row" data-step-row><label class="check"><input data-step-done type="checkbox">完成</label><input data-step-text value="${esc(step.text)}"><button type="button" class="btn-ghost small" data-act="remove-step" data-index="${index}">移除</button></div>`).join("");
      }
      bridge().toast(`已套用 ${chosen.title} v${chosen.version}`);
    });
  }

  async function renderOverview() {
    const rootNode = document.getElementById("overview-root");
    const project = bridge().state.project;
    if (!rootNode || !project) return;
    const data = await bridge().api("GET", `/api/projects/${project.project.id}/timeline`);
    const stats = data.stats || {};
    rootNode.innerHTML = `<div class="kpi-grid">
      <article class="kpi"><b>${stats.groups || 0}</b><span>分组</span></article>
      <article class="kpi"><b>${stats.lots || 0}</b><span>样本/批次</span></article>
      <article class="kpi"><b>${stats.studies || 0}</b><span>实验与记录</span></article>
      <article class="kpi"><b>${stats.done_rate || 0}%</b><span>已完成率</span></article>
    </div><section class="card stack"><h2>时间线</h2>${(data.events || []).map((item) => `<button type="button" class="dash-row" data-act="timeline-open" data-kind="${item.record_id ? "record" : "workflow"}" data-id="${item.record_id || item.workflow_id || ""}"><strong>${esc(item.date || "未填日期")} · ${esc(item.title || "")}</strong><span>${esc(item.type || "")} ${esc(item.detail || "")}</span></button>`).join("") || `<p class="help">还没有入库或实验。</p>`}</section>`;
  }

  root.LabSops = {
    render, form, save, mountRecord,
    async copy(id) { await bridge().api("POST", `/api/sops/${id}/copy`, {}); await render(); bridge().toast("已复制新版本"); },
    async remove(id) { if (!confirm("删除这个方案？30 天内可在回收站恢复。")) return; await bridge().api("DELETE", `/api/sops/${id}`); await render(); },
    filter(kind) {
      const items = (root.LabSops._items || []).filter((item) => !kind || item.kind === kind);
      const box = document.getElementById("sop-cards");
      if (box) box.innerHTML = cards(items);
    },
  };
  root.LabOverview = { render: renderOverview };
})(typeof globalThis !== "undefined" ? globalThis : this);
