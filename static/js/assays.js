/* 四个新实验模块。每一步单独画表单，草稿留在本页，计算结果用服务端返回的图和表。 */
(function (root) {
  const memory = {};
  const FIRST = {
    elisa: "elisa_plate",
    bca: "bca_extract",
    wb: "wb_gel",
    animal_study: "animal_plan",
    cell_culture: "cell_log",
  };
  const STEPS = {
    elisa: [["elisa_plate", "孔板与标曲"], ["elisa_analysis", "定量分析"]],
    bca: [["bca_extract", "裂解派生"], ["bca_quant", "定量与配平"]],
    wb: [["wb_gel", "上样"], ["wb_blot", "抗体与曝光"], ["wb_quant", "灰度定量"]],
    animal_study: [["animal_plan", "给药方案"], ["animal_series", "纵表与曲线"]],
    cell_culture: [["cell_log", "处理与收获"]],
  };

  function bridge() { return root.LabBridge; }
  function esc(value) { return bridge().esc(value); }
  function workflow() { return bridge().state.project.workflows.find((item) => item.id === bridge().state.workflowId); }
  function bag() {
    const item = workflow();
    const key = String(item.id);
    if (!memory[key]) {
      memory[key] = {
        elisa: { analyte: "GLP-1", unit: "pg/mL", model: "linear", control: "", kitId: "", kitAmount: "", kitUnit: "μL", standardsText: "", blank: "", layoutText: "", signalsText: "", samplesText: "", result: null },
        bca: { used: "50", out: "200", lotIds: [], standardsText: "", samplesText: "", model: "linear", target: "20", finalUl: "20", fold: "5", result: null, balance: null },
        wb: { gel: "10%", note: "", lanesText: "", antibodies: [], images: "", control: "C", rowsText: "", result: null },
        animal: { reagentId: "", dose: "", route: "灌胃", schedule: "", amount: "", unit: "μL", rowsText: "", control: "C", result: null },
        cell: { reagentId: "", passage: "", density: "", note: "", samplesText: "" },
        export: null,
      };
    }
    return memory[key];
  }
  function field(id) { return document.getElementById(id); }
  function read(id, fallback) {
    const node = field(id);
    return node ? node.value : fallback;
  }
  function pairs(text, size) {
    return String(text || "").split(/\n/).map((line) => line.split(/[,，\t]/).map((item) => item.trim())).filter((row) => row.filter(Boolean).length >= size);
  }
  function wellKey(value) {
    const matched = String(value || "").trim().toUpperCase().match(/^([A-H])0*(\d{1,2})$/);
    return matched ? `${matched[1]}${Number(matched[2])}` : "";
  }
  function signalMap(text) {
    const map = {};
    pairs(text, 2).forEach((row) => {
      const well = wellKey(row[0]);
      if (well) map[well] = row[1];
    });
    return map;
  }
  function num(value) {
    if (value === null || value === undefined || value === "") return "";
    const number = Number(value);
    return Number.isFinite(number) ? String(Math.round(number * 10000) / 10000) : String(value);
  }
  function reagentsOf(categoryId) {
    const categories = bridge().state.options?.reagent_categories || [];
    return (bridge().state.reagents || []).filter((item) => categories.find((entry) => entry.label === item.category)?.id === categoryId);
  }
  function reagentOptions(selected) {
    return `<option value="">不指定</option>${(bridge().state.reagents || []).map((item) => `<option value="${item.id}" ${String(item.id) === String(selected || "") ? "selected" : ""}>${esc(item.name)}</option>`).join("")}`;
  }
  function categoryOptions(categoryId, selected) {
    return `<option value="">选择</option>${reagentsOf(categoryId).map((item) => `<option value="${item.id}" ${String(item.id) === String(selected || "") ? "selected" : ""}>${esc(item.name)}</option>`).join("")}`;
  }
  function unitOptions(selected) {
    const units = bridge().state.options?.quantity_units || ["μL", "mL", "g", "份"];
    return units.map((unit) => `<option ${unit === selected ? "selected" : ""}>${esc(unit)}</option>`).join("");
  }
  function today() { return bridge().today(); }

  function capture() {
    const data = bag();
    Object.assign(data.elisa, {
      analyte: read("elisa-analyte", data.elisa.analyte),
      unit: read("elisa-unit", data.elisa.unit),
      model: read("elisa-model", data.elisa.model),
      control: read("elisa-control", data.elisa.control),
      kitId: read("elisa-kit", data.elisa.kitId),
      kitAmount: read("elisa-kit-amount", data.elisa.kitAmount),
      kitUnit: read("elisa-kit-unit", data.elisa.kitUnit),
      standardsText: read("elisa-standards", data.elisa.standardsText),
      blank: read("elisa-blank", data.elisa.blank),
      layoutText: read("elisa-layout", data.elisa.layoutText),
      signalsText: read("elisa-signals", data.elisa.signalsText),
      samplesText: read("elisa-samples", data.elisa.samplesText),
    });
    data.bca.used = read("bca-used", data.bca.used);
    data.bca.out = read("bca-out", data.bca.out);
    if (document.querySelector("[data-protein-lot]")) {
      data.bca.lotIds = [...document.querySelectorAll("[data-protein-lot]:checked")].map((node) => Number(node.value));
    }
    Object.assign(data.bca, {
      standardsText: read("bca-standards", data.bca.standardsText),
      samplesText: read("bca-samples", data.bca.samplesText),
      model: read("bca-model", data.bca.model),
      target: read("wb-target", data.bca.target),
      finalUl: read("wb-final", data.bca.finalUl),
      fold: read("wb-fold", data.bca.fold),
    });
    data.wb.gel = read("wb-gel", data.wb.gel);
    data.wb.note = read("wb-note", data.wb.note);
    data.wb.lanesText = read("wb-lanes", data.wb.lanesText);
    data.wb.images = read("wb-images", data.wb.images);
    data.wb.control = read("wb-control", data.wb.control);
    data.wb.rowsText = read("wb-rows", data.wb.rowsText);
    if (document.querySelector("[data-wb-antibody]")) data.wb.antibodies = readAntibodies();
    Object.assign(data.animal, {
      reagentId: read("animal-reagent", data.animal.reagentId),
      dose: read("animal-dose", data.animal.dose),
      route: read("animal-route", data.animal.route),
      schedule: read("animal-schedule", data.animal.schedule),
      amount: read("animal-amount", data.animal.amount),
      unit: read("animal-unit", data.animal.unit),
      rowsText: read("animal-rows", data.animal.rowsText),
      control: read("animal-control", data.animal.control),
    });
    Object.assign(data.cell, {
      reagentId: read("cell-line", data.cell.reagentId),
      passage: read("cell-passage", data.cell.passage),
      density: read("cell-density", data.cell.density),
      note: read("cell-note", data.cell.note),
      samplesText: read("cell-samples", data.cell.samplesText),
    });
    data.step = bridge().state.step;
  }
  function readAntibodies() {
    return [...document.querySelectorAll("[data-wb-antibody]")].map((row) => ({
      reagent_id: row.querySelector("[data-ab-id]").value,
      dilution: row.querySelector("[data-ab-dil]").value,
      amount: row.querySelector("[data-ab-amount]").value,
      unit: row.querySelector("[data-ab-unit]").value,
      deduct: row.querySelector("[data-ab-deduct]").checked,
    }));
  }

  function render(item) {
    const data = bag();
    const steps = STEPS[item.kind] || STEPS.elisa;
    if (!steps.some(([id]) => id === bridge().state.step)) bridge().state.step = data.step || FIRST[item.kind];
    data.step = bridge().state.step;
    if (item.kind === "elisa" && data.step === "elisa_analysis" && !data.elisa.samplesText) {
      data.elisa.samplesText = composeElisaSamples(data.elisa);
    }
    const form = item.kind === "bca" ? bcaForm(data) : item.kind === "wb" ? wbForm(data) : item.kind === "animal_study" ? animalForm(data) : item.kind === "cell_culture" ? cellForm(data) : elisaForm(data);
    bridge().main().innerHTML = `<div class="page-head"><div><h1>${esc(titleOf(item.kind))}</h1><p class="lede">${esc(item.name)}</p></div>
      <button type="button" class="btn-danger" data-act="delete-workflow">删除这个流程</button></div>
      <div class="steps">${steps.map(([id, label]) => `<button type="button" data-act="assay-step" data-step="${id}" class="${data.step === id ? "active" : ""}">${label}</button>`).join("")}</div>
      <section class="card stack" id="assay-form">${form}</section>
      <div id="assay-result"></div>
      ${historyHtml(item)}`;
    if (window.pywebview?.api) document.querySelectorAll("[data-desktop-pick]").forEach((node) => { node.hidden = false; });
    field("assay-file")?.addEventListener("change", onFile);
    const saved = data.export;
    const showSaved = saved && (data.step.endsWith("analysis") || ["bca_quant", "wb_quant", "animal_series"].includes(data.step));
    if (showSaved) showResult(saved, false);
  }
  function titleOf(kind) {
    return { elisa: "ELISA / 生化比色", bca: "蛋白提取与 BCA", wb: "Western Blot", animal_study: "动物表型 / OGTT", cell_culture: "细胞培养" }[kind] || "实验";
  }
  function fileButton() {
    return `<label class="btn-secondary">导入 CSV / Excel<input id="assay-file" type="file" accept=".csv,.txt,.xlsx" hidden></label>`;
  }
  function elisaForm(data) {
    const plate = data.elisa;
    if (data.step === "elisa_analysis") {
      return `<p class="help">这一步使用上一步的标曲、孔位信号和样本布局。也可以直接改下面的样本行。</p>
        <div class="grid-3"><label>模型<select id="elisa-model"><option value="linear" ${plate.model === "linear" ? "selected" : ""}>线性</option><option value="4pl" ${plate.model === "4pl" ? "selected" : ""}>4PL</option></select></label>
        <label>对照组<input id="elisa-control" value="${esc(plate.control)}" placeholder="C"></label>
        <label>单位<input id="elisa-unit" value="${esc(plate.unit)}"></label></div>
        <label>样本，每行「名称,分组,信号,稀释」<textarea id="elisa-samples">${esc(plate.samplesText)}</textarea></label>
        <div class="row"><button type="button" class="btn" data-act="run-elisa">拟合并定量</button><button type="button" class="btn-secondary" data-act="save-assay" data-step="elisa_analysis">保存这次定量</button></div>`;
    }
    return `<div class="grid-3"><label>指标<input id="elisa-analyte" value="${esc(plate.analyte)}"></label><label>单位<input id="elisa-unit" value="${esc(plate.unit)}"></label>
      <label>模型<select id="elisa-model"><option value="linear" ${plate.model === "linear" ? "selected" : ""}>线性</option><option value="4pl" ${plate.model === "4pl" ? "selected" : ""}>4PL</option></select></label>
      <label>对照组<input id="elisa-control" value="${esc(plate.control)}" placeholder="C"></label>
      <label>试剂盒<select id="elisa-kit">${categoryOptions("kit", plate.kitId)}</select></label>
      <label>试剂用量<span class="qty-pair"><input id="elisa-kit-amount" type="number" min="0" step="any" value="${esc(plate.kitAmount)}"><select id="elisa-kit-unit">${unitOptions(plate.kitUnit)}</select></span></label></div>
      <label>标准品，每行「浓度,信号」<textarea id="elisa-standards">${esc(plate.standardsText)}</textarea></label>
      <label>空白信号，逗号分隔<input id="elisa-blank" value="${esc(plate.blank)}"></label>
      <label>样本布局，每行「名称,分组,孔号,稀释」<textarea id="elisa-layout">${esc(plate.layoutText)}</textarea></label>
      <label>孔位信号，每行「孔号,信号」。可粘贴，或导入酶标仪矩阵 / 两列表。<textarea id="elisa-signals">${esc(plate.signalsText)}</textarea></label>
      <div class="row">${fileButton()}<button type="button" class="btn-secondary" data-act="save-assay" data-step="elisa_plate">保存孔板</button><span class="help">8×12 矩阵或「孔,信号」「浓度,信号」两种表都能导入。</span></div>`;
  }
  function bcaForm(data) {
    const plate = data.bca;
    if (data.step === "bca_quant") {
      return `<label>拟合<select id="bca-model"><option value="linear" ${plate.model !== "quadratic" ? "selected" : ""}>线性</option><option value="quadratic" ${plate.model === "quadratic" ? "selected" : ""}>二次</option></select></label>
        <label>标准品，每行「浓度,OD」<textarea id="bca-standards">${esc(plate.standardsText)}</textarea></label>
        <label>样本，每行「批次号,OD,稀释」<textarea id="bca-samples">${esc(plate.samplesText)}</textarea></label>
        <div class="row">${fileButton()}</div>
        <div class="grid-3"><label>上样蛋白 μg<input id="wb-target" type="number" value="${esc(plate.target)}"></label><label>终体积 μL<input id="wb-final" type="number" value="${esc(plate.finalUl)}"></label><label>缓冲液倍数<input id="wb-fold" type="number" value="${esc(plate.fold)}"></label></div>
        <div class="row"><button type="button" class="btn" data-act="run-bca">计算浓度</button><button type="button" class="btn-secondary" data-act="write-bca">回填到批次</button><button type="button" class="btn-secondary" data-act="run-balance">配平</button><button type="button" class="btn-secondary" data-act="save-assay" data-step="bca_quant">保存</button></div>`;
    }
    const lots = (bridge().state.project.lots || []).filter((lot) => ["stock", "aliquot", "derived"].includes(lot.level));
    return `<p class="help">勾选材料后生成蛋白裂解液批次。若项目还没有短码 pr，会自动补上。</p>
      <div class="checks">${lots.map((lot) => `<label class="check"><input type="checkbox" data-protein-lot value="${lot.id}" ${plate.lotIds.includes(lot.id) ? "checked" : ""}>${esc(lot.lot_code)}</label>`).join("") || `<span class="help">还没有可派生的材料。</span>`}</div>
      <div class="grid-3"><label>每种取用 μL<input id="bca-used" type="number" value="${esc(plate.used)}"></label><label>得到 μL<input id="bca-out" type="number" value="${esc(plate.out)}"></label></div>
      <button type="button" class="btn" data-act="extract-protein">生成蛋白批次</button>`;
  }
  function wbForm(data) {
    const plate = data.wb;
    if (data.step === "wb_blot") {
      const rows = plate.antibodies.length ? plate.antibodies : [{ reagent_id: "", dilution: "1:1000", amount: "", unit: "μL", deduct: false }];
      return `<p class="help">抗体从台账的抗体分类里选。填了用量并勾选扣减时，保存这次记录会扣库存。</p>
        ${rows.map((row) => `<div class="grid-3 option-row" data-wb-antibody>
          <label>抗体<select data-ab-id>${categoryOptions("antibody", row.reagent_id)}</select></label>
          <label>稀释比<input data-ab-dil value="${esc(row.dilution || "1:1000")}"></label>
          <label>用量<span class="qty-pair"><input data-ab-amount type="number" min="0" step="any" value="${esc(row.amount || "")}"><select data-ab-unit>${unitOptions(row.unit || "μL")}</select></span></label>
          <label class="check"><input data-ab-deduct type="checkbox" ${row.deduct ? "checked" : ""}>扣减库存</label>
          <button type="button" class="btn-ghost small" data-act="remove-option">移除</button>
        </div>`).join("")}
        <button type="button" class="btn-ghost small" data-act="add-wb-antibody">再加一条抗体</button>
        <label>孵育与转膜备注<textarea id="wb-note">${esc(plate.note)}</textarea></label>
        <label>曝光图路径，每行一个<textarea id="wb-images">${esc(plate.images)}</textarea></label>
        <div class="row"><button type="button" class="btn-ghost" data-act="pick-blot-files" data-desktop-pick hidden>选择曝光图</button><button type="button" class="btn-secondary" data-act="save-assay" data-step="wb_blot">保存抗体与图片</button></div>`;
    }
    if (data.step === "wb_quant") {
      return `<label>对照组<input id="wb-control" value="${esc(plate.control)}"></label>
        <label>灰度，每行「泳道,分组,目的灰度,内参灰度」<textarea id="wb-rows">${esc(plate.rowsText)}</textarea></label>
        <div class="row"><button type="button" class="btn" data-act="run-wb">归一化并出图</button><button type="button" class="btn-secondary" data-act="save-assay" data-step="wb_quant">保存定量</button></div>`;
    }
    return `<div class="grid-2"><label>胶浓度<input id="wb-gel" value="${esc(plate.gel)}"></label></div>
      <p class="help">可以从本项目最近一次已保存的 BCA 配平导入泳道。灰度仍在第三步填写。</p>
      <div class="row"><button type="button" class="btn-secondary" data-act="import-bca-lanes">从最近 BCA 配平导入泳道</button></div>
      <label>泳道，每行「泳道,批次,分组,上样μL,浓度」<textarea id="wb-lanes">${esc(plate.lanesText)}</textarea></label>
      <button type="button" class="btn-secondary" data-act="save-assay" data-step="wb_gel">保存上样表</button>`;
  }
  function animalForm(data) {
    const plate = data.animal;
    if (data.step === "animal_series") {
      return `<label>对照组<input id="animal-control" value="${esc(plate.control)}"></label>
        <label>纵表，每行「个体,分组,时间,数值」<textarea id="animal-rows">${esc(plate.rowsText)}</textarea></label>
        <div class="row">${fileButton()}<button type="button" class="btn" data-act="run-animal">计算 AUC 并画曲线</button><button type="button" class="btn-secondary" data-act="save-assay" data-step="animal_series">保存曲线</button></div>`;
    }
    const dosing = reagentsOf("diet").concat(reagentsOf("exposure"), reagentsOf("small_molecule"));
    return `<div class="grid-2"><label>受试物<select id="animal-reagent"><option value="">不关联台账</option>${dosing.map((item) => `<option value="${item.id}" ${String(item.id) === String(plate.reagentId) ? "selected" : ""}>${esc(item.name)}</option>`).join("")}</select></label>
      <label>剂量<input id="animal-dose" value="${esc(plate.dose)}" placeholder="50 mg/kg"></label>
      <label>途径<select id="animal-route">${["灌胃", "腹腔", "尾静脉", "吸入"].map((item) => `<option ${item === plate.route ? "selected" : ""}>${item}</option>`).join("")}</select></label>
      <label>频次与周期<input id="animal-schedule" value="${esc(plate.schedule)}" placeholder="每天一次，12 周"></label>
      <label>用量<span class="qty-pair"><input id="animal-amount" type="number" min="0" step="any" value="${esc(plate.amount)}"><select id="animal-unit">${unitOptions(plate.unit)}</select></span></label></div>
      <p class="help">填了用量时，保存后面的曲线会按这支受试物扣库存。</p>
      <button type="button" class="btn-secondary" data-act="save-assay" data-step="animal_plan">保存给药方案</button>`;
  }
  function cellForm(data) {
    const plate = data.cell;
    return `<div class="grid-2"><label>细胞系<select id="cell-line">${categoryOptions("cell_line", plate.reagentId)}</select></label>
      <label>代次<input id="cell-passage" value="${esc(plate.passage)}"></label>
      <label>铺板密度<input id="cell-density" value="${esc(plate.density)}"></label></div>
      <label>处理<textarea id="cell-note">${esc(plate.note)}</textarea></label>
      <label>收获，每行「编号,分组短码」<textarea id="cell-samples">${esc(plate.samplesText)}</textarea></label>
      <div class="row"><button type="button" class="btn" data-act="harvest-cells">一键生成样本</button><button type="button" class="btn-secondary" data-act="save-assay" data-step="cell_log">保存这次处理</button></div>`;
  }

  function historyHtml(item) {
    const runs = (item.runs || []).filter((run) => run.step === bag().step);
    if (!runs.length) return "";
    return `<section class="card"><h2>已完成</h2><div class="sample-grid">${runs.map((run) => `<button type="button" class="sample-tile" data-act="open-assay-run" data-id="${run.id}"><em>${esc(run.run_date || "未填日期")}</em><strong>${esc(run.title || run.step)}</strong><span>${esc(run.step)}</span></button>`).join("")}</div></section>`;
  }
  function table(headers, rows) {
    if (!rows.length) return "";
    return `<div class="table-wrap"><table><thead><tr>${headers.map((header) => `<th>${esc(header)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }
  function plots(payload) {
    const images = [payload.plot_png, payload.bar_png].filter(Boolean);
    if (!images.length) return "";
    return `<div class="assay-plots">${images.map((image, index) => `<img class="analysis-plot" alt="${index ? "分组图" : "结果图"}" src="data:image/png;base64,${image}">`).join("")}</div>`;
  }
  function resultTables(payload) {
    const blocks = [];
    if (payload.summary) blocks.push(table(["样本", "分组", "n", "均值", "CV%", "标记"], payload.summary.map((row) => [row.sample || "", row.group || "", row.n ?? "", num(row.mean), num(row.cv), (row.flags || []).join("、")])));
    if (payload.rows && payload.rows.some((row) => row.signal_blanked != null || row.ratio != null || row.protein_ul != null)) {
      if (payload.rows.some((row) => row.protein_ul != null)) blocks.push(table(["批次", "浓度", "蛋白 μL", "缓冲液 μL", "补液 μL", "超量"], payload.rows.map((row) => [row.label || "", num(row.concentration), num(row.protein_ul), num(row.buffer_ul), num(row.diluent_ul), row.over ? "是" : ""])));
      else if (payload.rows.some((row) => row.ratio != null)) blocks.push(table(["泳道", "分组", "比值", "相对表达"], payload.rows.map((row) => [row.lane || "", row.group || "", num(row.ratio), num(row.fold)])));
      else blocks.push(table(["样本", "分组", "信号", "浓度", "标记"], payload.rows.map((row) => [row.sample || row.label || "", row.group || "", num(row.signal_blanked), num(row.concentration), row.flag || ""])));
    }
    if (payload.auc) blocks.push(table(["个体", "分组", "AUC"], payload.auc.map((row) => [row.subject || "", row.group || "", num(row.auc)])));
    if (payload.comparisons) blocks.push(table(["组别", "对照", "p", "BH", "星号"], payload.comparisons.map((row) => [row.group || "", row.control || "", num(row.p), num(row.p_adjusted), row.stars || ""])));
    return blocks.join("");
  }
  function exportButtons(payload, runId) {
    const run = runId ? ` data-run="${runId}"` : "";
    const buttons = [];
    if (payload.xlsx_base64) buttons.push(`<button type="button" class="btn-secondary" data-act="download-assay" data-kind="xlsx"${run}>下载 Excel</button>`);
    if (payload.plot_png) buttons.push(`<button type="button" class="btn-secondary" data-act="download-assay" data-kind="plot"${run}>下载 PNG</button>`);
    if (payload.bar_png) buttons.push(`<button type="button" class="btn-secondary" data-act="download-assay" data-kind="bar"${run}>下载柱图 PNG</button>`);
    if ((payload.rows || []).some((row) => row.protein_ul != null) || payload.balance) {
      buttons.push(`<button type="button" class="btn-secondary" data-act="print-balance"${run}>打印配平单</button>`);
      buttons.push(`<button type="button" class="btn-secondary" data-act="pdf-balance"${run}>配平 PDF</button>`);
    }
    return buttons.length ? `<div class="row">${buttons.join("")}</div>` : "";
  }
  function showResult(payload, remember = true) {
    const box = field("assay-result");
    if (!box) return;
    if (remember) bag().export = payload;
    const fit = payload.fit ? `<p class="help">模型 ${esc(payload.fit.model)} · R² ${num(payload.fit.r2)}</p>` : "";
    const previews = (payload.previews || []).map((item) => `<figure><img class="analysis-plot" alt="条带" src="${item.src}"><figcaption class="help">${esc(item.path)}</figcaption></figure>`).join("");
    box.innerHTML = `<section class="card stack">${fit}${exportButtons(payload)}${plots(payload)}${resultTables(payload)}${previews}</section>`;
  }
  function historySheet(run) {
    const payload = run.calc || {};
    bridge().openSheet(`<div class="sheet-head"><div><h2>${esc(run.run_date || "未填日期")} · ${esc(run.title || run.step)}</h2><p class="help">${esc(run.step)}</p></div><button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
      ${exportButtons(payload, run.id)}${plots(payload)}${resultTables(payload)}
      <div class="row" style="margin-top:14px"><button type="button" class="btn-danger" data-act="delete-run" data-id="${run.id}">删除这次记录</button></div>`);
  }

  function composeElisaSamples(plate) {
    const signals = signalMap(plate.signalsText);
    return pairs(plate.layoutText, 3).map((row) => {
      const signal = signals[wellKey(row[2])];
      return signal == null ? "" : [row[0], row[1], signal, row[3] || 1].join(",");
    }).filter(Boolean).join("\n");
  }
  function elisaPayload() {
    capture();
    const plate = bag().elisa;
    const standards = pairs(plate.standardsText, 2).map((row) => ({ concentration: Number(row[0]), signal: Number(row[1]) }));
    const samples = pairs(plate.samplesText || composeElisaSamples(plate), 3).map((row) => ({ sample: row[0], group: row[1], signal: Number(row[2]), dilution: Number(row[3] || 1) }));
    return {
      standards, samples,
      blank_signals: plate.blank.split(/[,，\s]+/).filter(Boolean).map(Number),
      model: plate.model, control: plate.control, unit: plate.unit,
    };
  }
  async function runElisa() {
    const payload = await bridge().api("POST", "/api/assays/elisa", elisaPayload());
    bag().elisa.result = payload;
    bag().export = payload;
    showResult(payload);
  }
  async function runBca() {
    capture();
    const plate = bag().bca;
    const payload = await bridge().api("POST", "/api/assays/bca", {
      standards: pairs(plate.standardsText, 2).map((row) => ({ concentration: Number(row[0]), signal: Number(row[1]) })),
      samples: pairs(plate.samplesText, 2).map((row) => ({ sample: row[0], label: row[0], group: "", signal: Number(row[1]), dilution: Number(row[2] || 1) })),
      model: plate.model,
    });
    plate.result = payload;
    bag().export = payload;
    showResult(payload);
  }
  async function writeBca() {
    capture();
    const lots = bridge().state.project.lots || [];
    const items = (bag().bca.result?.summary || []).map((row) => {
      const lot = lots.find((item) => item.lot_code === row.sample);
      return lot && row.mean != null ? { lot_id: lot.id, concentration: row.mean } : null;
    }).filter(Boolean);
    if (!items.length) throw new Error("没有能对上批次号的浓度");
    await bridge().api("POST", "/api/lots/concentrations", { items });
    await bridge().reloadProject();
    bridge().toast("浓度已回填到蛋白批次");
    render(workflow());
  }
  async function balance() {
    capture();
    const plate = bag().bca;
    const rows = (plate.result?.summary || []).filter((row) => row.mean != null).map((row) => ({ label: row.sample, concentration: row.mean }));
    if (!rows.length) throw new Error("先算出样本浓度");
    const payload = await bridge().api("POST", "/api/assays/balance", {
      rows, target_ug: Number(plate.target), final_ul: Number(plate.finalUl), buffer_fold: Number(plate.fold),
    });
    plate.balance = payload.rows;
    bag().export = payload;
    showResult(payload);
  }
  function withoutResult(module) {
    const copy = { ...module };
    delete copy.result;
    return copy;
  }
  function reagentUses(step) {
    const data = bag();
    const uses = [];
    if (step === "elisa_analysis" && data.elisa.kitId && data.elisa.kitAmount) {
      uses.push({ reagent_id: Number(data.elisa.kitId), amount: Number(data.elisa.kitAmount), unit: data.elisa.kitUnit });
    }
    if (step === "wb_blot") {
      data.wb.antibodies.filter((row) => row.deduct && row.reagent_id && row.amount).forEach((row) => {
        uses.push({ reagent_id: Number(row.reagent_id), amount: Number(row.amount), unit: row.unit || "μL" });
      });
    }
    if (step === "animal_series" && data.animal.reagentId && data.animal.amount) {
      uses.push({ reagent_id: Number(data.animal.reagentId), amount: Number(data.animal.amount), unit: data.animal.unit });
    }
    return uses;
  }
  function titleFor(step) {
    const data = bag();
    if (String(step).startsWith("elisa")) return data.elisa.analyte || "ELISA";
    if (String(step).startsWith("bca")) return "BCA";
    if (String(step).startsWith("wb")) return "Western";
    if (String(step).startsWith("animal")) return data.animal.dose || "动物实验";
    return data.cell.note || "细胞培养";
  }
  async function saveAssay(step) {
    capture();
    const data = bag();
    const current = step || bridge().state.step;
    const calc = { ...(data.export || {}) };
    delete calc.draft;
    calc.draft = {
      elisa: withoutResult(data.elisa),
      bca: withoutResult(data.bca),
      wb: withoutResult(data.wb),
      animal: withoutResult(data.animal),
      cell: withoutResult(data.cell),
    };
    if (data.bca.balance) calc.balance = data.bca.balance;
    const body = { step: current, title: titleFor(current), run_date: today(), calc };
    const uses = reagentUses(current);
    if (uses.length) body.reagents = uses;
    await bridge().api("POST", `/api/workflows/${workflow().id}/assay`, body);
    await bridge().reloadProject();
    bridge().toast("已保存");
    render(workflow());
  }
  async function extract() {
    capture();
    const plate = bag().bca;
    if (!plate.lotIds.length) throw new Error("先勾选要裂解的材料");
    const result = await bridge().api("POST", `/api/workflows/${workflow().id}/extract`, {
      lot_ids: plate.lotIds, used: plate.used, out_volume: plate.out,
    });
    await bridge().reloadProject();
    bridge().state.step = "bca_quant";
    bridge().toast(`已生成 ${result.created.length} 个蛋白批次`);
    render(workflow());
  }
  function importBcaLanes() {
    capture();
    const project = bridge().state.project;
    const runs = [];
    (project.workflows || []).forEach((item) => {
      if (item.kind !== "bca") return;
      (item.runs || []).forEach((run) => {
        if (run.calc?.balance?.length || run.calc?.summary?.length) runs.push(run);
      });
    });
    runs.sort((left, right) => right.id - left.id);
    const latest = runs[0];
    const source = latest?.calc?.balance || bag().bca.balance;
    if (!source?.length && !latest?.calc?.summary?.length) throw new Error("本项目还没有保存过的 BCA 配平或定量");
    const lots = project.lots || [];
    const lines = (source.length ? source : latest.calc.summary).map((row, index) => {
      const label = row.label || row.sample || "";
      const lot = lots.find((item) => item.lot_code === label);
      const sample = (project.samples || []).find((item) => item.id === lot?.sample_id);
      const volume = row.protein_ul != null ? num(row.protein_ul) : "";
      const concentration = row.concentration != null ? row.concentration : row.mean;
      return [index + 1, label, sample?.group_code || row.group || "", volume, num(concentration)].join(",");
    });
    bag().wb.lanesText = lines.join("\n");
    const gray = lines.map((line) => {
      const cells = line.split(",");
      return [cells[0], cells[2], "", ""].join(",");
    });
    if (!bag().wb.rowsText) bag().wb.rowsText = gray.join("\n");
    render(workflow());
    bridge().toast("已导入泳道");
  }
  async function runWb() {
    capture();
    const plate = bag().wb;
    const rows = pairs(plate.rowsText, 4).map((row) => ({ lane: row[0], group: row[1], target: Number(row[2]), reference: Number(row[3]) }));
    const payload = await bridge().api("POST", "/api/assays/wb", { rows, control: plate.control });
    payload.previews = [];
    for (const path of plate.images.split(/\n/).map((item) => item.trim()).filter(Boolean)) {
      try {
        const file = await bridge().api("POST", "/api/preview-image", { path });
        payload.previews.push({ path, src: `data:${file.mime};base64,${file.data}` });
      } catch (error) {
        bridge().toast(error.message, true);
      }
    }
    plate.result = payload;
    bag().export = payload;
    showResult(payload);
  }
  async function runAnimal() {
    capture();
    const plate = bag().animal;
    const rows = pairs(plate.rowsText, 4).map((row) => ({ subject: row[0], group: row[1], time: Number(row[2]), value: Number(row[3]) }));
    const payload = await bridge().api("POST", "/api/assays/animal", { rows, control: plate.control });
    plate.result = payload;
    bag().export = payload;
    showResult(payload);
  }
  async function harvest() {
    capture();
    const groups = Object.fromEntries((bridge().state.project.groups || []).map((group) => [group.code, group.id]));
    const samples = pairs(bag().cell.samplesText, 2).map((row) => ({
      code: row[0], group_id: groups[row[1]], note: bag().cell.note, amount: 1, unit: "份",
    }));
    if (samples.some((item) => !item.group_id)) throw new Error("分组短码要和项目里的一致");
    const result = await bridge().api("POST", `/api/projects/${bridge().state.project.project.id}/harvest`, {
      samples, material_name: "细胞沉淀", material_code: "c",
    });
    await saveAssay("cell_log");
    bridge().toast(`已生成 ${result.created.length} 个细胞样本`);
  }
  function linesOf(rows, map) {
    return rows.map(map).join("\n");
  }
  function applyParsed(parsed) {
    const data = bag();
    const step = bridge().state.step;
    if (step.startsWith("animal")) {
      if (parsed.format === "series") {
        data.animal.rowsText = linesOf(parsed.rows, (row) => [row.subject, row.group, row.time, row.value].join(","));
      } else if (parsed.format === "samples") {
        data.animal.rowsText = linesOf(parsed.samples, (row) => [row.sample, row.group || "", "", row.signal].join(","));
      } else throw new Error("动物表需要「个体,分组,时间,数值」");
    } else if (step.startsWith("bca")) {
      if (parsed.format === "standards") data.bca.standardsText = linesOf(parsed.standards, (row) => `${row.concentration},${row.signal}`);
      else if (parsed.format === "samples") data.bca.samplesText = linesOf(parsed.samples, (row) => [row.sample, row.signal, row.dilution || 1].join(","));
      else throw new Error("BCA 表需要「浓度,信号」或「批次,OD,稀释」");
    } else if (parsed.format === "standards") {
      data.elisa.standardsText = linesOf(parsed.standards, (row) => `${row.concentration},${row.signal}`);
    } else if (parsed.format === "wells" || parsed.format === "matrix") {
      data.elisa.signalsText = linesOf(parsed.signals, (row) => `${row.well},${row.signal}`);
    } else if (parsed.format === "samples") {
      data.elisa.samplesText = linesOf(parsed.samples, (row) => [row.sample, row.group || "", row.signal, row.dilution || 1].join(","));
      if (step === "elisa_plate") bridge().state.step = "elisa_analysis";
    } else throw new Error("没有识别出孔位、标曲或样本列");
    render(workflow());
  }
  async function onFile(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      capture();
      const body = {};
      if (/\.xlsx$/i.test(file.name)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = "";
        for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
        body.xlsx_base64 = btoa(binary);
      } else body.csv = await file.text();
      applyParsed(await bridge().api("POST", "/api/assays/parse-table", body));
      bridge().toast("已导入");
    } catch (error) {
      bridge().toast(error.message, true);
    }
  }
  function source(node) {
    const runId = Number(node?.dataset?.run || 0);
    if (runId) return workflow().runs.find((run) => run.id === runId)?.calc || {};
    return bag().export || {};
  }
  function bytesFromBase64(value) {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }
  function download(node) {
    const payload = source(node);
    const kind = node.dataset.kind;
    const name = workflow().name || "实验";
    if (kind === "xlsx") {
      if (!payload.xlsx_base64) throw new Error("这次没有 Excel");
      const blob = new Blob([bytesFromBase64(payload.xlsx_base64)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `${name}.xlsx`;
      link.click();
      URL.revokeObjectURL(link.href);
      return;
    }
    const image = kind === "bar" ? payload.bar_png : payload.plot_png;
    if (!image) throw new Error("这次没有图片");
    const blob = new Blob([bytesFromBase64(image)], { type: "image/png" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${name}${kind === "bar" ? "-柱图" : ""}.png`;
    link.click();
    URL.revokeObjectURL(link.href);
  }
  function balanceHtml(payload) {
    const rows = (payload.rows || []).some((row) => row.protein_ul != null) ? payload.rows : (payload.balance || []);
    if (!rows.length) throw new Error("没有配平结果");
    return `<h1>WB 上样配平</h1><p>${esc(workflow().name)} · ${esc(today())}</p><table><tr><th>批次</th><th>浓度</th><th>蛋白 μL</th><th>缓冲液 μL</th><th>补液 μL</th></tr>${rows.map((row) => `<tr><td>${esc(row.label || "")}</td><td>${esc(num(row.concentration))}</td><td>${esc(num(row.protein_ul))}</td><td>${esc(num(row.buffer_ul))}</td><td>${esc(num(row.diluent_ul))}</td></tr>`).join("")}</table>`;
  }
  function printBalance(node) {
    const rootNode = document.getElementById("print-root");
    rootNode.className = "";
    rootNode.innerHTML = balanceHtml(source(node));
    window.print();
  }
  async function pdfBalance(node) {
    const result = await bridge().api("POST", "/api/export-pdf", { name: `${workflow().name || "配平"}_上样配平`, orientation: "portrait", html: balanceHtml(source(node)) });
    bridge().toast(`配平单已保存到 ${result.folder}`);
  }
  function addImagePaths(paths) {
    capture();
    const current = bag().wb.images.split(/\n/).map((item) => item.trim()).filter(Boolean);
    (paths || []).forEach((path) => { if (path && !current.includes(path)) current.push(path); });
    bag().wb.images = current.join("\n");
    if (bridge().state.step !== "wb_blot") bridge().state.step = "wb_blot";
    render(workflow());
  }
  function addAntibody() {
    capture();
    bag().wb.antibodies = readAntibodies();
    bag().wb.antibodies.push({ reagent_id: "", dilution: "1:1000", amount: "", unit: "μL", deduct: false });
    render(workflow());
  }

  root.LabAssays = {
    render, runElisa, runBca, writeBca, balance, saveAssay, extract, runWb, runAnimal, harvest, importBcaLanes, download, printBalance, pdfBalance, addImagePaths,
    step(id) { capture(); bridge().state.step = id; render(workflow()); },
    openRun(id) {
      const run = workflow().runs.find((item) => item.id === id);
      if (run) historySheet(run);
    },
    addAntibody,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
