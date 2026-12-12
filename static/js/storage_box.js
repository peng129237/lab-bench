/* 冻存盒网格、样本清单导入、冻存管标签。 */
(function (root) {
  const state = { boxId: null, lots: {}, selected: null };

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

  function render() {
    if (state.boxId) return renderBox(state.boxId);
    return root.LabWorkspace.screen("冻存盒位置",render,async (current) => {
      const boxes = await bridge().api("GET", "/api/boxes");
      if (current()) paintBoxes(boxes);
    });
  }

  function paintBoxes(boxes) {
    const groups = Object.create(null);
    boxes.forEach((box) => {
      const key = [box.temp,box.freezer,box.shelf].filter(Boolean).join(" · ") || "未分组";
      groups[key] = groups[key] || [];
      groups[key].push(box);
    });
    const cards = Object.keys(groups).map((key) => `<section class="stack"><h2>${esc(key)}</h2><div class="cards">${groups[key].map((box) => {
      const ratio = box.capacity ? Math.round(100 * box.occupied / box.capacity) : 0;
      return `<button type="button" class="card project-card" data-act="open-box" data-id="${box.id}"><strong>${esc(box.name)}</strong><span class="help">${esc([box.freezer, box.shelf, box.rack].filter(Boolean).join(" / ") || "未填位置")} · ${box.rows}×${box.cols}</span><span class="help">已占 ${box.occupied}/${box.capacity}</span><span class="meter"><i style="width:${ratio}%"></i></span></button>`;
    }).join("")}</div></section>`).join("");
    bridge().main().innerHTML = `<div class="page-head"><div><h1>冻存盒位置</h1><p class="lede">点开盒子后，空位可以选择未定位批次放入，已占孔位先看详情再移出。</p></div>
      <button type="button" class="btn" data-act="new-box">新建冻存盒</button></div>
      <div class="workbench-filter"><label>检索批次或孔位<input type="search" id="box-find" placeholder="样本号、材料或位置"></label><button type="button" class="btn-secondary" data-act="search-box-lots">查找</button></div>
      ${cards || `<section class="card"><p class="help">还没有冻存盒。</p></section>`}`;
  }

  function renderBox(id) {
    state.boxId = Number(id);
    return root.LabWorkspace.screen("冻存盒位置",() => renderBox(id),async (current) => {
      const box = await bridge().api("GET", `/api/boxes/${id}`);
      if (!current()) return;
      paintBox(box);
    });
  }

  function paintBox(box) {
    state.boxId = box.id;
    state.lots = {};
    (box.lots || []).forEach((lot) => { state.lots[lot.id] = lot; });
    const physicalLots = new Map((box.lots || []).map((item) => [item.box_pos,item]));
    const currentLot = state.lots[state.selected];
    let cells = `<div class="physical-grid" style="--columns:${box.cols}"><span></span>${Array.from({ length: box.cols }, (_, index) => `<span class="colno">${index + 1}</span>`).join("")}`;
    for (let row = 0; row < box.rows; row += 1) {
      const letter = String.fromCharCode(65 + row);
      cells += `<span class="rowno">${letter}</span>`;
      for (let col = 1; col <= box.cols; col += 1) {
        const pos = `${letter}${col}`;
        const lot = physicalLots.get(pos);
        cells += lot
          ? `<button type="button" class="physical-well" data-role="sample" aria-pressed="${lot.id === state.selected}" data-act="show-box-lot" data-id="${lot.id}" aria-label="${esc(pos+" "+(lot.sample_code || lot.lot_code))}">${pos}</button>`
          : `<button type="button" class="physical-well" data-act="pick-box-pos" data-pos="${pos}" title="放入 ${pos}">${pos}</button>`;
      }
    }
    cells += `</div>`;
    bridge().main().innerHTML = `<div class="page-head"><div><button type="button" class="btn-ghost small" data-act="close-box">返回冻存盒</button><h1>${esc(box.name)}</h1><p class="lede">${esc(box.temp || "")} ${esc(box.freezer || "")} · 已占 ${box.occupied}/${box.capacity}</p></div></div>
      <div class="workbench-columns box-columns"><section class="card stack"><div class="physical-case">${cells}</div><p class="help">点空位放入待定位批次，点已占孔位查看批次位置。</p></section>
      <section class="card stack" id="box-inspector">${currentLot ? lotDetail(currentLot) : '<p class="help">选择一个孔位查看批次。</p>'}</section></div>
      <div class="row"><button type="button" class="btn-secondary" data-act="box-labels">预览整盒标签</button></div>`;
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
    state.selected = id;
    document.querySelectorAll('[data-act="show-box-lot"]').forEach((node) => {
      node.setAttribute("aria-pressed",String(Number(node.dataset.id) === id));
    });
    const panel = document.getElementById("box-inspector");
    if (panel) panel.innerHTML = lotDetail(lot);
  }

  function lotDetail(lot) {
    const bits = [
      ["批次", lot.lot_code],
      ["项目", lot.project_title],
      ["材料", lot.material_name],
      ["分组", [lot.group_code, lot.group_name].filter(Boolean).join(" ")],
      ["状态", lot.status],
      ["剩余", bridge().qty(lot.remaining_ul,lot.unit)],
      ["浓度", lot.concentration],
      ["位置", lot.location],
      ["入库", lot.received_date],
    ].filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== "");
    return `<h2>${esc(lot.box_pos)} · ${esc(lot.sample_code || lot.lot_code)}</h2>
      <dl class="box-specs">${bits.map(([label, value]) => `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`).join("")}</dl>
      <div class="row"><button type="button" class="btn-secondary" data-act="lot-origin" data-project="${lot.project_id}" data-id="${lot.id}">查看样本</button>
      <button type="button" class="btn-secondary" data-act="move-box-lot" data-id="${lot.id}">移动孔位</button>
      <button type="button" class="btn-ghost" data-act="box-undo" data-id="${lot.id}">撤销上次移位</button>
      <button type="button" class="btn-ghost" data-act="box-labels" data-id="${lot.id}">预览标签</button>
      <button type="button" class="btn-danger" data-act="clear-box-lot" data-id="${lot.id}">移出</button></div>`;
  }

  async function pickWell(pos) {
    const id=state.boxId;
    const grid=document.querySelector(".box-columns");
    const lots=await bridge().api("GET","/api/lots/unboxed");
    if (!grid?.isConnected || id!==state.boxId) return;
    if (!lots.length) {
      bridge().openSheet(`<div class="sheet-head"><h2>放入 ${esc(pos)}</h2><button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
        <p class="help">没有未放入冻存盒的在库批次。</p>`);
      return;
    }
    root.LabGroups.choose({
      lots,global:true,heading:"从 "+pos+" 放入冻存盒",button:"预览孔位",
      async preview(chosen) {
        const plan=await bridge().api("POST",`/api/boxes/${id}/preview`,{count:chosen.length,start:pos});
        if (plan.positions[0]!==pos) throw new Error("起始孔位已占用，请重新打开冻存盒");
        return {positions:plan.positions, html:`<h2>${esc(plan.name)} · ${chosen.length} 个批次</h2>
          <p class="help">按勾选顺序排列，跳过已占孔位。确认后写入以下位置。</p>
          <div class="table-wrap"><table><thead><tr><th>孔位</th><th>项目 / 分组</th><th>样本 / 批次</th><th>材料</th></tr></thead><tbody>
          ${chosen.map((row,i)=>`<tr><td class="mono">${esc(plan.positions[i])}</td>
            <td>${esc(row.project_title)} / ${esc(row.group)}</td><td>${esc(row.label)} / ${esc(row.lot_code)}</td>
            <td>${esc(row.material)}</td></tr>`).join("")}</tbody></table></div>`};
      },
      async apply(chosen,plan) {
        if (!grid.isConnected || id!==state.boxId) throw new Error("冻存盒已切换，请重新选择");
        await bridge().api("POST",`/api/boxes/${id}/assign`,{lot_ids:chosen.map(row=>row.id),start:pos,positions:plan.positions});
        if (!grid.isConnected) return;
        state.selected=chosen[0].id;
        await renderBox(id);
        bridge().toast(`已放入 ${chosen.length} 个批次，起始孔位 ${pos}`);
      },
    });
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
    const input={csv:await file.text(),box_id:boxId || null,box_start:document.getElementById("sample-import-start")?.value || ""};
    const url=`/api/projects/${projectId}/sample-import`;
    const preview=await bridge().api("POST",url,{...input,preview:true});
    if (!preview.count) throw new Error("文件内没有可入库的批次");
    const place=preview.placement;
    if (!confirm(`确认入库 ${preview.count} 条？${place?`\n${place.name} · ${place.positions.join("、")}`:""}`)) return;
    const result = await bridge().api("POST",url,input);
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
      <label>放入冻存盒<select id="sample-import-box"><option value="">不放</option></select></label>
      <label>起始孔位<input id="sample-import-start" placeholder="留空从第一处空位开始"></label></div>`;
    bridge().api("GET", "/api/boxes").then((boxes) => {
      fillBoxSelect("sample-import-box", boxes);
      fillBoxSelect("batch-box", boxes);
    }).catch((error) => { if (slot.isConnected) bridge().toast(error.message, true); });
    document.getElementById("sample-import-file")?.addEventListener("change", (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      const boxId = document.getElementById("sample-import-box")?.value;
      importFile(file, boxId).catch((error) => bridge().toast(error.message, true));
    });
  }

  async function searchLots() {
    const q = document.getElementById("box-find")?.value.trim();
    if (!q) throw new Error("填写批次、样本、材料或位置");
    const hits = await bridge().api("POST","/api/boxes/search",{q});
    const list = hits.map((lot) => `<button type="button" class="dash-row" data-act="locate-box-lot" data-box="${lot.box_id}" data-id="${lot.id}">
      <strong>${esc(lot.sample_code)} · ${esc(lot.lot_code)}</strong><span>${esc(lot.location)}</span></button>`).join("");
    bridge().openSheet(`<div class="sheet-head"><h2>孔位检索</h2><button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
      ${list || '<p class="help">未找到已定位批次。</p>'}`);
  }

  async function move(id) {
    const boxes = await bridge().api("GET","/api/boxes");
    const lot = state.lots[id];
    if (!lot) throw new Error("找不到批次");
    const opts = boxes.map((box) => `<option value="${box.id}">${esc([box.freezer,box.shelf,box.name].filter(Boolean).join(" / "))}</option>`).join("");
    bridge().openSheet(`<div class="sheet-head"><h2>移动 ${esc(lot.lot_code)}</h2><button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
      <p>当前位置 ${esc(lot.location || lot.box_pos)}</p><label>目标盒<select id="box-move-target">${opts}</select></label>
      <label>目标孔位<input id="box-move-well" placeholder="例如 B4"></label><button type="button" class="btn" data-act="commit-box-move" data-id="${id}">确认移动</button>`);
  }

  async function commitMove(id) {
    const target = Number(document.getElementById("box-move-target").value);
    const pos = document.getElementById("box-move-well").value.trim();
    if (!pos) throw new Error("填写一个目标孔位");
    await bridge().api("POST",`/api/boxes/${target}/place`,{lot_ids:[Number(id)],at:pos});
    state.selected = Number(id);
    bridge().closeSheet();
    await renderBox(target);
    bridge().toast("已移动到 "+pos.toUpperCase());
  }

  async function previewLabels(id) {
    const ids = id ? [Number(id)] : Object.keys(state.lots).map(Number);
    if (!ids.length) throw new Error("这个冻存盒内还没有批次");
    const payload = await bridge().api("POST","/api/labels",{lot_ids:ids});
    bridge().openSheet(`<div class="sheet-head"><h2>${ids.length} 张冻存标签</h2><button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
      ${payload.html}<button type="button" class="btn" data-act="print-box-labels">打印标签</button>`);
    state.labelPreview = payload.html;
  }

  root.LabBoxes = {
    render,
    open(id, lotId) { state.selected = Number(lotId) || null; return renderBox(Number(id)); },
    close() { state.boxId = null; state.selected = null; return render(); },
    refresh() { return state.boxId ? renderBox(state.boxId) : render(); },
    openForm,
    save,
    showLot,
    pickWell,
    searchLots, move, commitMove, previewLabels,
    async undo(id) {
      if (!confirm("撤销该批次上一次孔位变更？原孔位已占用时会保留现位置。")) return;
      const result=await bridge().api("POST",`/api/lots/${id}/undo-move`,{});
      if (result.box_id) {
        state.selected=Number(id);
        await renderBox(result.box_id);
      } else await render();
      bridge().toast("孔位变更已撤销");
    },
    printPreview() {
      document.getElementById("print-root").className = "";
      document.getElementById("print-root").innerHTML = state.labelPreview || "";
      window.print();
    },
  };
  root.LabSamples = { mount, downloadTemplate, importFile };
})(typeof globalThis !== "undefined" ? globalThis : this);
