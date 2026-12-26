/* SOP 方案库，以及项目总览时间线。 */
(function (root) {
  function bridge() { return root.LabBridge; }
  function esc(value) { return bridge().esc(value); }

  const icon = (name,size=16) => root.LabIcons.icon(name,size);
  const version = item => /^v/i.test(item.version) ? item.version : "v"+item.version;
  let selected = null, query = "", filterKind = "", filterStatus = "";

  function render(id) {
    if (id) { selected = Number(id); query = filterKind = filterStatus = ""; }
    return root.LabWorkspace.screen("SOP 方案库",() => render(),async (current) => {
      const items = await bridge().api("GET", "/api/sops");
      if (!current()) return;
      root.LabSops._items = items;
      const head = `<div class="page-head"><h1>SOP 方案库</h1>
        <button type="button" class="btn" data-act="new-sop">${icon("plus")} 新建方案</button></div>`;
      if (!items.length) {
        bridge().main().innerHTML = head + `<section class="card resource-empty">${icon("book",30)}
          <h2>没有匹配的方案</h2><p class="help">可以新建方案，也可以从通用实验记录提取 SOP 草稿。</p></section>`;
        return;
      }
      const kindOf = item => item.kind || "未分类";
      const kinds = [...new Set(items.map(kindOf))];
      const statuses = [...new Set(items.map(item => item.status))];
      if (!kinds.includes(filterKind)) filterKind = "";
      if (!statuses.includes(filterStatus)) filterStatus = "";
      bridge().main().innerHTML = head + `<div class="resource-columns sop-library">
        <section class="card resource-index" aria-label="方案目录">
          <div class="resource-filters">
            <input type="search" id="sop-query" value="${esc(query)}" aria-label="筛选方案" placeholder="按名称、版本或标签筛选" autocomplete="off">
            <select id="sop-filter" aria-label="方案类型" ${kinds.length===1?"hidden":""}>
              <option value="">全部类型</option>${kinds.map(kind => `<option value="${esc(kind)}" ${kind===filterKind?"selected":""}>${esc(kindLabel(kind))}</option>`).join("")}</select>
            <select id="sop-status-filter" aria-label="方案状态" ${statuses.length===1?"hidden":""}>
              <option value="">全部状态</option>${statuses.map(status => `<option ${status===filterStatus?"selected":""}>${esc(status)}</option>`).join("")}</select>
          </div>
          <div id="sop-cards" class="resource-items"></div>
        </section>
        <article id="sop-detail" class="card"></article>
      </div>`;
      const field = document.getElementById("sop-query");
      const update = () => { query = field.value; paint(); };
      field.addEventListener("input",(event) => { if (!event.isComposing) update(); });
      field.addEventListener("compositionend",update);
      document.getElementById("sop-filter").addEventListener("change",(event) => { filterKind=event.target.value;paint(); });
      document.getElementById("sop-status-filter").addEventListener("change",(event) => { filterStatus=event.target.value;paint(); });
      paint();
    });
  }

  function paint() {
    const needle = query.trim().toLowerCase();
    const all = root.LabSops._items || [];
    const items = all.filter((item) => (!filterKind || filterKind === (item.kind || "未分类")) &&
      (!filterStatus || filterStatus===item.status) &&
      [item.title,version(item),item.tags,item.objective,item.status,kindLabel(item.kind),item.change_note].some((value) => String(value || "").toLowerCase().includes(needle)));
    const pane = document.getElementById("sop-cards");
    if (!pane) return;
    if (!items.some((item) => item.id === selected)) selected = items[0]?.id ?? null;
    pane.innerHTML = items.map((item) => `<button type="button" class="resource-entry" data-act="select-sop" data-id="${item.id}" aria-pressed="${item.id === selected}">
      <span><strong>${esc(item.title)}</strong><small>${esc(kindLabel(item.kind))} · <span class="mono">${esc(version(item))}</span></small></span>
      <small class="sop-status" data-status="${esc(item.status)}">${esc(item.status)}</small></button>`).join("");
    const item = items.find((entry) => entry.id === selected);
    showDetail(item);
  }

  function showDetail(item) {
    const detail = document.getElementById("sop-detail");
    if (!item) {
      detail.innerHTML = '<p class="help">没有匹配的方案。请调整筛选条件。</p>';
      return;
    }
    const steps = item.steps || [];
    const reagents = item.default_reagents || [];
    const updated = (item.updated_at || "").slice(0,10);
    const section = (name,value) => value ? `<section><h3>${name}</h3><p class="preserve-lines">${esc(value)}</p></section>` : "";
    const scope = item.kind ? `「${esc(kindLabel(item.kind))}」` : "支持 SOP 的";
    const usage = /^(qpcr)$/i.test(item.kind) ? "qPCR 方案供查阅，孔板排布在实验中设计。"
      : item.status==="在用" ? `可在${scope}实验中引用。` : "设为「在用」后才能在实验中引用。";
    detail.innerHTML = `<div class="resource-heading">
      <div><h2>${esc(item.title)}</h2>
        <p class="help"><span class="mono">${esc(version(item))}</span> · ${esc(item.status || "在用")}
          ${updated ? ` · 更新于 <time class="mono">${esc(updated)}</time>` : ""}</p>
      </div>
      <div class="row">
        <button type="button" class="btn-secondary small" data-act="edit-sop" data-id="${item.id}">编辑</button>
        <button type="button" class="btn-secondary small" data-pair-sop="${item.id}">${icon("phone",14)} 带到手机</button>
        <button type="button" class="btn-ghost small" data-act="copy-sop" data-id="${item.id}">${icon("copy",14)} 复制新版本</button>
      </div></div>
      <div class="sop-content">
      ${item.change_note ? `<p class="help">版本说明　${esc(item.change_note)}</p>` : ""}
      ${section("目的",item.objective)}${section("方案",item.protocol)}
      ${steps.length ? `<section><h3>操作步骤</h3><ol>${steps.map(step => `<li><span data-sop-label>${esc(step.text)}</span> ${item.status === "在用" ? root.LabRecordEditor.timerButton(step.text) : ""}</li>`).join("")}</ol></section>` : ""}
      ${reagents.length ? `<section><h3>默认试剂</h3>${reagents.map(entry => {
        const reagent=bridge().state.reagents.find((r) => r.id === Number(entry.reagent_id));
        return `<div class="row"><span>${esc(reagent?.name || "已移除试剂")}</span><span class="mono">${esc(entry.amount)} ${esc(entry.unit)}</span>
          ${reagent ? `<button class="btn-ghost small" type="button" data-act="edit-reagent" data-id="${reagent.id}">查看台账</button>` : ""}</div>`;
      }).join("")}</section>` : ""}
      ${section("备注",item.params_note)}
      ${item.tags ? `<p class="help">标签　${esc(item.tags)}</p>` : ""}
      </div>
      <footer class="resource-heading">
        <p class="help">${usage}</p>
        <button type="button" class="btn-ghost small" data-act="delete-sop" data-id="${item.id}">${icon("trash",14)} 移入回收站</button>
      </footer>`;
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
      <label>用量<input data-sop-reagent-amount type="number" min="0" step="any" value="${esc(row?.amount ?? "")}"></label>
      <label>单位<select data-sop-reagent-unit>${units.map((unit) => `<option ${unit === (row?.unit || "μL") ? "selected" : ""}>${esc(unit)}</option>`).join("")}</select></label>
      <button type="button" class="btn-ghost small" data-act="remove-option">移除</button>
    </div>`;
  }
  function form(item) {
    const stepRow = text => `<div class="row option-row"><input data-sop-step aria-label="操作步骤" value="${esc(text || "")}"><button type="button" class="btn-ghost small" data-act="remove-option">移除</button></div>`;
    const steps = (item?.steps || [{ text: "", done: false }]).map(step => stepRow(step.text)).join("");
    const reagents = (item?.default_reagents || []).map((row) => reagentRow(row)).join("");
    bridge().openSheet(`<div class="sheet-head"><div><h2>${item?.id ? "编辑方案" : "新建方案"}</h2></div><button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
      <form class="stack" id="sop-form"><input type="hidden" id="sop-id" value="${item?.id || ""}">
      <label>标题<input id="sop-title" value="${esc(item?.title || "")}" required></label>
      <div class="grid-2"><label>类型${kindSelect(item?.kind || "")}</label><label>版本<input id="sop-version" value="${esc(item?.version || "1")}"></label></div>
      <div class="grid-2"><label>状态<select id="sop-status">${["草稿","在用","归档"].map((value) => `<option ${value === (item?.status || "在用") ? "selected" : ""}>${value}</option>`).join("")}</select></label>
       <label>变更摘要<input id="sop-change" value="${esc(item?.change_note || "")}"></label></div>
      <label>目的<textarea id="sop-objective">${esc(item?.objective || "")}</textarea></label>
      <label>方案<textarea id="sop-protocol">${esc(item?.protocol || "")}</textarea></label>
      <div><strong>操作步骤</strong><div id="sop-steps">${steps}</div><button type="button" class="btn-ghost small" data-act="add-sop-step">添加步骤</button>
        <button type="button" class="btn-secondary small" data-paste-steps>批量粘贴</button></div>
      <div><strong>默认试剂</strong><p class="help">套用这个方案时，会把下面的试剂和用量写进记录。</p><div id="sop-reagents">${reagents}</div>
      <button type="button" class="btn-ghost small" data-act="add-sop-reagent">添加默认试剂</button></div>
      <label>备注<input id="sop-note" value="${esc(item?.params_note || "")}"></label>
      <label>标签<input id="sop-tags" value="${esc(item?.tags || "")}"></label>
      <button type="button" class="btn" data-act="save-sop">保存</button></form>`);
    root.LabRecordEditor.bindStepPaste(document.getElementById("sop-form"), "[data-sop-step]", lines => {
      const list = document.getElementById("sop-steps");
      for (const input of list.querySelectorAll("[data-sop-step]")) {
        if (!input.value.trim()) input.closest(".option-row").remove();
      }
      list.insertAdjacentHTML("beforeend", lines.map(stepRow).join(""));
    });
  }

  async function save() {
    const form = document.getElementById("sop-form");
    if (!form.reportValidity()) return;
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
    if (!form.isConnected) return;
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
    slot.innerHTML = `<label>从 SOP 套用<select id="sop-pick"><option value="">${items.length?"保留当前内容":"暂无适用方案"}</option>${items.map((item) => `<option value="${item.id}">${esc(item.title)} · ${esc(version(item))}</option>`).join("")}</select></label><input id="sop-ref" type="hidden" value="${esc(bridge().state.recordDraft?.sop_ref || record?.sop_ref || "")}">`;
    const picker = document.getElementById("sop-pick");
    picker.disabled = !items.length;
    let applied = "";
    picker.addEventListener("change", async () => {
      const chosen = items.find((item) => String(item.id) === picker.value);
      if (!chosen) return;
      const count = (chosen.default_reagents || []).length;
      const replace = count ? `试剂列表将替换为 ${count} 项默认试剂。` : "保留当前试剂列表。";
      if (!await root.LabDialogs.ask({
        title: "套用 SOP？", message: `「${chosen.title}」${version(chosen)} 将替换当前目的、方案和步骤。${replace}`,
        accept: "套用", icon: "book"
      })) {
        picker.value = applied;
        return;
      }
      if (!picker.isConnected || picker.value !== String(chosen.id)) return;
      applied = picker.value;
      document.getElementById("record-objective").value = chosen.objective || "";
      document.getElementById("record-protocol").value = chosen.protocol || "";
      document.getElementById("sop-ref").value = `${chosen.title} ${version(chosen)}`;
      const draft = bridge().state.recordDraft;
      if (draft) {
        draft.steps = (chosen.steps || []).map((step) => ({ text: step.text, done: false }));
        draft.sop_ref = document.getElementById("sop-ref").value;
        draft.sopId = chosen.id;
        draft.reapplySop = true;
        const box = document.getElementById("record-steps");
        if (box) box.innerHTML = root.LabRecordEditor.stepsHtml(draft.steps);
        if ((chosen.default_reagents || []).length) {
          draft.reagents = chosen.default_reagents.filter((item) => item.reagent_id).map((item) => ({
            reagent_id: Number(item.reagent_id),
            amount: item.amount,
            unit: item.unit || "μL",
          }));
          bridge().refreshRecordReagents();
        }
      }
      bridge().toast(`已套用 ${chosen.title} ${version(chosen)}`);
    });
  }

  async function renderOverview() {
    const rootNode = document.getElementById("overview-root");
    const project = bridge().state.project;
    if (!rootNode || !project) return;
    let data;
    rootNode.innerHTML = '<p class="help" role="status">正在读取时间线…</p>';
    try { data = await bridge().api("GET", `/api/projects/${project.project.id}/timeline`); }
    catch (error) {
      if (!rootNode.isConnected) return;
      rootNode.innerHTML = `<div class="card row"><span role="alert">${esc(error.message)}</span>
        <button type="button" class="btn-secondary">重试</button></div>`;
      rootNode.querySelector("button").onclick = renderOverview;
      return;
    }
    if (!rootNode.isConnected) return;
    const stats = data.stats || {};
    const events = data.events || [];
    const hasStudies = events.some(item=>!item.lot_id);
    const mixed = hasStudies && events.some(item=>item.lot_id);
    rootNode.innerHTML = `<div class="project-overview">
      <section class="card project-summary">
        <div class="row"><h2>项目统计</h2><span class="help right">${stats.groups || 0} 个分组</span></div>
        <div class="kpi-grid">
          <article class="kpi"><b>${project.samples.length}</b><span>样本</span></article>
          <article class="kpi"><b>${stats.lots || 0}</b><span>累计批次</span></article>
          <article class="kpi"><b>${stats.studies || 0}</b><span>实验与记录</span></article>
          <article class="kpi"><b>${hasStudies ? (stats.done_rate || 0)+"%" : "—"}</b><span>记录完成率</span></article>
        </div>
        <p class="help">完成率按实验步骤和通用记录计算，入库不计入。</p>
      </section>
      <section class="card project-timeline">
        <div class="row"><h2>时间线</h2>
          ${mixed ? `<div class="row right timeline-filters" role="group" aria-label="筛选时间线">
            ${[["all","全部"],["study","实验"],["stock","入库"]].map(([id,name])=>
              `<button type="button" class="btn-ghost small" data-event-type="${id}" aria-pressed="${id==="all"}">${name}</button>`).join("")}
          </div>` : ""}
        </div>
        <div class="timeline-items"></div><div class="row" data-pages></div>
      </section>
    </div>`;
    const list = rootNode.querySelector(".timeline-items");
    const pages = rootNode.querySelector("[data-pages]");
    function eventRow(item) {
      const kind = item.record_id ? "record" : item.lot_id ? "lot" : "workflow";
      const label = item.lot_id ? "入库" : bridge().workflowLabel(item.type);
      const detail = item.workflow_id ? root.LabDashboard?.steps?.[item.detail] || item.detail : item.detail;
      const meta = [label,detail].filter(part=>part && part!==item.title).join(" · ");
      return `<button type="button" class="dash-row" data-act="timeline-open" data-kind="${kind}" data-id="${item.record_id || item.lot_id || item.workflow_id || ""}" data-run="${item.run_id || ""}">
        <time>${esc(item.date || "未填日期")}</time>
        <span class="event-title"><strong>${esc(item.title || label)}</strong>${meta ? `<span>${esc(meta)}</span>` : ""}</span>
        ${item.status ? `<span class="event-status">${esc(item.status)}</span>` : ""}
        ${root.LabIcons.icon("chevron-right",15)}
      </button>`;
    }
    function show(items, page=0) {
      const offset = root.LabGroups.pager(pages,items.length,page,next=>{
        show(items,next);
        list.querySelector("button")?.focus();
      });
      list.innerHTML = items.slice(offset,offset+24).map(eventRow).join("") ||
        '<p class="help">暂无记录。保存实验或登记样本入库后，可在这里按日期查看。</p>';
    }
    const filters = rootNode.querySelectorAll("[data-event-type]");
    for (const button of filters) button.onclick = () => {
      const mode = button.dataset.eventType;
      for (const tab of filters) tab.setAttribute("aria-pressed",String(tab===button));
      show(mode==="all" ? events : events.filter(item=>Boolean(item.lot_id)===(mode==="stock")));
    };
    show(events);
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
    async copy(id) {
      const detail = document.getElementById("sop-detail");
      const copy = await bridge().api("POST", `/api/sops/${id}/copy`, {});
      if (!detail?.isConnected) return;
      await render(copy.id);
      bridge().toast("已复制新版本");
    },
    async remove(id) {
      const item = root.LabSops._items?.find(row => String(row.id) === String(id));
      if (!item || !await root.LabDialogs.ask({
        title: "移入回收站？", message: `「${item.title}」${version(item)} 移入后可在 30 天内恢复。`,
        accept: "移入回收站", destructive: true
      })) return;
      const detail = document.getElementById("sop-detail");
      await bridge().api("DELETE", `/api/sops/${id}`);
      if (detail?.isConnected) await render();
    },
    select(id) {
      selected=Number(id);
      document.querySelectorAll("#sop-cards [data-id]").forEach(button => {
        button.setAttribute("aria-pressed",String(Number(button.dataset.id)===selected));
      });
      showDetail(root.LabSops._items.find(item => item.id===selected));
    },
    filter(kind) { filterKind=kind; paint(); },
  };
  root.LabOverview = { render: renderOverview };
})(typeof globalThis !== "undefined" ? globalThis : this);
