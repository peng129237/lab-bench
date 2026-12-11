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
    if (!item) {
      slot.innerHTML = `<p class="help">保存这支试剂之后，可以按批号再加瓶子。没加瓶子时，仍按上面的单行库存扣减。</p>`;
      return;
    }
    slot.innerHTML = `<div class="stack"><h3>瓶子 / 批号</h3><p class="help">加上第一瓶之后，库存改为各在用瓶余量之和，扣减默认先用最早到期的一瓶。</p><div id="bottle-list"><p class="help">正在读取…</p></div>
      <div class="grid-3">
        <label>批号<input id="bottle-lot"></label>
        <label>余量<input id="bottle-qty" type="number" min="0" step="any" value="${esc(item.stock_qty ?? "")}"></label>
        <label>单位<select id="bottle-unit">${(bridge().state.options?.quantity_units || ["μL", "mL", "g", "份"]).map((unit) => `<option ${unit === (item.stock_unit || "μL") ? "selected" : ""}>${esc(unit)}</option>`).join("")}</select></label>
        <label>有效期<input id="bottle-expiry" type="date"></label>
        <label>位置<input id="bottle-location" value="${esc(item.location || "")}"></label>
      </div>
      <button type="button" class="btn-secondary" data-act="add-bottle">添加新瓶/批</button></div>`;
    bridge().api("GET", `/api/reagents/${item.id}/bottles`).then((rows) => {
      const list = document.getElementById("bottle-list");
      if (!list) return;
      list.innerHTML = rows.length ? `<table><thead><tr><th>批号</th><th>余量</th><th>有效期</th><th>状态</th><th></th></tr></thead><tbody>${rows.map((row) => `<tr><td class="mono">${esc(row.lot || "—")}</td><td class="num">${esc(row.qty ?? "—")} ${esc(row.unit || "")}</td><td class="mono">${esc(row.expiry_date || "—")}</td><td>${esc(row.status || "")}</td><td><button type="button" class="btn-ghost small" data-act="delete-bottle" data-id="${row.id}">删除</button></td></tr>`).join("")}</tbody></table>` : `<p class="help">还没有单独的瓶子。</p>`;
    }).catch((error) => bridge().toast(error.message, true));
  }

  async function addBottle() {
    const id = bridge().state.reagentId;
    if (!id) throw new Error("先保存这支试剂");
    await bridge().api("POST", `/api/reagents/${id}/bottles`, {
      lot: document.getElementById("bottle-lot").value,
      qty: document.getElementById("bottle-qty").value,
      unit: document.getElementById("bottle-unit").value,
      expiry_date: document.getElementById("bottle-expiry").value,
      location: document.getElementById("bottle-location").value,
    });
    await bridge().api("GET", "/api/bootstrap").then((data) => { bridge().state.reagents = data.reagents; });
    const item = bridge().state.reagents.find((entry) => entry.id === id);
    paint(item);
    if (document.getElementById("ledger-body")) window.renderLedgerRows?.();
    bridge().toast("已添加瓶子，库存已按各瓶合计");
  }

  async function deleteBottle(bottleId) {
    if (!confirm("删除这一瓶？合计库存会跟着变。")) return;
    await bridge().api("DELETE", `/api/bottles/${bottleId}`);
    const data = await bridge().api("GET", "/api/bootstrap");
    bridge().state.reagents = data.reagents;
    paint(bridge().state.reagents.find((entry) => entry.id === bridge().state.reagentId));
    bridge().toast("已删除瓶子");
  }

  function openImport() {
    const html = `<div class="sheet-head"><div><h2>批量导入试剂</h2><p class="help">先下载模板。CSV 或 Excel 都可以，上传后先看校验，再入库。</p></div><button type="button" class="icon-close" data-act="close-sheet">×</button></div>
      <input id="ledger-import-file" type="file" accept=".csv,.txt,.xlsx">
      <div id="ledger-import-preview"><p class="help">还没有选择文件。</p></div>
      <button type="button" class="btn" data-act="ledger-import-commit" disabled id="ledger-import-go">入库</button>`;
    document.getElementById("sheet-body").innerHTML = html;
    const sheet = document.getElementById("sheet");
    sheet.hidden = false;
    requestAnimationFrame(() => sheet.classList.add("open"));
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
    document.getElementById("sheet").classList.remove("open");
    document.getElementById("sheet").hidden = true;
    if (bridge().state.view === "ledger") bridge().show();
    bridge().toast(`已入库 ${result.created.length} 条`);
  }

  root.LabLedger = { paint, downloadTemplate, exportLedger, openImport, commitImport, addBottle, deleteBottle };
})(typeof globalThis !== "undefined" ? globalThis : this);
