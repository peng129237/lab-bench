/* 冻存盒网格、样本清单导入、冻存管标签。 */
(function (root) {
  const state = { boxId: null, lots: {} };

  function bridge() { return root.LabBridge; }
  function esc(value) { return bridge().esc(value); }

  function download(name, text) {
    const blob = new Blob(["\ufeff" + text], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  async function render() {
    const boxes = await bridge().api("GET", "/api/boxes");
    if (state.boxId) {
      await renderBox(state.boxId);
      return;
    }
    const groups = {};
    boxes.forEach((box) => {
      const key = box.temp || box.freezer || "未分组";
      groups[key] = groups[key] || [];
      groups[key].push(box);
    });
    const cards = Object.keys(groups).map((key) => `<section class="stack"><h2>${esc(key)}</h2><div class="cards">${groups[key].map((box) => {
      const ratio = box.capacity ? Math.round(100 * box.occupied / box.capacity) : 0;
      return `<button type="button" class="card project-card" data-act="open-box" data-id="${box.id}"><strong>${esc(box.name)}</strong><span class="help">${esc([box.freezer, box.shelf, box.rack].filter(Boolean).join(" / ") || "未填位置")} · ${box.rows}×${box.cols}</span><span class="help">已占 ${box.occupied}/${box.capacity}</span><span class="meter"><i style="width:${ratio}%"></i></span></button>`;
    }).join("")}</div></section>`).join("");
    bridge().main().innerHTML = `<div class="page-head"><div><h1>冻存盒位置</h1><p class="lede">点开盒子后，空位可以选择未定位批次放入，已占孔位先看详情再移出。</p></div>
      <button type="button" class="btn" data-act="new-box">新建冻存盒</button></div>
      ${cards || `<section class="card"><p class="help">还没有冻存盒。</p></section>`}`;
  }

  async function renderBox(id) {
    const box = await bridge().api("GET", `/api/boxes/${id}`);
    state.boxId = box.id;
    state.lots = {};
    (box.lots || []).forEach((lot) => { state.lots[lot.id] = lot; });
    let cells = `<div class="box-grid" style="grid-template-columns:28px repeat(${box.cols}, minmax(28px, 1fr))"><span></span>${Array.from({ length: box.cols }, (_, index) => `<span class="colno">${index + 1}</span>`).join("")}`;
    for (let row = 0; row < box.rows; row += 1) {
      const letter = String.fromCharCode(65 + row);
      cells += `<span class="rowno">${letter}</span>`;
      for (let col = 1; col <= box.cols; col += 1) {
        const pos = `${letter}${col}`;
        const lot = (box.lots || []).find((item) => item.box_pos === pos);
        cells += lot
          ? `<button type="button" class="box-cell filled" data-act="show-box-lot" data-id="${lot.id}" title="${esc(lot.sample_code || lot.lot_code)}">${esc(lot.sample_code || lot.lot_code)}</button>`
          : `<button type="button" class="box-cell" data-act="pick-box-pos" data-pos="${pos}" title="放入 ${pos}">${pos}</button>`;
      }
    }
    cells += `</div>`;
    bridge().main().innerHTML = `<div class="page-head"><div><button type="button" class="btn-ghost small" data-act="close-box">返回冻存盒</button><h1>${esc(box.name)}</h1><p class="lede">${esc(box.temp || "")} ${esc(box.freezer || "")} · 已占 ${box.occupied}/${box.capacity}</p></div></div>
      <section class="card stack">${cells}<p class="help">点空位选择未定位批次，放进这个孔。点已占孔位先看样本，再决定是否移出。</p></section>`;
  }

  function openForm() {
    bridge().openSheet(`<div class="sheet-head"><div><h2>新建冻存盒</h2></div><button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
      <form class="stack" id="box-form"><div class="grid-2"><label>名称<input name="name" placeholder="血清盒1"></label><label>温度<input name="temp" placeholder="-80℃"></label><label>冰箱<input name="freezer" placeholder="1号冰箱"></label><label>层架<input name="shelf" placeholder="A架"></label><label>行<input name="rows" type="number" value="9"></label><label>列<input name="cols" type="number" value="9"></label></div>
      <button type="button" class="btn" data-act="save-box">建立</button></form>`);
  }

  async function save() {
    const form = document.getElementById("box-form");
    const data = Object.fromEntries(new FormData(form).entries());
    await bridge().api("POST", "/api/boxes", data);
    bridge().closeSheet();
    state.boxId = null;
    await render();
    bridge().toast("冻存盒已建立");
  }

  function showLot(id) {
    const lot = state.lots[id];
    if (!lot) return;
    const bits = [
      ["样本", lot.sample_code],
      ["批次", lot.lot_code],
      ["项目", lot.project_title],
      ["材料", lot.material_name],
      ["分组", [lot.group_code, lot.group_name].filter(Boolean).join(" ")],
      ["孔位", lot.box_pos],
      ["状态", lot.status],
      ["剩余", lot.remaining_ul != null ? `${lot.remaining_ul} ${lot.unit || ""}` : ""],
      ["浓度", lot.concentration],
      ["位置", lot.location],
      ["入库", lot.received_date],
    ].filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== "");
    bridge().openSheet(`<div class="sheet-head"><div><h2>${esc(lot.sample_code || lot.lot_code)}</h2><p class="help">${esc(lot.box_pos || "")}</p></div><button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
      ${bits.map(([label, value]) => `<p><strong>${esc(label)}</strong> ${esc(value)}</p>`).join("")}
      <div class="row" style="margin-top:14px"><button type="button" class="btn-danger" data-act="clear-box-lot" data-id="${lot.id}">移出冻存盒</button></div>`);
  }

  async function pickWell(pos) {
    const lots = await bridge().api("GET", "/api/lots/unboxed");
    const rows = lots.length
      ? lots.map((lot) => `<button type="button" class="dash-row" data-act="place-box-lot" data-id="${lot.id}" data-pos="${esc(pos)}"><strong>${esc(lot.lot_code)}</strong><span>${esc([lot.sample_code, lot.material_name, lot.project_title].filter(Boolean).join(" · "))}</span></button>`).join("")
      : `<p class="help">没有未放入冻存盒的在库批次。</p>`;
    bridge().openSheet(`<div class="sheet-head"><div><h2>放入 ${esc(pos)}</h2><p class="help">选择一个还没有孔位的批次。</p></div><button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>${rows}`);
  }

  async function placeAt(lotId, pos) {
    await bridge().api("POST", `/api/boxes/${state.boxId}/place`, { lot_ids: [Number(lotId)], at: pos });
    bridge().closeSheet();
    await renderBox(state.boxId);
    bridge().toast(`已放入 ${pos}`);
  }

  async function downloadTemplate() {
    const projectId = bridge().state.project?.project?.id;
    if (!projectId) throw new Error("先打开项目");
    const file = await bridge().api("GET", `/api/projects/${projectId}/sample-template`);
    download(file.filename, file.csv);
  }

  async function importFile(file, boxId) {
    const projectId = bridge().state.project?.project?.id;
    if (!projectId) throw new Error("先打开项目");
    const result = await bridge().api("POST", `/api/projects/${projectId}/sample-import`, { csv: await file.text(), box_id: boxId || null });
    await bridge().openProject(projectId, "samples");
    bridge().toast(`已入库 ${result.count} 条${result.placed?.length ? "，并写入冻存盒" : ""}`);
  }

  function fillBoxSelect(id, boxes) {
    const select = document.getElementById(id);
    if (!select) return;
    const current = select.value;
    select.innerHTML = `<option value="">不放</option>${boxes.map((box) => `<option value="${box.id}">${esc(box.name)}（空 ${box.capacity - box.occupied}）</option>`).join("")}`;
    if (current) select.value = current;
  }

  function mount() {
    const slot = document.getElementById("sample-import-slot");
    if (!slot || !bridge().state.project) return;
    slot.innerHTML = `<h2>样本清单</h2><p class="help">下载模板后填写编号、分组短码、材料短码和量。可以选择冻存盒，从空位连续排入。</p>
      <div class="row"><button type="button" class="btn-secondary" data-act="sample-template">下载样本模板</button>
      <label class="btn-secondary">导入 CSV<input id="sample-import-file" type="file" accept=".csv,.txt" hidden></label>
      <label>放入冻存盒<select id="sample-import-box"><option value="">不放</option></select></label></div>`;
    bridge().api("GET", "/api/boxes").then((boxes) => {
      fillBoxSelect("sample-import-box", boxes);
      fillBoxSelect("batch-box", boxes);
    }).catch(() => {});
    document.getElementById("sample-import-file")?.addEventListener("change", (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      const boxId = document.getElementById("sample-import-box")?.value;
      importFile(file, boxId).catch((error) => bridge().toast(error.message, true));
    });
  }

  function stockLotIds() {
    return (bridge().state.project?.lots || []).filter((lot) => (lot.status || "在库") === "在库").map((lot) => lot.id);
  }
  async function labelHtml() {
    const ids = stockLotIds();
    if (!ids.length) throw new Error("没有在库的批次");
    const file = await bridge().api("POST", "/api/labels", { lot_ids: ids });
    return file.html;
  }
  async function printLabels() {
    const rootNode = document.getElementById("print-root");
    rootNode.className = "";
    rootNode.innerHTML = await labelHtml();
    window.print();
  }
  async function pdfLabels() {
    const html = await labelHtml();
    const project = bridge().state.project?.project?.title || "冻存管";
    const result = await bridge().api("POST", "/api/export-pdf", { name: `${project}_冻存管标签`, orientation: "portrait", html });
    bridge().toast(`标签已保存到 ${result.folder}`);
  }

  root.LabBoxes = {
    render,
    open(id) { state.boxId = Number(id); return renderBox(state.boxId); },
    close() { state.boxId = null; return render(); },
    refresh() { return state.boxId ? renderBox(state.boxId) : render(); },
    openForm,
    save,
    showLot,
    pickWell,
    placeAt,
  };
  root.LabSamples = { mount, downloadTemplate, importFile, printLabels, pdfLabels };
})(typeof globalThis !== "undefined" ? globalThis : this);
