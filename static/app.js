const COLORS = ["#8EAEB8", "#A8BFA3", "#C4B48A", "#C2A8B4", "#9BB0C4", "#B7C4AE", "#D0C3B0", "#A9B7C6", "#C6B7A2", "#B5C6C0", "#C9B8C4", "#A3B5A8"];
const COLUMNS = [
  ["name", "名称", true],
  ["category", "分类", true],
  ["storage", "保存条件", true],
  ["status", "状态", true],
  ["location", "位置", true],
  ["marker", "基因/靶标", true],
  ["effect", "效果", false],
  ["kit_for", "用途", false],
  ["lot", "批号", false],
  ["catalog_no", "货号", false],
  ["brand", "品牌", false],
  ["arrival_date", "到货", false],
  ["open_date", "开封", false],
  ["quantity_note", "数量", false],
  ["expiry_date", "有效期", true],
  ["stock", "库存", true],
  ["supplier", "供应商", false],
  ["cas_no", "CAS", false],
];
const CATEGORIES = ["试剂盒", "引物", "一般试剂", "抗体"];
const STORAGES = ["常温", "4℃", "-20℃", "-80℃"];
const STATUSES = ["未开封", "使用中", "快用完", "用完", "已过期", "报废", "借出"];
const EFFECTS = ["尚未使用", "能用", "不好用", "不能用"];
const KIT_USES = [
  { id: "rna_extract", label: "RNA提取" },
  { id: "rt", label: "逆转录" },
  { id: "qpcr", label: "qPCR" },
  { id: "other", label: "其他" },
];

const state = {
  view: "dashboard",
  reagents: [],
  projects: [],
  project: null,
  section: "overview",
  sampleMode: "inventory",
  workflowId: null,
  recordId: null,
  recordDraft: null,
  step: "rna",
  reagentId: null,
  ledgerQuery: "",
  ledgerAlert: "",
  ledgerSort: null,
  qpcrDraft: null,
  added: { rna: [], rt: [] },
  editRun: null,
  options: null,
  reagentSchema: null,
  reagentStatus: null,
  exportSettings: null,
  releaseUpdate: null,
};
function optList(key, fallback) {
  const items = state.options?.[key];
  return items?.length ? items : fallback;
}
function optLabels(key, fallback) {
  return optList(key, fallback).map((item) => (typeof item === "string" ? item : item.label));
}
function projectTypeId(label) {
  const found = (state.options?.project_types || []).find((entry) => (entry.label || entry) === label);
  if (!found) return "";
  return typeof found === "string" ? found : found.id;
}
function categoryId(label) {
  return (state.options?.reagent_categories || []).find((entry) => entry.label === label)?.id || "";
}
function usesOf(item) {
  const raw = item?.uses;
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
    } catch (error) { /* 按用途名称回退 */ }
  }
  const label = item?.kit_for || "";
  if (!label) return [];
  const found = (state.options?.kit_uses || KIT_USES).find((entry) => (entry.label || entry) === label);
  if (!found) return [];
  return [typeof found === "string" ? found : found.id];
}
function reagentsFor(category, useIds) {
  return state.reagents.filter((item) => {
    if (categoryId(item.category) !== category) return false;
    if (!useIds) return true;
    const uses = usesOf(item);
    return useIds.some((id) => uses.includes(id));
  });
}
function useChoices() {
  return optList("kit_uses", KIT_USES).map((item) => (
    typeof item === "string" ? { value: item, label: item } : { value: item.id, label: item.label }
  ));
}
function workflowLabel(id) {
  return (state.options?.workflow_types || []).find((item) => item.id === id)?.label || id;
}

const $ = (selector) => document.querySelector(selector);
const main = () => $("#main");

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}
async function readFileBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}
function num(value, digits = 2) {
  if (value === null || value === undefined || value === "") return "—";
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return "—";
  return parsed.toFixed(digits).replace(/\.?0+$/, "");
}
function qty(amount, unit = "μL") {
  if (amount === null || amount === undefined || amount === "") return "—";
  const value = Number(amount);
  if (!Number.isFinite(value)) return "—";
  const stored = unit || "μL";
  if (stored === "μL" && Math.abs(value) >= 1000) return `${num(value / 1000)} mL`;
  if (stored === "μL") return `${num(value)} μL`;
  if (stored === "g") return `${num(value)} g`;
  if (stored === "份") return `${num(value)} 份`;
  return `${num(value)} ${stored}`;
}
function vol(ul) { return qty(ul, "μL"); }
function today() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function colorFor(key) {
  const text = String(key ?? "");
  let hash = 0;
  for (const ch of text) hash = (hash * 33 + ch.charCodeAt(0)) >>> 0;
  return COLORS[hash % COLORS.length];
}
function pill(value) {
  const ok = ["能用", "在库", "未开封", "已完成"];
  const warn = ["不好用", "使用中", "快用完", "借出", "进行中", "计划中"];
  const bad = ["不能用", "已用完", "用完", "已过期", "报废", "销毁", "丢失", "失败需重做"];
  const tone = ok.includes(value) ? "ok" : warn.includes(value) ? "warn" : bad.includes(value) ? "bad" : "";
  return `<span class="pill ${tone}">${esc(value || "—")}</span>`;
}
function statusChoices() {
  return state.reagentStatus?.length ? state.reagentStatus : STATUSES;
}
function parseDay(value) {
  const text = String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const [year, month, day] = text.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}
function reagentAlerts(item, today = new Date()) {
  const day = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const flags = [];
  const expiry = parseDay(item?.expiry_date);
  if (expiry) {
    const limit = new Date(day);
    limit.setDate(limit.getDate() + 30);
    if (expiry < day) flags.push("expired");
    else if (expiry <= limit) flags.push("expiring");
  }
  const stock = item?.stock_qty;
  const minimum = item?.min_qty;
  if (stock !== null && stock !== undefined && stock !== "" && minimum !== null && minimum !== undefined && minimum !== "" && Number(stock) < Number(minimum)) {
    flags.push("low");
  }
  const opened = parseDay(item?.open_date);
  const shelf = item?.open_shelf_days;
  if (opened && shelf !== null && shelf !== undefined && shelf !== "") {
    const due = new Date(opened);
    due.setDate(due.getDate() + Number(shelf));
    if (due < day) flags.push("opened");
  }
  return flags;
}
function reagentMatches(item, query) {
  return window.LabLedgerQuick.match(item, query).matched;
}
function visibleReagents() {
  return state.reagents.filter((item) => !item.deleted_at);
}
function options(items, selected, placeholder) {
  const head = placeholder ? `<option value="">${esc(placeholder)}</option>` : "";
  return head + items.map((item) => {
    const value = item.value ?? item;
    const label = item.label ?? item;
    return `<option value="${esc(value)}"${String(value) === String(selected ?? "") ? " selected" : ""}>${esc(label)}</option>`;
  }).join("");
}
function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}
let toastTimer;
let toastHideTimer;
function toast(message, bad = false) {
  const node = $("#toast");
  node.hidden = false;
  node.textContent = message;
  node.classList.toggle("bad", bad);
  requestAnimationFrame(() => node.classList.add("show"));
  clearTimeout(toastTimer);
  clearTimeout(toastHideTimer);
  toastTimer = setTimeout(() => {
    node.classList.remove("show");
    toastHideTimer = setTimeout(() => { if (!node.classList.contains("show")) node.hidden = true; }, 200);
  }, 3600);
}
const BUSY_ACTS = new Set([
  "create-project", "add-workflow", "save-batch", "save-stock", "preview-analysis", "save-analysis", "save-and-export-analysis", "save-record", "export-record",
  "save-rna", "save-rt", "save-plate", "save-reagent", "backup-now", "restore-backup",
  "export-analysis", "pdf-draft", "pdf-run", "pdf-rt-draft",
  "save-assay", "save-assay-draft", "run-elisa", "run-bca", "run-wb", "run-animal",
  "write-bca", "run-balance", "extract-protein", "harvest-cells", "save-sop",
  "save-box", "commit-box-move", "clear-box-lot", "bind-elisa-readings",
  "delete-project", "delete-group", "delete-material", "delete-workflow", "delete-run",
  "delete-record", "delete-reagent", "delete-bottle", "delete-sop",
]);
async function withBusy(node, work) {
  if (!node || node.dataset.busy === "1") return;
  const restoreFocus = document.activeElement === node;
  node.dataset.busy = "1";
  node.disabled = true;
  const spinner = document.createElement("span");
  spinner.className = "spinner";
  spinner.setAttribute("aria-hidden", "true");
  node.prepend(spinner);
  try { return await work(); }
  finally {
    if (node.isConnected) {
      spinner.remove();
      node.disabled = false;
      delete node.dataset.busy;
      if (restoreFocus && document.activeElement === document.body) node.focus({preventScroll:true});
    }
  }
}
const ENTITY_LABELS = { reagent: "试剂", project: "项目", record: "通用记录", record_image: "记录图片", run: "实验步骤", workflow: "流程", sample: "样本", lot: "批次" };
const ACTION_LABELS = { create: "新增", update: "修改", delete: "删除", restore: "恢复", aliquot: "分装", derive: "派生", move:"移动孔位", unbox:"移出冻存盒", concentration:"回填浓度", undo_move:"撤销孔位变更" };
function entityLabel(value) { return ENTITY_LABELS[value] || value || ""; }
function actionLabel(value) { return ACTION_LABELS[value] || value || ""; }
async function api(method, url, body) {
  const response = await fetch(url, {
    method,
    headers: body || method === "POST" || method === "PUT" ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(data.error || "请求没有完成");
  return data;
}
function columnState() {
  try {
    return { ...Object.fromEntries(COLUMNS.map(([id, , on]) => [id, on])), ...JSON.parse(localStorage.getItem("lab-bench-columns") || "{}") };
  } catch (error) {
    return Object.fromEntries(COLUMNS.map(([id, , on]) => [id, on]));
  }
}
function visibleColumns() {
  const saved = columnState();
  return COLUMNS.filter(([id]) => saved[id]);
}
function navIcon(name) {
  return window.LabIcons?.icon(name, 16) || "";
}
function syncNav() {
  const active = state.project ? "dashboard" : state.view;
  document.body.dataset.view = state.view;
  document.querySelectorAll(".app-header [data-nav]").forEach(button => {
    const current = button.dataset.nav === active;
    button.classList.toggle("active", current);
    if (current) button.setAttribute("aria-current", state.project ? "location" : "page");
    else button.removeAttribute("aria-current");
  });
  updateNavBadge();
  $("#release-update-hint").href = RELEASES_PAGE;
  refreshReleaseWidgets();
}
async function refreshStockViews() {
  await refreshLists();
  updateNavBadge();
  if (state.view === "ledger") renderLedgerRows();
  if (state.view === "dashboard") window.LabDashboard.render();
}
async function refreshLists() {
  const data = await api("GET", "/api/bootstrap");
  state.reagents = data.reagents;
  state.projects = data.projects;
  state.toolbar = data.toolbar;
  state.options = data.options || state.options;
  state.reagentSchema = data.reagent_schema || state.reagentSchema;
  state.reagentStatus = data.reagent_status || state.reagentStatus;
  state.exportSettings = data.export_settings || state.exportSettings;
  state.releaseUpdate = data.release_update || state.releaseUpdate;
}
async function reloadProject() {
  if (!state.project) return;
  const section = state.section;
  const workflowId = state.workflowId;
  const step = state.step;
  const before = state.project;
  const updated = await api("GET", `/api/projects/${before.project.id}`);
  if (state.project !== before) return;
  state.project = updated;
  const entry = state.projects.find(p => p.id === updated.project.id);
  if (entry) entry.counts = {groups:updated.groups.length,samples:updated.samples.length,
    workflows:updated.workflows.length,records:(updated.records || []).length};
  state.section = section;
  state.workflowId = workflowId;
  state.step = step;
}
function currentWorkflow() {
  return state.project?.workflows.find((item) => item.id === state.workflowId);
}
function sampleOf(id) {
  return state.project.samples.find((item) => item.id === id);
}

function saveLedgerFilters() {
  if (!$("#ledger-search")) return;
  state.ledgerFilters = Object.fromEntries(["ledger-search","filter-category","filter-storage","filter-status"].map((id) => [id, $("#"+id)?.value || ""]));
}
const ledgerWarnings = {
  expired:"已过期", expiring:"30 天内到期", low:"低库存", opened:"开封超期",
};
function closeLedgerMenuOutside(event) {
  if (state.view !== "ledger") return;
  const menu = $(".ledger-menu[open]");
  if (menu && !menu.contains(event.target)) menu.open = false;
}
function renderLedger() {
  const saved = columnState();
  if (!COLUMNS.some(([id]) => saved[id])) saved.name = true;
  const expanded = Object.entries(state.ledgerFilters || {}).some(([key, value]) => key !== "ledger-search" && value);
  main().innerHTML = `
    <div class="page-head ledger-title">
      <div class="ledger-heading"><h1>试剂台账</h1><span id="ledger-total" aria-live="polite"></span></div>
      <div class="row">
        <button type="button" class="btn-secondary" data-act="ledger-restock">补货清单</button>
        <details class="ledger-menu" name="ledger-tools">
          <summary class="btn-secondary">导入与导出 ${navIcon("chevron-right")}</summary>
          <div class="ledger-popup card">
            <button type="button" data-act="ledger-import">${navIcon("upload")} 批量导入</button>
            <button type="button" data-act="ledger-template">${navIcon("download")} 下载导入模板</button>
            <hr>
            <button type="button" data-act="ledger-selection">${navIcon("copy")} 导出当前筛选</button>
            <button type="button" data-act="ledger-export" data-format="csv">${navIcon("download")} 导出全表 CSV</button>
            <button type="button" data-act="ledger-export" data-format="xlsx">${navIcon("download")} 导出全表 Excel</button>
          </div>
        </details>
        <button type="button" class="btn" data-act="new-reagent">${navIcon("plus")} 登记试剂</button>
      </div>
    </div>
    <section class="card stack" id="ledger-card">
      <div class="ledger-controls">
        <label class="ledger-search-box">${navIcon("search")}<input id="ledger-search" type="search" value="${esc(state.ledgerQuery)}" aria-label="搜索试剂、批号或位置" placeholder="名称、品牌、批号或位置" autocomplete="off"></label>
        <div class="ledger-alerts" role="group" aria-label="按库存与效期预警筛选">
          <span class="ledger-quiet" hidden></span>
          ${Object.entries({"":"全部",favorite:"常用",attention:"需关注",...ledgerWarnings}).map(([id, label]) =>
            `<button type="button" data-act="ledger-alert" data-alert="${id}" aria-pressed="${state.ledgerAlert === id}">${label}${id ? ` <span data-alert-count="${id}">0</span>` : ""}</button>`).join("")}
        </div>
        <div class="row">
          <button type="button" class="btn-ghost small" id="ledger-refine" aria-expanded="${expanded}" aria-controls="ledger-filters">${navIcon("sliders")} 筛选<span id="ledger-filter-count"></span></button>
          <label class="ledger-expand"><input type="checkbox" id="ledger-expand">完整表格</label>
          <details class="ledger-menu" name="ledger-tools">
            <summary class="btn-ghost small">${navIcon("layers")} 显示列</summary>
            <div class="ledger-popup ledger-columns card">
              ${COLUMNS.map(([id, label]) => `<label><input type="checkbox" data-col="${id}" ${saved[id] ? "checked" : ""}>${label}</label>`).join("")}
            </div>
          </details>
        </div>
      </div>
      <div id="ledger-filters" ${expanded ? "" : "hidden"}>
        <label>分类<select id="filter-category">${options([{ value: "", label: "全部" }, ...optLabels("reagent_categories", CATEGORIES).map((item) => ({ value: item, label: item }))], "")}</select></label>
        <label>保存条件<select id="filter-storage">${options([{ value: "", label: "全部" }, ...optLabels("storage_conditions", STORAGES).map((item) => ({ value: item, label: item }))], "")}</select></label>
        <label>状态<select id="filter-status">${options([{ value: "", label: "全部" }, ...statusChoices().map((item) => ({ value: item, label: item }))], "")}</select></label>
        <button type="button" class="btn-ghost" data-act="clear-ledger">重置筛选</button>
      </div>
      <div class="table-wrap"><table aria-label="试剂明细"><thead id="ledger-head"></thead><tbody id="ledger-body"></tbody></table></div>
    </section>`;
  const filters = $("#ledger-filters");
  const refine = $("#ledger-refine");
  refine.addEventListener("click", () => {
    filters.hidden = !filters.hidden;
    refine.setAttribute("aria-expanded", String(!filters.hidden));
    if (!filters.hidden) $("#filter-category").focus();
  });
  // A label loses focus on pointer-down, before its checkbox receives the click.
  // A single shared listener on the persistent document handles outside presses and tabs.
  document.addEventListener("pointerdown", closeLedgerMenuOutside);
  document.addEventListener("focusin", closeLedgerMenuOutside);
  main().querySelectorAll(".ledger-menu").forEach(menu => {
    menu.addEventListener("keydown", event => {
      if (event.key === "Escape" && menu.open) {
        menu.open = false;
        menu.querySelector("summary").focus();
      }
    });
    menu.addEventListener("click", event => {
      if (event.target.closest("[data-act]")) menu.open = false;
    });
  });
  renderLedgerHead();
  Object.entries(state.ledgerFilters || {}).forEach(([id,value]) => { if ($("#"+id)) $("#"+id).value = value; });
  renderLedgerRows();
}
function attentionCount() {
  return visibleReagents().filter((item) => reagentAlerts(item).length).length;
}
function updateNavBadge(count = attentionCount()) {
  const button = document.querySelector("[data-nav=ledger]");
  if (!button) return;
  let badge = button.querySelector(".nav-badge");
  if (!count) {
    if (badge) badge.remove();
    return;
  }
  if (!badge) {
    badge = document.createElement("span");
    badge.className = "nav-badge";
    button.append(badge);
  }
  badge.textContent = String(count);
}
function fieldsForCategory(label) {
  const schema = state.reagentSchema || {};
  const id = categoryId(label);
  if (Object.prototype.hasOwnProperty.call(schema, id)) return schema[id];
  return schema.general || [];
}
function kindFieldHtml(def) {
  const placeholder = def.placeholder ? ` placeholder="${esc(def.placeholder)}"` : "";
  if (def.type === "textarea") return `<label>${esc(def.label)}<textarea name="${esc(def.name)}"${placeholder}></textarea></label>`;
  if (def.type === "select") {
    const items = (def.options || []).map((item) => ({ value: item, label: item }));
    return `<label>${esc(def.label)}<select name="${esc(def.name)}">${options(items, "", "选择")}</select></label>`;
  }
  const type = def.type === "number" || def.type === "date" ? def.type : "text";
  return `<label>${esc(def.label)}<input name="${esc(def.name)}" type="${type}"${placeholder}></label>`;
}
function kindFieldsHtml(category) {
  const fields = fieldsForCategory(category);
  if (!fields.length) return "";
  return `<div class="stack">${fields.map(kindFieldHtml).join("")}</div>`;
}
function reagentFormHtml() {
  const storageLabels = optLabels("storage_conditions", STORAGES);
  const units = optLabels("quantity_units", UNITS);
  return `<form class="stack" id="reagent-form">
        <div class="sheet-head row">
          <h2 id="reagent-title">新试剂</h2>
          <button type="button" class="btn small right" data-act="save-reagent">登记</button>
          <button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button>
        </div>
        <div class="grid-2">
          <label>名称<input name="name" required></label>
          <label>分类<select name="category" id="reagent-category">${options(optLabels("reagent_categories", CATEGORIES).map((item) => ({ value: item, label: item })), optLabels("reagent_categories", CATEGORIES)[0])}</select></label>
        </div>
        <div class="grid-3">
          <label>品牌<input name="brand"></label>
          <label>货号<input name="catalog_no"></label>
          <label>批号<input name="lot"></label>
        </div>
        <div id="reagent-kind-fields"></div>
        <div class="row reagent-section"><h3>库存与效期</h3>
          <label class="check right"><input type="checkbox" name="light_protect" value="1">避光</label>
        </div>
        <div class="grid-2">
          <label>保存条件<select name="storage">${options(storageLabels.map((item) => ({ value: item, label: item })), storageLabels.includes("-20℃") ? "-20℃" : storageLabels[0])}</select></label>
          <label>位置<input name="location"></label>
          <label>库存<span class="qty-pair"><input name="stock_qty" type="number" min="0" step="any"><select name="stock_unit" aria-label="库存单位">${unitOptions(units.includes("μL") ? "μL" : units[0], units)}</select></span></label>
          <label>最低库存<input name="min_qty" type="number" min="0" step="any"></label>
          <label>数量备注<input name="quantity_note" placeholder="1 盒"></label>
          <label>状态<select name="status">${options(statusChoices().map((item) => ({ value: item, label: item })), "未开封")}</select></label>
          <label>到货日期<input type="date" name="arrival_date"></label>
          <label>有效期<input name="expiry_date" type="date"></label>
          <label>开封日期<input type="date" name="open_date"></label>
          <label>开封后有效天数<input name="open_shelf_days" type="number" min="0" step="1"></label>
        </div>
        <div id="bottle-slot"></div>
        <div class="reagent-section">
          <h3>实验用途 <span class="help">可多选</span></h3>
          <div class="use-chips">${useChoices().map((item) => `<button type="button" class="use-chip" data-act="toggle-use" data-use="${esc(item.value)}" aria-pressed="false">${esc(item.label)}</button><input type="checkbox" name="uses" value="${esc(item.value)}" hidden>`).join("")}</div>
        </div>
        <div class="grid-2">
          <label>使用效果<select name="effect">${options(EFFECTS.map((item) => ({ value: item, label: item })), "尚未使用")}</select></label>
          <label>效果备注<input name="effect_note"></label>
        </div>
        <label>其他信息<textarea name="extra_info"></textarea></label>
        <details class="form-more">
          <summary>采购、安全与附件</summary>
          <div class="stack">
            <div class="grid-2">
              <label>供应商<input name="supplier"></label>
              <label>价格<input name="price" placeholder="120 元"></label>
            </div>
            <div class="grid-2">
              <label>采购人<input name="purchaser"></label>
              <label>保管人<input name="owner"></label>
            </div>
            <div class="grid-2">
              <label>CAS<input name="cas_no"></label>
              <label>危险性<input name="hazard" placeholder="易燃、腐蚀"></label>
            </div>
            <label>附件路径，每行一个<textarea name="attachments_text" placeholder="D:\\lab\\coa.pdf"></textarea></label>
          </div>
        </details>
        <div id="reagent-usage"></div>
        <div class="row reagent-section">
          <button type="button" class="btn-ghost" data-act="clear-reagent">清空表单</button>
          <button type="button" class="btn-ghost" id="copy-reagent" data-act="copy-reagent" hidden>复制为新试剂</button>
          <button type="button" class="btn-danger right" id="delete-reagent" data-act="delete-reagent" hidden>删除</button>
        </div>
      </form>`;
}
function showReagentKind(category) {
  const box = $("#reagent-kind-fields");
  if (box) box.innerHTML = kindFieldsHtml(category);
}
function field(name) {
  return $("#reagent-form").elements.namedItem(name);
}
function namedFields(name) {
  const node = field(name);
  if (!node) return [];
  if (typeof node.length === "number" && !node.tagName) return [...node];
  return [node];
}
function reagentPayload() {
  const category = field("category").value;
  const payload = {
    name: field("name").value,
    category,
    storage: field("storage").value,
    uses: namedFields("uses").filter((item) => item.checked).map((item) => item.value),
    brand: field("brand").value,
    catalog_no: field("catalog_no").value,
    lot: field("lot").value,
    cas_no: field("cas_no").value,
    supplier: field("supplier").value,
    price: field("price").value,
    purchaser: field("purchaser").value,
    owner: field("owner").value,
    stock_qty: field("stock_qty").value,
    stock_unit: field("stock_unit").value,
    min_qty: field("min_qty").value,
    expiry_date: field("expiry_date").value,
    arrival_date: field("arrival_date").value,
    open_date: field("open_date").value,
    open_shelf_days: field("open_shelf_days").value,
    location: field("location").value,
    light_protect: field("light_protect").checked ? 1 : 0,
    hazard: field("hazard").value,
    quantity_note: field("quantity_note").value,
    status: field("status").value,
    effect: field("effect").value,
    effect_note: field("effect_note").value,
    attachments: field("attachments_text").value.split(/\n/).map((item) => item.trim()).filter(Boolean),
    extra_info: field("extra_info").value,
  };
  for (const def of fieldsForCategory(category)) {
    const input = field(def.name);
    if (input) payload[def.name] = input.value;
  }
  const snapshot = $("#reagent-form").dataset.stockSnapshot;
  if (state.reagentId && snapshot) payload.expected_stock = JSON.parse(snapshot);
  return payload;
}
function assignField(name, value) {
  const input = field(name);
  if (input) input.value = value ?? "";
}
function fillReagent(item, copying = false) {
  $("#reagent-form").reset();
  $("#sheet-body").scrollTop = 0;
  $("#reagent-title").textContent = item ? "编辑试剂" : "新试剂";
  $("#delete-reagent").hidden = !item;
  $("#copy-reagent").hidden = !item;
  $("#reagent-form").querySelector("[data-act=save-reagent]").textContent = item ? "保存修改" : "登记";
  const category = item?.category || optLabels("reagent_categories", CATEGORIES)[0];
  const storageLabels = optLabels("storage_conditions", STORAGES);
  assignField("category", category);
  if (!item) assignField("storage", storageLabels.includes("-20℃") ? "-20℃" : storageLabels[0]);
  showReagentKind(category);
  if (!item) {
    window.LabLedger?.paint(null);
    return;
  }
  ["name", "category", "storage", "brand", "catalog_no", "lot", "cas_no", "supplier", "price", "purchaser", "owner", "stock_qty", "stock_unit", "min_qty", "expiry_date", "arrival_date", "open_date", "open_shelf_days", "location", "hazard", "quantity_note", "status", "effect", "effect_note", "extra_info"].forEach((name) => assignField(name, item[name]));
  const selected = new Set(usesOf(item));
  namedFields("uses").forEach((input) => { input.checked = selected.has(input.value); });
  syncUseChips();
  field("light_protect").checked = Boolean(item.light_protect);
  assignField("attachments_text", (item.attachments || []).join("\n"));
  const more = $("#reagent-form")?.querySelector(".form-more");
  if (more) more.open = ["supplier", "price", "purchaser", "owner", "cas_no", "hazard"].some((name) => item[name]) || (item.attachments || []).length > 0;
  const extra = item.extra || {};
  for (const def of fieldsForCategory(item.category)) assignField(def.name, item[def.name] ?? extra[def.name]);
  window.LabLedger?.paint(copying ? null : item);
}
async function loadReagentUsage(id) {
  const box = $("#reagent-usage");
  if (!box) return;
  if (!id) {
    box.innerHTML = `<h3>使用记录</h3><p class="help">保存之后，这里列出用到这支试剂的实验。</p>`;
    return;
  }
  const rows = await api("GET", `/api/reagents/${id}/usage`);
  if (!box.isConnected || state.reagentId !== id) return;
  box.innerHTML = `<h3>使用记录</h3>${rows.length ? `<table><thead><tr><th>日期</th><th>实验或备注</th><th>用量</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${esc(row.used_at || "—")}</td><td>${esc(row.experiment || row.note || "—")}${row.bottle_id ? ` · 瓶 #${esc(row.bottle_id)}` : ""}</td><td>${esc(window.LabLedgerQuick.number(row.amount))} ${esc(row.unit || "")}${row.deducted ? "" : " · 未扣库存"}</td></tr>`).join("")}</tbody></table>` : `<p class="help">还没有使用记录。</p>`}`;
}
function syncUseChips() {
  document.querySelectorAll("#reagent-form .use-chip").forEach((chip) => {
    const box = [...namedFields("uses")].find((input) => input.value === chip.dataset.use);
    const on = Boolean(box?.checked);
    chip.classList.toggle("on", on);
    chip.setAttribute("aria-pressed", on ? "true" : "false");
  });
}
function reagentUseOf(run) {
  return (run?.reagent_uses || [])[0] || null;
}
function cellOf(item, id) {
  if (id === "name") return esc(item.name);
  if (id === "marker") return esc(item.gene || item.target || "—");
  if (id === "stock") {
    if (item.stock_qty === null || item.stock_qty === undefined || item.stock_qty === "") return "—";
    return esc(`${window.LabLedgerQuick.number(item.stock_qty)} ${item.stock_unit || ""}`.trim());
  }
  if (id === "status" || id === "effect") return pill(item[id]);
  return esc(item[id] || "—");
}
const SORTABLE_COLUMNS = new Set(["name", "category", "storage", "expiry_date", "stock", "arrival_date"]);
function ledgerSortValue(item, key) {
  if (key === "stock") {
    if (item.stock_qty === null || item.stock_qty === undefined || item.stock_qty === "") return null;
    const number = Number(item.stock_qty);
    return Number.isFinite(number) ? number : null;
  }
  return String(item[key] || "");
}
function ledgerColumns() {
  // Older preferences could hide every column. Keep the table operable in that case.
  const columns = visibleColumns();
  return columns.length ? columns : [COLUMNS[0]];
}
function renderLedgerHead() {
  const columns = ledgerColumns();
  const head = $("#ledger-head");
  if (!head) return;
  const checkboxes = document.querySelectorAll(".ledger-columns [data-col]");
  checkboxes.forEach(node => {
    node.checked = columns.some(([id]) => id === node.dataset.col);
    node.disabled = node.checked && columns.length === 1;
  });
  head.innerHTML = `<tr>${columns.map(([id, label]) => {
    if (!SORTABLE_COLUMNS.has(id)) return `<th scope="col">${label}</th>`;
    const active = state.ledgerSort?.key === id;
    const asc = state.ledgerSort?.dir === "asc";
    const order = active ? (asc ? "ascending" : "descending") : "none";
    return `<th scope="col" aria-sort="${order}"><button type="button" class="th-sort" data-act="sort-ledger" data-sort="${id}">${label}<span aria-hidden="true">${active ? (asc ? "↑" : "↓") : "↕"}</span></button></th>`;
  }).join("")}<th scope="col" class="ledger-actions">快捷操作</th></tr>`;
}
function renderLedgerRows() {
  const body = $("#ledger-body");
  if (!body) return;
  const columns = ledgerColumns();
  const category = $("#filter-category")?.value || "";
  const storage = $("#filter-storage")?.value || "";
  const status = $("#filter-status")?.value || "";
  const query = $("#ledger-search")?.value ?? state.ledgerQuery;
  state.ledgerQuery = query;
  saveLedgerFilters();
  const activeFilters = [query.trim(), category, storage, status].filter(Boolean).length;
  const extraFilters = [category, storage, status].filter(Boolean).length;
  $("#ledger-filter-count").textContent = extraFilters ? String(extraFilters) : "";
  const all = visibleReagents();
  const list = [];
  const alerts = new Map();
  const counts = {favorite:0, attention:0, expired:0, expiring:0, low:0, opened:0};
  const matches = new Map();
  const day = new Date();
  // A reagent can match multiple warnings. Count it once for the combined view.
  for (const item of all) {
    const flags = reagentAlerts(item, day);
    if (flags.length) alerts.set(item.id, flags);
    if ((category && item.category !== category) || (storage && item.storage !== storage) ||
        (status && item.status !== status)) continue;
    const match = window.LabLedgerQuick.match(item, query);
    if (!match.matched) continue;
    if (match.bottles) matches.set(item.id, match.bottles);
    if (item.favorite) counts.favorite++;
    if (flags.length) counts.attention++;
    for (const flag of flags) counts[flag]++;
    if (!state.ledgerAlert || (state.ledgerAlert === "favorite" ? item.favorite :
        state.ledgerAlert === "attention" ? flags.length : flags.includes(state.ledgerAlert))) {
      list.push(item);
    }
  }
  const quiet = !counts.attention && !state.ledgerAlert;
  const note = $("#ledger-card .ledger-quiet");
  note.hidden = !quiet || !list.length;
  note.textContent = activeFilters ? "筛选范围内暂无预警" : "暂无预警";
  document.querySelectorAll("#ledger-card [data-alert]").forEach(button => {
    const key = button.dataset.alert;
    const selected = state.ledgerAlert === key;
    button.setAttribute("aria-pressed", String(selected));
    button.hidden = Boolean(key) && key !== "favorite" && !selected && !counts[key];
    if (!key) return;
    button.querySelector("[data-alert-count]").textContent = String(counts[key]);
  });
  if (state.ledgerSort) {
    const { key, dir } = state.ledgerSort;
    list.sort((a, b) => {
      const left = ledgerSortValue(a, key);
      const right = ledgerSortValue(b, key);
      if (left === right) return 0;
      if (left === null) return 1;
      if (right === null) return -1;
      const order = typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right), "zh");
      return dir === "asc" ? order : -order;
    });
  }
  const showsStatus = columns.some(([id]) => id === "status");
  const empty = !all.length ? "还没有试剂。可以登记第一支试剂或批量导入台账。" :
    state.ledgerAlert === "favorite" && !activeFilters ? "点击试剂右侧的星标，将它加入常用。" : "没有符合筛选的试剂。";
  body.innerHTML = list.map(item => {
    const flags = alerts.get(item.id) || [];
    const warnings = flags.map(flag => ledgerWarnings[flag]).filter(label => !showsStatus || item.status !== label);
    const warning = warnings.length ? `<span class="ledger-warning">${warnings.join(" · ")}</span>` : "";
    const bottles = matches.get(item.id);
    return `<tr class="clickable ${flags.length ? "attention" : ""} ${item.id === state.reagentId ? "active" : ""}" data-act="edit-reagent" data-id="${item.id}">
      ${columns.map(([id], index) => {
        const cell = cellOf(item, id);
        const value = index ? cell : `<button type="button" class="ledger-open" aria-label="编辑试剂 ${esc(item.name)}"><span class="ledger-main-value">${cell}</span><span class="ledger-mobile-value">${esc(item.name)}</span></button>${window.LabLedgerQuick.bottleHint(bottles)}<span class="ledger-mobile-value help">${cellOf(item,"stock")}${item.location ? " · " + esc(item.location) : ""}</span>${warning}`;
        return `<td data-field="${id}">${value}</td>`;
      }).join("")}
      ${window.LabLedgerQuick.actions(item, bottles)}
    </tr>`;
  }).join("") || `<tr><td class="ledger-empty" colspan="${columns.length + 1}">${empty}</td></tr>`;
  $("#ledger-total").textContent = activeFilters || state.ledgerAlert ? `${list.length} / ${all.length} 项` : `${all.length} 项`;
  updateNavBadge(alerts.size);
}

function renderProject() {
  const project = state.project.project;
  main().innerHTML = `
    <div class="project-heading">
      <div class="project-identity">
        <div class="project-meta"><span class="mono">#${String(project.id).padStart(3,"0")}</span> ${esc(project.project_type)}</div>
        <h1>${esc(project.title)}</h1>
        ${project.note ? `<p class="help">${esc(project.note)}</p>` : ""}
      </div>
      <nav class="project-sections" aria-label="项目分区">
        ${[["overview", "概览"], ["groups", "分组"], ["samples", "样本与材料"], ["studies", "实验记录"]].map(([id, label]) =>
          `<button type="button" data-act="section" data-section="${id}" ${state.section === id ? 'class="active" aria-current="page"' : ""}>${label}</button>`).join("")}
      </nav>
      <button type="button" class="project-options" data-act="project-options" aria-label="项目管理" title="项目管理">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>
      </button>
    </div>
    <div id="section"></div>`;
  const node = $("#section");
  if (state.section === "overview") node.innerHTML = '<div id="overview-root"></div>';
  else if (state.section === "groups") node.innerHTML = groupsSection();
  else if (state.section === "samples") node.innerHTML = samplesSection();
  else node.innerHTML = studiesSection();
  window.LabOverview?.render();
  window.LabSamples?.mount();
  if (state.section === "samples") window.LabInventory.mount();
  if (state.section === "studies") mountStudyCards();
}
function groupsSection() {
  const {groups} = window.LabGroups.projectIndex(state.project);
  const saved = new Map(state.project.groups.map(g=>[String(g.id),g]));
  const factors = [["处理","HFD"],["剂量","50 mg/kg"],["时间点","12 周"]];
  return `<section class="card stack project-groups">
    <details class="group-create" ${saved.size ? "" : "open"}>
      <summary>新建分组</summary>
      <div class="group-fields">
        <label>名称<input id="group-name" placeholder="处理组"></label>
        <label>短码<input id="group-code" placeholder="T"></label>
        <p class="help">短码用于生成样本编号，例如 T1、T2。分组因子可选填。</p>
      </div>
      <div class="group-factors">${factors.map(([key,value],i)=>`
        <div>
          <label>因子 ${i+1}<input id="factor-key-${i+1}" placeholder="${key}"></label>
          <label>取值<input id="factor-val-${i+1}" placeholder="${value}"></label>
        </div>`).join("")}
      </div>
      <button type="button" class="btn" data-act="add-group">保存分组</button>
    </details>
    ${groups.size ? `<div class="cards group-hub">${Array.from(groups,([key,g])=>{
      const item = saved.get(key);
      const values = Object.entries(item?.factors || {}).map(([name,value])=>`${name} ${value}`).join(" · ");
      return `<article class="stack">
        <div class="group-heading"><h2>${esc(g.label)}</h2>
          ${item ? `<button type="button" class="btn-ghost small" data-act="delete-group" data-id="${item.id}" aria-label="删除分组 ${esc(g.label)}"
            ${g.samples.length ? 'disabled title="已关联样本，无法删除"' : 'title="删除分组"'}>${window.LabIcons.icon("trash")}</button>` : ""}
        </div>
        ${values ? `<p class="help">${esc(values)}</p>` : ""}
        <div class="group-links">${[["board","样本",g.samples],["inventory","在库批次",g.lots],["studies","实验",g.studies]].map(([mode,label,items])=>
          `<button type="button" data-act="group-jump" data-group="${esc(key)}" data-mode="${mode}"><b>${items.length}</b> ${label}</button>`).join("")}</div>
      </article>`;
    }).join("")}</div>` : ""}
  </section>`;
}
function samplesSection() {
  const types = state.project.material_types;
  const assigned = new Set(types.map(item=>String(item.code || "").toLowerCase()));
  const templates = (state.options?.material_templates || []).filter(item=>!assigned.has(String(item.code || "").toLowerCase()));
  return `<div class="card stack" id="stock-workspace">
    <div class="row stock-switch" role="group" aria-label="样本视图">
      ${[["inventory","批次清单"],["board","样本卡片"],["batch","批量入库"],["single","单个入库"],["import","导入清单"],["types","材料种类"]].map(([id,text]) =>
        `<button type="button" class="btn-ghost small" data-stock-mode="${id}">${text}</button>`).join("")}
    </div>
    <section class="stack" data-stock-page="inventory" id="inventory-slot"></section>
    <section class="stack" data-stock-page="import" id="sample-import-slot" hidden></section>
    <section class="stack" data-stock-page="types" hidden>
      <div class="row assigned-materials">
        <h2>已添加</h2>
        ${types.map((item) => `<span class="pill">${esc(item.name)} · ${esc(item.code)}
          <button type="button" data-act="delete-material" data-id="${item.id}" title="移除种类" aria-label="移除 ${esc(item.name)}">×</button></span>`).join("") || '<span class="help">从下方模板选择，或自定义材料种类。</span>'}
      </div>
      <div class="row custom-material">
        <label>自定义名称<input id="material-name" placeholder="全血"></label>
        <label>短码<input id="material-code" placeholder="b"></label>
        <button type="button" class="btn" data-act="add-material">添加种类</button>
        <p class="help">短码接在样本编号后面。例如 T1 的全血是 T1b，再次入库为 T1b-2。</p>
      </div>
      ${templates.length ? `<details class="material-templates" open>
        <summary>可用模板 · ${templates.length}</summary>
        <div class="checks">${templates.map((item) => `<label class="check"><input type="checkbox" data-template data-name="${esc(item.name)}" data-code="${esc(item.code)}">${esc(item.name)} · ${esc(item.code)}</label>`).join("")}</div>
        <button type="button" class="btn-secondary" data-act="add-templates">添加所选模板</button>
      </details>` : ""}
    </section>
    <section class="stack" data-stock-page="batch" hidden>
      <p class="help">填写起止编号并生成列表，或直接粘贴 T1-T40。同批样本使用相同的分组和材料。</p>
      <div class="grid-3">
        <label>分组<select id="batch-group">${options(state.project.groups.map((item) => ({ value: item.id, label: `${item.code || ""} ${item.name}`.trim() })), "", "选择")}</select></label>
        <label>前缀<input id="batch-prefix" placeholder="T"></label>
        <label>入库日期<input id="batch-date" type="date" value="${today()}"></label>
        <label>从<input id="batch-start" type="number" min="1" step="1" placeholder="1"></label>
        <label>到<input id="batch-end" type="number" min="1" step="1" placeholder="40"></label>
        <div class="row" style="align-self:end"><button type="button" class="btn-ghost" data-act="fill-batch-codes">生成编号</button></div>
      </div>
      <label>编号<textarea id="batch-codes" placeholder="T1-T40&#10;或每行一个编号"></textarea></label>
      <p class="help" id="batch-count">还没有编号</p>
      <details class="profile-extra"><summary>统一填写个体信息（选填）</summary>
        <p class="help">以下信息将用于本批所有样本。已有编号在留空时只追加材料。</p>
        <div id="batch-profile">${profileFields()}</div>
      </details>
      <div id="batch-lines">${stockLine().replace("stock-line", "batch-line")}</div>
      <label>放入冻存盒（空位顺排）<select id="batch-box"><option value="">不放</option></select></label>
      <div class="row"><button type="button" class="btn-ghost" data-act="add-batch-line">再加一种材料</button>
        <button type="button" class="btn" data-act="save-batch">批量入库</button></div>
    </section>
    <section class="stack" data-stock-page="single" hidden>
      <div class="grid-3">
        <label>样本编号<input id="stock-code" placeholder="T1"></label>
        <label>分组<select id="stock-group">${options(state.project.groups.map((item) => ({ value: item.id, label: `${item.code || ""} ${item.name}`.trim() })), "", "选择")}</select></label>
        <label>入库日期<input id="stock-date" type="date" value="${today()}"></label>
      </div>
      <div id="stock-profile">${profileFields()}</div>
      <div id="stock-lines">${stockLine()}</div>
      <div class="row"><button type="button" class="btn-ghost" data-act="add-stock-line">再加一种材料</button>
        <button type="button" class="btn" data-act="save-stock">入库</button></div>
    </section>
    <section data-stock-page="board" hidden>
      <div class="stack" id="sample-deck"></div>
    </section>
  </div>`;
}
const UNITS = ["μL", "mL", "g", "份"];
function unitOptions(selected = "μL", allowed = optLabels("quantity_units", UNITS)) {
  return allowed.map((unit) => `<option ${unit === selected ? "selected" : ""}>${unit}</option>`).join("");
}
function stockLine() {
  const types = state.project.material_types;
  return `<div class="stock-line" style="margin-top:8px">
    <label>材料<select data-field="material_type_id">${options(types.map((item) => ({ value: item.id, label: `${item.name} (${item.code})` })), "", "选择")}</select></label>
    <label>数量<span class="qty-pair"><input data-field="volume" type="number" min="0" step="any"><select data-field="unit">${unitOptions("μL")}</select></span></label>
    <label>位置<input data-field="location" placeholder="血样盒 A"></label>
  </div>`;
}
function expandCodes(text) {
  const codes = [];
  for (const part of text.split(/[\s,，;；]+/).map((item) => item.trim()).filter(Boolean)) {
    const range = part.match(/^([A-Za-z_]*)(\d+)\s*[-~～到]\s*([A-Za-z_]*)(\d+)$/);
    if (!range) {
      codes.push(part);
      continue;
    }
    const prefix = range[1] || range[3];
    if (range[1] && range[3] && range[1].toLowerCase() !== range[3].toLowerCase()) {
      throw new Error(`${part} 的前后缀不一致`);
    }
    const start = Number(range[2]);
    const end = Number(range[4]);
    const low = Math.min(start, end);
    const high = Math.max(start, end);
    if (high - low > 500) throw new Error("一次不要展开超过 500 个编号");
    for (let number = low; number <= high; number += 1) codes.push(`${prefix}${number}`);
  }
  return [...new Set(codes)];
}
function materialName(id) {
  return state.project.material_types.find((item) => item.id === id)?.name || "";
}
function profileInput(key, label, value = "", placeholder = "") {
  return `<label>${esc(label)}<input data-profile="${esc(key)}" value="${esc(value)}" placeholder="${esc(placeholder)}"></label>`;
}
function profileFields(sample = null) {
  const type = projectTypeId(state.project.project.project_type);
  const attrs = sample?.attrs || {};
  const field = (key, label, placeholder = "") => profileInput(key, label, sample?.[key] || "", placeholder);
  const attr = (key, label, placeholder = "") => profileInput(`attr:${key}`, label, attrs[key] || "", placeholder);
  let specific = "";
  if (type === "human") specific = field("subject_id", "受试者 ID") + field("sex", "性别") + field("birth_or_age", "年龄") + field("timepoint", "采样时间");
  else if (type === "animal") specific = field("subject_id", "动物 ID") + field("sex", "性别") + field("birth_or_age", "周龄或出生日期") + field("weight", "体重") + attr("strain", "品系") + attr("cage", "笼号") + attr("sacrifice_date", "处死日期");
  else if (type === "cell") specific = attr("cell_line", "细胞系") + attr("passage", "代次") + attr("treatment", "处理") + attr("harvest_time", "收获时间");
  else specific = field("subject_id", "个体编号") + field("sex", "性别") + field("birth_or_age", "年龄或日期");
  return `<div class="grid-3">${specific}${field("batch", "批次")}</div>`;
}
function readProfile(root) {
  const data = { attrs: {} };
  if (!root) return data;
  root.querySelectorAll("[data-profile]").forEach((input) => {
    const key = input.dataset.profile;
    if (key.startsWith("attr:")) data.attrs[key.slice(5)] = input.value.trim();
    else data[key] = input.value.trim();
  });
  const filled = Object.entries(data).some(([key, value]) => key !== "attrs" && value) || Object.values(data.attrs).some(Boolean);
  if (filled) data.apply_profile = true;
  return data;
}
function childLots(parentId) {
  return state.project.lots.filter((lot) => lot.parent_lot_id === parentId);
}
function lotKindName(lot) {
  if (lot.level === "rna") return "RNA";
  if (lot.level === "cdna") return "cDNA";
  if (lot.level === "aliquot") return `${materialName(lot.material_type_id) || "材料"} · 分装`;
  if (lot.level === "derived") return `${materialName(lot.material_type_id) || "材料"} · 派生`;
  return materialName(lot.material_type_id) || "材料";
}
const LOT_STATUSES = ["在库", "已用完", "外送检测", "销毁", "丢失"];
function lotBranch(lot) {
  const detail = [`剩余 ${qty(lot.remaining_ul, lot.unit)}`, lot.status || "在库"];
  if (lot.status_note) detail.push(lot.status_note);
  if (lot.concentration != null) {
    const material = state.project.material_types.find((item) => item.id===lot.material_type_id);
    detail.push(`${num(lot.concentration)} ${material?.code?.toLowerCase()==="pr"?"μg/μL":"ng/μL"}`);
  }
  if (lot.location) detail.push(lot.location);
  const generic = ["stock", "aliquot", "derived"].includes(lot.level);
  const actions = generic ? `<span class="row"><button type="button" class="btn-ghost small" data-act="open-aliquot" data-id="${lot.id}">分装</button><button type="button" class="btn-ghost small" data-act="open-derive" data-id="${lot.id}">派生</button><button type="button" class="btn-ghost small" data-act="open-lot-status" data-id="${lot.id}">状态</button></span>` : "";
  const children = childLots(lot.id).map(lotBranch).join("");
  return `<div class="branch"><div class="branch-head"><strong>${esc(lot.lot_code)}</strong><span class="pill">${esc(lotKindName(lot))}</span>${actions}<span class="help">${esc(detail.join(" · "))}</span>
    ${lot.box_id ? `<button type="button" class="btn-ghost small" data-act="locate-box-lot" data-id="${lot.id}" data-box="${lot.box_id}">定位 ${esc(lot.box_pos)}</button>` : ""}<button class="btn-ghost small" type="button" data-act="box-labels" data-id="${lot.id}">标签</button></div>
    ${children ? `<div class="branch-children">${children}</div>` : ""}</div>`;
}
function lotFormHtml(sample) {
  const form = state.lotForm;
  if (!form || form.sampleId !== sample.id) return "";
  const lot = state.project.lots.find((item) => item.id === form.lotId);
  if (!lot) return "";
  if (form.mode === "aliquot") {
    return `<form class="stack" id="lot-form"><h3>分装 ${esc(lot.lot_code)}</h3><div class="grid-3"><label>份数<input name="count" type="number" min="1" step="1" value="2"></label><label>每份量<input name="amount" type="number" min="0" step="any"></label><label>单位<select name="unit">${unitOptions(lot.unit || "μL")}</select></label></div><button type="button" class="btn" data-act="save-aliquot">生成子批次</button></form>`;
  }
  if (form.mode === "derive") {
    return `<form class="stack" id="lot-form"><h3>派生 ${esc(lot.lot_code)}</h3><div class="grid-3"><label>新材料<select name="material_type_id">${options(state.project.material_types.map((item) => ({ value: item.id, label: `${item.name} (${item.code})` })), "", "选择")}</select></label><label>取用量<input name="used" type="number" min="0" step="any"></label><label>取用单位<select name="used_unit">${unitOptions(lot.unit || "μL")}</select></label><label>得到量<input name="out_volume" type="number" min="0" step="any"></label><label>得到单位<select name="out_unit">${unitOptions(lot.unit || "μL")}</select></label><label>浓度 ng/μL<input name="concentration" type="number" min="0" step="any" placeholder="可空"></label></div><button type="button" class="btn" data-act="save-derive">生成派生批次</button></form>`;
  }
  return `<form class="stack" id="lot-form"><h3>状态 ${esc(lot.lot_code)}</h3><div class="grid-2"><label>状态<select name="status">${options(LOT_STATUSES.map((item) => ({ value: item, label: item })), lot.status || "在库")}</select></label><label>原因<input name="status_note" value="${esc(lot.status_note || "")}"></label></div><button type="button" class="btn" data-act="save-lot-status">保存状态</button></form>`;
}
function sampleSheet(sample) {
  const roots = state.project.lots.filter((lot) => lot.sample_id === sample.id && lot.level === "stock");
  return `<div class="sheet-head"><div><h2>${esc(sample.code)}</h2>
    <p class="help">${esc(`${sample.group_code || ""} ${sample.group_name || ""}`.trim())}${sample.received_date ? ` · ${esc(sample.received_date)}` : ""} · ${esc(sample.status || "在库")}</p></div>
    <button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
    <form class="stack" id="sample-profile">${profileFields(sample)}<div class="grid-3"><label>状态<select data-profile="status">${options(LOT_STATUSES.map((item) => ({ value: item, label: item })), sample.status || "在库")}</select></label><label>状态日期<input data-profile="status_date" type="date" value="${esc(sample.status_date || "")}"></label><label>状态说明<input data-profile="status_note" value="${esc(sample.status_note || "")}"></label></div>
      <button type="button" class="btn" data-act="save-sample">保存个体信息</button></form>
    ${lotFormHtml(sample)}
    ${roots.map(lotBranch).join("") || `<p class="help">还没有直接收集的材料。</p>`}`;
}
const STRUCTURED_WORKFLOWS = new Set(["qpcr","elisa","bca","wb","animal_study","cell_culture"]);
function studiesSection() {
  const kinds = state.options?.workflow_types || [{ id: "qpcr", label: "qPCR" }];
  const name = esc(kinds[0]?.label || "qPCR");
  return `<section class="card stack" id="project-studies">
    <div id="study-create" class="row">
      <label>实验类型<select id="workflow-kind">${kinds.map((item) => `<option value="${esc(item.id)}">${esc(item.label)}${STRUCTURED_WORKFLOWS.has(item.id) ? "" : " · 通用记录"}</option>`).join("")}</select></label>
      <label>名称<input id="workflow-name" value="${name}" data-auto-name="${name}"></label>
      <button type="button" class="btn" data-act="add-workflow">创建并打开</button>
    </div>
    <div class="stack" id="study-deck"></div>
  </section>`;
}

function mountStudyCards() {
  const items = [
    ...state.project.workflows.map((item) => ({
      entity: "workflow", id: item.id, title: item.name, kind: workflowLabel(item.kind),
      date: item.created_at || "", meta: `${item.runs.length} 次记录`, status: "结构化流程",
    })),
    ...(state.project.records || []).map((item) => ({
      entity: "record", id: item.id, title: item.title, kind: workflowLabel(item.kind),
      date: item.record_date || item.created_at || "", meta: item.objective || "", status: item.status,
      tags: String(item.tags || "").split(/[\s,，;；]+/).map((tag) => tag.trim()).filter(Boolean),
    })),
  ].sort((a, b) => String(b.date).localeCompare(String(a.date)) || b.id - a.id);
  const index = window.LabGroups.projectIndex(state.project);
  for (const item of items) {
    item.groups=index.studies.get(item.entity+"-"+item.id);
    item.labels=Array.from(item.groups,key=>index.groups.get(key)?.label || "未关联样本").join(" / ");
    item.search=[item.title,item.kind,item.meta,item.labels,item.date,...(item.tags||[])].join(" ").toLowerCase();
  }
  const deck = $("#study-deck");
  const form = $("#study-create");
  if (!items.length) {
    deck.innerHTML = '<p class="help">还没有实验。选择类型后可修改名称，创建后即可开始记录。</p>';
    return;
  }
  window.LabGroups.deck(deck,"studies",items,rows=>rows.map((item) => `<button type="button" class="project-card" data-act="open-study" data-entity="${item.entity}" data-id="${item.id}">
    <span class="study-meta"><time title="${esc(item.date)}">${esc(item.date.slice(0,10) || "未填日期")}</time>${pill(item.status)}</span>
    <strong>${esc(item.title || item.kind)}</strong>
    <span class="help" title="${esc(item.labels)}">${esc(item.labels)}</span>
    ${item.meta ? `<span class="help" title="${esc(item.meta)}">${esc(item.meta)}</span>` : ""}
    <span class="row study-tags">
      ${item.kind && item.title !== item.kind ? `<span class="pill">${esc(item.kind)}</span>` : ""}
      ${(item.tags || []).map((tag) => `<span class="pill">${esc(tag)}</span>`).join("")}
      ${window.LabIcons.icon("chevron-right")}
    </span></button>`).join(""),[...new Set(items.map(item=>item.kind))]);
  const filters = deck.querySelector("[data-deck-query]").parentElement;
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "btn small";
  toggle.setAttribute("aria-controls",form.id);
  filters.append(toggle);
  filters.after(form);
  function compose(open) {
    form.hidden = !open;
    toggle.setAttribute("aria-expanded",String(open));
    toggle.innerHTML = open ? "收起" : `${window.LabIcons.icon("plus",14)} 新建实验`;
    if (open) $("#workflow-kind").focus();
  }
  compose(false);
  toggle.addEventListener("click",()=>compose(form.hidden));
}
function ensureRecordDraft(record) {
  if (state.recordDraft?.id === record.id) return;
  const table = record.results_table || { columns: ["项目", "结果"], rows: [] };
  state.recordDraft = {
    id: record.id,
    revision: record.record_revision,
    sop_ref: record.sop_ref || "",
    steps: (record.steps || []).map((item) => ({ ...item })),
    inputs: (record.inputs || []).filter((item) => item.applied !== 0).map((item) => ({
      lot_id: item.lot_id, sample_id: state.project.lots.find((lot) => lot.id === item.lot_id)?.sample_id, amount: item.amount, unit: item.unit,
    })),
    reagents: (record.reagents || []).filter((item) => item.applied !== 0).map((item) => ({
      reagent_id: item.reagent_id, bottle_id: item.bottle_id || null, amount: item.amount, unit: item.unit,
    })),
    columns: table.columns?.length ? table.columns : ["项目", "结果"],
    rows: table.rows || [],
  };
}
function recordStepsHtml() {
  return window.LabRecordEditor.stepsHtml(state.recordDraft?.steps || []);
}
function recordTableHtml() {
  const draft = state.recordDraft;
  const head = draft.columns.map((column, index) => `<th><input data-column-index="${index}" aria-label="第 ${index+1} 列标题" value="${esc(column)}"></th>`).join("");
  const body = draft.rows.map((row, rowIndex) => `<tr>${draft.columns.map((_, colIndex) => `<td><input data-cell="${rowIndex}:${colIndex}" aria-label="第 ${rowIndex+1} 行第 ${colIndex+1} 列" value="${esc(row[colIndex] ?? "")}"></td>`).join("")}<td><button type="button" class="btn-ghost small" data-act="remove-result-row" data-index="${rowIndex}">移除</button></td></tr>`).join("");
  return `<table><thead><tr>${head}<th></th></tr></thead><tbody>${body}</tbody></table>`;
}
function attachmentListHtml(value) {
  const paths = String(value || "").split(/\n/).map((item) => item.trim()).filter(Boolean);
  if (!paths.length) return `<p class="help">还没有附件。桌面版可以选择文件，预览时也可以逐行粘贴路径。</p>`;
  return paths.map((path) => `<div class="row attachment-row"><span>${esc(path)}</span><button type="button" class="btn-ghost small" data-act="open-path" data-path="${esc(path)}">打开</button></div>`).join("");
}
function recordReagentHtml() {
  const rows = state.recordDraft?.reagents || [];
  if (!rows.length) return `<p class="help">还没有试剂。</p>`;
  return rows.map((item, index) => {
    const reagent = state.reagents.find((entry) => entry.id === item.reagent_id);
    return `<div class="added-row"><strong>${esc(reagent?.name || "试剂")}</strong><span class="qty-pair"><input data-reagent-amount="${index}" type="number" min="0" step="any" value="${esc(item.amount || "")}" placeholder="用量"><select data-reagent-unit="${index}">${unitOptions(item.unit || "μL")}</select></span><button type="button" class="btn-ghost small" data-act="remove-record-reagent" data-index="${index}">移除</button></div>`;
  }).join("");
}
function syncRecord() {
  const draft = state.recordDraft;
  if (!draft || !$("#record-title")) return;
  draft.steps = [...document.querySelectorAll("[data-step-row]")].map((row) => ({
    text: row.querySelector("[data-step-text]").value.trim(),
    done: row.querySelector("[data-step-done]").checked,
  }));
  draft.columns = [...document.querySelectorAll("[data-column-index]")].map((input) => input.value.trim() || "列");
  draft.rows = [...document.querySelectorAll("#record-table tbody tr")].map((row) => [...row.querySelectorAll("[data-cell]")].map((input) => input.value));
  draft.reagents = (draft.reagents || []).map((item, index) => ({
    reagent_id: item.reagent_id, bottle_id: item.bottle_id || null,
    amount: document.querySelector(`[data-reagent-amount="${index}"]`)?.value ?? item.amount,
    unit: document.querySelector(`[data-reagent-unit="${index}"]`)?.value || item.unit,
  }));
}
function readRecordForm() {
  syncAdded("record");
  syncRecord();
  const draft = state.recordDraft;
  return {
    title: $("#record-title").value,
    record_date: $("#record-date").value,
    status: $("#record-status").value,
    objective: $("#record-objective").value,
    protocol: $("#record-protocol").value,
    results: $("#record-results").value,
    conclusion: $("#record-conclusion").value,
    tags: $("#record-tags").value.trim(),
    steps: draft.steps,
    results_table: { columns: draft.columns, rows: draft.rows },
    attachments: $("#record-attachments").value.split(/\n/).map((item) => item.trim()).filter(Boolean),
    inputs: draft.inputs.map(item => ({
      lot_id:item.lot_id, amount:String(item.amount ?? ""), unit:item.unit || "μL",
    })),
    reagents: draft.reagents.map(item => ({
      reagent_id:item.reagent_id, bottle_id:item.bottle_id || null, amount:String(item.amount ?? ""), unit:item.unit || "μL",
    })),
    sop_ref: $("#sop-ref")?.value ?? draft.sop_ref ?? "",
    ...(draft.sopId ? {sop_id:draft.sopId, reapply_sop:Boolean(draft.reapplySop)} : {}),
  };
}
function renderRecord() {
  const record = (state.project.records || []).find((item) => item.id === state.recordId);
  if (!record) {
    state.recordId = null;
    renderProject();
    return;
  }
  ensureRecordDraft(record);
  const moduleNote = record.sop_ref ? "已引用 "+record.sop_ref : "通用实验记录";
  main().innerHTML = `
    <div class="detail-head">
      <div>
        <h1>${esc(record.title)}</h1>
        <p class="help">${esc(workflowLabel(record.kind))} · ${esc(moduleNote)}</p>
      </div>
      <div class="row record-actions">
        <button type="button" class="btn-ghost" data-act="sop-from-record" title="使用已保存的内容">提取为 SOP 草稿</button>
        <button type="button" class="btn-secondary" data-act="export-record" title="导出已保存的内容">导出 PDF</button>
        <button type="button" class="btn-secondary" data-repeat-record title="复用已保存的方案和空表头">${window.LabIcons.icon("copy", 14)} 再做一次</button>
        <button type="button" class="btn" data-act="save-record">保存记录</button>
      </div>
    </div>
    <form id="record-form">
      <section class="card stack">
        <div class="row" id="record-draft-bar" aria-live="polite"></div>
        <div class="record-meta">
          <label>标题<input id="record-title" name="title" value="${esc(record.title)}"></label>
          <label>日期<input id="record-date" name="record_date" type="date" value="${esc(record.record_date || today())}"></label>
          <label>状态<select id="record-status" name="status">${options(["计划中", "进行中", "已完成", "失败需重做"].map((item) => ({ value: item, label: item })), record.status || "计划中")}</select></label>
        </div>
        <div id="sop-slot"></div>
        <div class="grid-2">
          <label>目的<textarea id="record-objective" name="objective">${esc(record.objective || "")}</textarea></label>
          <label>方案<textarea id="record-protocol" name="protocol">${esc(record.protocol || "")}</textarea></label>
        </div>
        <div>
          <div class="row"><h2>步骤</h2><button type="button" class="btn-ghost small right" data-paste-steps>批量粘贴</button><button type="button" class="btn-secondary small" data-act="add-step">添加步骤</button></div>
          <div id="record-steps">${recordStepsHtml()}</div>
        </div>
        <label>结果<textarea id="record-results" name="results">${esc(record.results || "")}</textarea></label>
        <div class="row">
          <h2>结果表</h2>
          <button type="button" class="btn-ghost small right" data-undo-table hidden>撤销粘贴</button>
          <button type="button" class="btn-secondary small" data-paste-table>粘贴 Excel</button>
          <button type="button" class="btn-ghost small" data-act="add-result-column">加一列</button>
          <button type="button" class="btn-secondary small" data-act="add-result-row">加一行</button>
        </div>
        <div id="record-table" class="table-wrap">${recordTableHtml()}</div>
        <label>结论<textarea id="record-conclusion" name="conclusion">${esc(record.conclusion || "")}</textarea></label>
      </section>
      <section class="card stack record-links">
        <h2>样本与试剂</h2>
        <div>${pickerHtml("record")}<div id="picked-record">${addedRows("record")}</div></div>
        <div>
          <label>从台账添加试剂<input id="reagent-query" placeholder="名称、货号、CAS" autocomplete="off"></label>
          <div id="reagent-hits"></div><div id="record-reagents">${recordReagentHtml()}</div>
        </div>
        <div class="row"><h2>归档</h2><button type="button" class="btn-secondary small right" data-act="pick-attachment-files" data-desktop-pick hidden>选择文件</button></div>
        <label>标签<input id="record-tags" value="${esc(record.tags || "")}" placeholder="用逗号或空格分开"></label>
        <label>附件路径，每行一个<textarea id="record-attachments">${esc((record.attachments || []).join("\n"))}</textarea></label>
        <div id="record-attachment-list">${attachmentListHtml((record.attachments || []).join("\n"))}</div>
        <div id="record-images"></div>
        ${record.field_photo ? `<div><button type="button" class="btn-secondary" data-field-photo="${record.id}">查看现场照片</button></div>` : ""}
        <div class="row"><button type="button" class="btn-danger small" data-act="delete-record">删除记录</button></div>
      </section>
    </form>`;
  window.LabRecordEditor.mount(record, {
    read:readRecordForm,
    steps() { $("#record-steps").innerHTML = recordStepsHtml(); },
    table() { $("#record-table").innerHTML = recordTableHtml(); },
    links() {
      refreshPicked("record");
      $("#record-reagents").innerHTML = recordReagentHtml();
      $("#record-attachment-list").innerHTML = attachmentListHtml($("#record-attachments").value);
      window.LabSops?.mountRecord(record);
    },
  });
  window.LabSops?.mountRecord(record);
  window.LabRecordImages?.mount($("#record-images"),record);
}
function renderWorkflow() {
  const workflow = currentWorkflow();
  if (workflow && workflow.kind !== "qpcr" && window.LabAssays?.render) {
    window.LabAssays.render(workflow);
    return;
  }
  main().innerHTML = `
    <div class="detail-head workflow-heading">
      <h1>${esc(workflow.name)}</h1>
      <div class="steps" role="group" aria-label="实验步骤">
        ${[["rna", "RNA 提取"], ["rt", "反转录"], ["qpcr", "孔板设计"], ["analysis", "表达分析"]].map(([id, label]) =>
          `<button type="button" data-act="step" data-step="${id}" class="${state.step === id ? "active" : ""}" aria-pressed="${state.step===id}">${label}</button>`).join("")}
      </div>
      <details><summary>更多</summary><button type="button" class="btn-danger" data-act="delete-workflow">删除这个流程</button></details>
    </div>
    <div id="step"></div>`;
  $("#step").innerHTML = state.step === "rna" ? rnaStep() : state.step === "rt" ? rtStep() : state.step === "qpcr" ? qpcrStep() : analysisStep();
  if (state.step === "qpcr") { renderGrid(); renderMix(); void window.LabEntry.mountPlate(); }
  if (state.step === "analysis") {
    refreshAnalysisPanels();
    window.LabQpcrBatch.bind();
  }
}
function runCodes(run) {
  const fromInputs = [...new Set((run.inputs || []).map((item) => sampleOf(item.sample_id)?.code).filter(Boolean))];
  const codes = fromInputs.length ? fromInputs : [...new Set((run.wells || []).map((well) => well.label).filter(Boolean))];
  return codes.sort((a, b) => a.localeCompare(b, "zh", { numeric: true }));
}
function runTile(run) {
  if (run.step === "analysis") {
    const genes = (run.calc?.target_genes || []).join(" ");
    return `<button type="button" class="sample-tile" data-act="open-run" data-id="${run.id}">
      <em>${esc(run.run_date || "未填日期")}</em>
      <strong>${esc(run.title || "分析")}</strong>
      <span>${esc(genes || "相对表达")}</span>
    </button>`;
  }
  const codes = runCodes(run);
  const shown = codes.slice(0, 6).join(" ");
  const kind = run.step === "qpcr" ? (run.title || "孔板") : run.step === "rt" ? "反转录" : "RNA 提取";
  return `<button type="button" class="sample-tile" data-act="open-run" data-id="${run.id}">
    <em>${esc(run.run_date || "未填日期")}</em>
    <strong>${esc(shown || run.title || kind)}</strong>
    <span>${esc(kind)}${codes.length ? ` · ${codes.length} 个样本` : ""}</span>
  </button>`;
}
function completedBoard(step) {
  const runs = currentWorkflow().runs.filter((run) => run.step === step);
  if (!runs.length) return "";
  return `<section class="card"><h2>已完成</h2><div class="sample-grid">${runs.map(runTile).join("")}</div></section>`;
}
function runSheet(run) {
  const kind = run.step === "analysis" ? (run.title || "分析") : run.step === "qpcr" ? (run.title || "孔板") : run.step === "rt" ? "反转录" : "RNA 提取";
  const codes = run.step === "analysis" ? [] : runCodes(run);
  let body = "";
  if (run.step === "analysis") {
    const calc = run.calc || {};
    const scope = analysisIrcSummary(calc);
    const plates = (calc.plates || []).map((plate) => plate.title).filter(Boolean).join("、");
    body = `<p class="help">孔板 ${esc(plates || "未记录")} · 内参 ${esc((calc.references || []).join("、") || "未选")} · 对照 ${esc(calc.control_group || "")}</p>
      <p class="help">${esc(scope)}</p>
      ${analysisReviewHtml(calc)}
      ${calc.target_genes?.length ? `<img class="analysis-plot" alt="相对表达柱状图" src="/api/runs/${run.id}/plot">` : `<p>这次没有可绘制的目标基因。</p>`}`;
  } else if (run.step === "rt" && run.calc) body = rtSummary(run.calc);
  else if (run.step === "qpcr") {
    const genes = [...new Set((run.wells || []).map((well) => well.gene).filter(Boolean))];
    body = `<p class="help">${run.wells.length} 个孔已设计${genes.length ? ` · 基因 ${esc(genes.join("、"))}` : ""}</p>`;
  } else {
    body = `<p class="help">取用 ${run.inputs.map((item) => `${esc(item.lot_code)} ${qty(item.volume_used_ul, item.unit)}`).join("， ") || "无"}</p>
      <p class="help">得到 ${run.outputs.map((item) => `${esc(item.lot_code)} ${qty(item.remaining_ul, item.unit)}${item.concentration ? ` · ${num(item.concentration)} ng/μL` : ""}`).join("， ") || "无"}</p>`;
  }
  const subtitle = run.step === "analysis" ? (run.note || "相对表达") : (codes.join("、") || "没有样本编号");
  return `<div class="sheet-head"><div><h2>${esc(run.run_date || "未填日期")} · ${esc(kind)}</h2>
    <p class="help">${esc(subtitle)}</p></div>
    <button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
    ${body}
    <div class="row" style="margin-top:14px">
      <button type="button" class="btn" data-act="edit-run" data-id="${run.id}">修改</button>
      ${run.step !== "analysis" ? `<button type="button" class="btn-secondary" data-act="reuse-setup" data-id="${run.id}">复用设置</button>` : ""}
      ${run.step === "qpcr" ? `<button type="button" class="btn-secondary" data-pair-plate="${run.id}">带到手机</button>` : ""}
      ${run.step === "qpcr" ? `<button type="button" class="btn" data-act="import-cq" data-id="${run.id}">导入 Cq 结果</button><button type="button" class="btn-ghost" data-act="print-run" data-id="${run.id}">打印孔板</button><button type="button" class="btn-ghost" data-act="pdf-run" data-id="${run.id}">生成 PDF</button>` : ""}
      ${run.step === "rt" ? `<button type="button" class="btn-ghost" data-act="print-run" data-id="${run.id}">打印八联排</button><button type="button" class="btn-ghost" data-act="pdf-run" data-id="${run.id}">生成 PDF</button>` : ""}
      ${run.step === "analysis" ? `<button type="button" class="btn-ghost" data-act="export-analysis" data-id="${run.id}">导出图片和 Excel</button>` : ""}
      <button type="button" class="btn-danger" data-act="delete-run" data-id="${run.id}">删除这次记录</button>
    </div>`;
}
function rtSummary(plan) {
  const pool = plan.pool || {};
  return `<div class="pool" style="margin-top:10px">
    ${[["Buffer", pool.buffer_ul], ["dNTP", pool.dntp_ul], ["随机引物", pool.primer_ul], ["酶", pool.enzyme_ul], ["合计", pool.mix_ul]].map(([label, value]) =>
      `<div class="stat"><b>${num(value)}</b><span class="help">${label} μL</span></div>`).join("")}
  </div>
  <table style="margin-top:8px"><thead><tr><th>RNA</th><th class="num">取用</th><th class="num">水</th><th>说明</th></tr></thead>
  <tbody>${(plan.tubes || []).map((tube) => `<tr><td>${esc(tube.code)}</td><td class="num">${num(tube.rna_ul)}</td><td class="num ${tube.ok ? "" : "bad-text"}">${num(tube.water_ul)}</td><td class="${tube.ok ? "" : "bad-text"}">${esc(tube.note || "可做")}</td></tr>`).join("")}</tbody></table>`;
}
function lotChoices(lots, fields) {
  if (!lots.length) return `<p class="help">没有可选材料。</p>`;
  return `<div class="choices">${lots.map((lot) => `<label class="choice" style="grid-template-columns:18px 1fr ${fields}">
    <input type="checkbox" data-lot="${lot.id}">
    <span>${esc(lot.lot_code)} <span class="help">剩 ${vol(lot.remaining_ul)}${lot.concentration ? ` · ${num(lot.concentration)} ng/μL` : ""}</span></span>
    ${fields.includes("90px") ? `<input data-used="${lot.id}" type="number" min="0" step="any" placeholder="取用" title="取用体积，单位见右侧">` : ""}
    ${fields.includes("70px") ? `<input data-conc="${lot.id}" type="number" min="0" step="any" placeholder="ng/μL">` : ""}
    ${fields.includes("70px 70px") ? `<input data-out="${lot.id}" type="number" min="0" step="any" placeholder="得到 μL">` : ""}
  </label>`).join("")}</div>`;
}
function lotsFor(sampleId, level) {
  return state.project.lots.filter((lot) => lot.sample_id === sampleId && lot.level === level && lot.remaining_ul > 0
    && (level === "stock" || lot.workflow_id === state.workflowId));
}
function isAvailable(kind, sampleId) {
  if (kind === "rna") return state.project.lots.some((lot) => lot.sample_id === sampleId && ["stock", "aliquot", "derived"].includes(lot.level) && lot.remaining_ul > 0);
  if (kind === "rt") return lotsFor(sampleId, "rna").length > 0;
  return lotsFor(sampleId, "cdna").length > 0;
}
function editing(step) {
  return state.editRun && state.editRun.step === step ? state.editRun : null;
}
function runLocked(run) {
  const outputIds = new Set((run.outputs || []).map((item) => item.id));
  if (!outputIds.size) return false;
  return state.project.workflows.some((workflow) => workflow.runs.some((item) => item.id !== run.id && (
    (item.inputs || []).some((input) => outputIds.has(input.lot_id))
    || (item.wells || []).some((well) => outputIds.has(well.lot_id))
  )));
}
function reservedAmount(lotId) {
  let reserved = 0;
  if (state.editRun) {
    const input = (state.editRun.inputs || []).find((item) => item.lot_id === lotId);
    reserved += Number(input?.volume_used_ul) || 0;
  }
  if (state.recordId) {
    const record = (state.project?.records || []).find((item) => item.id === state.recordId);
    const saved = (record?.inputs || []).find((item) => item.lot_id === lotId && item.applied !== 0);
    reserved += Number(saved?.amount) || 0;
  }
  return reserved;
}
function candidateLots(kind) {
  const samples = window.LabGroups.projectIndex(state.project).sampleMap;
  return state.project.lots.filter((lot) => {
    if (kind === "rna" && !["stock", "aliquot", "derived"].includes(lot.level)) return false;
    if (kind === "rt" && (lot.level !== "rna" || lot.workflow_id !== state.workflowId)) return false;
    if (kind === "qpcr" && (lot.level !== "cdna" || lot.workflow_id !== state.workflowId)) return false;
    if (kind === "record" && !["stock", "aliquot", "derived"].includes(lot.level)) return false;
    return ((lot.status || "在库")==="在库" || reservedAmount(lot.id)>0) &&
      (lot.remaining_ul || 0) + reservedAmount(lot.id) > 0;
  }).slice().sort((a, b) => (samples.get(a.sample_id)?.code || "").localeCompare(samples.get(b.sample_id)?.code || "", "zh", { numeric: true }) || a.lot_code.localeCompare(b.lot_code, "zh", { numeric: true }));
}
function selectedItems(kind) {
  if (kind === "qpcr") return state.qpcrDraft?.lines || [];
  if (kind === "record") return state.recordDraft?.inputs || [];
  return state.added[kind] || [];
}
function refreshPicked(kind) {
  const box = $(`#picked-${kind}`);
  if (!box) return;
  box.innerHTML = addedRows(kind);
  const hint = box.previousElementSibling?.querySelector(".help");
  const count = selectedItems(kind).length;
  if (hint) hint.textContent = count ? `已选 ${count} 个材料` : "还没有选择";
}
function pickerHtml(kind) {
  const count = selectedItems(kind).length;
  return `<div class="row"><button type="button" class="btn" data-act="open-picker" data-picker="${kind}">选择样本</button>
    <button type="button" class="btn-secondary small" data-act="paste-entry" data-mode="${kind}">粘贴编号</button>
    ${kind === "rna" ? '<button type="button" class="btn-secondary small" data-act="paste-entry" data-mode="conc">粘贴浓度</button>' : ""}
    <span class="help">${count ? `已选 ${count} 个材料` : "还没有选择"}</span></div>`;
}
function addedRows(kind) {
  const items = selectedItems(kind);
  if (!items.length) return "";
  if (kind === "qpcr") {
    const names = items.map((item) => sampleOf(item.sample_id)?.code || item.label).filter(Boolean);
    return `<p class="help">${esc(names.join("、"))}</p>`;
  }
  return items.map((item, index) => {
    const lot = state.project.lots.find((entry) => entry.id === item.lot_id);
    const extra = kind === "rna"
      ? `<input data-added-field="conc" aria-label="${esc(lot?.lot_code || "")} 浓度 ng/μL" type="number" min="0" step="any" value="${esc(item.conc ?? "")}" placeholder="浓度 ng/μL">`
      : kind === "record"
        ? `<span class="qty-pair"><input data-added-field="amount" type="number" min="0" step="any" value="${esc(item.amount || "")}" placeholder="用量"><select data-added-field="unit">${unitOptions(item.unit || lot?.unit || "μL")}</select></span>`
        : "";
    return `<div class="added-row" data-added-kind="${kind}" data-added-index="${index}">
      <strong>${esc(sampleOf(item.sample_id)?.code || "")}</strong>
      <span class="help">${esc(lot?.lot_code || "")} · 可用 ${esc(qty((lot?.remaining_ul || 0) + reservedAmount(item.lot_id), lot?.unit))}</span>
      ${extra}
      <button type="button" class="btn-ghost small" data-act="remove-added" data-picker="${kind}" data-index="${index}">移除</button>
    </div>`;
  }).join("");
}
function rnaStep() {
  const kits = reagentsFor("kit");
  const run = editing("rna");
  const used = run?.inputs?.[0]?.volume_used_ul ?? "";
  const out = run?.outputs?.[0]?.volume_ul ?? "";
  const kitUse = reagentUseOf(run);
  return `<div class="stack">
    <form class="card stack" id="rna-form">
      <h2>${run ? "修改这次提取" : "今天的提取"}</h2>
      <div class="grid-3">
        <label>日期<input name="run_date" type="date" value="${esc(run?.run_date || today())}"></label>
        <label>试剂盒<select name="reagent_id">${options(kits.map((item) => ({ value: item.id, label: item.name })), run?.reagent_id || "", "不指定")}</select></label>
        <label>试剂用量<span class="qty-pair"><input name="reagent_amount" type="number" min="0" step="any" value="${esc(kitUse?.amount ?? "")}" placeholder="可空"><select name="reagent_unit">${unitOptions(kitUse?.unit || "μL")}</select></span></label>
        <label>备注<input name="note" value="${esc(run?.note || "")}"></label>
        <label>每种材料取用<span class="qty-pair"><input name="used" type="number" min="0" step="any" value="${esc(used)}"><select name="used_unit">${unitOptions("μL")}</select></span></label>
        <label>每管得到 RNA μL<input name="out_volume" type="number" min="0" step="any" value="${esc(out)}"></label>
        <label>RNA 位置<input name="location" value="${esc(run?.outputs?.[0]?.location || "")}"></label>
      </div>
      <p class="help">取用量和得到的体积这次实验填一次，每个样本只填浓度。${run && runLocked(run) ? "这批 RNA 已经用于后续实验，保存时只会更新浓度、日期和备注。" : ""}</p>
      ${pickerHtml("rna")}
      <div id="picked-rna">${addedRows("rna")}</div>
      <div class="row"><button type="button" class="btn" data-act="save-rna">${run ? "保存修改" : "保存这次提取"}</button>
        ${run ? `<button type="button" class="btn-ghost" data-act="cancel-edit">取消修改</button>` : ""}</div>
    </form>
    ${completedBoard("rna")}</div>`;
}
function rtStep() {
  const kits = reagentsFor("kit", ["rt", "other"]);
  const run = editing("rt");
  const kitUse = reagentUseOf(run);
  return `<div class="stack">
    <form class="card stack" id="rt-form">
      <h2>${run ? "修改这次反转录" : "今天的反转录"}</h2>
      <p class="help">选择已经提出的 RNA。取用体积仍按浓度和模板量计算。试剂用量留空则不记、不扣库存；单位能换算时才扣。${run && runLocked(run) ? "产物已经用于后续实验，要改样本需要先改后面的记录。" : ""}</p>
      <div class="grid-3">
        <label>日期<input name="run_date" type="date" value="${esc(run?.run_date || today())}"></label>
        <label>试剂盒<select name="reagent_id">${options(kits.map((item) => ({ value: item.id, label: item.name })), run?.reagent_id || "", "不指定")}</select></label>
        <label>试剂用量<span class="qty-pair"><input name="reagent_amount" type="number" min="0" step="any" value="${esc(kitUse?.amount ?? "")}" placeholder="可空"><select name="reagent_unit">${unitOptions(kitUse?.unit || "μL")}</select></span></label>
        <label>反应体积 μL<input name="volume_ul" type="number" step="any" value="${esc(run?.volume_ul || 25)}"></label>
        <label>每管 RNA μg<input name="mass_ug" type="number" step="any" value="${esc(run?.mass_ug || 0.5)}"></label>
        <label>额外反应数<input name="extra_reactions" type="number" step="1" value="${esc(run?.extra_reactions ?? 1)}"></label>
        <label>cDNA 体积 μL<input name="cdna_volume" type="number" step="any" value="${esc(run?.outputs?.[0]?.volume_ul || run?.volume_ul || 25)}"></label>
      </div>
      ${pickerHtml("rt")}
      <div id="picked-rt">${addedRows("rt")}</div>
      <div class="row"><button type="button" class="btn-ghost" data-act="preview-rt">计算预览</button>
        <button type="button" class="btn-ghost" data-act="print-rt-draft">打印八联排</button>
        <button type="button" class="btn-ghost" data-act="pdf-rt-draft">生成 PDF</button>
        <button type="button" class="btn" data-act="save-rt">${run ? "保存修改" : "保存并扣减 RNA"}</button>
        ${run ? `<button type="button" class="btn-ghost" data-act="cancel-edit">取消修改</button>` : ""}</div>
      <div id="rt-preview"></div>
    </form>
    ${completedBoard("rt")}</div>`;
}
const COMMON_REFS = ["gapdh", "actb", "β-actin", "b-actin", "actin", "18s", "rplp0", "hprt1", "tbp"];
function isCommonRef(gene) {
  return COMMON_REFS.includes(String(gene || "").trim().toLowerCase());
}
function preferredControl(groups) {
  const scored = (groups || []).map((group) => {
    const code = String(group.code || "");
    const name = String(group.name || "");
    const blob = `${code} ${name}`.toLowerCase();
    let score = 0;
    if (/(^|[^a-z])(ctrl|control|mock)([^a-z]|$)/.test(blob)) score = 4;
    else if (name.includes("对照") || code.includes("对照")) score = 4;
    else if (/(^|[^a-z])nc([^a-z]|$)/.test(blob)) score = 3;
    else if (/^c$/i.test(code)) score = 2;
    return { code, score };
  }).filter((item) => item.score && item.code);
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.code || groups.find((group) => group.code === "C")?.code || groups[0]?.code || "C";
}
function rememberedReferences(projectId) {
  try {
    const stored = JSON.parse(localStorage.getItem(`lab-bench-refs-${projectId}`) || "[]");
    return Array.isArray(stored) ? stored.map(String) : [];
  } catch (error) {
    return [];
  }
}
function rememberReferences(refs) {
  const projectId = state.project?.project?.id;
  if (!projectId) return;
  localStorage.setItem(`lab-bench-refs-${projectId}`, JSON.stringify(refs || []));
}
function analysisPlates() {
  return currentWorkflow().runs.filter((run) => run.step === "qpcr");
}
function ensureAnalysisDraft() {
  if (state.analysisDraft?.savedRunId) state.analysisDraft = state.editRun = null;
  if (state.analysisDraft) return;
  const count = currentWorkflow().runs.filter((run) => run.step === "analysis").length + 1;
  const groups = state.project.groups || [];
  const plates = analysisPlates();
  state.analysisDraft = {
    title: `分析 ${count}`,
    date: today(),
    note: "",
    plateIds: plates.length === 1 ? [plates[0].id] : [],
    references: rememberedReferences(state.project.project.id),
    control: preferredControl(groups),
    dilution: "",
    files: {},
    stored: {},
    excluded: {},
    unmatched: [],
    preview: null,
  };
}
function syncAnalysisDraft() {
  const draft = state.analysisDraft;
  if (!draft || !$("#analysis-title")) return;
  draft.title = $("#analysis-title").value;
  draft.date = $("#analysis-date").value;
  draft.note = $("#analysis-note").value;
  draft.control = $("#analysis-control")?.value || draft.control;
  draft.dilution = $("#analysis-dilution")?.value || draft.dilution;
  draft.plateIds = [...document.querySelectorAll("[data-analysis-plate]:checked")].map((node) => Number(node.value));
  if ($("[data-ref-gene]")) draft.references = [...document.querySelectorAll("[data-ref-gene]:checked")].map((node) => node.value);
}
function analysisPlateChoices() {
  const draft = state.analysisDraft;
  const plates = currentWorkflow().runs.filter((run) => run.step === "qpcr");
  if (!plates.length) return `<p class="help">先在 qPCR 步骤保存孔板。</p>`;
  return plates.map((run) => {
    const genes = [...new Set((run.wells || []).map((well) => well.gene).filter(Boolean))];
    return `<label class="choice"><input type="checkbox" data-analysis-plate value="${run.id}" ${draft.plateIds.includes(run.id) ? "checked" : ""}>
      <span><strong>${esc(run.run_date || "未填日期")}</strong> ${esc(run.title || "孔板")} · #${run.id}<span class="help"> ${esc(genes.join("、") || "未填基因")}</span></span></label>`;
  }).join("");
}
function analysisMeasured() {
  const ids = new Set(state.analysisDraft.plateIds);
  const genes = [];
  const dilutions = [];
  for (const run of currentWorkflow().runs) {
    if (!ids.has(run.id) || run.step !== "qpcr") continue;
    for (const well of run.wells || []) {
      if (well.role === "irc") continue;
      if (well.gene && !genes.includes(well.gene)) genes.push(well.gene);
      if (well.dilution && !dilutions.includes(well.dilution)) dilutions.push(well.dilution);
    }
  }
  return { genes, dilutions };
}
function refreshAnalysisPanels() {
  const draft = state.analysisDraft;
  const files = $("#analysis-files");
  const genesBox = $("#analysis-genes");
  if (!draft || !files || !genesBox) return;
  window.LabQpcrBatch.render(draft, analysisPlates());
  const measured = analysisMeasured();
  if (measured.dilutions.length && !measured.dilutions.includes(draft.dilution)) draft.dilution = measured.dilutions[0];
  const dilution = measured.dilutions.length > 1
    ? `<label>稀释倍数<select id="analysis-dilution">${measured.dilutions.map((item) => `<option ${item === draft.dilution ? "selected" : ""}>${esc(item)}</option>`).join("")}</select></label>`
    : "";
  const geneBoxes = measured.genes.map((gene) => `<label class="check${isCommonRef(gene) ? " common-ref" : ""}"><input type="checkbox" data-ref-gene value="${esc(gene)}" ${draft.references.includes(gene) ? "checked" : ""}>${esc(gene)}</label>`).join("");
  const common = measured.genes.filter((gene) => isCommonRef(gene));
  genesBox.innerHTML = `<div class="row"><strong>已测基因，点选内参</strong>${common.length ? `<button type="button" class="btn-ghost small" data-act="select-common-refs">预选常见内参</button>` : ""}</div>
    <div class="row">${geneBoxes || `<span class="help">勾选孔板后，这里列出这些孔板上测过的基因。</span>`}</div>
    ${dilution}
    <p class="help">内参不画进柱状图。同一个基因出现在多块板上时，用各板的 IRC 校正；只在一块板上的基因直接使用 Cq。</p>`;
}
function analysisIrcSummary(result) {
  return (result.irc_scope || []).map((item) => {
    const matched = item.matched_plates ?? (item.applied ? item.plates : 0);
    const status = item.plates <= 1 ? "单板，未校正"
      : matched === item.plates ? "已做 IRC"
      : matched > 0 ? `匹配 ${matched}/${item.plates} 块板，未匹配的板未纳入`
      : "跨板但无可匹配 IRC，未纳入";
    return `${item.gene} ${status}`;
  }).join("；");
}
function analysisReviewHtml(result, interactive = false) {
  const plates = result.plates || [];
  const titles = new Map(plates.map((plate) => [String(plate.run_id), plate.title]));
  const plateNotes = plates.map((plate) => `<p class="help">${esc(plate.title)}：读取到 ${plate.matched} 个已登记孔的 Cq${plate.missing ? `，${plate.missing} 个已登记孔无有效 Cq` : ""}${plate.unmatched ? `；已忽略 ${plate.unmatched} 个未登记孔${plate.unmatched_wells?.length ? "（" + esc(plate.unmatched_wells.join("、")) + "）" : ""}` : ""}${plate.excluded_wells?.length ? "；手动排除 " + esc(plate.excluded_wells.join("、")) : ""}。</p>`).join("");
  const wellRows = (result.well_qc || []).filter((row) => row.status !== "used");
  const statusText = {missing: "无有效 Cq", manual_excluded: "手动排除", auto_excluded: "排除异常复孔", ambiguous: "复孔冲突", group_qc: "未通过复孔质控"};
  const wellList = wellRows.map((row) => {
    const address = interactive
      ? `<button type="button" class="btn-ghost small" data-cq-action="locate" data-id="${Number(row.plate_id)}" data-well="${esc(row.well_id)}">定位 ${esc(row.well_id)}</button>`
      : esc(row.well_id);
    return `<li>${esc(titles.get(String(row.plate_id)) || "")} ${address} · ${esc(row.label || "")} ${esc(row.gene || "")}${row.cq == null && !row.cq_raw ? "" : " · Cq " + esc(row.cq_raw || row.cq)}：${esc(statusText[row.status] || row.status || "")}${row.reason ? " · " + esc(row.reason) : ""}</li>`;
  }).join("");
  const flags = (result.qc || []).map((row) => `<li>${esc(row.label || "")} ${esc(row.gene || "")}：${esc(row.note || "")}</li>`).join("");
  const pText = (p) => p == null ? "不可检验" : Number(p).toPrecision(3);
  const tests = (result.comparisons || []).map((row) => `<li>${esc(row.gene)} · ${esc(row.group)} vs ${esc(row.control)}：原始 p=${esc(pText(row.p))}；BH 校正 p=${esc(pText(row.p_adjusted))}${row.stars ? " " + esc(row.stars) : ""}</li>`).join("");
  const counts = (result.sample_counts || []).map((row) => `<li>${esc(row.gene)}：${row.groups.map((group) => `${esc(group.label)} n=${esc(group.n)}`).join("；")}</li>`).join("");
  return `${plateNotes}
    ${wellList || flags ? `<details><summary>Cq 质控与剔除明细${wellRows.length ? "（" + wellRows.length + " 个孔）" : ""}</summary>${wellList ? "<ul>" + wellList + "</ul>" : ""}${flags ? "<p class='help'>复孔与归一化提示</p><ul>" + flags + "</ul>" : ""}</details>` : ""}
    ${counts ? `<details><summary>各基因及组的有效生物学样本数</summary><ul>${counts}</ul></details>` : ""}
    ${tests ? `<details><summary>组间检验（ΔCq 上的 Welch 检验）</summary><ul>${tests}</ul></details>` : ""}`;
}
function analysisPreviewHtml(result) {
  if (!result) return "";
  const scope = analysisIrcSummary(result);
  const plot = result.plot_png
    ? `<img class="analysis-plot" alt="相对表达柱状图" src="data:image/png;base64,${result.plot_png}">`
    : `<p>还没有可画的目标基因。需要内参之外的基因，以及能算出相对表达的对照样本。</p>`;
  return `<p class="help">${esc(scope)}</p>${analysisReviewHtml(result, true)}
    <p class="help">柱高是各组有效生物学样本的均值，每个点代表一个样本，n 是该基因该组的有效样本数。n 小于 2 时不画标准差；n=0 不画柱。星号依据各组相对对照组在 ΔCq 上的双侧 Welch t 检验。对所有可检验的比较做 BH 校正：校正 p &lt; 0.05 为 *，&lt; 0.01 为 **，&lt; 0.001 为 ***。</p>${plot}`;
}
function analysisBody() {
  syncAnalysisDraft();
  const draft = state.analysisDraft;
  window.LabQpcrBatch.ready(draft);
  return {
    analysis_draft_token: draft.savedToken,
    analysis_revision: editing("analysis")?.qpcr_revision,
    run_date: draft.date,
    title: draft.title,
    note: draft.note,
    references: draft.references,
    control_group: draft.control,
    dilution: draft.dilution,
    plates: draft.plateIds.map((id) => {
      const file = draft.files[id];
      const stored = draft.stored[id];
      return {
        run_id: id,
        plate_revision: draft.revisions[id],
        source_analysis_id: file?.sourceId,
        source_analysis_revision: file?.sourceId ? draft.revisions[file.sourceId] : undefined,
        filename: file?.name || stored?.filename || "",
        points: file?.points || stored?.points || [],
        excluded_wells: draft.excluded[id] || "",
      };
    }),
  };
}
function analysisStep() {
  ensureAnalysisDraft();
  const draft = state.analysisDraft;
  const run = editing("analysis");
  const groups = state.project.groups || [];
  return `<div class="stack">
    <form class="card stack" id="analysis-form">
      <div class="row cq-heading"><h2>${run ? "修改这次分析" : "新建分析"}</h2><div class="row right" id="cq-draft"></div></div>
      <div class="grid-3">
        <label>日期<input id="analysis-date" type="date" value="${esc(draft.date)}"></label>
        <label>名称<input id="analysis-title" value="${esc(draft.title)}"></label>
        <label>备注<input id="analysis-note" value="${esc(draft.note)}"></label>
      </div>
      ${window.LabQpcrBatch.panel(analysisPlates(), currentWorkflow().runs)}
      <div id="analysis-genes"></div>
      <label>对照组<select id="analysis-control">${groups.map((group) => `<option value="${esc(group.code)}" ${group.code === draft.control ? "selected" : ""}>${esc(group.code)} ${esc(group.name)}</option>`).join("")}</select></label>
      <div class="row">
        <button type="button" class="btn-ghost" data-act="preview-analysis">计算并看图</button>
        <button type="button" class="btn" data-act="save-analysis">${run ? "保存修改" : "保存这次分析"}</button>
        <button type="button" class="btn" data-act="save-and-export-analysis">保存并导出</button>
        ${run ? `<button type="button" class="btn-ghost" data-act="cancel-edit">取消修改</button>` : ""}
      </div>
      <p class="help">保存后出现在下面的记录里，可以再打开、修改、导出或删除。</p>
      <div id="analysis-preview">${analysisPreviewHtml(draft.preview)}</div>
    </form>
    ${completedBoard("analysis")}</div>`;
}

function syncAdded(kind) {
  const bucket = kind === "qpcr" ? state.qpcrDraft?.lines : kind === "record" ? state.recordDraft?.inputs : state.added[kind];
  document.querySelectorAll(`[data-added-kind="${kind}"]`).forEach((row) => {
    const item = bucket?.[Number(row.dataset.addedIndex)];
    if (!item) return;
    row.querySelectorAll("[data-added-field]").forEach((input) => {
      item[input.dataset.addedField] = input.dataset.addedField === "lot_id" ? Number(input.value) : input.value;
    });
  });
}
function ensureDraft() {
  if (state.qpcrDraft) return;
  state.qpcrDraft = {
    title: `孔板 ${currentWorkflow().runs.filter((run) => run.step === "qpcr").length + 1}`,
    date: today(),
    orientation: "sample_row",
    blockOrder: "dilution",
    ircLotId: "", ircPoolName: "", ircPlacement: "last",
    replicates: 2,
    extra: 0,
    sybr: "",
    sybrAmount: "",
    sybrUnit: "μL",
    note: "",
    geneText: "",
    genes: [],
    dilutions: [],
    lines: [],
    wells: [], warning: "", tool: "edit", selected: null,
  };
}
const POOLED_IRC = "pooled";
const DEFAULT_IRC_POOL = "混合样本";
const IRC_PREFIX = "IRC · ";
function ircFields(draft) {
  if (!draft.ircLotId) return null;
  if (draft.ircLotId === POOLED_IRC) {
    const name = (draft.ircPoolName || "").trim() || DEFAULT_IRC_POOL;
    return { lot_id: null, sample_id: null, label: IRC_PREFIX + name, group_name: "IRC", role: "irc" };
  }
  const id = Number(draft.ircLotId);
  const lot = state.project.lots.find((entry) => entry.id === id);
  if (!lot) return null;
  return { lot_id: id, sample_id: lot.sample_id || null, label: "IRC", group_name: "IRC", role: "irc" };
}
function isPoolWell(well) {
  return well.role === "irc" && !well.lot_id && !well.sample_id;
}
function moveIrcWell(draft, from, to) {
  if (!/^[A-H]:(?:[1-9]|1[0-2])$/.test(to || "")) throw new Error("选择要移动到的空孔");
  const original = draft.wells.find((well) => `${well.row}:${well.col}` === from && well.role === "irc");
  if (!original) throw new Error("请先选中要移动的 IRC 孔");
  if (draft.wells.some((well) => `${well.row}:${well.col}` === to)) throw new Error("目标孔已有内容，未移动");
  const [row, col] = to.split(":");
  draft.wells = draft.wells.map((well) => well === original ? { ...well, row, col: Number(col) } : well);
  draft.selected = to;
}
function plateLabel(lot, lots) {
  const mates = lots.filter((item) => item.sample_id === lot.sample_id);
  return mates.length > 1 ? lot.lot_code : (sampleOf(lot.sample_id)?.code || lot.lot_code);
}
function inferBlockOrder(wells) {
  const seen = new Set();
  const keys = [];
  const sorted = [...wells].sort((a, b) => String(a.row || a.row_letter).localeCompare(String(b.row || b.row_letter)) || Number(a.col || a.col_num) - Number(b.col || b.col_num));
  for (const well of sorted) {
    const key = `${well.label}|${well.dilution || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push({ label: well.label || "", dilution: well.dilution || "" });
  }
  let sameDilution = 0;
  let sameSample = 0;
  for (let index = 1; index < keys.length; index += 1) {
    if (keys[index].dilution && keys[index].dilution === keys[index - 1].dilution) sameDilution += 1;
    if (keys[index].label && keys[index].label === keys[index - 1].label) sameSample += 1;
  }
  return sameSample > sameDilution ? "sample" : "dilution";
}
function dilutionRows() {
  const dilutions = state.qpcrDraft?.dilutions || [];
  if (!dilutions.length) return `<p class="help">还没有稀释倍数。添加后，每个样本都会配上全部稀释倍数和全部基因。</p>`;
  return dilutions.map((value, index) => `<div class="row"><input data-dilution-index="${index}" value="${esc(value)}" placeholder="例如 10倍 或 原液"><button type="button" class="btn-ghost small" data-act="remove-dilution" data-index="${index}">移除</button></div>`).join("");
}
function qpcrStep() {
  ensureDraft();
  const draft = state.qpcrDraft;
  const sybr = reagentsFor("kit", ["qpcr"]);
  const run = editing("qpcr");
  return `<div class="stack">
    <div class="split">
      <section class="card stack plate-settings">
        <h2>${run ? "修改孔板" : "新建孔板"}</h2>
        ${run ? "" : '<div class="row" id="plate-draft-bar" aria-live="polite"></div>'}
        <div class="plate-identity">
          <label>名称<input id="plate-title" value="${esc(draft.title)}"></label>
          <label>日期<input id="plate-date" type="date" value="${esc(draft.date)}"></label>
        </div>
        <div class="plate-geometry">
          <label>方向<select id="plate-orientation"><option value="sample_row" ${draft.orientation === "sample_row" ? "selected" : ""}>样本按行</option><option value="gene_row" ${draft.orientation === "gene_row" ? "selected" : ""}>基因按行</option><option value="strip8" ${draft.orientation === "strip8" ? "selected" : ""}>八联排</option></select></label>
          <label>换行<select id="plate-block"><option value="dilution" ${draft.blockOrder !== "sample" ? "selected" : ""}>稀释优先</option><option value="sample" ${draft.blockOrder === "sample" ? "selected" : ""}>样本优先</option></select></label>
          <label>重复<input id="plate-reps" type="number" min="1" value="${esc(draft.replicates)}"></label>
        </div>
        <details class="help"><summary>排布与换行规则</summary><p>稀释优先时，同一稀释倍数的样本排完再切换倍数。按行排布时，一行放不下的一组复孔在同一列上下相邻。八联排每列 8 管，复孔上下相邻，按列从上往下加样。</p></details>
        <div class="row plate-source"><h2>cDNA</h2>${pickerHtml("qpcr")}</div>
        <div id="picked-qpcr">${addedRows("qpcr")}</div>
        <label>跨板对照 IRC<select id="plate-irc">${options([{ value: POOLED_IRC, label: "混合样本（独立 IRC）" }, ...candidateLots("qpcr").map((lot) => ({ value: lot.id, label: `单一样本 · ${sampleOf(lot.sample_id)?.code || lot.lot_code} · ${lot.lot_code}` }))], draft.ircLotId, "本板不加")}</select></label>
        <div id="irc-options" class="stack" ${draft.ircLotId ? "" : "hidden"}>
          <label id="irc-pool-option" ${draft.ircLotId === POOLED_IRC ? "" : "hidden"}>混合对照名称 / 批次<input id="irc-pool-name" maxlength="64" placeholder="混合样本" value="${esc(draft.ircPoolName)}"></label>
          <label>IRC 自动排在<select id="irc-placement">${options([{ value: "last", label: "样本之后" }, { value: "first", label: "样本之前" }, { value: "manual", label: "不自动排，手动指定" }], draft.ircPlacement)}</select></label>
          <p class="help">同一份混合对照在各板用同一名称，不同批次用不同名称。IRC 仍按各孔的实际基因和稀释登记，不作为普通样本。录入已做孔板时，可点选实际孔位填写，或移动已有的 IRC 孔。</p>
        </div>
        <strong>稀释倍数</strong>
        <div id="dilution-list">${dilutionRows()}</div>
        <button type="button" class="btn-ghost small" data-act="add-dilution">添加稀释倍数</button>
        <label>基因，每行一个<textarea id="gene-text">${esc(draft.geneText)}</textarea></label>
        <button type="button" class="btn-ghost" data-act="check-genes">核对引物库存</button>
        <div id="gene-check">${geneCheckHtml()}</div>
        <button type="button" class="btn" data-act="generate-plate">生成排布</button>
        <label>SYBR<select id="plate-sybr">${options(sybr.map((item) => ({ value: item.id, label: item.name })), draft.sybr, "不指定")}</select></label>
        <label>SYBR 用量<span class="qty-pair"><input id="sybr-amount" type="number" min="0" step="any" value="${esc(draft.sybrAmount || "")}" placeholder="可空"><select id="sybr-unit">${unitOptions(draft.sybrUnit || "μL")}</select></span></label>
        <label>每种工作液额外孔数<input id="extra-wells" type="number" min="0" value="${esc(draft.extra)}"></label>
        <p class="help">自动排布会为样本和自动放置的 IRC 使用所选稀释与基因。手工填写以每孔所选为准。9 μL 是稀释后的加样量，不自动扣 cDNA 库存。</p>
        <div class="row"><button type="button" class="btn" data-act="save-plate">${run ? "保存修改" : "保存孔板"}</button>
          <button type="button" class="btn-ghost" data-act="print-draft">黑白打印</button>
          <button type="button" class="btn-ghost" data-act="pdf-draft">生成 PDF</button>
          ${run ? `<button type="button" class="btn-ghost" data-act="cancel-edit">取消修改</button>` : ""}</div>
      </section>
      <section id="plate-design">
        <div class="card">
          <div class="row plate-actions">
            <h2 class="mono">8 × 12</h2><span class="help" id="plate-warning"></span>
            <div class="row right" role="group" aria-label="孔位编辑工具">${[["edit", "点选"], ["paint", "连续填写"], ["erase", "橡皮"]].map(([id, label]) =>
              `<button type="button" class="btn-ghost small ${draft.tool === id ? "active" : ""}" data-act="tool" data-tool="${id}">${label}</button>`).join("")}</div>
            <button class="btn-secondary small" type="button" data-act="focus-layout" aria-pressed="false">放大排布</button>
          </div>
          <div id="plate-grid"></div>
          <div id="plate-inspector"></div>
        </div>
        <div id="plate-mix"></div>
      </section>
    </div>
    ${completedBoard("qpcr")}</div>`;
}
function geneCheckHtml() {
  const draft = state.qpcrDraft, genes = draft?.genes || [];
  if (!genes.length) return "";
  const primers = reagentsFor("primer");
  return `<table style="table-layout:fixed"><colgroup><col style="width:27%"><col></colgroup><tbody>${genes.map((gene, i) => {
    const choices = window.LabEntry.primerChoices(gene.gene, primers);
    let detail = gene.ok ? `在库 · ${esc(gene.primer_name)}` : "台账里没有可用引物";
    if (choices.length > 1 || (gene.manual && choices.length)) {
      const rows = choices.map(r=>({value:r.id,label:[r.name,r.lot,"#"+r.id].filter(Boolean).join(" · ")}));
      const label = rows.find(r=>r.value===gene.primer_id)?.label || "暂不关联";
      detail = `<select data-entry-primer="${i}" aria-label="${esc(gene.gene)} 引物" title="${esc(label)}">${options(rows, gene.primer_id, `${rows.length} 条可选 · 暂不关联`)}</select>` +
        (draft.wells.length ? '<div class="help">更换后同步更新本板同名孔</div>' : "");
    }
    return `<tr><td>${esc(gene.gene)}</td><td class="${gene.ok ? "check-ok" : "check-no"}">${detail}</td></tr>`;
  }).join("")}</tbody></table>`;
}
function syncDraft() {
  const draft = state.qpcrDraft;
  if (!draft || !$("#plate-title")) return;
  draft.title = $("#plate-title").value;
  draft.date = $("#plate-date").value;
  draft.orientation = $("#plate-orientation").value;
  draft.blockOrder = $("#plate-block")?.value || "dilution";
  draft.ircLotId = $("#plate-irc")?.value || "";
  draft.ircPoolName = $("#irc-pool-name")?.value || "";
  draft.ircPlacement = $("#irc-placement")?.value || "last";
  draft.replicates = Number($("#plate-reps").value || 2);
  draft.extra = Number($("#extra-wells").value || 0);
  draft.sybr = $("#plate-sybr").value;
  draft.sybrAmount = $("#sybr-amount")?.value || "";
  draft.sybrUnit = $("#sybr-unit")?.value || "μL";
  draft.geneText = $("#gene-text").value;
  draft.dilutions = [...document.querySelectorAll("[data-dilution-index]")].map((input) => input.value);
}
function renderGrid() {
  const draft = state.qpcrDraft;
  const map = new Map(draft.wells.map((well) => [`${well.row}:${well.col}`, well]));
  let html = `<div class="plate-tray"><div class="plate" id="plate-map"><span></span>${Array.from({ length: 12 }, (_, index) => `<span class="colno" data-axis="col" data-col="${index + 1}">${index + 1}</span>`).join("")}`;
  for (const row of "ABCDEFGH") {
    html += `<span class="rowno" data-axis="row" data-row="${row}">${row}</span>`;
    for (let col = 1; col <= 12; col += 1) {
      const key = `${row}:${col}`;
      const well = map.get(key);
      const selected = draft.selected === key ? " selected" : "";
      const mark = ` data-row="${row}" data-col="${col}"`;
      if (!well) html += `<button type="button" class="well${selected}" data-act="well" data-key="${key}"${mark} aria-label="${row}${col}"></button>`;
      else html += `<button type="button" class="well filled${selected}" style="--liquid:${colorFor(well.sample_id || well.label)}" data-act="well" data-key="${key}"${mark} aria-label="${wellCode(row, col)}">
        <span>${esc(well.label || (well.role === "irc" ? "IRC" : ""))}${well.dilution ? ` ${esc(well.dilution)}` : ""}</span><span>${esc(well.gene)}</span></button>`;
    }
  }
  const legend = [...new Map(draft.wells.map((well) => [`${well.label}|${well.dilution || ""}`, well])).values()];
  html += `</div></div><div id="well-tip" class="well-tip" hidden></div><div class="legend">${legend.map((well) => `<span><i style="background:${colorFor(well.sample_id || well.label)}"></i>${esc(well.label)}${well.dilution ? ` ${esc(well.dilution)}` : ""}</span>`).join("")}</div>`;
  $("#plate-grid").innerHTML = html;
  $("#plate-warning").textContent = draft.warning || `${draft.wells.length} 个孔`;
  const current = draft.wells.find((well) => `${well.row}:${well.col}` === draft.selected);
  const irc = ircFields(draft);
  const lines = draft.lines.map((line) => ({ value: line.lot_id, label: line.label }));
  if (irc) lines.unshift({ value: "irc-selected", label: irc.label });
  const sameIrc = current?.role === "irc" && irc && current.label === irc.label && (current.lot_id || null) === irc.lot_id;
  if (current?.role === "irc" && !sameIrc) lines.unshift({ value: "irc-current", label: `保留当前：${current.label || "IRC"}` });
  const sampleValue = current?.role === "irc" ? (sameIrc ? "irc-selected" : "irc-current") : (current?.lot_id || "");
  const genes = draft.genes.filter((gene) => gene.gene);
  const emptyWells = [];
  for (const row of "ABCDEFGH") for (let col = 1; col <= 12; col += 1) {
    const key = `${row}:${col}`;
    if (!map.has(key)) emptyWells.push({ value: key, label: wellCode(row, col) });
  }
  $("#plate-inspector").innerHTML = `<div class="grid-3" style="margin-top:10px">
    <label>样本 / IRC<select id="insp-sample">${options(lines, sampleValue, "选择")}</select></label>
    <label>基因<select id="insp-gene">${options(genes.map((gene) => ({ value: gene.gene, label: gene.gene })), current?.gene || "", "选择")}</select></label>
    <label>稀释<select id="insp-dilution">${options([...new Set((draft.dilutions || []).map((item) => item.trim()).filter(Boolean))].map((item) => ({ value: item, label: item })), current?.dilution || "", "未填写")}</select></label>
  </div>
  <div class="row" style="margin-top:8px"><button type="button" class="btn small" data-act="apply-well" ${draft.selected ? "" : "disabled"}>写入 ${esc(draft.selected ? draft.selected.replace(":", "") : "选中孔")}</button>
    <button type="button" class="btn-ghost small" data-act="clear-well">清空此孔</button></div>
    ${current?.role === "irc" && emptyWells.length ? `<div class="row" style="margin-top:8px"><label>移动到空孔<select id="irc-move-target">${options(emptyWells, "", "选择孔位")}</select></label>
      <button type="button" class="btn-ghost small" data-act="move-irc">移动此 IRC 孔</button></div>` : ""}
    ${draft.ircLotId === POOLED_IRC && draft.wells.some((well) => well.role === "irc" && (!isPoolWell(well) || well.label !== irc?.label)) ? `<div class="row" style="margin-top:8px"><button type="button" class="btn-ghost small" data-act="convert-irc-pool">将本板已有 IRC 改为此混合对照（孔位不变）</button></div>` : ""}`;
}
function renderMix() {
  const draft = state.qpcrDraft;
  const extra = Number($("#extra-wells")?.value ?? draft.extra ?? 0);
  const genes = new Map();
  const samples = new Map();
  for (const well of draft.wells) {
    genes.set(well.gene, (genes.get(well.gene) || 0) + 1);
    const key = `${well.label}|${well.dilution || ""}`;
    samples.set(key, { label: well.label, dilution: well.dilution || "", wells: (samples.get(key)?.wells || 0) + 1 });
  }
  $("#plate-mix").innerHTML = `<div class="mix-grid">
    <section class="card"><h2>工作液 1</h2><p class="help">每孔 0.5 F + 0.5 R + 10 SYBR，单位 μL。</p>
      <table><tbody>${[...genes.entries()].map(([gene, count]) => `<tr><td>${esc(gene)}</td><td class="num">${count}${extra ? `+${extra}` : ""} 孔</td><td class="num">F ${num(0.5 * (count + extra))}</td><td class="num">R ${num(0.5 * (count + extra))}</td><td class="num">SYBR ${num(10 * (count + extra))}</td></tr>`).join("")}</tbody></table></section>
    <section class="card"><h2>工作液 2</h2><p class="help">每孔 9 μL 稀释后 cDNA。</p>
      <table><tbody>${sampleMixRows(samples, extra, false)}</tbody></table></section>
  </div>`;
}
function sampleMixRows(samples, extra, print) {
  const rows = [...samples.values()];
  if (!rows.length) return "";
  const volumes = rows.map((item) => 9 * (item.wells + extra));
  if (rows.length > 1 && volumes.every((value) => value === volumes[0])) {
    return print
      ? `<tr><td>各样本工作液 2 · ${rows.length} 个</td><td colspan="3">${num(volumes[0])} μL</td></tr>`
      : `<tr><td>各样本</td><td>${rows.length} 个</td><td class="num">${num(volumes[0])} μL</td></tr>`;
  }
  return rows.map((item) => (
    print
      ? `<tr><td>${esc(item.label)} ${esc(item.dilution)}</td><td colspan="3">${num(9 * (item.wells + extra))} μL</td></tr>`
      : `<tr><td>${esc(item.label)}</td><td>${esc(item.dilution || "—")}</td><td class="num">${num(9 * (item.wells + extra))} μL</td></tr>`
  )).join("");
}
function wellCode(row, col) {
  return `${row}${String(col).padStart(2, "0")}`;
}
function expandPlateLines(draft) {
  const dilutions = [...new Set((draft.dilutions || []).map((item) => item.trim()).filter(Boolean))];
  const irc = ircFields(draft);
  const regular = draft.lines.filter((line) => !irc?.lot_id || Number(line.lot_id) !== irc.lot_id);
  const sampleLines = draft.blockOrder === "sample"
    ? regular.flatMap((line) => dilutions.map((dilution) => ({ ...line, dilution, role: "" })))
    : dilutions.flatMap((dilution) => regular.map((line) => ({ ...line, dilution, role: "" })));
  if (!irc || draft.ircPlacement === "manual") return sampleLines;
  const controls = dilutions.map((dilution) => ({ ...irc, dilution }));
  if (draft.ircPlacement === "last") return [...sampleLines, ...controls];
  if (draft.blockOrder === "sample") return [...controls, ...sampleLines];
  return controls.flatMap((control) => [control, ...sampleLines.filter((line) => line.dilution === control.dilution)]);
}
function inspectorFields() {
  const sampleValue = $("#insp-sample").value;
  const geneName = $("#insp-gene").value;
  if (!sampleValue || !geneName) throw new Error("先选择样本或 IRC，再选择基因");
  const draft = state.qpcrDraft;
  const dilution = $("#insp-dilution").value.trim();
  const gene = draft.genes.find((item) => item.gene === geneName) || { gene: geneName, primer_id: null };
  let material;
  if (sampleValue === "irc-selected") material = ircFields(draft);
  else if (sampleValue === "irc-current") {
    const existing = draft.wells.find((well) => `${well.row}:${well.col}` === draft.selected && well.role === "irc");
    if (existing) {
      const { lot_id, sample_id, label, group_name, role } = existing;
      material = { lot_id, sample_id, label, group_name, role };
    }
  } else {
    const line = draft.lines.find((item) => Number(item.lot_id) === Number(sampleValue));
    if (line) material = { lot_id: line.lot_id, sample_id: line.sample_id || null, label: line.label, group_name: line.group_name || "", role: "" };
  }
  if (!material) throw new Error("请选择有效的样本或 IRC");
  const current = draft.wells.find((well) => `${well.row}:${well.col}` === draft.selected);
  const unchanged = current?.gene === geneName && (current.dilution || "") === dilution;
  return { ...material, gene: gene.gene, primer_id: gene.primer_id || (current?.gene === geneName ? current.primer_id : null) || null, dilution, rep: unchanged ? current.rep : null };
}
function writeWell(key, fields) {
  const [row, colText] = key.split(":");
  const col = Number(colText);
  state.qpcrDraft.wells = state.qpcrDraft.wells.filter((well) => !(well.row === row && well.col === col));
  if (fields) state.qpcrDraft.wells.push({ row, col, ...fields });
  state.qpcrDraft.wells.sort((a, b) => a.row.charCodeAt(0) - b.row.charCodeAt(0) || a.col - b.col);
}
function printWells(meta, wells, extra) {
  const map = new Map(wells.map((well) => [`${well.row || well.row_letter}:${well.col || well.col_num}`, well]));
  let plate = `<table class="print-plate"><tr><th></th>${Array.from({ length: 12 }, (_, index) => `<th>${index + 1}</th>`).join("")}</tr>`;
  for (const row of "ABCDEFGH") {
    plate += `<tr><th>${row}</th>`;
    for (let col = 1; col <= 12; col += 1) {
      const well = map.get(`${row}:${col}`);
      plate += `<td>${well ? `<span class="well-id">${wellCode(row, col)}</span><br>${esc(well.label || (well.role === "irc" ? "IRC" : ""))}<br>${esc(well.gene)}` : ""}</td>`;
    }
    plate += `</tr>`;
  }
  plate += `</table>`;
  const genes = new Map();
  const samples = new Map();
  for (const well of wells) {
    if (!well.gene) continue;
    genes.set(well.gene, (genes.get(well.gene) || 0) + 1);
    const key = `${well.label}|${well.dilution || ""}`;
    samples.set(key, { label: well.label, dilution: well.dilution || "", wells: (samples.get(key)?.wells || 0) + 1 });
  }
  const mix = `<table class="print-mix"><tr><th>基因工作液 1</th><th>F</th><th>R</th><th>SYBR</th></tr>
    ${[...genes.entries()].map(([gene, count]) => `<tr><td>${esc(gene)} · ${count + extra} 孔</td><td>${num(0.5 * (count + extra))}</td><td>${num(0.5 * (count + extra))}</td><td>${num(10 * (count + extra))}</td></tr>`).join("")}
    <tr><th>样本工作液 2</th><th colspan="3">稀释后 cDNA</th></tr>
    ${sampleMixRows(samples, extra, true)}</table>`;
  const layoutNote = meta.orientation === "strip8" ? "每一列是一个八联排" : "孔号与仪器 Well 一致";
  const html = `<h1>${esc(meta.title)}</h1><p>${esc(meta.date)} · ${esc(meta.project)} · ${layoutNote}</p>${plate}${mix}`;
  const root = $("#print-root");
  root.className = "print-qpcr";
  root.innerHTML = html;
  return html;
}
async function savePdf(name, orientation, html) {
  const result = await api("POST", "/api/export-pdf", { name, orientation, html });
  toast(`PDF 已保存：${result.folder}\\${result.name}`);
  return result;
}
function printRt(meta, plan) {
  const tubes = plan?.tubes || [];
  const strips = [];
  for (let index = 0; index < Math.max(tubes.length, 1); index += 8) strips.push(tubes.slice(index, index + 8));
  const cellMm = Math.max(16, Math.min(34, Math.floor((220 - strips.length * 7) / strips.length)));
  const fontPt = cellMm >= 28 ? 11 : cellMm >= 22 ? 9 : 8;
  const rows = strips.map((strip, stripIndex) => {
    const cells = Array.from({ length: 8 }, (_, col) => {
      const tube = strip[col];
      if (!tube) return `<td style="height:${cellMm}mm;font-size:${fontPt}pt"></td>`;
      const sample = tube.sample_code || tube.code || "";
      const lot = tube.code && tube.code !== sample ? `<div class="lot">${esc(tube.code)}</div>` : "";
      const rna = tube.ok ? `${num(tube.rna_ul)} μL` : "—";
      const water = tube.ok ? `${num(tube.water_ul)} μL` : esc(tube.note || "不能做");
      return `<td style="height:${cellMm}mm;font-size:${fontPt}pt"><strong>${esc(sample)}</strong>${lot}<div>RNA ${rna}</div><div>水 ${water}</div></td>`;
    }).join("");
    return `<p class="strip-label">八联排 ${stripIndex + 1}</p><table class="print-strip"><tr>${cells}</tr></table>`;
  }).join("");
  const per = plan.per_tube || {};
  const pool = plan.pool || {};
  const poolCount = plan.pool_count ?? ((plan.ok_count || 0) + (plan.extra_reactions || 0));
  const mixRows = [
    ["Buffer", per.buffer_ul, pool.buffer_ul],
    ["dNTP", per.dntp_ul, pool.dntp_ul],
    ["随机引物", per.primer_ul, pool.primer_ul],
    ["酶", per.enzyme_ul, pool.enzyme_ul],
    ["合计", per.mix_ul, pool.mix_ul ?? pool.total_ul],
  ];
  const mix = `<table class="print-mix"><tr><th>试剂盒体系</th><th>每管 μL</th><th>预混 ${poolCount} 管 μL</th></tr>
    ${mixRows.map(([label, each, total]) => `<tr><td>${label}</td><td>${num(each)}</td><td>${num(total)}</td></tr>`).join("")}</table>`;
  const html = `<h1>${esc(meta.title || "反转录")}</h1><p>${esc(meta.date || "")} · ${esc(meta.project || "")} · 反应 ${num(plan.volume_ul)} μL · RNA ${num(plan.mass_ug)} μg</p>${rows}${mix}`;
  const root = $("#print-root");
  root.className = "print-rt";
  root.innerHTML = html;
  return html;
}

function optionRow(key, paired, item) {
  const value = item == null ? "" : paired ? item.label : item;
  const extra = paired ? ` data-id="${esc(item?.id ?? "custom-" + Date.now())}"` : "";
  return `<div class="row option-row"><input aria-label="选项名称" data-option="${key}" data-previous="${esc(value)}"${extra} value="${esc(value)}"><button type="button" class="btn-ghost small" data-act="remove-option">移除</button></div>`;
}
function optionEditor(title, help, key, paired = false) {
  const items = state.options[key] || [];
  return `<section class="card stack" data-setting-panel="${key}" hidden>
    <div class="row"><h2>${title}</h2><button type="button" class="btn-secondary small right" data-act="add-option" data-key="${key}" data-paired="${paired ? "1" : ""}">${navIcon("plus")} 添加选项</button></div>
    <p class="help">${help}</p>
    <div data-option-list="${key}">${items.map(item => optionRow(key, paired, item)).join("")}</div>
  </section>`;
}
function exportSettingsCard() {
  const exportSettings = state.exportSettings || {};
  const usePicker = !!window.pywebview?.api?.pick_export_directory;
  return `<h2>${navIcon("folder")} 导出位置</h2>
    <p class="help">更改 PDF、PNG 和 CSV 的保存位置。已导出的文件会留在原文件夹。</p>
    <label for="export-directory" id="export-current" aria-live="polite">${esc(exportSettings.export_warning || (exportSettings.is_default ? "默认文件夹" : "自定义文件夹"))}</label>
    <div class="export-folder-controls">
      <input id="export-directory" type="text" value="${esc(exportSettings.directory || "")}" autocomplete="off" spellcheck="false">
      <button type="button" class="btn-secondary" data-act="pick-export-directory" data-desktop-pick ${usePicker ? "" : "hidden"}>选择文件夹</button>
    </div>
    <div class="row"><button type="button" class="btn" data-act="save-export-directory">保存路径</button>
      <button type="button" class="btn-ghost" data-act="reset-export-directory">恢复默认</button></div>`;
}
async function updateExportDirectory(directory) {
  state.exportSettings = await api("PUT", "/api/export-settings", { export_directory: directory });
  const card = $("#export-settings-card");
  if (card) card.innerHTML = exportSettingsCard();
  toast(directory === null ? "已恢复默认导出位置" : "导出路径已保存");
}
const RELEASES_PAGE = "https://github.com/peng129237/lab-bench/releases/latest";
function updateStatusText(result) {
  if (result.status === "checking") return "正在检查…";
  if (result.status === "update") return "有新版本：" + result.latest;
  if (result.status === "current") return "已是最新版本。";
  if (result.status === "unavailable") return "暂时无法检查，请稍后再试。";
  return "尚未检查。";
}
function releaseSettingsCard() {
  const result = state.releaseUpdate || {};
  return `<h2>${navIcon("rotate")} 软件更新 <span class="mono">${esc(result.version || "—")}</span></h2>
    <p class="help">仅向 GitHub 查询版本号。不会上传实验数据，也不会自动下载或安装更新。</p>
    <label class="check"><input id="update-auto-check" type="checkbox" data-act="toggle-release-check" ${result.enabled ? "checked" : ""}>启动时检查新版本</label>
    <p class="help" aria-live="polite">${esc(updateStatusText(result))}</p>
    <div class="row"><button type="button" class="btn-secondary" data-act="check-release" ${result.status === "checking" ? "disabled" : ""}>检查更新</button>
      <a href="${RELEASES_PAGE}" target="_blank" rel="noopener noreferrer">GitHub 下载页 ↗</a></div>`;
}
function refreshReleaseWidgets() {
  const result = state.releaseUpdate || {};
  const hint = $("#release-update-hint");
  if (hint) {
    hint.hidden = !result.enabled || result.status !== "update";
    hint.textContent = hint.hidden ? "" : "有新版本 " + result.latest + " · 前往下载";
  }
  const card = $("#release-settings-card");
  if (card) card.innerHTML = releaseSettingsCard();
}
async function checkRelease(manual) {
  state.releaseUpdate = await api("POST", "/api/update-check", { manual });
  refreshReleaseWidgets();
  for (let attempt = 0; state.releaseUpdate.status === "checking" && attempt < 20; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 500));
    state.releaseUpdate = await api("GET", "/api/update-check");
    refreshReleaseWidgets();
  }
  if (state.releaseUpdate.status === "checking") {
    state.releaseUpdate = { ...state.releaseUpdate, status: "unavailable" };
    refreshReleaseWidgets();
  }
}

function dataToolsCard() {
  const canChoose = !!window.pywebview?.api?.pick_backup_file;
  return `<div class="settings-panels" id="data-tools" data-setting-panel="backup" hidden>
    <section class="card stack"><h2>${navIcon("download")} 备份台账</h2>
      <p class="help">数据库和选项将保存到导出文件夹下的「备份」目录。</p>
      <div class="row"><button type="button" class="btn" data-act="backup-now">立即备份</button>
      <button type="button" class="btn-secondary" data-quick="safety">备份体检</button></div>
    </section>
    <section class="card stack"><h2>${navIcon("rotate")} 恢复台账</h2>
      <p class="help">恢复会覆盖当前台账。程序会先自动备份现有数据。</p>
      <div class="export-folder-controls"><input id="restore-path" aria-label="备份文件路径" placeholder="填写 .sqlite 或配套 .zip 文件的完整路径">
        <button type="button" class="btn-secondary" data-act="pick-backup-file" data-desktop-pick ${canChoose ? "" : "hidden"}>选择文件</button></div>
      <div class="row"><button type="button" class="btn-secondary" data-act="restore-backup">从备份恢复</button></div>
    </section>
  </div>
  <section class="card stack" data-setting-panel="trash" hidden>
    <h2>${navIcon("trash")} 回收站</h2>
    <p class="help">试剂、项目和通用记录可在 30 天内恢复。已删除的单次 qPCR 记录仅供查看。</p>
    <div id="trash-list"><p class="help">正在读取…</p></div>
  </section>
  <section class="card stack" data-setting-panel="audit" hidden>
    <h2>${navIcon("book")} 修改日志</h2>
    <div id="audit-list"><p class="help">正在读取…</p></div>
  </section>`;
}
async function loadDataTools() {
  const trashBox = $("#trash-list");
  const auditBox = $("#audit-list");
  if (!trashBox || !auditBox) return;
  let trash, audit;
  try { [trash, audit] = await Promise.all([api("GET", "/api/trash"), api("GET", "/api/audit")]); }
  catch (error) {
    for (const box of [trashBox, auditBox]) {
      box.innerHTML = `<p role="alert">${esc(error.message)}</p><button type="button" class="btn-secondary">重试</button>`;
      box.querySelector("button").addEventListener("click", loadDataTools);
    }
    return;
  }
  if (!trashBox.isConnected || !auditBox.isConnected) return;
  trashBox.innerHTML = trash.length ? `<div class="scroll-pane"><table><thead><tr><th>时间</th><th>类型</th><th>内容</th><th></th></tr></thead><tbody>${trash.map((item) => `<tr><td>${esc(item.deleted_at)}</td><td>${esc(entityLabel(item.entity))}</td><td>${esc(item.summary)}</td><td>${item.restorable ? `<button type="button" class="btn-ghost small" data-act="restore-trash" data-id="${item.id}">恢复</button>` : "仅查看"}</td></tr>`).join("")}</tbody></table></div>` : `<p class="help">回收站是空的。</p>`;
  auditBox.innerHTML = audit.length ? `<div class="scroll-pane"><table><thead><tr><th>时间</th><th>对象</th><th>动作</th></tr></thead><tbody>${audit.slice(0, 200).map((item) => `<tr><td>${esc(item.at)}</td><td>${esc(entityLabel(item.entity))} ${esc(item.entity_id ?? "")}</td><td>${esc(actionLabel(item.action))}</td></tr>`).join("")}</tbody></table></div>` : `<p class="help">还没有修改日志。</p>`;
}
function templateRow(item = {}) {
  return `<div class="row option-row">
    <input aria-label="材料名称" placeholder="材料名称" data-template-name value="${esc(item.name)}">
    <input aria-label="材料短码" placeholder="短码" data-template-code value="${esc(item.code)}" maxlength="6">
    <button type="button" class="btn-ghost small" data-act="remove-option">移除</button>
  </div>`;
}
function templateEditor() {
  const items = state.options.material_templates || [];
  return `<section class="card stack" data-setting-panel="material_templates" hidden>
    <div class="row"><h2>材料模板</h2><button type="button" class="btn-secondary small right" data-act="add-template">${navIcon("plus")} 添加材料</button></div>
    <p class="help">左侧填写材料名称，右侧填写短码。批量入库时，短码会附在样本编号后。</p>
    <div id="template-list">${items.map(templateRow).join("")}</div>
  </section>`;
}
const settingGroups = [
  ["应用", {general:"导出与更新", backup:"备份与恢复", trash:"回收站", audit:"修改日志"}],
  ["项目", {project_types:"项目类型", material_templates:"材料模板", workflow_types:"实验流程类型"}],
  ["试剂", {reagent_categories:"试剂分类", storage_conditions:"保存条件", kit_uses:"实验用途", quantity_units:"数量单位"}],
];
function settingsOptions() {
  return `${optionEditor("项目类型", "内置类型决定样本的个体字段，改名不会影响字段。", "project_types", true)}
    ${templateEditor()}
    ${optionEditor("实验流程类型", "新增的流程类型使用通用记录。内置流程保留原有步骤。", "workflow_types", true)}
    ${optionEditor("试剂分类", "内置分类有各自的填写项。新增分类使用一般试剂的字段。", "reagent_categories", true)}
    ${optionEditor("保存条件", "这里的选项用于试剂台账筛选。避光要求可在登记试剂时单独勾选。", "storage_conditions")}
    ${optionEditor("实验用途", "每支试剂可选多项用途。更名不影响实验步骤中的试剂筛选。", "kit_uses", true)}
    ${optionEditor("数量单位", "可以添加单位。系统保留 μL、mL、g 和份。", "quantity_units")}
    <p class="help">更名会同步到已有记录。正在使用的选项无法移除。</p>`;
}
// Keep every editor mounted so changing sections never discards pending edits.
function showSetting(key) {
  state.setting = key;
  document.querySelectorAll("[data-setting]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.setting === key));
  });
  const nav = $(".settings-nav");
  if (nav.scrollWidth > nav.clientWidth) {
    const current = nav.querySelector('[aria-pressed="true"]').getBoundingClientRect();
    const bounds = nav.getBoundingClientRect();
    if (current.left < bounds.left || current.right > bounds.right) {
      nav.scrollLeft += current.left - bounds.left - (bounds.width - current.width) / 2;
    }
  }
  document.querySelectorAll("[data-setting-panel]").forEach(panel => {
    panel.hidden = panel.dataset.settingPanel !== key;
  });
  const appSetting = !$("#settings-options [data-setting-panel]:not([hidden])");
  $("#settings-options").hidden = appSetting;
  $("#settings-actions").hidden = appSetting;
}
function renderSettings() {
  main().innerHTML = `
    <div class="page-head">
      <h1>选项与数据</h1>
      <div class="row" id="settings-actions" hidden>
        <button type="button" class="btn-ghost" title="追加缺少的试剂分类、保存条件、实验用途和流程类型" data-act="fill-defaults">补全默认项</button>
        <button type="button" class="btn" data-act="save-options">保存全部选项</button>
      </div>
    </div>
    <div class="settings-layout">
      <nav class="settings-nav" aria-label="设置分区">
        ${settingGroups.map(([group, entries]) => `<div role="group" aria-label="${group}">
          <h3>${group}</h3>
          ${Object.entries(entries).map(([id, label]) => `<button type="button" data-setting="${id}">${label}</button>`).join("")}
        </div>`).join("")}
      </nav>
      <div class="settings-content">
        <div class="settings-panels" data-setting-panel="general" hidden>
          <section class="card stack" id="export-settings-card">${exportSettingsCard()}</section>
          <section class="card stack" id="release-settings-card">${releaseSettingsCard()}</section>
        </div>
        ${dataToolsCard()}
        <div class="stack" id="settings-options" hidden>${settingsOptions()}</div>
      </div>
    </div>`;
  $(".settings-nav").addEventListener("click", event => {
    const button = event.target.closest("[data-setting]");
    if (button) showSetting(button.dataset.setting);
  });
  $("#settings-options").addEventListener("input", () => { $("#settings-options").dataset.dirty = "true"; });
  showSetting(state.setting || "general");
  void loadDataTools();
}
function refreshOptionEditors() {
  const editors = $("#settings-options");
  if (!editors) return;
  editors.innerHTML = settingsOptions();
  delete editors.dataset.dirty;
  showSetting(state.setting);
}
const transitions = new WeakMap();
const returnFocus = new WeakMap();
function visibleLayer() {
  return ["cmdk","picker","sheet","project-dialog"].map(id=>document.getElementById(id))
    .find(el=>el && !el.hidden && !el.inert);
}
function layerStops(layer) {
  return Array.from(layer.querySelectorAll("button,input,select,textarea,summary,a[href],[contenteditable],[tabindex]"))
    .filter(el=>!el.matches(".sheet-backdrop,:disabled") && el.tabIndex>=0 &&
      !el.closest("[inert],[hidden]") && el.getClientRects().length && getComputedStyle(el).visibility!=="hidden");
}
function tabInLayer(event) {
  const layer=visibleLayer();
  if(!layer)return;
  const stops=layerStops(layer);
  const first=stops[0], last=stops.at(-1), current=document.activeElement;
  if(!first){event.preventDefault();layer.focus();return;}
  if(!stops.includes(current) || (event.shiftKey ? current===first : current===last)){
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}
function reveal(node) {
  const ticket = {};
  transitions.set(node,ticket);
  if (node.hidden || node.inert) returnFocus.set(node,document.activeElement);
  node.inert = false;
  node.hidden = false;
  node.classList.remove("open");
  queueMicrotask(()=>{
    if (transitions.get(node)!==ticket || visibleLayer()!==node || node.contains(document.activeElement) ||
        document.querySelector("dialog[open]"))return;
    const stops=layerStops(node);
    const target=stops.find(el=>el.matches("[autofocus]")) || stops[0] || node;
    target.focus({preventScroll:true});
  });
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (transitions.get(node) === ticket) node.classList.add("open");
  }));
}
function conceal(node) {
  if (!node || node.hidden || node.inert) return;
  const ticket = {};
  transitions.set(node,ticket);
  const active=node.contains(document.activeElement)||document.activeElement===document.body;
  node.inert=true;
  const previous=returnFocus.get(node), parent=visibleLayer();
  if (active) {
    if (previous?.isConnected && previous!==document.body && (!parent || parent.contains(previous))) previous.focus({preventScroll:true});
    else (parent ? layerStops(parent)[0]:document.getElementById("cmdk-open"))?.focus({preventScroll:true});
  }
  returnFocus.delete(node);
  node.classList.remove("open");
  window.setTimeout(() => {
    if (transitions.get(node) === ticket) node.hidden = true;
  }, 230);
}
function openSheet(html) {
  $("#sheet-body").innerHTML = html;
  reveal($("#sheet"));
}
function closeSheet() {
  conceal($("#sheet"));
}
function closePicker() {
  conceal($("#picker"));
}
// One contextual return action, in the existing navigation row.
function renderTopbar() {
  const bar = $("#topbar");
  const study = state.project && (state.workflowId || state.recordId);
  const context = study ? state.project.project : !state.project && state.lastProject;
  bar.hidden = !context;
  bar.innerHTML = context ? `<button class="return-context" type="button"
    data-act="${study ? "back-project" : "return-context"}" title="返回 ${esc(context.title)}">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M20 12H4m7-7-7 7 7 7"/></svg>
    <span>返回 ${esc(context.title)}</span></button>` : "";
}
function show(target={}) {
  syncNav();
  renderTopbar();
  if (state.workflowId && state.project) renderWorkflow();
  else if (state.recordId && state.project) renderRecord();
  else if (state.project) renderProject();
  else if (state.view === "settings") renderSettings();
  else if (state.view === "boxes") {
    if (target.boxId) window.LabBoxes.open(target.boxId,target.lotId);
    else if (window.LabBoxes?.render) window.LabBoxes.close();
    else main().innerHTML = `<div class="page-head"><div><h1>冻存盒位置</h1><p class="lede">按冰箱查看冻存盒。点开后可以在网格里占位、移位。</p></div></div>`;
  } else if (state.view === "sops") {
    if (window.LabSops?.render) window.LabSops.render(target.sopId);
    else main().innerHTML = `<div class="page-head"><div><h1>SOP 方案库</h1><p class="lede">把常用方案存成模板，做记录时一键套用。</p></div></div>`;
  } else if (state.view === "dashboard" && window.LabDashboard?.render) window.LabDashboard.render();
  else renderLedger();
  const view = main();
  view.classList.remove("view-in");
  requestAnimationFrame(() => view.classList.add("view-in"));
}

function openLotForm(node, mode) {
  const lot = state.project.lots.find((item) => item.id === Number(node.dataset.id));
  if (!lot) return;
  state.activeSampleId = lot.sample_id;
  state.lotForm = { lotId: lot.id, sampleId: lot.sample_id, mode };
  const sample = state.project.samples.find((item) => item.id === lot.sample_id);
  if (sample) openSheet(sampleSheet(sample));
}
async function reopenSample() {
  const sampleId = state.activeSampleId || state.lotForm?.sampleId;
  await reloadProject();
  const sample = state.project.samples.find((item) => item.id === sampleId);
  if (sample) openSheet(sampleSheet(sample));
}
const actions = {
  "reuse-setup"(node) { return window.LabEntry.reuse(Number(node.dataset.id)); },
  "paste-entry"(node) { return window.LabEntry.paste(node.dataset.mode); },
  "focus-layout"(node) { window.LabWorkspace.focusLayout(node); },
  async "toggle-release-check"(node) {
    node.disabled = true;
    try { state.releaseUpdate = await api("PUT", "/api/update-settings", { enabled: node.checked }); }
    finally { refreshReleaseWidgets(); }
  },
  async "check-release"() { await checkRelease(true); },
  async "edit-reagent"(node) {
    state.reagentId = Number(node.dataset.id);
    openSheet(reagentFormHtml());
    fillReagent(state.reagents.find((item) => item.id === state.reagentId));
    renderLedgerRows();
    await loadReagentUsage(state.reagentId);
  },
  "toggle-use"(node) {
    const box = [...namedFields("uses")].find((input) => input.value === node.dataset.use);
    if (box) box.checked = !box.checked;
    syncUseChips();
  },
  "new-reagent"() {
    state.reagentId = null;
    openSheet(reagentFormHtml());
    fillReagent(null);
    loadReagentUsage(null);
  },
  "clear-reagent"() { actions["new-reagent"](); },
  "ledger-template"() { return window.LabLedger?.downloadTemplate(); },
  "ledger-export"(node) { return window.LabLedger?.exportLedger(node.dataset.format); },
  "ledger-selection"() { return window.LabLedgerQuick.openSelection(); },
  "ledger-restock"() { return window.LabLedgerQuick.openRestock(); },
  "ledger-favorite"(node) { return withBusy(node, () => window.LabLedgerQuick.favorite(node)); },
  "ledger-use"(node) { return window.LabLedgerQuick.openUse(Number(node.dataset.id), Number(node.dataset.bottle)); },
  "ledger-import"() { return window.LabLedger?.openImport(); },
  "ledger-import-commit"() { return window.LabLedger?.commitImport(); },
  "open-box"(node) { return window.LabBoxes?.open(node.dataset.id); },
  "close-box"() { return window.LabBoxes?.close(); },
  "search-box-lots"() { return window.LabBoxes?.searchLots(); },
  "lot-origin"(node) {
    closeSheet();
    return window.LabBridge.openSample(Number(node.dataset.project),null,Number(node.dataset.id));
  },
  "locate-box-lot"(node) {
    closeSheet();
    return window.LabBridge.openView("boxes", {boxId:node.dataset.box,lotId:node.dataset.id});
  },
  "move-box-lot"(node) { return window.LabBoxes?.move(Number(node.dataset.id)); },
  "commit-box-move"(node) { return window.LabBoxes?.commitMove(Number(node.dataset.id)); },
  "box-undo"(node) { return window.LabBoxes?.undo(node.dataset.id); },
  "box-labels"(node) { return window.LabBoxes?.previewLabels(node.dataset.id); },
  "print-box-labels"() { return window.LabBoxes?.printPreview(); },
  "new-box"() { window.LabBoxes?.openForm(); },
  "save-box"() { return window.LabBoxes?.save(); },
  async "clear-box-lot"(node) {
    if (!await window.LabDialogs.ask({
      title: "移出冻存盒？", message: "当前孔位将腾空，批次的库存记录会保留。",
      accept: "移出", icon: "box"
    })) return;
    await api("POST", `/api/lots/${node.dataset.id}/unbox`, {});
    closeSheet();
    await window.LabBoxes?.refresh();
  },
  "show-box-lot"(node) { window.LabBoxes?.showLot(Number(node.dataset.id)); },
  "pick-box-pos"(node) { return window.LabBoxes?.pickWell(node.dataset.pos); },
  "sample-template"() { return window.LabSamples?.downloadTemplate(); },
  "sop-from-record"() { return window.LabSops?.fromRecord(state.project.records.find((item)=>item.id===state.recordId)); },
  "select-sop"(node) { window.LabSops?.select(node.dataset.id); },
  "new-sop"() { window.LabSops?.form(null); },
  "edit-sop"(node) { window.LabSops?.form((window.LabSops._items || []).find((item) => item.id === Number(node.dataset.id))); },
  "save-sop"() { return window.LabSops?.save(); },
  "copy-sop"(node) { return window.LabSops?.copy(node.dataset.id); },
  "delete-sop"(node) { return window.LabSops?.remove(node.dataset.id); },
  "filter-sop"(node) { window.LabSops?.filter(node.dataset.kind || ""); },
  "animal-matrix-refresh"() { return window.LabAssays?.refreshMatrix(); },
  "cell-fill-roster"() { return window.LabAssays?.fillRoster(); },
  "remove-blot-image"(node) { return window.LabAssays?.removeImage(node.dataset.index); },
  "new-elisa-plate"() { return window.LabAssays?.newPlate(); },
  "bind-elisa-readings"() { return window.LabAssays?.bindReadings(); },
  "check-assay-plate"() { return window.LabAssays?.checkPlate(); },
  "save-assay-draft"() { return window.LabAssays?.saveDraft(); },
  "assay-sop"() { return window.LabAssays?.chooseSop(); },
  "assay-use-sop"(node) { return window.LabAssays?.useSop(Number(node.dataset.id)); },
  "assay-step"(node) { window.LabAssays?.step(node.dataset.step); },
  "run-elisa"() { return window.LabAssays?.runElisa(); },
  "run-bca"() { return window.LabAssays?.runBca(); },
  "write-bca"() { return window.LabAssays?.writeBca(); },
  "run-balance"() { return window.LabAssays?.balance(); },
  "save-assay"(node) { return window.LabAssays?.saveAssay(node.dataset.step); },
  "extract-protein"() { return window.LabAssays?.extract(); },
  "run-wb"() { return window.LabAssays?.runWb(); },
  "run-animal"() { return window.LabAssays?.runAnimal(); },
  "harvest-cells"() { return window.LabAssays?.harvest(); },
  "open-assay-run"(node) { window.LabAssays?.openRun(Number(node.dataset.id)); },
  "download-assay"(node) { window.LabAssays?.download(node); },
  "print-balance"(node) { window.LabAssays?.printBalance(node); },
  "pdf-balance"(node) { return window.LabAssays?.pdfBalance(node); },
  "import-bca-lanes"() { return window.LabAssays?.importBcaLanes(); },
  "add-wb-antibody"() { window.LabAssays?.addAntibody(); },
  async "pick-blot-files"() {
    const chosen = await window.pywebview?.api?.pick_attachment_files?.();
    window.LabAssays?.addImagePaths(chosen || []);
  },
  "add-sop-step"(node) {
    node.previousElementSibling?.insertAdjacentHTML("beforeend", `<div class="row option-row"><input data-sop-step value=""><button type="button" class="btn-ghost small" data-act="remove-option">移除</button></div>`);
  },
  "add-sop-reagent"() { window.LabSops?.addReagent(); },
  "timeline-open"(node) {
    return openEvent(state.project.project.id, node);
  },
  "add-bottle"(node) { return withBusy(node, () => window.LabLedger?.addBottle()); },
  "delete-bottle"(node) { return window.LabLedger?.deleteBottle(node.dataset.id); },
  "copy-reagent"() {
    const source = state.reagents.find((item) => item.id === state.reagentId);
    if (!source) return;
    state.reagentId = null;
    fillReagent(source, true);
    $("#reagent-title").textContent = "复制为新试剂";
    $("#delete-reagent").hidden = true;
    $("#copy-reagent").hidden = true;
    $("#reagent-form").querySelector("[data-act=save-reagent]").textContent = "登记";
    assignField("lot", "");
    assignField("arrival_date", "");
    assignField("open_date", "");
    assignField("expiry_date", "");
    loadReagentUsage(null);
  },
  "sort-ledger"(node) {
    const key = node.dataset.sort;
    if (state.ledgerSort?.key === key) state.ledgerSort = { key, dir: state.ledgerSort.dir === "asc" ? "desc" : "asc" };
    else state.ledgerSort = { key, dir: "asc" };
    renderLedgerHead();
    renderLedgerRows();
  },
  async "save-reagent"() {
    const payload = reagentPayload();
    if (state.reagentId) await api("PUT", `/api/reagents/${state.reagentId}`, payload);
    else {
      const created = await api("POST", "/api/reagents", payload);
      state.reagentId = created.id;
    }
    await refreshLists();
    closeSheet();
    if ($("#ledger-body")) renderLedgerRows();
    else if (state.view === "dashboard") show();
    toast("试剂已保存");
  },
  async "delete-reagent"() {
    const item = state.reagents.find(row => row.id === state.reagentId);
    if (!item || !await window.LabDialogs.ask({
      title: "删除试剂？", message: `「${item.name}」将移入回收站，30 天内可恢复。`,
      accept: "删除", destructive: true
    })) return;
    if (state.reagentId !== item.id) return;
    await api("DELETE", `/api/reagents/${item.id}`);
    state.reagentId = null;
    closeSheet();
    await refreshLists();
    if ($("#ledger-body")) renderLedgerRows();
    else if (state.view === "dashboard") show();
  },
  "project-options"() {
    openSheet(`<div class="sheet-head"><h2>项目管理</h2><button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
      <p>${esc(state.project.project.title)}</p><button type="button" class="btn-danger" data-act="delete-project">删除项目</button>`);
  },
  "open-project-dialog"() {
    $("#project-title").value = "";
    $("#project-note").value = "";
    const select = $("#project-type");
    select.innerHTML = optLabels("project_types", ["人群", "动物", "细胞"]).map((item) => `<option>${esc(item)}</option>`).join("");
    reveal($("#project-dialog"));
    window.setTimeout(() => $("#project-title").focus(), 40);
  },
  "close-sheet"() { closeSheet(); },
  "close-picker"() { closePicker(); },
  "close-cmdk"() { window.LabCmdk?.close(); },
  async "cmdk-go"(node) { await window.LabCmdk?.go(node); },
  "clear-ledger"() {
    state.ledgerQuery = state.ledgerAlert = "";
    state.ledgerFilters = {};
    renderLedger();
  },
  "dash-alerts"(node) {
    state.ledgerFilters = {};
    state.ledgerQuery = "";
    state.ledgerAlert = node.dataset.alert || "attention";
    window.LabBridge.openView("ledger");
  },
  "dash-category"(node) {
    state.ledgerFilters = {"filter-category": node.dataset.category};
    state.ledgerQuery = state.ledgerAlert = "";
    window.LabBridge.openView("ledger");
  },
  "project-task"(node) {
    return window.LabBridge.openProject(Number(node.dataset.id), node.dataset.section, {mode:node.dataset.mode});
  },
  "dash-open"(node) {
    return openEvent(Number(node.dataset.project), node);
  },
  "open-sample"(node) {
    state.lotForm = null;
    state.activeSampleId = Number(node.dataset.id);
    const sample = state.project.samples.find((item) => item.id === state.activeSampleId);
    if (sample) openSheet(sampleSheet(sample));
  },
  "open-aliquot"(node) { openLotForm(node, "aliquot"); },
  "open-derive"(node) { openLotForm(node, "derive"); },
  "open-lot-status"(node) { openLotForm(node, "status"); },
  async "save-sample"() {
    const id = state.activeSampleId;
    const profile = readProfile($("#sample-profile"));
    profile.apply_profile = true;
    await api("PUT", `/api/samples/${id}`, profile);
    await reopenSample();
    toast("个体信息已保存");
  },
  async "save-aliquot"() {
    const data = formData($("#lot-form"));
    await api("POST", `/api/lots/${state.lotForm.lotId}/aliquot`, data);
    await reopenSample();
    toast("已分装");
  },
  async "save-derive"() {
    const data = formData($("#lot-form"));
    if (!data.concentration) delete data.concentration;
    await api("POST", `/api/lots/${state.lotForm.lotId}/derive`, data);
    await reopenSample();
    toast("已派生");
  },
  async "save-lot-status"() {
    const data = formData($("#lot-form"));
    await api("PUT", `/api/lots/${state.lotForm.lotId}`, data);
    await reopenSample();
    toast("批次状态已保存");
  },
  "open-run"(node) {
    const run = currentWorkflow()?.runs.find((item) => item.id === Number(node.dataset.id));
    if (run) openSheet(runSheet(run));
  },
  "add-template"() {
    $("#template-list").insertAdjacentHTML("beforeend", templateRow());
    $("#template-list").lastElementChild.querySelector("input").focus();
  },
  "add-option"(node) {
    const key = node.dataset.key;
    const list = $(`[data-option-list="${key}"]`);
    list.insertAdjacentHTML("beforeend", optionRow(key, node.dataset.paired === "1"));
    list.lastElementChild.querySelector("input").focus();
  },
  "remove-option"(node) {
    node.closest(".option-row").remove();
    $("#settings-options").dataset.dirty = "true";
  },
  async "pick-export-directory"(node) {
    const pick = window.pywebview?.api?.pick_export_directory;
    if (!pick) return;
    node.disabled = true;
    try {
      const folder = await pick();
      const input = $("#export-directory");
      if (folder && input) {
        input.value = folder;
        input.focus();
      }
    } catch (error) {
      throw new Error("无法打开文件夹选择窗口，可以手动输入完整路径。");
    } finally { node.disabled = false; }
  },
  async "save-export-directory"() {
    const value = $("#export-directory").value.trim();
    if (!value) throw new Error("请输入完整路径，或点击「恢复默认」。");
    await updateExportDirectory(value);
  },
  async "reset-export-directory"() {
    await updateExportDirectory(null);
  },
  "ledger-alert"(node) {
    const key = node.dataset.alert;
    state.ledgerAlert = state.ledgerAlert === key ? "" : key;
    renderLedgerRows();
  },
  async "backup-now"() {
    const result = await api("POST", "/api/backup", {});
    toast(`已备份到 ${result.folder}`);
  },
  async "restore-backup"() {
    const path = $("#restore-path").value.trim();
    if (!path) throw new Error("填写备份文件的完整路径");
    if (!await window.LabDialogs.ask({
      title: "用备份覆盖当前台账？", message: "程序会先自动备份当前数据，再从下方文件恢复台账。",
      details: path, accept: "覆盖并恢复", destructive: true, icon: "alert"
    })) return;
    await api("POST", "/api/restore", { path });
    // The restored notebook may reuse IDs from a different set of records.
    location.reload();
  },
  async "restore-trash"(node) {
    await api("POST", `/api/trash/${node.dataset.id}/restore`, {});
    await refreshLists();
    await loadDataTools();
    toast("已恢复");
  },
  async "fill-defaults"() {
    if ($("#settings-options").dataset.dirty && !await window.LabDialogs.ask({
      title: "补全默认项？", message: "选项会重新加载，未保存的修改将丢失。",
      accept: "继续补全", destructive: true, icon: "alert"
    })) return;
    state.options = await api("POST", "/api/options/fill-defaults", {});
    refreshOptionEditors();
    toast("已补上缺少的默认项");
  },
  async "save-options"() {
    const payload = {};
    const renames = {};
    for (const input of document.querySelectorAll("[data-option]")) {
      const key = input.dataset.option;
      const value = input.value.trim();
      if (!value) continue;
      if (input.dataset.id) {
        payload[key] = payload[key] || [];
        payload[key].push({ id: input.dataset.id, label: value });
      } else {
        payload[key] = payload[key] || [];
        payload[key].push(value);
        if (input.dataset.previous && input.dataset.previous !== value) {
          renames[key] = renames[key] || {};
          renames[key][input.dataset.previous] = value;
        }
      }
    }
    payload.renames = renames;
    payload.material_templates = [...document.querySelectorAll("#template-list .option-row")].map((row) => ({
      name: row.querySelector("[data-template-name]").value.trim(),
      code: row.querySelector("[data-template-code]").value.trim(),
    })).filter((item) => item.name && item.code);
    state.options = await api("PUT", "/api/options", payload);
    refreshOptionEditors();
    await refreshLists();
    toast("选项已保存");
  },
  "close-project-dialog"() { conceal($("#project-dialog")); },
  async "create-project"() {
    const created = await api("POST", "/api/projects", {
      title: $("#project-title").value, project_type: $("#project-type").value, note: $("#project-note").value,
    });
    conceal($("#project-dialog"));
    await refreshLists();
    await window.LabBridge.openProject(created.id, "overview");
  },
  "open-project"(node) { return window.LabBridge.openProject(Number(node.dataset.id), "overview"); },
  "return-context"() {
    const context = state.lastProject;
    if (!context) return;
    return window.LabBridge.openProject(context.id, context.section, context);
  },
  "back-projects"() { window.LabBridge.openView("dashboard"); },
  async "delete-project"() {
    const project = state.project.project;
    if (!await window.LabDialogs.ask({
      title: "删除整个项目？", message: `「${project.title}」及其样本、流程和记录将一并移入回收站，30 天内可恢复。通用记录的暂存草稿会被清除。`,
      accept: "删除项目", destructive: true
    })) return;
    if (state.project?.project.id !== project.id) return;
    await api("DELETE", `/api/projects/${project.id}`);
    for (const key of studyCache.keys()) if (key.startsWith(`${project.id}/record/`)) studyCache.delete(key);
    closeSheet();
    state.project = null;
    state.lastProject = null;
    await refreshLists();
    window.LabBridge.openView("dashboard");
  },
  section(node) {
    if (state.section === node.dataset.section && !state.workflowId && !state.recordId) return;
    window.LabAssays?.leave();
    state.recordId = null;
    state.workflowId = null;
    state.section = node.dataset.section;
    show();
    window.scrollTo(0,0);
  },
  "group-jump"(node) {
    const scope = window.LabGroups.projectScope();
    scope.group=node.dataset.group;
    scope.sampleQuery=scope.studyQuery=scope.studyType="";
    state.sampleMode=node.dataset.mode==="studies" ? "inventory" : node.dataset.mode;
    state.section=node.dataset.mode==="studies" ? "studies" : "samples";
    window.LabInventory.resetFilters(state.project.project.id);
    show();
    window.scrollTo(0,0);
  },
  async "add-group"() {
    const factors = {};
    for (let index = 1; index <= 3; index += 1) {
      const key = $(`#factor-key-${index}`)?.value.trim();
      const value = $(`#factor-val-${index}`)?.value.trim();
      if (key && value) factors[key] = value;
    }
    await api("POST", `/api/projects/${state.project.project.id}/groups`, { name: $("#group-name").value, code: $("#group-code").value, factors });
    await reloadProject();
    show();
  },
  async "delete-group"(node) {
    const group = state.project.groups.find(g=>g.id===Number(node.dataset.id));
    if (!group || !await window.LabDialogs.ask({
      title: "删除分组？", message: `「${group.name}」将从当前项目中删除，无法从回收站恢复。`,
      accept: "删除", destructive: true
    })) return;
    await api("DELETE", `/api/groups/${node.dataset.id}`);
    await reloadProject();
    show();
  },
  async "add-templates"() {
    const existing = new Set(state.project.material_types.map((item) => item.code.toLowerCase()));
    const picked = [...document.querySelectorAll("[data-template]:checked")].filter((node) => !existing.has(node.dataset.code.toLowerCase()));
    if (!picked.length) throw new Error("勾选还没有添加过的材料");
    for (const node of picked) {
      await api("POST", `/api/projects/${state.project.project.id}/materials`, { name: node.dataset.name, code: node.dataset.code });
    }
    await reloadProject();
    show();
    toast(`已添加 ${picked.length} 种材料`);
  },
  async "add-material"() {
    await api("POST", `/api/projects/${state.project.project.id}/materials`, { name: $("#material-name").value, code: $("#material-code").value });
    await reloadProject();
    show();
  },
  async "delete-material"(node) {
    const type = state.project.material_types.find(item => item.id === Number(node.dataset.id));
    if (!type || !await window.LabDialogs.ask({
      title: "移除材料种类？", message: `将从本项目移除「${type.name}」。已用于入库的种类无法移除。`,
      accept: "移除", destructive: true
    })) return;
    await api("DELETE", `/api/material-types/${node.dataset.id}`);
    await reloadProject();
    show();
  },
  "add-stock-line"() { $("#stock-lines").insertAdjacentHTML("beforeend", stockLine()); },
  "add-batch-line"() { $("#batch-lines").insertAdjacentHTML("beforeend", stockLine().replace("stock-line", "batch-line")); },
  "fill-batch-codes"() {
    const prefix = $("#batch-prefix").value.trim();
    const start = Number($("#batch-start").value);
    const end = Number($("#batch-end").value);
    if (!Number.isInteger(start) || !Number.isInteger(end)) throw new Error("填写起止数字");
    const low = Math.min(start, end);
    const high = Math.max(start, end);
    if (high - low > 500) throw new Error("一次不要超过 500 个编号");
    const codes = [];
    for (let number = low; number <= high; number += 1) codes.push(`${prefix}${number}`);
    const box = $("#batch-codes");
    box.value = box.value.trim() ? `${box.value.trim()}\n${codes.join("\n")}` : codes.join("\n");
    $("#batch-count").textContent = `将处理 ${expandCodes(box.value).length} 个编号`;
  },
  async "save-batch"() {
    const codes = expandCodes($("#batch-codes").value);
    if (!codes.length) throw new Error("先生成或粘贴编号");
    const materials = [...document.querySelectorAll(".batch-line")].map((line) => ({
      material_type_id: line.querySelector("[data-field=material_type_id]").value,
      volume: line.querySelector("[data-field=volume]").value,
      unit: line.querySelector("[data-field=unit]").value,
      location: line.querySelector("[data-field=location]").value,
    })).filter((item) => item.material_type_id && item.volume);
    const payload = {
      group_id: $("#batch-group").value || null,
      received_date: $("#batch-date").value,
      codes,
      materials,
      ...readProfile($("#batch-profile")),
    };
    const projectId = state.project.project.id;
    const boxId = $("#batch-box")?.value;
    if (boxId) {
      payload.box_id = Number(boxId);
      const preview=await api("POST",`/api/boxes/${boxId}/preview`,{count:codes.length*materials.length});
      if (state.project?.project.id !== projectId || !$("#batch-box")) return;
      if (!await window.LabDialogs.ask({
        title: "确认批量入库？", message: `将按顺序把 ${codes.length} 个样本放入「${preview.name}」。`,
        details: preview.positions.join("、"), accept: "入库", icon: "box"
      })) return;
    }
    const result = await api("POST", `/api/projects/${projectId}/stock-batch`, payload);
    await reloadProject();
    show();
    toast(`已处理 ${result.count} 个样本`);
  },
  async "save-stock"() {
    const materials = [...document.querySelectorAll(".stock-line")].map((line) => ({
      material_type_id: line.querySelector("[data-field=material_type_id]").value,
      volume: line.querySelector("[data-field=volume]").value,
      unit: line.querySelector("[data-field=unit]").value,
      location: line.querySelector("[data-field=location]").value,
    })).filter((item) => item.material_type_id && item.volume);
    await api("POST", `/api/projects/${state.project.project.id}/stock`, {
      sample_code: $("#stock-code").value,
      group_id: $("#stock-group").value || null,
      received_date: $("#stock-date").value,
      materials,
      ...readProfile($("#stock-profile")),
    });
    await reloadProject();
    show();
    toast("已入库");
  },
  async "add-workflow"() {
    const before = state.project;
    const created = await api("POST", `/api/projects/${before.project.id}/workflows`, { name: $("#workflow-name").value, kind: $("#workflow-kind").value });
    if (state.project !== before) return;
    await reloadProject();
    if (state.project?.project.id === before.project.id && state.section === "studies" &&
        !state.workflowId && !state.recordId) enterStudy(created.entity,created.id);
  },
  "open-study"(node) {
    enterStudy(node.dataset.entity,Number(node.dataset.id));
  },
  "back-project"() {
    leaveStudy();
    state.section = "studies";
    show();
    window.scrollTo(0,0);
  },
  "add-step"() {
    syncRecord();
    state.recordDraft.steps.push({ text: "", done: false });
    $("#record-steps").innerHTML = recordStepsHtml();
  },
  "remove-step"(node) {
    syncRecord();
    state.recordDraft.steps.splice(Number(node.dataset.index), 1);
    $("#record-steps").innerHTML = recordStepsHtml();
  },
  "add-result-column"() {
    syncRecord();
    state.recordDraft.columns.push("新列");
    state.recordDraft.rows = state.recordDraft.rows.map((row) => [...row, ""]);
    $("#record-table").innerHTML = recordTableHtml();
  },
  "add-result-row"() {
    syncRecord();
    state.recordDraft.rows.push(state.recordDraft.columns.map(() => ""));
    $("#record-table").innerHTML = recordTableHtml();
  },
  "remove-result-row"(node) {
    syncRecord();
    state.recordDraft.rows.splice(Number(node.dataset.index), 1);
    $("#record-table").innerHTML = recordTableHtml();
  },
  "add-record-reagent"(node) {
    syncRecord();
    const reagentId = Number(node.dataset.id);
    if (!state.recordDraft.reagents.some((item) => item.reagent_id === reagentId)) {
      state.recordDraft.reagents.push({ reagent_id: reagentId, amount: "", unit: "μL" });
    }
    $("#record-reagents").innerHTML = recordReagentHtml();
    $("#reagent-hits").innerHTML = "";
    $("#reagent-query").value = "";
  },
  "remove-record-reagent"(node) {
    syncRecord();
    state.recordDraft.reagents.splice(Number(node.dataset.index), 1);
    $("#record-reagents").innerHTML = recordReagentHtml();
  },
  async "save-record"() {
    const form = $("#record-form");
    const recordId = state.recordId;
    const payload = await window.LabRecordEditor.prepareSave(form);
    if (!payload || !form.isConnected || state.recordId !== recordId) return;
    const key = studyKey("record",recordId), draft = state.recordDraft;
    form.inert = true;
    try {
      await api("PUT", `/api/records/${recordId}`, payload);
      draft.committed = true;
      if (studyCache.get(key)?.draft === draft) studyCache.delete(key);
      if (!form.isConnected || state.recordId !== recordId) return;
      await reloadProject();
      await refreshStockViews();
      if (!form.isConnected || state.recordId !== recordId) return;
      state.recordDraft = null;
      show();
      toast("实验记录已保存");
    } finally { form.inert = false; }
  },
  async "delete-record"() {
    const record = state.project.records.find(item => item.id === state.recordId);
    if (!record || !await window.LabDialogs.ask({
      title: "删除实验记录？", message: `「${record.title}」将移入回收站，已扣减的样本和试剂将退回。暂存草稿会一并清除。`,
      accept: "删除记录", destructive: true
    })) return;
    if (state.recordId !== record.id) return;
    await api("DELETE", `/api/records/${record.id}`);
    state.recordId = null;
    state.recordDraft = null;
    await reloadProject();
    await refreshStockViews();
    state.section = "studies";
    show();
  },
  async "export-record"() {
    const result = await api("POST", `/api/records/${state.recordId}/export`, {});
    toast(`PDF 已保存：${result.folder}\\${result.name}`);
  },
  async "open-path"(node) {
    const path = node?.dataset?.path || "";
    if (!path) throw new Error("没有可打开的路径");
    await api("POST", "/api/open-path", { path });
  },
  async "pick-backup-file"() {
    const pick = window.pywebview?.api?.pick_backup_file;
    if (!pick) return;
    const chosen = await pick();
    if (chosen && $("#restore-path")) $("#restore-path").value = chosen;
  },
  async "pick-attachment-files"() {
    const pick = window.pywebview?.api?.pick_attachment_files;
    if (!pick) return;
    const chosen = await pick();
    const box = $("#record-attachments");
    if (!box || !chosen?.length) return;
    const current = box.value.split(/\n/).map((item) => item.trim()).filter(Boolean);
    chosen.forEach((path) => { if (path && !current.includes(path)) current.push(path); });
    box.value = current.join("\n");
    const list = $("#record-attachment-list");
    if (list) list.innerHTML = attachmentListHtml(box.value);
  },
  async "delete-workflow"() {
    const workflow = currentWorkflow();
    if (!workflow || !await window.LabDialogs.ask({
      title: "删除整个流程？", message: `「${workflow.name}」及其全部实验步骤和孔板将一并删除，已扣用量将退回。此操作无法从回收站恢复。`,
      accept: "删除流程", destructive: true
    })) return;
    if (state.workflowId !== workflow.id) return;
    await api("DELETE", `/api/workflows/${workflow.id}`);
    window.LabAssays?.forget(state.workflowId);
    state.workflowId = null;
    leaveStudy();
    await reloadProject();
    await refreshStockViews();
    state.section = "studies";
    show();
  },
  step(node) {
    if (state.editRun && node.dataset.step !== state.editRun.step) {
      state.editRun = null;
      state.added = { rna: [], rt: [] };
      state.qpcrDraft = null;
      state.analysisDraft = null;
    } else {
      if (state.step === "qpcr") syncDraft();
      if (state.step === "analysis") syncAnalysisDraft();
      if (state.step === "rna" || state.step === "rt") syncAdded(state.step);
    }
    state.step = node.dataset.step;
    renderWorkflow();
  },
  "open-picker"(node) {
    const kind = node.dataset.picker;
    if (kind === "qpcr") ensureDraft();
    if (kind === "record") {
      syncAdded("record");
      syncRecord();
    }
    syncAdded(kind);
    window.LabGroups.choose({
      lots:candidateLots(kind), selected:selectedItems(kind).map(item=>item.lot_id),
      available:lot=>(lot.remaining_ul || 0)+reservedAmount(lot.id),
      apply:rows=>actions.applyLots(kind,rows.map(r=>r.id)),
    });
  },
  applyLots(kind,ids) {
    const previous = new Map(selectedItems(kind).map((item) => [item.lot_id, item]));
    const next = ids.map((id) => {
      const kept = previous.get(id);
      if (kept) return kept;
      const lot = state.project.lots.find((entry) => entry.id === id);
      if (kind === "qpcr") {
        const mates = state.project.lots.filter((entry) => entry.sample_id === lot.sample_id && entry.level === "cdna" && entry.workflow_id === state.workflowId);
        return { lot_id: id, sample_id: lot.sample_id, label: plateLabel(lot, mates), group_name: sampleOf(lot.sample_id)?.group_code || "", use: "" };
      }
      if (kind === "record") return { lot_id: id, sample_id: lot.sample_id, amount: "", unit: lot.unit || "μL" };
      return { lot_id: id, sample_id: lot.sample_id, conc: "" };
    });
    if (kind === "qpcr") state.qpcrDraft.lines = next;
    else if (kind === "record") state.recordDraft.inputs = next;
    else state.added[kind] = next;
    refreshPicked(kind);
  },
  "add-dilution"() {
    syncDraft();
    state.qpcrDraft.dilutions.push("");
    $("#dilution-list").innerHTML = dilutionRows();
  },
  "remove-dilution"(node) {
    syncDraft();
    state.qpcrDraft.dilutions.splice(Number(node.dataset.index), 1);
    $("#dilution-list").innerHTML = dilutionRows();
  },
  "cancel-edit"() {
    state.editRun = null;
    state.added = { rna: [], rt: [] };
    state.qpcrDraft = null;
    state.analysisDraft = null;
    renderWorkflow();
  },
  "edit-run"(node) {
    const run = currentWorkflow().runs.find((item) => item.id === Number(node.dataset.id));
    if (!run) return;
    state.editRun = run;
    state.step = run.step;
    state.added = { rna: [], rt: [] };
    if (run.step === "rna") {
      state.added.rna = (run.inputs || []).map((input) => {
        const output = (run.outputs || []).find((item) => item.parent_lot_id === input.lot_id);
        return { lot_id: input.lot_id, sample_id: input.sample_id, conc: output?.concentration ?? "" };
      });
    } else if (run.step === "rt") {
      state.added.rt = (run.inputs || []).map((input) => ({ lot_id: input.lot_id, sample_id: input.sample_id }));
    } else if (run.step === "analysis") {
      const calc = run.calc || {};
      const stored = {};
      for (const file of calc.files || []) stored[file.run_id] = file;
      state.analysisDraft = {
        title: run.title || "分析",
        date: run.run_date || today(),
        note: run.note || "",
        plateIds: calc.plate_ids || [],
        references: calc.references || [],
        control: calc.control_group || "C",
        dilution: calc.dilution || "",
        files: {},
        stored,
        excluded: Object.fromEntries(Object.entries(stored).map(([id, file]) => [id, (file.excluded_wells || []).join(", ")])),
        unmatched: [],
        preview: null,
      };
    } else {
      const dilutions = [];
      const genes = [];
      for (const well of run.wells || []) {
        if (well.dilution && !dilutions.includes(well.dilution)) dilutions.push(well.dilution);
        if (well.gene && !genes.includes(well.gene)) genes.push(well.gene);
      }
      const lines = [];
      const seen = new Set();
      const roles = new Map();
      for (const well of run.wells || []) {
        if (!well.lot_id) continue;
        const bucket = roles.get(well.lot_id) || { irc: 0, other: 0 };
        if (well.role === "irc") bucket.irc += 1;
        else bucket.other += 1;
        roles.set(well.lot_id, bucket);
      }
      const existingPool = (run.wells || []).find(isPoolWell);
      const legacyIrc = (run.wells || []).find((well) => well.role === "irc" && well.lot_id);
      const ircLotId = existingPool ? POOLED_IRC : ([...roles.entries()].find(([, bucket]) => bucket.irc && !bucket.other)?.[0] || legacyIrc?.lot_id || "");
      const poolName = existingPool
        ? (existingPool.label || "").replace(/^IRC · /, "").trim()
        : "";
      for (const well of run.wells || []) {
        if (!well.lot_id || well.role === "irc" || seen.has(well.lot_id)) continue;
        seen.add(well.lot_id);
        const input = (run.inputs || []).find((item) => item.lot_id === well.lot_id);
        lines.push({
          lot_id: well.lot_id, sample_id: well.sample_id, label: well.label, group_name: sampleOf(well.sample_id)?.group_code || "",
          use: input?.volume_used_ul || "",
        });
      }
      state.qpcrDraft = {
        title: run.title || "孔板", date: run.run_date || today(), orientation: run.orientation || "sample_row",
        blockOrder: run.block_order || inferBlockOrder(run.wells || []),
        ircLotId, ircPoolName: poolName, ircPlacement: "manual",
        replicates: run.replicates || 2, extra: run.extra_wells || 0, sybr: run.sybr_reagent_id || "",
        sybrAmount: (run.reagent_uses || [])[0]?.amount ?? "", sybrUnit: (run.reagent_uses || [])[0]?.unit || "μL", note: run.note || "",
        geneText: genes.join("\n"), genes: genes.map((gene) => ({ gene, primer_id: null, primer_name: "", ok: false })),
        dilutions, lines,
        wells: (run.wells || []).map((well) => ({ ...well, row: well.row || well.row_letter, col: well.col || well.col_num })),
        warning: "", tool: "edit", selected: null,
      };
    }
    closeSheet();
    renderWorkflow();
  },
  "remove-added"(node) {
    const kind = node.dataset.picker;
    const index = Number(node.dataset.index);
    if (kind === "qpcr") state.qpcrDraft.lines.splice(index, 1);
    else if (kind === "record") state.recordDraft.inputs.splice(index, 1);
    else state.added[kind].splice(index, 1);
    refreshPicked(kind);
  },
  async "save-rna"() {
    syncAdded("rna");
    const data = formData($("#rna-form"));
    const items = state.added.rna.map((item) => ({ lot_id: Number(item.lot_id), concentration: item.conc }));
    const payload = { ...data, reagent_id: data.reagent_id || null, items };
    if (!items.length) throw new Error("先选择样本");
    if (editing("rna")) await api("PUT", `/api/runs/${state.editRun.id}`, payload);
    else await api("POST", `/api/workflows/${state.workflowId}/rna`, payload);
    state.editRun = null;
    state.added.rna = [];
    await reloadProject();
    await refreshStockViews();
    show();
    toast("RNA 提取已保存");
  },
  rtBody() {
    syncAdded("rt");
    const data = formData($("#rt-form"));
    return {
      ...data,
      reagent_id: data.reagent_id || null,
      lot_ids: state.added.rt.map((item) => Number(item.lot_id)),
    };
  },
  async "preview-rt"() {
    const result = await api("POST", `/api/workflows/${state.workflowId}/rt`, actions.rtBody());
    $("#rt-preview").innerHTML = rtSummary(result.plan);
    return result.plan;
  },
  async "print-rt-draft"() {
    const plan = await actions["preview-rt"]();
    const data = formData($("#rt-form"));
    printRt({ title: "反转录", date: data.run_date, project: state.project.project.title }, plan);
    window.print();
  },
  async "pdf-rt-draft"() {
    const plan = await actions["preview-rt"]();
    const data = formData($("#rt-form"));
    const html = printRt({ title: "反转录", date: data.run_date, project: state.project.project.title }, plan);
    await savePdf(`反转录_${data.run_date || "未填日期"}`, "portrait", html);
  },
  async "save-rt"() {
    const payload = { ...actions.rtBody(), save: true };
    if (!payload.lot_ids.length) throw new Error("先选择样本");
    if (editing("rt")) await api("PUT", `/api/runs/${state.editRun.id}`, payload);
    else await api("POST", `/api/workflows/${state.workflowId}/rt`, payload);
    state.editRun = null;
    state.added.rt = [];
    await reloadProject();
    await refreshStockViews();
    show();
    toast("反转录已保存");
  },
  "check-genes"() {
    syncDraft();
    const draft = state.qpcrDraft;
    draft.genes = window.LabEntry.plateGenes(draft.geneText, reagentsFor("primer"), draft.genes);
    $("#gene-check").innerHTML = geneCheckHtml();
    renderGrid();
  },
  async "generate-plate"() {
    actions["check-genes"]();
    const draft = state.qpcrDraft;
    const genes = draft.genes.filter((gene) => gene.gene);
    if (!genes.length) throw new Error("先填写基因并核对引物");
    const dilutions = (draft.dilutions || []).map((item) => item.trim()).filter(Boolean);
    if (!dilutions.length) throw new Error("先添加至少一种稀释倍数");
    const sampleLines = expandPlateLines(draft);
    if (!sampleLines.length) throw new Error("先选择样本，或手动点选孔位填写 IRC");
    if (draft.wells.length && !await window.LabDialogs.ask({
      title: "重新生成排布？", message: "当前草稿的孔位将被替换，手动调整也会丢失。",
      accept: "重新生成", destructive: true, icon: "grid"
    })) return;
    const laid = await api("POST", "/api/layout", {
      orientation: draft.orientation,
      replicates: draft.replicates,
      sample_lines: sampleLines,
      gene_lines: genes,
    });
    draft.wells = laid.wells.filter((well) => !well.empty);
    draft.warning = laid.warning || "";
    $("#gene-check").innerHTML = geneCheckHtml();
    renderGrid();
    renderMix();
    if (laid.warning) toast(laid.warning);
  },
  tool(node) {
    state.qpcrDraft.tool = node.dataset.tool;
    document.querySelectorAll("#step .row .btn-ghost").forEach((button) => {
      if (button.dataset.tool) button.classList.toggle("active", button.dataset.tool === state.qpcrDraft.tool);
    });
  },
  well(node) {
    const key = node.dataset.key;
    const draft = state.qpcrDraft;
    let paint = null;
    if (draft.tool === "erase") writeWell(key, null);
    else if (draft.tool === "paint") {
      paint = { sample: $("#insp-sample").value, gene: $("#insp-gene").value, dilution: $("#insp-dilution").value };
      writeWell(key, { ...inspectorFields(), rep: null });
    }
    draft.selected = key;
    renderGrid();
    if (paint && paint.sample !== "irc-current") {
      $("#insp-sample").value = paint.sample;
      $("#insp-gene").value = paint.gene;
      $("#insp-dilution").value = paint.dilution;
    }
    renderMix();
  },
  "move-irc"() {
    const draft = state.qpcrDraft;
    moveIrcWell(draft, draft.selected, $("#irc-move-target")?.value);
    renderGrid();
    renderMix();
  },
  async "convert-irc-pool"() {
    syncDraft();
    const draft = state.qpcrDraft;
    const pool = draft.ircLotId === POOLED_IRC && ircFields(draft);
    if (!pool || !draft.wells.some((well) => well.role === "irc")) return;
    if (!await window.LabDialogs.ask({
      title: "替换本板的 IRC？", message: `所有已有 IRC 孔将改为「${pool.label}」。基因、稀释、孔位和普通样本保持不变。`,
      accept: "替换", icon: "grid"
    })) return;
    draft.wells = draft.wells.map((well) => well.role === "irc" ? { ...well, ...pool } : well);
    renderGrid();
    renderMix();
  },
  "apply-well"() {
    if (!state.qpcrDraft.selected) throw new Error("先点一个孔");
    writeWell(state.qpcrDraft.selected, inspectorFields());
    renderGrid();
    renderMix();
  },
  "clear-well"() {
    if (!state.qpcrDraft.selected) return;
    writeWell(state.qpcrDraft.selected, null);
    renderGrid();
    renderMix();
  },
  async "save-plate"() {
    syncDraft();
    const draft = state.qpcrDraft;
    if (!draft.wells.length) throw new Error("先生成或填写孔板");
    const payload = {
      run_date: draft.date, title: draft.title, orientation: draft.orientation, block_order: draft.blockOrder || "dilution", replicates: draft.replicates,
      extra_wells: draft.extra, sybr_reagent_id: draft.sybr || null, sybr_amount: draft.sybrAmount, sybr_unit: draft.sybrUnit, note: draft.note, wells: draft.wells,
      uses: draft.lines.filter((line) => line.use !== "" && line.use !== null && line.use !== undefined).map((line) => ({ lot_id: line.lot_id, volume_used_ul: Number(line.use) })),
      plate_draft_token: draft.plateToken,
    };
    const workflowId = state.workflowId;
    await window.LabEntry.commitPlate(draft, () => editing("qpcr")
      ? api("PUT", `/api/runs/${state.editRun.id}`, payload)
      : api("POST", `/api/workflows/${workflowId}/plate`, payload));
    if (workflowId !== state.workflowId || draft !== state.qpcrDraft) return;
    state.editRun = null;
    state.qpcrDraft = null;
    await reloadProject();
    await refreshStockViews();
    show();
    toast("孔板已保存");
  },
  async "import-cq"(node) {
    closeSheet();
    await window.LabQpcrBatch.open(state.project.project.id, state.workflowId, Number(node.dataset.id));
  },
  async "preview-analysis"() {
    const draft = state.analysisDraft;
    const revision = draft.revision;
    const result = await api("POST", `/api/workflows/${state.workflowId}/analysis`, analysisBody());
    if (draft !== state.analysisDraft || draft.revision !== revision) return;
    draft.preview = result;
    const box = $("#analysis-preview");
    if (box) {
      box.innerHTML = analysisPreviewHtml(result);
      window.LabQpcrBatch.markQc(result);
      box.scrollIntoView({block:"start"});
    }
  },
  async "save-analysis"() {
    const saved = await actions.storeAnalysis();
    if (saved) toast("分析已保存");
    return saved;
  },
  async storeAnalysis() {
    const draft = state.analysisDraft;
    syncAnalysisDraft();
    if (!await window.LabQpcrBatch.confirmSave(draft)) return;
    const payload = { ...analysisBody(), save: true };
    draft.saving = true;
    window.LabQpcrBatch.progress(draft);
    try {
      const saved = editing("analysis")
        ? await api("PUT", `/api/runs/${state.editRun.id}`, payload)
        : await api("POST", `/api/workflows/${state.workflowId}/analysis`, payload);
      draft.savedRunId = saved.id;
      if (draft !== state.analysisDraft) return saved;
      rememberReferences(payload.references);
      state.editRun = null;
      state.analysisDraft = null;
      await reloadProject();
      state.step = "analysis";
      show();
      return saved;
    } finally {
      draft.saving = false;
      window.LabQpcrBatch.progress(draft);
    }
  },
  async "save-and-export-analysis"() {
    const saved = await actions.storeAnalysis();
    if (!saved) return;
    const result = await api("POST", `/api/runs/${saved.id}/export-analysis`, {});
    toast(`已保存并导出到 ${result.folder}`);
  },
  "select-all-plates"() {
    const draft = state.analysisDraft;
    if (!draft) return;
    window.LabQpcrBatch.invalidate(draft);
    draft.plateIds = analysisPlates().map((plate) => plate.id);
    document.querySelectorAll("[data-analysis-plate]").forEach((node) => { node.checked = true; });
    refreshAnalysisPanels();
  },
  "clear-plates"() {
    const draft = state.analysisDraft;
    if (!draft) return;
    window.LabQpcrBatch.invalidate(draft);
    draft.plateIds = [];
    document.querySelectorAll("[data-analysis-plate]").forEach((node) => { node.checked = false; });
    refreshAnalysisPanels();
  },
  "select-common-refs"() {
    syncAnalysisDraft();
    window.LabQpcrBatch.invalidate(state.analysisDraft);
    const measured = analysisMeasured();
    const picked = new Set(state.analysisDraft.references);
    measured.genes.filter(isCommonRef).forEach((gene) => picked.add(gene));
    state.analysisDraft.references = [...picked];
    refreshAnalysisPanels();
  },
  async "export-analysis"(node) {
    const result = await api("POST", `/api/runs/${node.dataset.id}/export-analysis`, {});
    toast(`已保存到 ${result.folder}：${result.png}、${result.xlsx}、${result.csv}${result.qc_csv ? "、" + result.qc_csv : ""}`);
  },
  "print-draft"() {
    syncDraft();
    printWells({
      title: state.qpcrDraft.title, date: state.qpcrDraft.date, project: state.project.project.title,
      orientation: state.qpcrDraft.orientation,
    }, state.qpcrDraft.wells, state.qpcrDraft.extra);
    window.print();
  },
  async "pdf-draft"() {
    syncDraft();
    if (!state.qpcrDraft.wells.length) throw new Error("先生成或填写孔板");
    const html = printWells({
      title: state.qpcrDraft.title, date: state.qpcrDraft.date, project: state.project.project.title,
      orientation: state.qpcrDraft.orientation,
    }, state.qpcrDraft.wells, state.qpcrDraft.extra);
    await savePdf(`孔板_${state.qpcrDraft.date || "未填日期"}_${state.qpcrDraft.title || "孔板"}`, "landscape", html);
  },
  "print-run"(node) {
    const run = currentWorkflow().runs.find((item) => item.id === Number(node.dataset.id));
    if (run.step === "rt") {
      if (!run.calc) throw new Error("这次反转录没有可打印的配方");
      printRt({ title: "反转录", date: run.run_date, project: state.project.project.title }, run.calc);
      window.print();
      return;
    }
    printWells({ title: run.title, date: run.run_date, project: state.project.project.title, orientation: run.orientation }, run.wells, run.extra_wells || 0);
    window.print();
  },
  async "pdf-run"(node) {
    const run = currentWorkflow().runs.find((item) => item.id === Number(node.dataset.id));
    if (run.step === "rt") {
      if (!run.calc) throw new Error("这次反转录没有可打印的配方");
      const html = printRt({ title: "反转录", date: run.run_date, project: state.project.project.title }, run.calc);
      await savePdf(`反转录_${run.run_date || "未填日期"}`, "portrait", html);
      return;
    }
    const html = printWells({ title: run.title, date: run.run_date, project: state.project.project.title, orientation: run.orientation }, run.wells, run.extra_wells || 0);
    await savePdf(`孔板_${run.run_date || "未填日期"}_${run.title || "孔板"}`, "landscape", html);
  },
  async "delete-run"(node) {
    const run = currentWorkflow()?.runs.find(item => item.id === Number(node.dataset.id));
    if (!run || !await window.LabDialogs.ask({
      title: "删除这次记录？", message: `「${run.title || run.run_date || "本次记录"}」删除后，已扣用量将退回。此操作无法从回收站恢复。`,
      accept: "删除记录", destructive: true
    })) return;
    closeSheet();
    await api("DELETE", `/api/runs/${node.dataset.id}`);
    await reloadProject();
    await refreshStockViews();
    show();
  },
};

document.body.addEventListener("click", async (event) => {
  const nav = event.target.closest("[data-nav]");
  if (nav) {
    window.LabBridge.openView(nav.dataset.nav);
    return;
  }
  const node = event.target.closest("[data-act]");
  if (!node || !actions[node.dataset.act]) return;
  try {
    if (BUSY_ACTS.has(node.dataset.act)) await withBusy(node, () => actions[node.dataset.act](node));
    else await actions[node.dataset.act](node);
  }
  catch (error) { toast(error.message, true); }
});
document.body.addEventListener("change", (event) => {
  if (event.target.id === "workflow-kind") {
    const name = $("#workflow-name");
    const label = event.target.selectedOptions[0].textContent.split(" · 通用记录")[0];
    if (!name.value.trim() || name.value === name.dataset.autoName) name.value = label;
    name.dataset.autoName = label;
  }
  if (event.target.id === "reagent-category") showReagentKind(event.target.value);
  if (["filter-category", "filter-storage", "filter-status"].includes(event.target.id)) renderLedgerRows();
  if (event.target.dataset.col) {
    const saved = columnState();
    saved[event.target.dataset.col] = event.target.checked;
    localStorage.setItem("lab-bench-columns", JSON.stringify(saved));
    renderLedgerHead();
    renderLedgerRows();
  }
  if (event.target.dataset.addedField) {
    const row = event.target.closest("[data-added-index]");
    const kind = row.dataset.addedKind;
    const item = (kind === "qpcr" ? state.qpcrDraft.lines : kind === "record" ? state.recordDraft.inputs : state.added[kind])[Number(row.dataset.addedIndex)];
    if (item) item[event.target.dataset.addedField] = event.target.dataset.addedField === "lot_id" ? Number(event.target.value) : event.target.value;
  }
  if (event.target.id === "batch-codes") {
    try { $("#batch-count").textContent = `将处理 ${expandCodes(event.target.value).length} 个编号`; }
    catch (error) { $("#batch-count").textContent = error.message; }
  }
  if (event.target.dataset.analysisPlate !== undefined && state.analysisDraft) {
    syncAnalysisDraft();
    window.LabQpcrBatch.invalidate(state.analysisDraft);
    refreshAnalysisPanels();
  }
  if (event.target.dataset.entryPrimer !== undefined && state.qpcrDraft) {
    try {
      window.LabEntry.choosePrimer(state.qpcrDraft, Number(event.target.dataset.entryPrimer),
        event.target.value ? Number(event.target.value) : null, reagentsFor("primer"));
    } catch (e) { toast(e.message, true); }
    $("#gene-check").innerHTML = geneCheckHtml();
  }
  if (["plate-irc", "irc-pool-name", "irc-placement"].includes(event.target.id) && state.qpcrDraft) {
    syncDraft();
    $("#irc-options").hidden = !state.qpcrDraft.ircLotId;
    $("#irc-pool-option").hidden = state.qpcrDraft.ircLotId !== POOLED_IRC;
    renderGrid();
  }
  if (event.target.id === "extra-wells" && state.qpcrDraft) {
    state.qpcrDraft.extra = Number(event.target.value || 0);
    renderMix();
  }
});
document.body.addEventListener("input", (event) => {
  if (event.target.id === "reagent-query") {
    if (event.isComposing) return;
    showReagentHits(event.target.value);
    return;
  }
  if (event.target.id === "record-attachments") {
    const list = $("#record-attachment-list");
    if (list) list.innerHTML = attachmentListHtml(event.target.value);
  }
  if (event.target.id === "ledger-search") {
    if (event.isComposing) return;
    renderLedgerRows();
    return;
  }
  if (event.target.id !== "batch-codes" || !$("#batch-count")) return;
  try { $("#batch-count").textContent = `将处理 ${expandCodes(event.target.value).length} 个编号`; }
  catch (error) { $("#batch-count").textContent = error.message; }
});
function showReagentHits(query) {
  const box = $("#reagent-hits");
  if (!box) return;
  const needle = String(query || "").trim();
  const hits = needle
    ? visibleReagents().filter((item) => reagentMatches(item, needle)).slice(0, 8)
    : visibleReagents().slice(0, 8);
  box.innerHTML = hits.map((item) => `<button type="button" class="btn-ghost small" data-act="add-record-reagent" data-id="${item.id}">${esc(item.name)}</button>`).join(" ");
}
document.body.addEventListener("focusin", (event) => {
  if (event.target.id === "reagent-query" && !event.target.value.trim()) showReagentHits("");
});
document.body.addEventListener("compositionend", (event) => {
  if (event.target.id === "ledger-search") renderLedgerRows();
  if (event.target.id === "reagent-query") showReagentHits(event.target.value);
});
document.body.addEventListener("submit", (event) => event.preventDefault());
document.body.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return;
  if (event.key==="Tab") return tabInLayer(event);
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    if (visibleLayer() && !window.LabCmdk?.isOpen()) return;
    event.preventDefault();
    window.LabCmdk?.toggle();
    return;
  }
  if (event.key !== "Escape") return;
  if (window.LabCmdk?.isOpen()) window.LabCmdk.close();
  else if (visibleLayer()) conceal(visibleLayer());
  else if ($("#appearance-panel").hidden && $("#timer-panel").hidden) $(".bench-focus [data-act=focus-layout]")?.click();
});
document.body.addEventListener("mouseover", (event) => {
  const tip = $("#well-tip");
  const plate = $("#plate-map");
  if (!tip || !plate) return;
  plate.querySelectorAll(".axis-on, .lane-hot").forEach((node) => node.classList.remove("axis-on", "lane-hot"));
  const well = event.target.closest(".well");
  if (!well || !plate.contains(well)) {
    tip.hidden = true;
    return;
  }
  const row = well.dataset.row;
  const col = well.dataset.col;
  plate.querySelectorAll(`[data-row="${row}"], [data-col="${col}"]`).forEach((node) => {
    if (node.classList.contains("rowno") || node.classList.contains("colno")) node.classList.add("axis-on");
    else if (node.classList.contains("well") && node !== well) node.classList.add("lane-hot");
  });
  const data = state.qpcrDraft?.wells?.find((item) => `${item.row}:${item.col}` === `${row}:${col}`);
  const role = data?.role === "irc" ? "IRC" : (data ? "样本" : "空孔");
  tip.hidden = false;
  tip.textContent = data
    ? `${wellCode(row, Number(col))} · ${data.label || "未填编号"} · ${data.gene || "未填靶标"} · ${data.dilution || "未填稀释"} · ${role}`
    : `${wellCode(row, Number(col))} · 空孔`;
});
document.body.addEventListener("mousemove", (event) => {
  const tip = $("#well-tip");
  if (!tip || tip.hidden) return;
  tip.style.left = `${Math.min(event.clientX + 14, window.innerWidth - 260)}px`;
  tip.style.top = `${event.clientY + 16}px`;
});
window.addEventListener("pywebviewready", () => {
  document.querySelectorAll("[data-desktop-pick]").forEach((node) => { node.hidden = false; });
});
// Keep transient edits scoped to their project and study. Nothing here writes stock or a run.
let projectRequest = 0;
const studyCache = new Map();
function studyKey(entity,id) { return [state.project.project.id,entity,id].join("/"); }
function rememberFields(selector) {
  return Array.from(document.querySelectorAll(selector), field => [field.id,field.name,field.value]);
}
function restoreFields(selector, fields) {
  const nodes = Array.from(document.querySelectorAll(selector));
  for (const [id,name,value] of fields || []) {
    const field = nodes.find(el => id ? el.id === id : el.name === name);
    if (field) field.value = value;
  }
}
const recordFields = "#record-form [id^=record-]:is(input,textarea,select)";
const qpcrFields = "#rna-form [name], #rt-form [name]";
function leaveStudy() {
  window.LabAssays?.leave();
  if (state.project && state.recordId && $("#record-form") && !state.recordDraft?.committed) {
    syncAdded("record");
    syncRecord();
    studyCache.set(studyKey("record",state.recordId), {draft:state.recordDraft,fields:rememberFields(recordFields)});
  }
  if (currentWorkflow()?.kind === "qpcr") {
    syncDraft();
    syncAnalysisDraft();
    syncAdded(state.step);
    studyCache.set(studyKey("workflow",state.workflowId), {
      qpcrDraft:state.qpcrDraft, analysisDraft:state.analysisDraft, added:state.added,
      step:state.step, editRun:state.editRun, fields:rememberFields(qpcrFields),
    });
  }
  state.workflowId = state.recordId = state.recordDraft = null;
  state.qpcrDraft = state.analysisDraft = state.editRun = null;
  state.added = {rna:[],rt:[]};
}
function enterStudy(entity,id,step) {
  const key = studyKey(entity,id);
  const saved = studyCache.get(key);
  studyCache.delete(key);
  state.section = "studies";
  const record = entity === "record";
  if (record) {
    state.recordId = id;
    state.recordDraft = saved?.draft || null;
    const item=state.project.records?.find(r=>r.id===id);
    if (item) window.LabShortcuts.remember({kind:"record",id,project_id:state.project.project.id,
      title:item.title,meta:state.project.project.title});
  } else {
    state.workflowId = id;
    const workflow = currentWorkflow();
    if (!workflow) {
      state.workflowId = null;
      show();
      throw new Error("找不到这项实验");
    }
    state.assayStepExplicit = Boolean(step);
    if (workflow.kind === "qpcr" && saved) {
      state.qpcrDraft = saved.qpcrDraft;
      state.analysisDraft = saved.analysisDraft;
      state.added = saved.added;
      state.editRun = saved.editRun;
    }
    // Other assays recover their own step from the saved draft.
    state.step = saved?.editRun?.step || step || saved?.step || (workflow.kind==="qpcr" ? "rna" : "");
    window.LabShortcuts.remember({kind:"workflow",id,project_id:state.project.project.id,
      title:workflow.name,step:state.step,flow_kind:workflow.kind,meta:state.project.project.title+" · "+workflowLabel(workflow.kind)});
  }
  show();
  if (saved) {
    restoreFields(record ? recordFields : qpcrFields,saved.fields);
    if (record && $("#record-attachment-list")) {
      $("#record-attachment-list").innerHTML = attachmentListHtml($("#record-attachments").value);
    }
  }
  window.scrollTo(0,0);
}
async function openEvent(projectId,node) {
  const id = Number(node.dataset.id);
  if (!projectId || !id) return;
  if (node.dataset.kind === "record") return window.LabBridge.openRecord(projectId,id);
  if (node.dataset.kind === "lot") return window.LabBridge.openSample(projectId,null,id);
  const runId = Number(node.dataset.run);
  if (!await window.LabBridge.openProject(projectId,"studies",{workflowId:id,runId})) return;
  const workflow = currentWorkflow();
  const run = workflow?.runs.find(item => item.id === runId);
  if (run && workflow.kind === "qpcr") openSheet(runSheet(run));
  else if (run) window.LabAssays?.openRun(run.id);
}

window.LabBridge = {
  get state() { return state; },
  async quickAction(name) {
    if (["new-reagent","open-project-dialog","backup-now"].includes(name)) return actions[name]();
    throw Error("无法执行此操作");
  },
  entry: {
    render:renderWorkflow, refresh:refreshPicked,
    sync(kind) {
      if (kind === "record") syncRecord();
      if (kind === "qpcr") syncDraft();
      syncAdded(kind);
    },
    add(kind,ids) { actions.applyLots(kind,ids); },
    list(kind, selected) {
      const rows = new Map(state.project.lots.map(item => [item.id,item]));
      return (selected ? selectedItems(kind) : candidateLots(kind)).map(item => {
        const lot = selected ? rows.get(item.lot_id) : item;
        if (!lot || (selected && item.sample_id && item.sample_id !== lot.sample_id)) {
          throw Error("选中的批次发生变化，请重新选择样本");
        }
        return {id:lot.id, lot:lot.lot_code, sample:sampleOf(lot.sample_id)?.code,
          location:lot.location, conc:item.conc};
      });
    },
    reuse(run, settings) {
      if (state.step === "analysis") syncAnalysisDraft();
      if (state.step === "qpcr") syncDraft();
      if (["rna","rt"].includes(state.step)) syncAdded(state.step);
      state.step = run.step;
      if (run.step === "qpcr") {
        state.qpcrDraft = null;
        ensureDraft();
        Object.assign(state.qpcrDraft, settings);
        const names = settings.geneText.split("\n").filter(Boolean);
        state.qpcrDraft.genes = window.LabEntry.plateGenes(names, reagentsFor("primer"));
        renderWorkflow();
        return;
      }
      state.added[run.step] = [];
      renderWorkflow();
      const form = document.getElementById(run.step+"-form");
      const values = {...settings};
      if (run.reagent_id && state.reagents.some(r => r.id === run.reagent_id && !["用完","已过期","报废"].includes(r.status))) {
        values.reagent_id = run.reagent_id;
      }
      if (values.used_unit && !Array.from(form.elements.used_unit.options).some(item => item.value === values.used_unit)) {
        values.used = "";
        delete values.used_unit;
      }
      for (const [name, value] of Object.entries(values)) {
        const field = form.elements.namedItem(name);
        if (field && value != null && (field.tagName !== "SELECT" || Array.from(field.options).some(item=>item.value===String(value)))) {
          field.value = value;
        }
      }
      form.setAttribute("data-changed","");
    },
  },
  esc, api, toast, today, show, main, qty, lotKindName, workflowLabel, openEvent,
  reagentAlerts, visibleReagents, reagentMatches, attentionCount,
  openView(view, target={}) {
    if (state.view === "ledger") saveLedgerFilters();
    if (state.project) {
      const title = currentWorkflow()?.name || state.project.records?.find(r => r.id===state.recordId)?.title;
      state.lastProject = {id:state.project.project.id,workflowId:state.workflowId,recordId:state.recordId,
        section:state.section,step:state.step,mode:state.sampleMode,title:title || state.project.project.title,
        scroll:window.scrollY};
    }
    leaveStudy();
    projectRequest += 1;
    state.view = view;
    state.project = null;
    if (view === "dashboard") state.lastProject = null;
    show(target);
    window.scrollTo(0,0);
  },
  async openProject(id, section="overview", target={}) {
    const requested = ++projectRequest;
    const candidate = await api("GET", `/api/projects/${id}`);
    if (requested !== projectRequest) return false;
    if (state.view === "ledger") saveLedgerFilters();
    leaveStudy();
    state.lastProject = null;
    state.project = candidate;
    state.section = section;
    state.sampleMode = target.mode || "inventory";
    state.view = "project";
    if (section==="overview") window.LabShortcuts.remember({kind:"project",id:candidate.project.id,
      title:candidate.project.title,meta:candidate.project.project_type});
    if (target.workflowId) {
      const flow = candidate.workflows.find(w => w.id === Number(target.workflowId));
      const run = flow?.runs.find(r => r.id === target.runId);
      enterStudy("workflow", Number(target.workflowId), target.step || run?.step);
    } else if (target.recordId) enterStudy("record", Number(target.recordId));
    else show();
    window.scrollTo(0, target.scroll || 0);
    return true;
  },
  openWorkflow(projectId, workflowId, step) {
    return this.openProject(projectId, "studies", {workflowId,step});
  },
  async openSample(projectId, id, lotId) {
    if (!await this.openProject(projectId, "samples")) return;
    const lot = state.project.lots.find((item) => item.id === Number(lotId));
    const sample = state.project.samples.find((item) => item.id === Number(id || lot?.sample_id));
    if (sample) {
      state.activeSampleId = sample.id;
      state.lotForm = null;
      openSheet(sampleSheet(sample));
    }
  },
  openRecord(projectId, recordId) {
    return this.openProject(projectId, "studies", {recordId});
  },
  showPicker() { reveal($("#picker")); }, closePicker,
  openSheet, closeSheet, reloadProject, refreshStockViews, updateNavBadge, renderLedgerRows,
  refreshRecordReagents() {
    const box = document.getElementById("record-reagents");
    if (box) box.innerHTML = recordReagentHtml();
  },
  openReagent(id) {
    this.openView("ledger");
    state.reagentId = Number(id);
    openSheet(reagentFormHtml());
    fillReagent(state.reagents.find((item) => item.id === state.reagentId));
    loadReagentUsage(state.reagentId);
  },
};
Promise.all([
  refreshLists(),
  window.LabWorkspace?.initialize().catch((error) => toast(error.message, true)),
]).then(() => {
  show();
  window.LabTimers?.initialize().catch((error) => toast(error.message, true));
  if (state.releaseUpdate?.enabled) void checkRelease(false).catch(() => {});
}).catch((error) => {
  main().innerHTML = `<div class="card">页面没有连上本地服务。${esc(error.message)}</div>`;
});
