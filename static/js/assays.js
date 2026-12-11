/* ELISA 与 BCA。计算在服务端完成，页面只负责录入和展示。 */
(function (root) {
  const draft = {};

  function bridge() { return root.LabBridge; }
  function esc(value) { return bridge().esc(value); }
  function workflow() { return bridge().state.project.workflows.find((item) => item.id === bridge().state.workflowId); }

  function shell(title, steps, body) {
    const current = bridge().state.step || steps[0][0];
    bridge().main().innerHTML = `<div class="page-head"><div><h1>${esc(title)}</h1><p class="lede">${esc(workflow().name)}</p></div></div>
      <div class="steps">${steps.map(([id, label]) => `<button type="button" data-act="assay-step" data-step="${id}" class="${current === id ? "active" : ""}">${label}</button>`).join("")}</div>
      <section class="card stack">${body}</section><div id="assay-result"></div>`;
  }

  function render(item) {
    bridge().state.step = bridge().state.step || (item.kind === "bca" ? "bca_extract" : "elisa_plate");
    if (item.kind === "bca") renderBca();
    else if (item.kind === "wb") renderWb();
    else if (item.kind === "animal_study") renderAnimal();
    else if (item.kind === "cell_culture") renderCell();
    else renderElisa();
  }

  function renderElisa() {
    shell("ELISA / 生化比色", [["elisa_plate", "孔板与标曲"], ["elisa_analysis", "定量"]], `
      <div class="grid-3"><label>指标<input id="elisa-analyte" value="GLP-1"></label><label>单位<input id="elisa-unit" value="pg/mL"></label>
      <label>模型<select id="elisa-model"><option value="linear">线性</option><option value="4pl">4PL</option></select></label>
      <label>对照组<input id="elisa-control" placeholder="C"></label></div>
      <label>标准品，每行「浓度,信号」<textarea id="elisa-standards" placeholder="0,0.08&#10;10,0.4&#10;50,1.2"></textarea></label>
      <label>空白信号，逗号分隔<input id="elisa-blank" placeholder="0.05,0.06"></label>
      <label>样本，每行「名称,分组,信号,稀释」<textarea id="elisa-samples" placeholder="A1,C,0.4,2"></textarea></label>
      <div class="row"><button type="button" class="btn" data-act="run-elisa">拟合并定量</button><button type="button" class="btn-secondary" data-act="save-assay" data-step="elisa_analysis">保存这次定量</button></div>`);
  }

  function renderBca() {
    const lots = (bridge().state.project.lots || []).filter((lot) => ["stock", "aliquot", "derived"].includes(lot.level));
    shell("蛋白提取与 BCA", [["bca_extract", "裂解派生"], ["bca_quant", "定量与配平"]], `
      <h2>派生蛋白裂解液</h2>
      <div class="checks">${lots.map((lot) => `<label class="check"><input type="checkbox" data-protein-lot value="${lot.id}">${esc(lot.lot_code)}</label>`).join("") || `<span class="help">这个项目还没有可派生的材料。</span>`}</div>
      <div class="grid-3"><label>每种取用<input id="bca-used" type="number" value="50"></label><label>得到 μL<input id="bca-out" type="number" value="200"></label></div>
      <button type="button" class="btn" data-act="extract-protein">生成蛋白批次</button>
      <h2>BCA 定量</h2>
      <label>标准品，每行「浓度,OD」<textarea id="bca-standards" placeholder="0,0.1&#10;0.5,0.4&#10;1,0.7&#10;2,1.2"></textarea></label>
      <label>样本，每行「批次号,OD,稀释」<textarea id="bca-samples"></textarea></label>
      <div class="grid-3"><label>上样蛋白 μg<input id="wb-target" type="number" value="20"></label><label>终体积 μL<input id="wb-final" type="number" value="20"></label><label>缓冲液倍数<input id="wb-fold" type="number" value="5"></label></div>
      <div class="row"><button type="button" class="btn" data-act="run-bca">计算浓度</button><button type="button" class="btn-secondary" data-act="write-bca">回填到批次</button><button type="button" class="btn-secondary" data-act="run-balance">配平</button></div>`);
  }

  function renderWb() {
    shell("Western Blot", [["wb_gel", "上样"], ["wb_blot", "抗体"], ["wb_quant", "灰度"]], `
      <label>抗体，每行「靶标,货号或名称,稀释比」<textarea id="wb-antibodies" placeholder="DPP4,ab123,1:1000"></textarea></label>
      <label>灰度，每行「泳道,分组,目的灰度,内参灰度」<textarea id="wb-rows" placeholder="1,C,1200,800&#10;2,T,2400,820"></textarea></label>
      <label>对照组<input id="wb-control" value="C"></label>
      <label>曝光图路径，每行一个<input id="wb-images" placeholder="D:\\blots\\dpp4.png"></label>
      <button type="button" class="btn" data-act="run-wb">归一化并出图</button>`);
  }

  function renderAnimal() {
    shell("动物表型 / OGTT", [["animal_plan", "给药"], ["animal_series", "曲线"]], `
      <label>受试物 / 剂量 / 途径<input id="animal-dose" placeholder="TiO2 50 mg/kg 灌胃"></label>
      <label>纵表，每行「个体,分组,时间,数值」<textarea id="animal-rows" placeholder="M1,C,0,5.2&#10;M1,C,30,8.1&#10;M1,C,120,5.4"></textarea></label>
      <label>对照组<input id="animal-control" value="C"></label>
      <button type="button" class="btn" data-act="run-animal">计算 AUC 并画曲线</button>`);
  }

  function renderCell() {
    const lines = (bridge().state.project.groups || []).map((group) => `<option value="${group.id}">${esc(group.code)} ${esc(group.name)}</option>`).join("");
    shell("细胞培养", [["cell_log", "处理与收获"]], `
      <label>细胞系 / 处理<input id="cell-note" placeholder="HepG2，10 μM，24 h"></label>
      <label>收获编号，每行「编号,分组短码」<textarea id="cell-samples" placeholder="C1,C"></textarea></label>
      <p class="help">分组用短码。会生成细胞沉淀批次，材料短码 c。</p>
      <button type="button" class="btn" data-act="harvest-cells">一键生成样本</button>
      <select id="cell-groups" hidden>${lines}</select>`);
  }

  function pairs(text, size) {
    return String(text || "").split(/\n/).map((line) => line.split(/[,，\t]/).map((item) => item.trim())).filter((row) => row.filter(Boolean).length >= size);
  }

  function showResult(payload) {
    const box = document.getElementById("assay-result");
    if (!box) return;
    draft.last = payload;
    const fit = payload.fit ? `<p class="help">模型 ${esc(payload.fit.model)} · R² ${Number(payload.fit.r2).toFixed(4)}</p>` : "";
    const rows = (payload.summary || payload.rows || payload.auc || []).slice(0, 12).map((row) => `<li>${esc(row.sample || row.subject || row.lane || row.label || "")} ${esc(row.group || "")} ${row.mean ?? row.concentration ?? row.auc ?? row.fold ?? ""}</li>`).join("");
    const image = payload.plot_png ? `<img class="analysis-plot" alt="结果图" src="data:image/png;base64,${payload.plot_png}">` : "";
    const previews = (payload.previews || []).map((item) => `<figure><img class="analysis-plot" alt="条带" src="${item.src}"><figcaption class="help">${esc(item.path)}</figcaption></figure>`).join("");
    box.innerHTML = `<section class="card stack">${fit}<ul>${rows}</ul>${image}${previews}</section>`;
  }

  async function runElisa() {
    const standards = pairs(document.getElementById("elisa-standards").value, 2).map((row) => ({ concentration: Number(row[0]), signal: Number(row[1]) }));
    const samples = pairs(document.getElementById("elisa-samples").value, 3).map((row) => ({ sample: row[0], group: row[1], signal: Number(row[2]), dilution: Number(row[3] || 1) }));
    const blank = document.getElementById("elisa-blank").value.split(/[,，\s]+/).filter(Boolean).map(Number);
    const payload = await bridge().api("POST", "/api/assays/elisa", {
      standards, samples, blank_signals: blank,
      model: document.getElementById("elisa-model").value,
      control: document.getElementById("elisa-control").value,
      unit: document.getElementById("elisa-unit").value,
    });
    showResult(payload);
  }

  async function runBca() {
    const standards = pairs(document.getElementById("bca-standards").value, 2).map((row) => ({ concentration: Number(row[0]), signal: Number(row[1]) }));
    const samples = pairs(document.getElementById("bca-samples").value, 2).map((row) => ({ sample: row[0], label: row[0], group: "", signal: Number(row[1]), dilution: Number(row[2] || 1) }));
    const payload = await bridge().api("POST", "/api/assays/bca", { standards, samples, model: "linear" });
    draft.bca = payload;
    showResult(payload);
  }

  async function writeBca() {
    const lots = bridge().state.project.lots || [];
    const items = (draft.bca?.summary || []).map((row) => {
      const lot = lots.find((item) => item.lot_code === row.sample);
      return lot && row.mean != null ? { lot_id: lot.id, concentration: row.mean } : null;
    }).filter(Boolean);
    if (!items.length) throw new Error("没有能对上批次号的浓度");
    await bridge().api("POST", "/api/lots/concentrations", { items });
    await bridge().openProject(bridge().state.project.project.id, "studies");
    bridge().toast("浓度已回填到蛋白批次");
  }

  async function balance() {
    const rows = (draft.bca?.summary || []).filter((row) => row.mean != null).map((row) => ({ label: row.sample, concentration: row.mean }));
    const payload = await bridge().api("POST", "/api/assays/balance", {
      rows,
      target_ug: Number(document.getElementById("wb-target").value),
      final_ul: Number(document.getElementById("wb-final").value),
      buffer_fold: Number(document.getElementById("wb-fold").value),
    });
    const box = document.getElementById("assay-result");
    box.innerHTML = `<section class="card"><table><thead><tr><th>批次</th><th>蛋白 μL</th><th>缓冲液 μL</th><th>补液 μL</th></tr></thead><tbody>${payload.rows.map((row) => `<tr class="${row.over ? "bad-text" : ""}"><td>${esc(row.label)}</td><td class="num">${Number(row.protein_ul).toFixed(2)}</td><td class="num">${Number(row.buffer_ul).toFixed(2)}</td><td class="num">${Number(row.diluent_ul).toFixed(2)}</td></tr>`).join("")}</tbody></table></section>`;
  }

  async function saveAssay(step) {
    if (!draft.last) throw new Error("先计算一次");
    await bridge().api("POST", `/api/workflows/${workflow().id}/assay`, {
      step, title: document.getElementById("elisa-analyte")?.value || step, run_date: new Date().toISOString().slice(0, 10), calc: draft.last,
    });
    bridge().toast("已保存");
  }

  async function extract() {
    const lotIds = [...document.querySelectorAll("[data-protein-lot]:checked")].map((node) => Number(node.value));
    const result = await bridge().api("POST", `/api/workflows/${workflow().id}/extract`, {
      lot_ids: lotIds,
      used: document.getElementById("bca-used").value,
      out_volume: document.getElementById("bca-out").value,
    });
    await bridge().openProject(bridge().state.project.project.id, "studies");
    bridge().state.workflowId = workflow().id;
    bridge().state.step = "bca_quant";
    bridge().show();
    bridge().toast(`已生成 ${result.created.length} 个蛋白批次`);
  }

  async function runWb() {
    const rows = pairs(document.getElementById("wb-rows").value, 4).map((row) => ({ lane: row[0], group: row[1], target: Number(row[2]), reference: Number(row[3]) }));
    const payload = await bridge().api("POST", "/api/assays/wb", { rows, control: document.getElementById("wb-control").value });
    const paths = document.getElementById("wb-images").value.split(/\n/).map((item) => item.trim()).filter(Boolean);
    payload.previews = [];
    for (const path of paths) {
      try {
        const file = await bridge().api("POST", "/api/preview-image", { path });
        payload.previews.push({ path, src: `data:${file.mime};base64,${file.data}` });
      } catch (error) {
        bridge().toast(error.message, true);
      }
    }
    showResult(payload);
  }

  async function runAnimal() {
    const rows = pairs(document.getElementById("animal-rows").value, 4).map((row) => ({ subject: row[0], group: row[1], time: Number(row[2]), value: Number(row[3]) }));
    showResult(await bridge().api("POST", "/api/assays/animal", { rows, control: document.getElementById("animal-control").value }));
  }

  async function harvest() {
    const groups = Object.fromEntries((bridge().state.project.groups || []).map((group) => [group.code, group.id]));
    const samples = pairs(document.getElementById("cell-samples").value, 2).map((row) => ({ code: row[0], group_id: groups[row[1]], note: document.getElementById("cell-note").value, amount: 1, unit: "份" }));
    const result = await bridge().api("POST", `/api/projects/${bridge().state.project.project.id}/harvest`, { samples, material_name: "细胞沉淀", material_code: "c" });
    bridge().toast(`已生成 ${result.created.length} 个细胞样本`);
    await bridge().openProject(bridge().state.project.project.id, "samples");
  }

  root.LabAssays = {
    render,
    runElisa, runBca, writeBca, balance, saveAssay, extract, runWb, runAnimal, harvest,
    step(id) { bridge().state.step = id; render(workflow()); },
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
