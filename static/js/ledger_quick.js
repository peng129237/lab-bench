/* 试剂台账快捷操作。只在明确提交后修改库存。 */
(function (root) {
  const bridge = () => root.LabBridge;
  const esc = value => bridge().esc(value);
  const $ = selector => document.querySelector(selector);
  const normalize = value => String(value ?? "").normalize("NFKC").trim().toLowerCase();
  const identityKeys = ["name", "brand", "category", "catalog_no", "lot", "gene", "target", "cas_no",
    "location", "supplier", "storage", "kit_for", "quantity_note"];

  function match(item, query) {
    const term = normalize(query);
    if (!term) return {matched: true};
    if (/^#\d+$/.test(term)) return {matched: item.id === Number(term.slice(1))};
    const words = term.split(/\s+/);
    const main = normalize(identityKeys.map(key => item[key]).join(" "));
    const missing = words.filter(word => !main.includes(word));
    if (!missing.length) return {matched: true};
    // Require all the unmatched search terms on a single physical bottle.
    const bottles = (item.bottle_refs || []).filter(row => {
      const label = normalize([row.lot, row.location].join(" "));
      return missing.every(word => label.includes(word));
    });
    return {matched: bottles.length > 0, bottles};
  }

  function number(value) {
    if (value == null || value === "" || !Number.isFinite(Number(value))) return "—";
    return String(Number(Number(value).toPrecision(14)));
  }

  function amount(qty, unit) {
    return qty == null ? "未登记" : `${number(qty)} ${unit || ""}`.trim();
  }

  function bottleHint(bottles) {
    if (!bottles?.length) return "";
    const first = bottles[0];
    const text = [first.lot || `瓶 #${first.id}`, first.location].filter(Boolean).join(" · ");
    return `<span class="ledger-bottle-hint">${esc(text)}${bottles.length > 1 ? ` 等 ${bottles.length} 瓶` : ""}</span>`;
  }

  function actions(item, bottles) {
    const label = esc(`${item.favorite ? "取消常用" : "设为常用"} ${item.name}`);
    return `<td class="ledger-actions">
      <button type="button" data-act="ledger-favorite" data-id="${item.id}" aria-pressed="${!!item.favorite}" title="${label}" aria-label="${label}">
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round">
          <path d="m12 2.8 2.88 5.88 6.49.92-4.69 4.57 1.1 6.45L12 17.56l-5.78 3.06 1.1-6.45-4.69-4.57 6.49-.92Z"/>
        </svg>
      </button>
      <button type="button" data-act="ledger-use" data-id="${item.id}" data-bottle="${bottles?.[0]?.id || ""}"
        title="领用、今日开封或新到一瓶" aria-label="领用或到货 ${esc(item.name)}">领用 / 到货</button>
    </td>`;
  }

  async function favorite(button) {
    const id = Number(button.dataset.id);
    const saved = await bridge().api("PUT", `/api/reagents/${id}/favorite`, {favorite: button.getAttribute("aria-pressed") !== "true"});
    const item = bridge().state.reagents.find(entry => entry.id === id);
    if (item) item.favorite = saved.favorite;
    if (bridge().state.view !== "ledger") return;
    bridge().renderLedgerRows();
    $(`[data-act=ledger-favorite][data-id="${id}"]`)?.focus({preventScroll:true});
  }

  function locate(query) {
    const app = bridge();
    const wanted = query === undefined ? "favorite" : "";
    const search = typeof query === "number" ? `#${query}` : String(query ?? "");
    // openView remembers the current search on departure, including when re-opening the ledger.
    if (app.state.view === "ledger") {
      for (const id of ["ledger-search", "filter-category", "filter-storage", "filter-status"]) {
        const control = document.getElementById(id);
        if (control) control.value = id === "ledger-search" ? search : "";
      }
    }
    app.state.ledgerFilters = {};
    app.state.ledgerAlert = wanted;
    app.state.ledgerQuery = search;
    app.openView("ledger");
    const input = $("#ledger-search");
    input?.focus();
    input?.select();
  }

  // Spreadsheet text must not start a formula, even after whitespace or a pasted tab.
  function textCell(value) {
    const text = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ");
    return /^[=+\-@]/.test(text.normalize("NFKC").trimStart()) ? "'" + text : text;
  }

  function shortage(item) {
    if (item.stock_qty == null || item.min_qty == null || item.stock_qty === "" || item.min_qty === "") return "";
    return number(Math.max(0, Number(item.min_qty) - Number(item.stock_qty)));
  }

  function sheetText(items, csv = false) {
    const lines = [["名称", "品牌", "货号", "供应商", "批号", "库存", "最低库存", "距下限差额", "单位", "位置", "有效期", "状态"]];
    for (const item of items) {
      lines.push([item.name, item.brand, item.catalog_no, item.supplier, item.lot,
        item.stock_qty == null ? "" : number(item.stock_qty), item.min_qty == null ? "" : number(item.min_qty),
        shortage(item), item.stock_unit, item.location, item.expiry_date, item.status]);
    }
    return lines.map(line => line.map(value => {
      const text = textCell(value);
      return csv ? `"${text.replaceAll('"', '""')}"` : text;
    }).join(csv ? "," : "\t")).join("\r\n");
  }

  function selectedItems() {
    const visible = new Map(bridge().visibleReagents().map(item => [item.id, item]));
    return Array.from(document.querySelectorAll("#ledger-body tr[data-id]"),
      node => visible.get(Number(node.dataset.id))).filter(Boolean);
  }

  function openSelection(restock = false) {
    const app = bridge();
    const items = restock ? app.visibleReagents().filter(item => app.reagentAlerts(item).includes("low")) : selectedItems();
    if (restock) items.sort((a,b) => String(a.supplier || "").localeCompare(String(b.supplier || ""),"zh")
      || a.name.localeCompare(b.name, "zh"));
    const title = restock ? "补货清单" : "导出当前筛选";
    const status = restock ? "全台账低于最低库存的试剂，按供应商排列。差额仅表示补到下限需要的数量。" :
      "保留台账当前排序。复制后可直接粘贴到 Excel。";
    const rows = items.map(item => `<label class="ledger-order-row">
      <input type="checkbox" value="${item.id}" checked>
      <span><strong>${esc(item.name)}</strong><small>${esc([item.supplier, item.brand, item.catalog_no, item.lot && `批号 ${item.lot}`].filter(Boolean).join(" · ") || item.location || "未登记供应商")}</small></span>
      <span class="ledger-order-qty"><strong>${esc(restock ? `差 ${amount(shortage(item), item.stock_unit)}` : amount(item.stock_qty, item.stock_unit))}</strong>
      <small>${esc(restock ? `现有 ${number(item.stock_qty)} / 下限 ${number(item.min_qty)}` : item.location || "")}</small></span>
    </label>`).join("");
    app.openSheet(`<section id="ledger-order" class="stack">
      <div class="sheet-head row"><h2>${title}</h2><button type="button" class="icon-close right" data-act="close-sheet" aria-label="关闭">×</button></div>
      <p class="help">${status}</p>
      ${items.length ? `<div class="ledger-order-tools row">
        <label><input type="checkbox" id="ledger-order-all" checked><span aria-live="polite"></span></label>
        <button class="btn-secondary small right" type="button" data-order="csv">导出 CSV</button>
        <button class="btn small" type="button" data-order="copy">复制到 Excel</button>
      </div><div class="ledger-order-list">${rows}</div>` :
        `<p class="ledger-order-empty">${restock ? "没有低于下限的试剂。登记库存和最低库存后，短缺的试剂会显示在这里。" : "当前筛选没有试剂。"}</p>`}
    </section>`);
    $("#sheet-body").scrollTop = 0;
    if (!items.length) return;
    const panel = $("#ledger-order");
    const all = $("#ledger-order-all");
    const checks = [...panel.querySelectorAll(".ledger-order-list input")];
    const chosen = () => items.filter((item, i) => checks[i].checked);
    const refresh = () => {
      const count = chosen().length;
      all.checked = count === items.length;
      all.indeterminate = count > 0 && !all.checked;
      all.nextElementSibling.textContent = `已选 ${count} / ${items.length}`;
      panel.querySelectorAll("[data-order]").forEach(node => { node.disabled = !count; });
    };
    panel.addEventListener("change", event => {
      if (event.target === all) checks.forEach(node => { node.checked = all.checked; });
      panel.querySelector("textarea")?.remove();
      refresh();
    });
    panel.addEventListener("click", async event => {
      const op = event.target.closest("[data-order]")?.dataset.order;
      const selected = chosen();
      if (!op || !selected.length) return;
      if (op === "copy") {
        try {
          await navigator.clipboard.writeText(sheetText(selected));
          app.toast(`已复制 ${selected.length} 项，可粘贴到 Excel`);
        } catch {
          let area = panel.querySelector("textarea");
          if (!area) {
            area = document.createElement("textarea");
            area.readOnly = true;
            area.setAttribute("aria-label", "选中的试剂清单");
            panel.querySelector(".ledger-order-tools").after(area);
          }
          area.value = sheetText(selected);
          area.focus();
          area.select();
          app.toast("无法直接访问剪贴板，已选中文本，请按 Ctrl+C 复制");
        }
      } else {
        const url = URL.createObjectURL(new Blob(["\ufeff", sheetText(selected, true)], {type:"text/csv;charset=utf-8"}));
        const link = document.createElement("a");
        link.href = url;
        link.download = `${restock ? title : "试剂筛选清单"}-${app.today()}.csv`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      }
    });
    refresh();
  }

  const openRestock = () => openSelection(true);

  const volume = unit => ({"μL":1,"uL":1,"ul":1,"mL":1000,"ml":1000}[unit]);
  function converted(value, from, to) {
    if (from === to) return value;
    return volume(from) && volume(to) ? value * volume(from) / volume(to) : NaN;
  }
  function unitList(unit) {
    if (!unit) return bridge().state.options?.quantity_units || ["μL", "mL", "g", "份"];
    return volume(unit) ? [unit, volume(unit) === 1 ? "mL" : "μL"] : [unit];
  }
  const unitOptions = unit => unitList(unit).map(value => `<option>${esc(value)}</option>`).join("");
  const bottleTitle = target => [target.id != null && `瓶 #${target.id}`, target.lot && `批号 ${target.lot}`,
    target.location, target.expiry_date && `有效期 ${target.expiry_date}`].filter(Boolean).join(" · ");

  async function openUse(id, bottleId = 0, mode = "use") {
    const app = bridge();
    const path = `/api/reagents/${id}/`;
    app.openSheet(`<section id="ledger-entry"><p class="help" role="status">正在核对库存…</p></section>`);
    const panel = $("#ledger-entry");
    $("#sheet-body").scrollTop = 0;
    let info;
    try {
      info = await app.api("GET", path + "quick-use");
    } catch (error) {
      if (!panel.isConnected) return;
      panel.innerHTML = `<div class="sheet-head row"><h2>无法读取试剂</h2><button type="button" class="icon-close right" data-act="close-sheet" aria-label="关闭">×</button></div>
        <p role="alert">${esc(error.message)}</p>`;
      return;
    }
    if (!panel.isConnected) return;
    const {targets, recent, arrival} = info;
    const separate = arrival.mode === "separate";
    const arrivalDescription = {
      first: "把到货数量记为第一瓶库存。",
      split: `原库存 ${amount(arrival.qty, arrival.unit)}${arrival.lot ? `（${arrival.lot}）` : ""} 会保留为原批次，新到的一瓶另计。`,
      bottle: "增加一瓶，原有各瓶的批号、余量和效期保持不变。",
      separate: "原记录有关联用量或库存状态不适合合并。按同款新批号单独登记，原库存保持不变。"
    }[arrival.mode];
    const current = targets.find(t => t.id === bottleId) || targets[0];
    const previous = recent ? [recent.used_at, amount(recent.amount, recent.unit),
      recent.bottle_id && `瓶 #${recent.bottle_id}`, recent.note?.replace(/^台账领用\s*·?\s*/, "")].filter(Boolean).join(" · ") : "";
    panel.innerHTML = `<div class="sheet-head row">
      <h2>${esc(info.name)}</h2><button type="button" class="icon-close right" data-act="close-sheet" aria-label="关闭">×</button>
    </div>
    <p class="help ledger-entry-meta">${esc([info.brand, info.catalog_no && `货号 ${info.catalog_no}`, info.today].filter(Boolean).join(" · "))}</p>
    <form><fieldset class="ledger-entry-fields">
      <div class="ledger-entry-modes" role="group" aria-label="库存操作">
        <button type="button" data-mode="use">快速领用</button><button type="button" data-mode="arrival">新到一瓶</button>
      </div>
      <section data-section="use" class="stack">
        <label ${current.id == null ? "hidden" : ""}>本次领用的瓶子
          <select id="ledger-bottle">${targets.map((t, i) => `<option value="${i}" ${t === current ? "selected" : ""}>${esc([`瓶 #${t.id}`, t.lot, t.location, amount(t.qty,t.unit), t.reason || t.expiry_date].filter(Boolean).join(" · "))}</option>`).join("")}</select>
        </label>
        <div class="ledger-stock-line"><div><span class="help">当前余量</span><strong id="ledger-remaining"></strong></div>
          <span id="ledger-open-date" class="help"></span><button type="button" class="btn-secondary small" id="ledger-open-now">今日开封</button>
        </div>
        <p id="ledger-where" class="help"></p>
        <div class="ledger-amount-line">
          <label>用量<input type="number" step="any" min="0" inputmode="decimal" autocomplete="off" id="ledger-amount" placeholder="输入本次用量"></label>
          <label>单位<select id="ledger-unit"></select></label>
        </div>
        <label>备注（可选）<input id="ledger-note" maxlength="200" placeholder="用途或领用人"></label>
        <p class="help">仅记录未在实验中扣减的用量，避免重复扣库存。</p>
      </section>
      <section data-section="arrival" class="stack">
        <p class="help">${esc(arrivalDescription)}</p>
        <div class="ledger-amount-line">
          <label>到货数量<input type="number" step="any" min="0" inputmode="decimal" id="ledger-arrived" placeholder="输入这一瓶的数量"></label>
          <label>单位<select id="ledger-arrival-unit">${unitOptions(arrival.unit)}</select></label>
        </div>
        <div class="grid-2">
          <label>批号<input id="ledger-arrival-lot" placeholder="${separate ? "填写不同于原批次的批号" : "新批号"}"></label>
          <label>有效期<input type="date" id="ledger-arrival-expiry" min="${info.today}"></label>
        </div>
        <label>放置位置<input id="ledger-arrival-location" value="${esc(arrival.location)}"></label>
      </section>
      <div class="ledger-entry-review"><output aria-live="polite" id="ledger-after"></output>
        <button type="submit" class="btn" id="ledger-commit" disabled></button></div>
      ${recent ? `<div class="ledger-last-use"><span><small>上次台账领用</small>${esc(previous)}</span>
        <button type="button" id="ledger-reuse" class="btn-ghost small">沿用用量</button>
        ${recent.can_undo ? '<button type="button" id="ledger-reverse" class="btn-secondary small">撤销上次</button>' : ""}
      </div>` : ""}
    </fieldset></form>
    <div id="ledger-recheck" hidden><span role="alert"></span><button type="button" class="btn-secondary small">刷新库存</button></div>`;
    const field = name => panel.querySelector("#ledger-" + name);
    const form = panel.querySelector("form");
    const inputs = panel.querySelector("fieldset");
    const selected = () => targets[Number(field("bottle").value)];
    const submit = field("commit");
    const tokenCache = new Map();
    const errorBox = field("recheck");

    function preview() {
      const target = selected();
      const outgoing = mode === "use";
      const input = field(outgoing ? "amount" : "arrived");
      const unit = field(outgoing ? "unit" : "arrival-unit").value;
      const source = outgoing ? target : arrival;
      const goalUnit = source.unit || unit;
      const delta = converted(input.valueAsNumber, unit, goalUnit);
      const remaining = outgoing ? target.qty - delta : (separate ? 0 : Number(arrival.qty)) + delta;
      let reason = outgoing && target.reason;
      if (!reason && (!Number.isFinite(delta) || delta <= 0)) reason = input.value ? "数量须大于 0" : "";
      if (!reason && outgoing && remaining < 0) reason = "用量超过当前余量";
      if (!reason && !outgoing && separate && (!field("arrival-lot").value.trim() || field("arrival-lot").value.trim() === arrival.lot)) {
        reason = "请填写可区分原记录的新批号";
      }
      const after = field("after");
      after.classList.toggle("is-error", Boolean(reason));
      after.textContent = reason || (!input.value ? (outgoing ? "输入用量后显示余量" : "输入数量后核对库存") :
        `${outgoing ? "领用后余量" : separate ? "新批次库存" : "到货后合计"}  ${amount(remaining, goalUnit)}`);
      submit.disabled = Boolean(reason) || !Number.isFinite(delta) || delta <= 0;
    }

    function reuse() {
      if (!recent || !unitList(selected().unit).includes(recent.unit)) return;
      field("amount").value = recent.amount;
      field("unit").value = recent.unit;
      preview();
    }

    function showBottle() {
      const t = selected();
      field("remaining").textContent = amount(t.qty, t.unit);
      field("where").textContent = bottleTitle(t);
      field("open-date").textContent = t.open_date ? `已开封 · ${t.open_date}` : t.status || "";
      field("open-now").hidden = !t.can_open;
      field("unit").innerHTML = unitOptions(t.unit);
      field("amount").value = "";
      field("unit").disabled = field("amount").disabled = Boolean(t.reason);
      if (recent) {
        field("reuse").hidden = Boolean(t.reason) || !unitList(t.unit).includes(recent.unit);
        if (!t.reason && recent.bottle_id === t.id && converted(recent.amount, recent.unit, t.unit) <= t.qty) reuse();
      }
      preview();
    }

    function switchMode(next) {
      mode = next;
      panel.querySelectorAll("[data-mode]").forEach(node => node.setAttribute("aria-pressed", String(node.dataset.mode === mode)));
      panel.querySelectorAll("[data-section]").forEach(node => {
        node.hidden = node.dataset.section !== mode;
        node.querySelectorAll("input,select").forEach(el => { el.disabled = node.hidden; });
      });
      if (mode === "use") field("unit").disabled = field("amount").disabled = Boolean(selected().reason);
      if (recent) panel.querySelector(".ledger-last-use").hidden = mode !== "use";
      submit.textContent = mode === "use" ? "确认领用" : separate ? "登记新批次" : "确认到货";
      preview();
      const input = field(mode === "use" ? "amount" : "arrived");
      if (!input.disabled && !matchMedia("(pointer: coarse)").matches) {
        input.focus({preventScroll:true});
        input.select();
      }
    }

    async function save(operation, fields, message) {
      if (inputs.disabled) return;
      inputs.disabled = true;
      errorBox.hidden = true;
      const key = JSON.stringify([operation, fields]);
      try {
        if (!tokenCache.has(key)) tokenCache.set(key, [...crypto.getRandomValues(new Uint32Array(4))].map(n => n.toString(16).padStart(8, "0")).join(""));
        await app.api("POST", path + operation, {revision: info.revision, operation_id: tokenCache.get(key), date: info.today, ...fields});
      } catch (error) {
        errorBox.querySelector("span").textContent = error.message;
        errorBox.hidden = false;
        inputs.disabled = false;
        return;
      }
      if (panel.isConnected && operation !== "quick-open") app.closeSheet();
      try {
        await app.refreshStockViews();
      } catch {
        app.toast("登记已保存，但列表刷新失败，请刷新台账后核对", true);
        if (panel.isConnected) app.closeSheet();
        return;
      }
      app.toast(message);
      if (operation === "quick-open" && panel.isConnected && $("#sheet").classList.contains("open")) {
        const previousValues = ["unit", "amount", "note"].map(name => [name, field(name).value]);
        await openUse(id, fields.bottle_id);
        for (const [name, value] of previousValues) {
          const input = $("#ledger-" + name);
          if (input) input.value = value;
        }
        $("#ledger-amount")?.dispatchEvent(new Event("input", {bubbles:true}));
      }
    }

    errorBox.querySelector("button").onclick = () => openUse(id, selected().id, mode);
    panel.querySelectorAll("[data-mode]").forEach(button => { button.onclick = () => switchMode(button.dataset.mode); });
    field("bottle").onchange = showBottle;
    field("reuse")?.addEventListener("click", reuse);
    field("open-now").onclick = async () => {
      const t = selected();
      const confirmed = await root.LabDialogs.ask({title:"登记今日开封？", accept:"确认开封",
        message:[info.name, bottleTitle(t)].filter(Boolean).join(" · "),
        details:`开封日期 ${info.today}${t.open_shelf_days != null ? `，开封后有效 ${t.open_shelf_days} 天` : ""}。库存数量保持不变。`});
      if (confirmed) await save("quick-open", {bottle_id:t.id}, "已登记今日开封");
    };
    field("reverse")?.addEventListener("click", async () => {
      const confirmed = await root.LabDialogs.ask({title:"撤销上次台账领用？", accept:"撤销并退回库存",
        message:info.name + " · " + previous, details:"本次领用将标记为已撤销，余量和状态恢复到领用前。"});
      if (confirmed) await save("quick-undo", {usage_id:recent.id}, "已撤销上次领用并退回库存");
    });
    form.addEventListener("input", preview);
    form.onsubmit = async event => {
      event.preventDefault();
      preview();
      if (inputs.disabled || submit.disabled) return;
      if (mode === "use") {
        const value = field("amount").valueAsNumber;
        const unit = field("unit").value;
        await save("quick-use", {bottle_id: selected().id, amount:value, unit, note:field("note").value.trim()},
          `已领用 ${info.name} ${amount(value, unit)}，可在「领用 / 到货」中撤销`);
      } else {
        const value = field("arrived").valueAsNumber;
        const unit = field("arrival-unit").value;
        await save("quick-arrival", {mode:arrival.mode, qty:value, unit, lot:field("arrival-lot").value.trim(),
          expiry_date:field("arrival-expiry").value, location:field("arrival-location").value.trim()},
          `${separate ? "已单独登记新批次" : "已入库"} ${info.name} ${amount(value, unit)}`);
      }
    };
    showBottle();
    switchMode(mode);
  }

  root.LabLedgerQuick = {match, number, actions, bottleHint, favorite, locate, openRestock, openSelection, sheetText, openUse,
    openArrival: id => openUse(id, 0, "arrival")};
})(globalThis);
