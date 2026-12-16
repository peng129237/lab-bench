/* 冻存盒网格、样本清单导入、冻存管标签。 */
(function (root) {
  const state = { boxId: null, lots: {}, selected: null, boxes: [] };

  function bridge() { return root.LabBridge; }
  function esc(value) { return bridge().esc(value); }
  const icon = (name, size=16) => root.LabIcons.icon(name, size);

  function download(name, text) {
    const blob = new Blob(["\ufeff" + text], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  function render() {
    return root.LabWorkspace.screen("冻存盒位置",render,async (current) => {
      const boxes = await bridge().api("GET", "/api/boxes");
      if (!current()) return;
      state.boxes = boxes;
      const head = `<div class="page-head"><h1>冻存盒位置</h1>
        <button type="button" class="btn" data-act="new-box">${icon("plus")} 新建冻存盒</button></div>`;
      if (!boxes.length) {
        bridge().main().innerHTML = head + `<section class="card resource-empty">${icon("box",30)}
          <h2>还没有冻存盒</h2><p class="help">先建立冻存盒，再选一个空位放入样本批次。</p></section>`;
        return;
      }
      bridge().main().innerHTML = head + `<div class="resource-columns box-library">
        <section class="card resource-index" aria-label="冻存盒目录">
          <div class="resource-filters">
            <input type="search" id="box-find" aria-label="按盒名、样本号、批次、材料或孔位定位" placeholder="筛选盒名、样本号或孔位" autocomplete="off">
            ${boxes.length > 1 ? '<label class="check"><input id="box-free" type="checkbox">只看有空位的盒子</label>' : ""}
          </div>
          <div id="box-directory" class="resource-items"></div>
        </section>
        <section class="card" id="box-reader" aria-label="冻存盒详情"></section>
      </div>`;
      const field = document.getElementById("box-find");
      let timer;
      function filter(delay=0) {
        clearTimeout(timer);
        timer = setTimeout(() => { if (field.isConnected) searchLots(); },delay);
      }
      field.addEventListener("input", event => { if (!event.isComposing) filter(160); });
      field.addEventListener("compositionend", () => filter(160));
      field.addEventListener("keydown", event => { if (event.key==="Enter" && !event.isComposing) filter(); });
      document.getElementById("box-free")?.addEventListener("change",() => filter());
      state.boxId ??= boxes[0].id;
      paintBoxes(boxes);
      await renderBox(state.boxId);
    });
  }

  function paintBoxes(boxes, hits=[]) {
    const groups = Object.create(null);
    boxes.forEach((box) => {
      const key = [box.temp,box.freezer,box.shelf].filter(Boolean).join(" · ") || "未分组";
      groups[key] = groups[key] || [];
      groups[key].push(box);
    });
    const cards = Object.entries(groups).map(([key,group]) => `<section>
      <h3>${esc(key)}</h3>${group.map((box) => {
        const free = box.capacity - box.occupied;
        return `<button type="button" class="resource-entry" data-act="open-box" data-id="${box.id}" aria-pressed="${box.id===state.boxId}">
          <span><strong>${esc(box.name)}</strong><small class="mono">${box.rows} × ${box.cols}${box.rack ? " · "+esc(box.rack) : ""}</small></span>
          <small>${free ? "余 "+free : "已满"}</small></button>`;
      }).join("")}</section>`).join("");
    const results = hits.map(lot => `<button type="button" class="resource-entry" data-act="locate-box-lot" data-box="${lot.box_id}" data-id="${lot.id}" aria-pressed="${lot.id===state.selected}">
      <span><strong class="mono">${esc([lot.sample_code,lot.lot_code].filter(Boolean).join(" · "))}</strong><small>${esc(lot.location)}</small></span>
      ${icon("chevron-right",14)}</button>`).join("");
    document.getElementById("box-directory").innerHTML = (cards + (results ? `<section><h3>已定位批次${hits.length===100?" · 最多显示 100 项":""}</h3>${results}</section>` : ""))
      || '<p class="help">没有匹配的冻存盒或批次。</p>';
  }

  function highlightSelection() {
    document.querySelectorAll("#box-directory [data-id]").forEach(button => {
      const active = button.dataset.box ? state.selected : state.boxId;
      button.setAttribute("aria-pressed",String(Number(button.dataset.id)===active));
    });
  }

  async function renderBox(id) {
    state.boxId = Number(id);
    const reader = document.getElementById("box-reader");
    if (!reader) return render();
    highlightSelection();
    reader.innerHTML = '<p class="help" role="status">正在读取孔位…</p>';
    const slot = reader.firstElementChild;
    try {
      const box = await bridge().api("GET", `/api/boxes/${id}`);
      if (!slot.isConnected) return;
      paintBox(box);
    } catch (error) {
      if (!slot.isConnected) return;
      reader.innerHTML = `<p role="alert">${esc(error.message)}</p><button class="btn-secondary" type="button">重试</button>`;
      reader.querySelector("button").addEventListener("click",() => renderBox(id));
    }
  }

  function paintBox(box) {
    state.boxId = box.id;
    state.lots = {};
    (box.lots || []).forEach((lot) => { state.lots[lot.id] = lot; });
    const physicalLots = new Map((box.lots || []).map((item) => [item.box_pos,item]));
    const currentLot = state.lots[state.selected];
    if (!currentLot) state.selected = null;
    let cells = `<div class="physical-grid${box.cols>12 || box.rows>12?" tight":""}" role="group" aria-label="孔位图，使用方向键移动，按回车键选择" data-shape="square" style="--columns:${box.cols};--rows:${box.rows}"><span></span>${Array.from({ length: box.cols }, (_, index) => `<span class="colno">${index + 1}</span>`).join("")}`;
    for (let row = 0; row < box.rows; row += 1) {
      const letter = String.fromCharCode(65 + row);
      cells += `<span class="rowno">${letter}</span>`;
      for (let col = 1; col <= box.cols; col += 1) {
        const pos = `${letter}${col}`;
        const lot = physicalLots.get(pos);
        cells += lot
          ? `<button type="button" class="physical-well" data-role="sample" aria-pressed="${lot.id === state.selected}" data-act="show-box-lot" data-id="${lot.id}"
              aria-label="${esc(pos+" "+(lot.sample_code || lot.lot_code))}" title="${esc([pos,lot.sample_code,lot.lot_code].filter(Boolean).join(" · "))}">${pos}</button>`
          : `<button type="button" class="physical-well" data-act="pick-box-pos" data-pos="${pos}" aria-label="放入 ${pos}" title="放入 ${pos}">${pos}</button>`;
      }
    }
    cells += `</div>`;
    const location = [box.temp, box.freezer, box.shelf, box.rack].filter(Boolean).join(" / ");
    document.getElementById("box-reader").innerHTML = `<div class="resource-heading">
        <div><h2>${esc(box.name)}</h2>${location ? `<p class="help">${esc(location)}</p>` : ""}
          ${box.note ? `<p class="help">${esc(box.note)}</p>` : ""}</div>
        <button type="button" class="btn-secondary small" data-act="box-labels" ${box.occupied ? "" : "disabled"}>预览整盒标签</button>
      </div>
      <div class="box-columns">
        <div><div class="physical-case">${cells}</div>
          <div class="box-key"><span>已占 <b class="mono">${box.occupied}</b></span><span>空位 <b class="mono">${box.capacity - box.occupied}</b></span></div>
        </div>
        <section class="stack" id="box-inspector" aria-live="polite">${currentLot ? lotDetail(currentLot) : `
          <h3>孔位详情</h3>
          ${box.occupied ? '<p class="help">选择已占孔位可查看样本、移动批次或打印标签。</p>' : ""}
          ${box.capacity > box.occupied ? '<p class="help">点选空位，按项目和分组选择批次，预览后放入。</p>' : ""}
        `}</section>
      </div>`;
    const plate = document.querySelector("#box-reader .physical-grid");
    const selected = plate.querySelector("[aria-pressed=true]");
    bindWellKeys(plate, selected, box.cols);
    if (selected) selected.scrollIntoView({block:"nearest",inline:"nearest"});
  }

  // Keep one Tab stop even on the largest boxes. Arrows move focus without opening a picker.
  function bindWellKeys(plate, selected, columns) {
    const wells = [...plate.querySelectorAll(".physical-well")];
    let active = selected || wells[0];
    wells.forEach(well => { well.tabIndex = well===active ? 0 : -1; });
    plate.addEventListener("focusin", event => {
      if (!event.target.matches(".physical-well")) return;
      active.tabIndex = -1;
      active = event.target;
      active.tabIndex = 0;
    });
    plate.addEventListener("keydown", event => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const i = wells.indexOf(event.target);
      const col = i % columns;
      const next = {ArrowLeft:i-(col>0), ArrowRight:i+(col<columns-1), ArrowUp:i-columns, ArrowDown:i+columns};
      if (i<0 || !Object.hasOwn(next,event.key)) return;
      event.preventDefault();
      wells[next[event.key]]?.focus();
    });
  }

  function openForm() {
    bridge().openSheet(`<div class="sheet-head"><div><h2>新建冻存盒</h2></div><button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
      <form class="stack" id="box-form"><div class="grid-2"><label>名称<input name="name" placeholder="血清盒1" required></label><label>温度<input name="temp" placeholder="-80℃"></label><label>冰箱<input name="freezer" placeholder="1号冰箱"></label><label>层架<input name="shelf" placeholder="第 2 层"></label><label>提篮 / 盒架<input name="rack" placeholder="A架"></label><label>备注<input name="note"></label><label>行数<input name="rows" type="number" min="1" max="16" value="9" required></label><label>列数<input name="cols" type="number" min="1" max="16" value="9" required></label></div>
      <button type="button" class="btn" data-act="save-box">建立</button></form>`);
  }

  async function save() {
    const form = document.getElementById("box-form");
    if (!form.reportValidity()) return;
    const data = Object.fromEntries(new FormData(form).entries());
    const box = await bridge().api("POST", "/api/boxes", data);
    if (!form.isConnected || bridge().state.view!=="boxes") return;
    bridge().closeSheet();
    state.boxId = box.id;
    state.selected = null;
    await render();
    bridge().toast("冻存盒已建立");
  }

  function showLot(id) {
    const lot = state.lots[id];
    if (!lot) return;
    state.selected = id;
    highlightSelection();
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
      ["状态", lot.project_in_trash ? "项目在回收站" : lot.status],
      ["剩余", bridge().qty(lot.remaining_ul,lot.unit)],
      ["浓度", lot.concentration],
      ["位置", lot.location],
      ["入库", lot.received_date],
    ].filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== "");
    return `<h3 class="mono"><span>${esc(lot.box_pos)}</span> ${esc(lot.sample_code || lot.lot_code)}</h3>
      <dl class="box-specs">${bits.map(([label, value]) => `<dt>${esc(label)}</dt><dd${["批次","剩余","浓度","入库"].includes(label)?' class="mono"':""}>${esc(value)}</dd>`).join("")}</dl>
      ${lot.project_in_trash ? '<p class="help">孔位仍被占用。请先在「选项与数据 → 回收站」恢复项目，再查看样本。</p>' : ""}
      <div class="row">${lot.project_in_trash ? "" : `<button type="button" class="btn-secondary small" data-act="lot-origin" data-project="${lot.project_id}" data-id="${lot.id}">查看样本</button>`}
      <button type="button" class="btn-secondary small" data-act="move-box-lot" data-id="${lot.id}">移动孔位</button>
      <button type="button" class="btn-ghost small" data-act="box-labels" data-id="${lot.id}">预览标签</button>
      <button type="button" class="btn-ghost small" data-act="box-undo" data-id="${lot.id}">${icon("rotate",14)} 撤销移位</button>
      <button type="button" class="btn-ghost small" data-act="clear-box-lot" data-id="${lot.id}">移出</button></div>`;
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
        await render();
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
    if (bridge().state.project?.project?.id !== projectId) return;
    if (!await root.LabDialogs.ask({
      title: "确认批量入库？", message: `将从「${file.name}」导入 ${preview.count} 条批次记录。`,
      details: place ? `${place.name} · ${place.positions.join("、")}` : "",
      accept: "入库", icon: "box"
    })) return;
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
    const field = document.getElementById("box-find");
    if (!field) return;
    const q = field.value.trim();
    const free = Boolean(document.getElementById("box-free")?.checked);
    const current = () => field.isConnected && q===field.value.trim() && free===Boolean(document.getElementById("box-free")?.checked);
    const eligible = state.boxes.filter(box => !free || box.occupied < box.capacity);
    const boxes = eligible.filter(box => [box.name,box.freezer,box.temp,box.shelf,box.rack,box.note]
      .join(" ").toLowerCase().includes(q.toLowerCase()));
    try {
      const hits = q ? await bridge().api("POST","/api/boxes/search",{q}) : [];
      if (!current()) return;
      const ids = new Set(eligible.map(box => box.id));
      paintBoxes(boxes,hits.filter(lot => ids.has(lot.box_id)));
    } catch (error) {
      if (!current()) return;
      paintBoxes(boxes);
      bridge().toast(error.message,true);
    }
  }

  async function move(id) {
    const reader = document.querySelector("#box-reader .box-columns");
    const boxes = await bridge().api("GET","/api/boxes");
    if (!reader?.isConnected || state.selected!==id) return;
    const lot = state.lots[id];
    if (!lot) throw new Error("找不到批次");
    const opts = boxes.map((box) => `<option value="${box.id}" ${box.id===state.boxId?"selected":""}>${esc([box.temp,box.freezer,box.shelf,box.rack,box.name].filter(Boolean).join(" / "))}（余 ${box.capacity-box.occupied}）</option>`).join("");
    bridge().openSheet(`<div class="sheet-head"><h2>移动 ${esc(lot.lot_code)}</h2><button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
      <div class="stack"><p class="help">当前位置 ${esc(lot.location || lot.box_pos)}</p><label>目标盒<select id="box-move-target">${opts}</select></label>
      <label>目标孔位<input id="box-move-well" placeholder="例如 B4"></label><button type="button" class="btn" data-act="commit-box-move" data-id="${id}">确认移动</button></div>`);
  }

  async function commitMove(id) {
    const field = document.getElementById("box-move-target");
    const target = Number(field.value);
    const pos = document.getElementById("box-move-well").value.trim();
    if (!pos) throw new Error("填写一个目标孔位");
    await bridge().api("POST",`/api/boxes/${target}/place`,{lot_ids:[Number(id)],at:pos});
    if (!field.isConnected || bridge().state.view!=="boxes") return;
    state.selected = Number(id);
    state.boxId = target;
    bridge().closeSheet();
    await render();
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
    refresh() { if (bridge().state.view==="boxes") return render(); },
    openForm,
    save,
    showLot,
    pickWell,
    searchLots, move, commitMove, previewLabels,
    async undo(id) {
      if (!await root.LabDialogs.ask({
        title: "撤销上一次孔位变更？", message: "若原孔位已被占用，将保留该批次的当前位置。",
        accept: "撤销变更", icon: "rotate"
      })) return;
      const reader = document.querySelector("#box-reader .box-columns");
      const result=await bridge().api("POST",`/api/lots/${id}/undo-move`,{});
      if (!reader?.isConnected) return;
      if (result.box_id) {
        state.selected=Number(id);
        state.boxId = result.box_id;
      } else state.selected = null;
      await render();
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
