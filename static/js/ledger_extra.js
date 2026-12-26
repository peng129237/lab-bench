/* 试剂多瓶和台账导入导出。表单读取仍走原来的 namedItem。 */
(function (root) {
  function bridge() { return root.LabBridge; }
  function esc(value) { return bridge().esc(value); }

  function download(name, text, type) {
    const blob = new Blob([text], { type: type || "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  async function downloadTemplate() {
    const file = await bridge().api("GET", "/api/reagents/template");
    download(file.filename, "\ufeff" + file.csv);
  }

  async function exportLedger(format) {
    const file = await bridge().api("POST", "/api/reagents/export", { format: format || "csv" });
    if (file.csv) download(file.filename, "\ufeff" + file.csv);
    else {
      const bytes = Uint8Array.from(atob(file.xlsx_base64), (ch) => ch.charCodeAt(0));
      const blob = new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = file.filename;
      link.click();
      URL.revokeObjectURL(link.href);
    }
  }

  function paint(item) {
    const slot = document.getElementById("bottle-slot");
    if (!slot) return;
    const form = slot.closest("form");
    const stock = form.elements.namedItem("stock_qty");
    const unit = form.elements.namedItem("stock_unit");
    const expiry = form.elements.namedItem("expiry_date");
    stock.disabled = unit.disabled = expiry.disabled = false;
    form.dataset.stockSnapshot = item ? JSON.stringify([item.stock_qty, item.stock_unit, item.status, item.open_date, item.expiry_date]) : "";
    if (!item) {
      slot.innerHTML = `<p class="help">保存这支试剂之后，可以按批号再加瓶子。没加瓶子时，仍按上面的单行库存扣减。</p>`;
      return;
    }
    slot.innerHTML = `<div class="stack"><h3>瓶子 / 批号</h3><p class="help" id="bottle-help">按瓶管理后，库存由各在用瓶的余量合计，实验默认先扣最早到期的一瓶。</p><div id="bottle-list"><p class="help">正在读取…</p></div>
      <div class="grid-3">
        <label>批号<input id="bottle-lot"></label>
        <label>余量<input id="bottle-qty" type="number" min="0" step="any"></label>
        <label>单位<select id="bottle-unit">${(bridge().state.options?.quantity_units || ["μL", "mL", "g", "份"]).map((unit) => `<option ${unit === (item.stock_unit || "μL") ? "selected" : ""}>${esc(unit)}</option>`).join("")}</select></label>
        <label>有效期<input id="bottle-expiry" type="date"></label>
        <label>位置<input id="bottle-location" value="${esc(item.location || "")}"></label>
      </div>
      <button type="button" class="btn-secondary" data-act="add-bottle" disabled>添加新瓶/批</button></div>`;
    const list = slot.querySelector("#bottle-list");
    bridge().api("GET", `/api/reagents/${item.id}/bottles`).then((rows) => {
      if (!list.isConnected || bridge().state.reagentId !== item.id) return;
      stock.disabled = unit.disabled = rows.length > 0;
      expiry.disabled = rows.some(row => row.expiry_date && !["用完","报废"].includes(row.status));
      const add = slot.querySelector("[data-act=add-bottle]");
      add.disabled = false;
      if (!rows.length && item.stock_qty > 0) {
        add.textContent = "将现有库存登记为第一瓶";
        for (const [key, value] of [["qty",item.stock_qty],["lot",item.lot],["expiry",item.expiry_date]]) {
          const input = slot.querySelector("#bottle-" + key);
          if (!input.value) input.value = value ?? "";
        }
      }
      list.innerHTML = rows.length ? `<table><thead><tr><th>批号与位置</th><th>余量</th><th>有效期</th><th>状态</th><th></th></tr></thead><tbody>${rows.map((row) => `<tr><td>${esc(row.lot || "—")} · #${row.id}<div class="help">${esc(row.location)}</div></td><td class="num">${esc(root.LabLedgerQuick.number(row.qty))} ${esc(row.unit || "")}</td><td class="mono">${esc(row.expiry_date || "—")}</td><td>${esc(row.status || "")}<div class="help">${row.open_date ? `${esc(row.open_date)} 开封` : ""}</div></td><td><button type="button" class="btn-ghost small" data-act="delete-bottle" data-id="${row.id}">删除</button></td></tr>`).join("")}</tbody></table>` : `<p class="help">还没有分瓶。登记新到货时，使用台账中的「领用 / 到货」可保留原库存。</p>`;
    }).catch(error => { if (list.isConnected) list.textContent = error.message; });
  }

  async function refreshBottles(id, form) {
    await bridge().refreshStockViews();
    if (!form.isConnected || bridge().state.reagentId !== id) return;
    const item = bridge().state.reagents.find(entry => entry.id === id);
    if (!item) return;
    for (const name of ["stock_qty", "stock_unit", "expiry_date"]) form.elements.namedItem(name).value = item[name] ?? "";
    paint(item);
  }

  async function addBottle() {
    const id = bridge().state.reagentId;
    if (!id) throw new Error("先保存这支试剂");
    const form = document.getElementById("reagent-form");
    const item = bridge().state.reagents.find(entry => entry.id === id);
    const first = !document.querySelector("#bottle-list tbody");
    const fields = {
      lot: document.getElementById("bottle-lot").value,
      qty: document.getElementById("bottle-qty").value,
      unit: document.getElementById("bottle-unit").value,
      expiry_date: document.getElementById("bottle-expiry").value,
      location: document.getElementById("bottle-location").value,
    };
    if (first && item.stock_qty > 0) {
      if (!await root.LabDialogs.ask({
        title: "将现有库存登记为第一瓶？", accept: "登记第一瓶",
        message: `${item.name} 的库存将从 ${item.stock_qty} ${item.stock_unit || ""} 改为 ${fields.qty || 0} ${fields.unit}。`,
        details: "此处直接设置现有库存。要在原有库存上增加一瓶，请取消并使用台账中的「领用 / 到货」。"
      })) return;
      Object.assign(fields, {open_date:item.open_date, open_shelf_days:item.open_shelf_days, status:item.status});
    }
    await bridge().api("POST", `/api/reagents/${id}/bottles`, {...fields, expected_stock:JSON.parse(form.dataset.stockSnapshot)});
    await refreshBottles(id, form);
    bridge().toast("已添加瓶子，库存已按各瓶合计");
  }

  async function deleteBottle(bottleId) {
    const form = document.getElementById("reagent-form");
    const id = bridge().state.reagentId;
    if (!await root.LabDialogs.ask({
      title: "删除这一瓶？", message: "删除后将重新计算这支试剂的合计库存。",
      accept: "删除", destructive: true
    })) return;
    await bridge().api("DELETE", `/api/bottles/${bottleId}`);
    await refreshBottles(id, form);
    bridge().toast("已删除瓶子");
  }

  function openImport() {
    const html = `<div class="sheet-head"><div><h2>批量导入试剂</h2><p class="help">先下载模板。CSV 或 Excel 都可以，上传后先看校验，再入库。</p></div><button type="button" class="icon-close" data-act="close-sheet">×</button></div>
      <input id="ledger-import-file" type="file" accept=".csv,.txt,.xlsx">
      <div id="ledger-import-preview"><p class="help">还没有选择文件。</p></div>
      <button type="button" class="btn" data-act="ledger-import-commit" disabled id="ledger-import-go">入库</button>`;
    bridge().openSheet(html);
    document.getElementById("ledger-import-file").addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      const preview = document.getElementById("ledger-import-preview");
      try {
        let body;
        if (/\.xlsx$/i.test(file.name)) {
          const bytes = new Uint8Array(await file.arrayBuffer());
          let binary = "";
          for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
          body = { xlsx_base64: btoa(binary), commit: false };
        } else {
          body = { csv: await file.text(), commit: false };
        }
        root.LabLedger._importBody = body;
        const result = await bridge().api("POST", "/api/reagents/import", body);
        const bad = result.rows.filter((row) => row.errors.length);
        preview.innerHTML = `<p class="help">${result.rows.length} 行，${bad.length} 行需要修改。</p><ul>${result.rows.map((row) => `<li>第 ${row.line} 行 ${esc(row.name || "未命名")}${row.errors.length ? "：" + esc(row.errors.join("；")) : "：可以入库"}</li>`).join("")}</ul>`;
        document.getElementById("ledger-import-go").disabled = bad.length > 0 || !result.rows.length;
      } catch (error) {
        preview.innerHTML = `<p class="help">${esc(error.message)}</p>`;
      }
    });
  }

  async function commitImport() {
    const body = root.LabLedger._importBody;
    if (!body) throw new Error("先选择文件");
    const result = await bridge().api("POST", "/api/reagents/import", { ...body, commit: true });
    const data = await bridge().api("GET", "/api/bootstrap");
    bridge().state.reagents = data.reagents;
    bridge().closeSheet();
    if (bridge().state.view === "ledger") bridge().show();
    bridge().toast(`已入库 ${result.created.length} 条`);
  }

  root.LabLedger = { paint, downloadTemplate, exportLedger, openImport, commitImport, addBottle, deleteBottle };
})(typeof globalThis !== "undefined" ? globalThis : this);
