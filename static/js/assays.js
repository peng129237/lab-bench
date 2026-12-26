/* 四个新实验模块。每一步单独画表单，草稿留在本页，计算结果用服务端返回的图和表。 */
(function (root) {
  const memory = {};
  const hydrated = new Set(), loading = new Map(), queues = new Map();
  // 打开、查看历史和切换步骤都会填充默认值。只有编辑操作才触发自动暂存。
  const changedDrafts = new Set(), draftTimers = new Map();
  function cancelDraftTimer(id) {
    clearTimeout(draftTimers.get(id));
    draftTimers.delete(id);
  }
  const draftKeys = ["elisa","bca","wb","animal","cell","step","sopId","sopSnapshot","runIds","operations"];
  function draftOf(data) {
    const draft = Object.fromEntries(draftKeys.map((key) => [key,data[key]]));
    for (const key of ["elisa","bca","wb","animal"]) draft[key] = withoutResult(draft[key]);
    return draft;
  }
  function restoreDraft(data,draft) {
    for (const key of draftKeys) {
      if (draft[key] == null) continue;
      if (["elisa","bca","wb","animal","cell"].includes(key)) data[key] = {...data[key],...draft[key]};
      else data[key] = draft[key];
    }
  }
  function saveLocal(id,data,quiet=true) {
    const draft = draftOf(data);
    cancelDraftTimer(id);
    changedDrafts.delete(id);
    const previous = queues.get(id) || Promise.resolve();
    const current = previous.catch(() => {}).then(() => bridge().api("PUT",`/api/workflows/${id}/draft`,{draft}));
    queues.set(id,current);
    current.then(() => {
      if (current !== queues.get(id) || changedDrafts.has(id)) return;
      const node=field("assay-draft-state");
      if (node && workflow()?.id===id) node.textContent="草稿已保存";
    }).catch((error) => {
      if (current !== queues.get(id)) return;
      changedDrafts.add(id);
      if (workflow()?.id===id) {
        const node=field("assay-draft-state");
        if (node) node.textContent="草稿保存失败";
        if (quiet) bridge().toast(error.message,true);
      }
    });
    return current;
  }
  function scheduleDraft() {
    const item=workflow();
    if (!item || !hydrated.has(item.id)) return;
    const data=bag();
    changedDrafts.add(item.id);
    cancelDraftTimer(item.id);
    draftTimers.set(item.id,setTimeout(() => saveLocal(item.id,data),500));
  }
  function leave() {
    const item=workflow();
    if (!item || !changedDrafts.has(item.id) || !field("assay-form")) return;
    capture();
    saveLocal(item.id,bag());
  }
  function prepare(item,data) {
    if (hydrated.has(item.id)) return true;
    if (loading.has(item.id)) return false;
    const state=bridge().state;
    const pending=bridge().api("GET",`/api/workflows/${item.id}/draft`);
    loading.set(item.id,pending);
    bridge().main().innerHTML='<div class="page-head"><h1>'+esc(item.name)+'</h1></div><p class="card">正在读取实验草稿…</p>';
    pending.then((result) => {
      if (result.draft) restoreDraft(data,result.draft);
      else {
        const saved = item.runs.find((run) => run.calc?.draft);
        if (saved) restoreDraft(data,{...saved.calc.draft,step:saved.step,sopSnapshot:saved.calc.sop_snapshot});
      }
      hydrated.add(item.id);
      if (workflow()?.id===item.id) {
        if (!state.assayStepExplicit && data.step) state.step=data.step;
        render(workflow());
      }
    }).catch((error) => {
      if (workflow()?.id!==item.id) return;
      const host=bridge().main();
      host.innerHTML='<div class="card stack"><p role="alert">'+esc(error.message)+'</p><button type="button" class="btn-secondary">重试读取草稿</button></div>';
      host.querySelector("button").addEventListener("click",() => render(item));
    }).finally(() => loading.delete(item.id));
    return false;
  }
  async function operation(data,key,payload) {
    const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(payload)));
    const signature=Array.from(new Uint8Array(bytes),(value)=>value.toString(16).padStart(2,"0")).join("");
    if (data.operations[key]?.signature !== signature) {
      data.operations[key]={signature,id:crypto.randomUUID()};
    }
    return {...payload,operation_id:data.operations[key].id};
  }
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
  function workflow() { return bridge().state.project?.workflows.find((item) => item.id === bridge().state.workflowId); }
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
        export: null, runIds:{}, operations:{}, sopId:null, sopSnapshot:null,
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
      plateName: read("elisa-plate-name",data.elisa.plateName)?.trim() || data.elisa.plateName,
      unit: read("elisa-unit", data.elisa.unit),
      model: read("elisa-model", data.elisa.model),
      control: read("elisa-control", data.elisa.control),
      kitId: read("elisa-kit", data.elisa.kitId),
      bottleId: read("elisa-bottle", data.elisa.bottleId),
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
    Object.assign(data.bca, {
      signalsText: read("bca-signals", data.bca.signalsText),
      standardsText: read("bca-standards", data.bca.standardsText),
      samplesText: read("bca-samples", data.bca.samplesText),
      model: read("bca-model", data.bca.model),
      target: read("wb-target", data.bca.target),
      finalUl: read("wb-final", data.bca.finalUl),
      fold: read("wb-fold", data.bca.fold),
    });
    data.wb.gel = read("wb-gel", data.wb.gel);
    data.wb.bcaRun = read("wb-bca-run",data.wb.bcaRun);
    data.wb.membrane = read("wb-membrane",data.wb.membrane);
    data.wb.targetName = read("wb-target-name",data.wb.targetName);
    data.wb.note = read("wb-note", data.wb.note);
    data.wb.lanesText = read("wb-lanes", data.wb.lanesText);
    data.wb.images = read("wb-images", data.wb.images);
    data.wb.control = read("wb-control", data.wb.control);
    data.wb.rowsText = read("wb-rows", data.wb.rowsText);
    if (field("wb-note")) data.wb.antibodies = readAntibodies();
    Object.assign(data.animal, {
      reagentId: read("animal-reagent", data.animal.reagentId),
      dose: read("animal-dose", data.animal.dose),
      route: read("animal-route", data.animal.route),
      schedule: read("animal-schedule", data.animal.schedule),
      amount: read("animal-amount", data.animal.amount),
      unit: read("animal-unit", data.animal.unit),
      rowsText: read("animal-rows", data.animal.rowsText),
      metric: read("animal-metric",data.animal.metric),
      valueUnit: read("animal-value-unit",data.animal.valueUnit),
      timeUnit: read("animal-time-unit",data.animal.timeUnit),
      control: read("animal-control", data.animal.control),
    });
    Object.assign(data.cell, {
      reagentId: read("cell-line", data.cell.reagentId),
      passage: read("cell-passage", data.cell.passage),
      density: read("cell-density", data.cell.density),
      note: read("cell-note", data.cell.note),
      samplesText: read("cell-samples", data.cell.samplesText),
      event:read("cell-event",data.cell.event),
      cultureLot:read("cell-culture-lot",data.cell.cultureLot),
      pellet:field("cell-pellet")?.checked ?? data.cell.pellet,
      liquid:field("cell-liquid")?.checked ?? data.cell.liquid,
      pelletQty:read("cell-pellet-qty",data.cell.pelletQty),
      liquidQty:read("cell-liquid-qty",data.cell.liquidQty),
      boxId:read("cell-box",data.cell.boxId),
    });
    data.step = bridge().state.step;
  }
  function readAntibodies() {
    return [...document.querySelectorAll("[data-wb-antibody]")].map((row) => ({
      reagent_id: row.querySelector("[data-ab-id]").value,
      dilution: row.querySelector("[data-ab-dil]").value,
      bottle_id: row.querySelector("[data-ab-bottle]")?.value || "",
      amount: row.querySelector("[data-ab-amount]").value,
      unit: row.querySelector("[data-ab-unit]").value,
      deduct: row.querySelector("[data-ab-deduct]").checked,
    }));
  }

  function render(item) {
    const data = bag();
    if (!prepare(item,data)) return;
    const steps = STEPS[item.kind] || STEPS.elisa;
    if (!steps.some(([id]) => id === bridge().state.step)) bridge().state.step = data.step || FIRST[item.kind];
    data.step = bridge().state.step;
    if (item.kind === "elisa" && data.step === "elisa_analysis" && !data.elisa.samplesText) {
      data.elisa.samplesText = composeElisaSamples(data.elisa);
    }
    const form = item.kind === "bca" ? bcaForm(data) : item.kind === "wb" ? wbForm(data) : item.kind === "animal_study" ? animalForm(data) : item.kind === "cell_culture" ? cellForm(data) : elisaForm(data);
    const kindTitle = titleOf(item.kind);
    bridge().main().innerHTML = `<div class="page-head"><div><h1>${esc(item.name || kindTitle)}</h1>${item.name && item.name!==kindTitle ? `<p class="lede">${esc(kindTitle)}</p>` : ""}</div>
      <div class="row"><span id="assay-draft-state" class="help"></span><button type="button" class="btn-secondary" data-act="save-assay-draft">保存草稿</button>
      <button type="button" class="btn-ghost" data-act="assay-sop">引用 SOP</button>
      <details><summary>更多</summary><button type="button" class="btn-danger" data-act="delete-workflow">删除这个流程</button></details></div></div>
      ${data.sopSnapshot ? `<details class="assay-plan"><summary>已引用 SOP · ${esc(data.sopSnapshot.title)} v${esc(data.sopSnapshot.version)}</summary>
        <div class="sop-content" data-sop-title="${esc(data.sopSnapshot.title)}">
          ${data.sopSnapshot.protocol ? `<p class="preserve-lines">${esc(data.sopSnapshot.protocol)}</p>` : ""}
          <ol>${(data.sopSnapshot.steps || []).map(step => `<li><span data-sop-label>${esc(step.text)}</span> ${root.LabRecordEditor.timerButton(step.text)}</li>`).join("")}</ol>
        </div></details>` : ""}
      <div class="steps" role="group" aria-label="实验步骤" ${steps.length < 2 ? "hidden" : ""}>${steps.map(([id, label]) => `<button type="button" data-act="assay-step" data-step="${id}" aria-pressed="${data.step===id}" class="${data.step === id ? "active" : ""}">${label}</button>`).join("")}</div>
      <section class="card stack" id="assay-form">${form}</section>
      <div id="assay-result"></div>
      ${historyHtml(item)}`;
    if (window.pywebview?.api) document.querySelectorAll("[data-desktop-pick]").forEach((node) => { node.hidden = false; });
    field("assay-file")?.addEventListener("change", onFile);
    field("wb-attach")?.addEventListener("change",attachImages);
    const formNode = field("assay-form");
    // 文本输入停顿后可能已经自动保存。失焦时的同值 change 不应再次排队。
    const typed = new WeakMap();
    formNode.addEventListener("input", event => {
      if (!event.isComposing && event.target.matches("input:not([type]),input[type=text],input[type=number],textarea")) {
        typed.set(event.target, event.target.value);
      }
      updateDraftInput(event);
    });
    formNode.addEventListener("compositionend",updateDraftInput);
    formNode.addEventListener("change", event => {
      if (!typed.has(event.target) || typed.get(event.target) !== event.target.value) updateDraftInput(event);
    });
    formNode.querySelectorAll("[data-remove-antibody]").forEach(button => button.addEventListener("click", () => {
      button.closest("[data-wb-antibody]").remove();
      capture();
      scheduleDraft();
    }));
    field("protein-pick")?.addEventListener("click",()=>{
      root.LabGroups.choose({
        lots:proteinLots(),selected:data.bca.lotIds,heading:"选择材料批次",button:"确认选择",
        apply(chosen) {
          capture();
          data.bca.lotIds=chosen.map(lot=>lot.id);
          field("protein-count").textContent="已选 "+chosen.length+" 个批次";
          scheduleDraft();
        },
      });
    });
    mountEditor(item,data);
    const module = item.kind === "animal_study" ? data.animal : layoutFor(item,data);
    root.LabAssayTools.bindPaste(formNode, data.step, module, (changes, mode) => {
      if (!formNode.isConnected || workflow()?.id !== item.id) throw Error("已离开原实验");
      capture();
      Object.assign(module,changes);
      module.result = data.export = null;
      if (item.kind === "bca") { module.balance = null; module.quantifiedLots = {}; }
      if (mode === "elisa") bridge().state.step = "elisa_analysis";
      if (item.kind === "elisa" && mode === "standards") bridge().state.step = "elisa_plate";
      render(item);
      scheduleDraft();
      const target = field(item.kind + (mode === "standards" ? "-standards" : "-samples"));
      if (["standards","bca"].includes(mode) && target?.closest("details")) target.closest("details").open = true;
    });
    field("copy-elisa-layout")?.addEventListener("click", () => {
      try {
        const layout = root.LabLayout.template(data.elisa.layout || root.LabLayout.create());
        switchPlate(crypto.randomUUID(), layout);
        bridge().toast("已复制空板，仅保留规格与固定位置。请重新选样和导入读数。");
      } catch (error) { bridge().toast(error.message,true); }
    });
    field("batch-elisa-plates")?.addEventListener("click", () => batchPlates());
    field("discard-elisa-file")?.addEventListener("click", async () => {
      const index = Number(field("elisa-pending").value);
      const pending = data.elisa.pendingFiles?.[index];
      if (!pending || !await root.LabDialogs.ask({
        title:"移除待指定文件？", message:`从草稿移除「${pending.raw.name}」。源文件和已绑定的孔板不受影响。`,
        accept:"移除",destructive:true,
      }) || !formNode.isConnected || pending !== data.elisa.pendingFiles?.[index]) return;
      capture();
      data.elisa.pendingFiles.splice(index,1);
      render(item);
      scheduleDraft();
    });
    if (field("elisa-bottle")) loadBottles(field("elisa-bottle"),data.elisa.kitId,data.elisa.bottleId);
    document.querySelectorAll("[data-wb-antibody]").forEach((row) => loadBottles(row.querySelector("[data-ab-bottle]"),row.querySelector("[data-ab-id]").value,
      data.wb.antibodies[Number(row.dataset.wbAntibody)]?.bottle_id));
    if (field("cell-box")) {
      const box = field("cell-box");
      bridge().api("GET","/api/boxes").then((items) => {
        if (!box.isConnected) return;
        box.insertAdjacentHTML("beforeend",items.map((item) => `<option value="${item.id}">${esc(item.name)}（空 ${item.capacity-item.occupied}）</option>`).join(""));
        box.value=data.cell.boxId || "";
      }).catch((error) => { if (box.isConnected) bridge().toast(error.message,true); });
    }
    const saved = data.export;
    const showSaved = saved && (data.step.endsWith("analysis") || ["bca_quant", "wb_quant", "animal_series"].includes(data.step));
    if (showSaved) showResult(saved, false);
  }
  function updateDraftInput(event) {
    if (!event.target.closest("#assay-form") || event.target.closest("#assay-layout")) return;
    if (event.target.matches("input[type=file],#elisa-pending")) return;
    if (event.target.id==="elisa-active-plate") {
      if (event.type==="change") switchPlate(event.target.value);
      return;
    }
    if (event.isComposing) {
      changedDrafts.add(workflow().id);
      cancelDraftTimer(workflow().id);
      return;
    }
    const data = bag();
    if (event.target.matches("[data-observation]")) {
      const rows=[...document.querySelectorAll("[data-observation]")].filter((field)=>field.value !== "")
        .map((field)=>[field.dataset.subject,field.dataset.group,field.dataset.time,field.value].join(","));
      field("animal-rows").value=rows.join("\n");
    }
    capture();
    if (event.target.id === "elisa-kit" && event.type === "change") {
      data.elisa.bottleId="";
      loadBottles(field("elisa-bottle"),data.elisa.kitId,"");
    }
    if (event.target.matches("[data-ab-id]") && event.type === "change") {
      const row=event.target.closest("[data-wb-antibody]");
      if (row.querySelector("[data-ab-bottle]")) loadBottles(row.querySelector("[data-ab-bottle]"),event.target.value,"");
    }
    if (event.target.matches("#elisa-standards,#elisa-signals,#elisa-model,#elisa-control,#elisa-unit,#elisa-samples,#elisa-blank,#elisa-layout")) {
      data.elisa.result=null; data.export=null;
    } else if (event.target.matches("#bca-standards,#bca-samples,#bca-model,#bca-signals")) {
      data.bca.result=null; data.bca.balance=null; data.export=null;
    } else if (event.target.matches("#wb-target,#wb-final,#wb-fold")) {
      data.bca.balance=null; data.export=null;
    } else if (event.target.matches("#wb-control,#wb-rows,#wb-membrane,#wb-target-name,#wb-images")) {
      data.wb.result=null; data.export=null;
    } else if (event.target.matches("#animal-rows,#animal-control,#animal-metric,#animal-value-unit,#animal-time-unit,[data-observation]")) {
      data.animal.result=null; data.export=null;
    }
    if (!data.export && field("assay-result")) field("assay-result").innerHTML="";
    scheduleDraft();
  }

  async function loadBottles(select,id,selected) {
    if (!select) return;
    select.innerHTML='<option value="">默认按效期取用</option>';
    if (!id) return;
    select.dataset.forReagent = id;
    try {
      const list=await bridge().api("GET",`/api/reagents/${id}/bottles`);
      if (!select.isConnected || select.dataset.forReagent !== id) return;
      select.insertAdjacentHTML("beforeend",list.map((item) => `<option value="${item.id}">${esc([item.lot,item.qty+" "+item.unit,item.expiry_date].filter(Boolean).join(" · "))}</option>`).join(""));
      select.value=selected || "";
    } catch (error) { if (select.isConnected) bridge().toast(error.message,true); }
  }

  function layoutFor(item,data) {
    if (item.kind==="elisa") return data.elisa;
    if (item.kind==="bca") return data.bca;
    if (item.kind==="wb") return data.wb;
    return data.cell;
  }

  function mountEditor(item,data) {
    const host=field("assay-layout");
    if (!host || !root.LabLayout) return;
    const module=layoutFor(item,data);
    const types=item.kind==="wb"?["lanes"]:item.kind==="cell_culture"?["plate6","plate12","plate24","plate96"]:["plate96","strip8"];
    module.layout ||= root.LabLayout.create(types[0]);
    const lots=(bridge().state.project.lots || []).filter((lot) => {
      if ((lot.status || "在库") !== "在库") return false;
      if (item.kind!=="bca" && item.kind!=="wb") return true;
      const material=bridge().state.project.material_types.find((entry) => entry.id===lot.material_type_id);
      return material?.code.toLowerCase()==="pr";
    });
    root.LabLayout.mount(host,module.layout,lots,(_layout, restore) => {
      module.result=null;
      field("assay-form")?.dispatchEvent(new CustomEvent("assaylayout"));
      if (item.kind==="bca") module.balance=null;
      if (item.kind==="wb") {
        const data=bag().wb;
        const laneField=field("wb-lanes");
        const old=new Map(pairs(laneField?.value||data.lanesText,2).map((line)=>[line[0],line]));
        data.lanesText=restore?.lanesText ?? Object.entries(module.layout.wells).map(([pos,well])=>{
          const lane=pos.slice(1);
          if (well.role==="marker") return [lane,"Marker","","",""].join(",");
          const lot=lots.find((entry)=>entry.id===Number(well.lot_id));
          const sample=bridge().state.project.samples.find((entry)=>entry.id===lot?.sample_id);
          const prior=old.get(lane);
          return [lane,lot?.lot_code||"",sample?.group_code||"",prior?.[1]===lot?.lot_code?(prior?.[3]||""):"",lot?.concentration??""].join(",");
        }).join("\n");
        if (laneField) laneField.value=data.lanesText;
      }
      data.export=null;
      if (field("assay-result")) field("assay-result").innerHTML="";
      scheduleDraft();
    },types,item.kind==="wb"?"泳道排布":"耗材排布",item.kind,
      item.kind === "wb" ? () => ({lanesText:field("wb-lanes")?.value ?? module.lanesText}) : null);
  }

  function gridPayload(plate) {
    if (!plate.layout || !Object.keys(plate.layout.wells).length) return null;
    const checked=root.LabLayout.matches(plate.layout,plate.signalsText);
    if (checked.invalid.length || checked.missing.length) {
      throw new Error([...checked.invalid,...(checked.missing.length?["缺少 "+checked.missing.join("、")]:[])].join("；"));
    }
    const project=bridge().state.project;
    const lots = new Map(project.lots.map((lot)=>[lot.id,lot]));
    const samples=new Map(project.samples.map((sample)=>[sample.id,sample]));
    const sampleRows=checked.assigned.filter((row)=>row.role==="sample").map((row) => {
      const lot=lots.get(Number(row.lot_id));
      if (!lot) throw new Error("孔位 "+row.well+" 的批次已不存在");
      return {sample:lot.lot_code,group:samples.get(lot.sample_id)?.group_code || "",lot_id:lot.id,well:row.well,signal:row.signal,dilution:row.dilution || 1};
    });
    return {
      standards:checked.assigned.filter((row)=>row.role==="standard").map((row)=>({concentration:row.concentration,signal:row.signal})),
      blank_signals:checked.assigned.filter((row)=>row.role==="blank").map((row)=>row.signal),
      qc_wells:checked.assigned.filter((row)=>row.role==="qc"),
      samples:sampleRows,
    };
  }

  function checkPlate() {
    capture();
    const module=layoutFor(workflow(),bag());
    if (!module.layout || !Object.keys(module.layout.wells).length) throw new Error("先在耗材图上分配孔位");
    const result=root.LabLayout.matches(module.layout,module.signalsText);
    field("assay-import-state").innerHTML=`<p>匹配 ${result.assigned.length} 孔</p>
      ${result.invalid.length ? `<p class="warn">错误 · ${esc(result.invalid.join("；"))}</p>` : ""}
      ${result.missing.length ? `<p class="warn">缺孔 · ${esc(result.missing.join("、"))}</p>` : ""}
      ${result.extra.length ? `<p class="help">未分配的原始读数 ${esc(result.extra.join("、"))}</p>` : ""}
      ${table(["孔位","用途","信号"],result.assigned.map((row)=>[row.well,row.role,num(row.signal)]))}`;
  }

  async function chooseSop() {
    const item=workflow();
    const options=(await bridge().api("GET","/api/sops")).filter((entry)=>entry.status==="在用"&&(!entry.kind||entry.kind===item.kind));
    if (workflow()?.id!==item.id) return;
    const list=options.map((sop)=>`<button type="button" class="dash-row" data-act="assay-use-sop" data-id="${sop.id}"><strong>${esc(sop.title)} v${esc(sop.version)}</strong><span>${esc(sop.objective || "")}</span></button>`).join("");
    bridge().openSheet(`<div class="sheet-head"><h2>引用 SOP</h2><button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">×</button></div>
      ${list || '<p class="help">暂无适用的在用方案，可先去 SOP 方案库建立。</p>'}`);
  }

  async function useSop(id) {
    const item=workflow();
    const selected=await bridge().api("GET",`/api/sops/${id}`);
    if (workflow()?.id!==item.id) return;
    if (!await root.LabDialogs.ask({
      title: "引用 SOP？", message: `将在当前实验中引用「${selected.title}」${/^v/i.test(selected.version) ? "" : "v"}${selected.version}。`,
      details: (selected.steps || []).map(step => step.text).join("\n"), accept: "引用", icon: "book"
    })) return;
    if (workflow()?.id !== item.id) return;
    capture();
    const data=bag();
    data.sopId=selected.id;
    data.sopSnapshot=selected;
    if (item.kind==="elisa" && !data.elisa.kitId) {
      const kit=selected.default_reagents.find((row)=>reagentsOf("kit").some((reagent)=>reagent.id===Number(row.reagent_id)));
      if (kit) Object.assign(data.elisa,{kitId:String(kit.reagent_id),kitAmount:kit.amount,kitUnit:kit.unit});
    }
    bridge().closeSheet();
    await saveLocal(item.id,data,false);
    render(item);
  }

  function titleOf(kind) {
    return { elisa: "ELISA / 生化比色", bca: "蛋白提取与 BCA", wb: "Western Blot", animal_study: "动物表型 / OGTT", cell_culture: "细胞培养" }[kind] || "实验";
  }
  function fileButton() {
    const multi=workflow()?.kind==="elisa" ? "multiple" : "";
    return `<label class="btn-secondary">导入 CSV / Excel<input id="assay-file" type="file" accept=".csv,.txt,.xlsx" ${multi} hidden></label>`;
  }

  const blankPlate = {layout:null,layoutText:"",blank:"",signalsText:"",standardsText:"",samplesText:"",rawFile:null,kitAmount:""};
  const plateFields=Object.keys(blankPlate);
  function currentPlate(plate) {
    plate.activePlate ||= "initial";
    plate.plateName ||= "板 1";
    plate.others ||= {};
    return plate;
  }

  function plateToolbar(plate,showFiles) {
    currentPlate(plate);
    const others=Object.entries(plate.others);
    const selected=`<option value="${esc(plate.activePlate)}" selected>${esc(plate.plateName)}</option>`;
    const files=plate.pendingFiles || [];
    return `<div class="workbench-filter">
      <label>当前孔板<select id="elisa-active-plate">${selected}${others.map(([id,item])=>`<option value="${esc(id)}">${esc(item.name)}</option>`).join("")}</select></label>
      <label>板名<input id="elisa-plate-name" value="${esc(plate.plateName)}" maxlength="70"></label>
      <button type="button" class="btn-secondary small" data-act="new-elisa-plate">新建孔板</button>
      <button type="button" class="btn-secondary small" id="copy-elisa-layout" title="只复制规格和固定位置，不带样本、用量、结果或原始文件">复制空板</button>
      ${showFiles&&files.length ? `<label>待指定读数<select id="elisa-pending">${files.map((f,index)=>`<option value="${index}">${esc(f.raw.name)}</option>`).join("")}</select></label>
        <button type="button" class="btn-secondary small" data-act="bind-elisa-readings">绑定到当前板</button>
        <button type="button" class="btn-secondary small" id="batch-elisa-plates">按文件新建孔板</button>
        <button type="button" class="btn-ghost small" id="discard-elisa-file">移除待指定文件</button>` : ""}
      ${plate.rawFile ? `<span class="help">原始文件 · ${esc(plate.rawFile.name)}</span>` : ""}</div>`;
  }

  function switchPlate(id, layout=null) {
    capture();
    const data=bag();
    const plate=currentPlate(data.elisa);
    if (plate.activePlate===id) return;
    plate.others[plate.activePlate]={
      name:plate.plateName,...Object.fromEntries(plateFields.map((key)=>[key,plate[key]])),
    };
    const isNew=!plate.others[id];
    const saved=plate.others[id] || {name:"板 "+(Object.keys(plate.others).length+1),layout};
    for (const key of plateFields) {
      plate[key] = saved[key] ?? blankPlate[key];
    }
    delete plate.others[id];
    plate.activePlate=id;
    plate.plateName=saved.name;
    plate.result=null;
    data.export=null;
    render(workflow());
    if (isNew) scheduleDraft();
  }

  function batchPlates(failures=[]) {
    capture();
    const item = workflow(), data = bag(), form = field("assay-form");
    const plate = currentPlate(data.elisa);
    root.LabAssayTools.plateDialog(plate, async (selected, copy) => {
      if (!form.isConnected || workflow()?.id !== item.id || !selected.length) throw Error("请重新选择文件");
      const used = new Set(selected.map(row=>row.index));
      const others = {...plate.others, [plate.activePlate]:{
        name:plate.plateName, ...Object.fromEntries(plateFields.map(key=>[key,plate[key]])),
      }};
      const created = selected.map(row => {
        const layout = copy ? root.LabLayout.template(plate.layout) : root.LabLayout.create();
        const addresses = new Set(root.LabLayout.coordinates(layout));
        if (row.signalsText.split("\n").some(line=>!addresses.has(line.split(",")[0]))) {
          throw Error(`「${row.source}」的读数超出当前板规格，请取消沿用固定位置`);
        }
        return {id:crypto.randomUUID(), name:row.name, data:{
          ...blankPlate, layout, signalsText:row.signalsText, rawFile:plate.pendingFiles[row.index].raw,
        }};
      });
      const [first, ...rest] = created;
      for (const entry of rest) others[entry.id] = {name:entry.name,...entry.data};
      const next = {...plate, ...first.data, others, activePlate:first.id, plateName:first.name, result:null,
        pendingFiles:plate.pendingFiles.filter((_,index)=>!used.has(index))};
      // Commit a complete draft first. A size error leaves both the original
      // plate and every pending file available for correction and retry.
      await saveLocal(item.id, {...data,elisa:next}, false);
      data.elisa = next;
      data.export = null;
      if (form.isConnected && workflow()?.id===item.id) {
        render(item);
        bridge().toast(`已新建 ${selected.length} 块孔板。请逐板核对排布和样本。`);
      }
    }, failures);
  }

  async function bindReadings() {
    const data=bag();
    const plate=data.elisa;
    const index=Number(field("elisa-pending").value);
    const match=plate.pendingFiles?.[index];
    if (!match) throw new Error("选择一份待读数文件");
    if (plate.rawFile && !await root.LabDialogs.ask({
      title: "替换本板原始读数？", message: `将使用「${match.raw.name}」替换「${plate.rawFile.name}」。`,
      accept: "替换", icon: "upload"
    })) return;
    capture();
    plate.rawFile=match.raw;
    plate.pendingFiles.splice(index,1);
    applyParsed(match.parsed);
  }

  function elisaForm(data) {
    const plate = data.elisa;
    if (data.step === "elisa_analysis") {
      return `${plateToolbar(plate,false)}<p class="help">这一步使用该板的标曲、孔位信号和样本布局。无可视化排布时可编辑下方样本行。</p>
        <div class="grid-3"><label>模型<select id="elisa-model"><option value="linear" ${plate.model === "linear" ? "selected" : ""}>线性</option><option value="4pl" ${plate.model === "4pl" ? "selected" : ""}>4PL</option></select></label>
        <label>对照组<input id="elisa-control" value="${esc(plate.control)}" placeholder="C"></label>
        <label>单位<input id="elisa-unit" value="${esc(plate.unit)}"></label></div>
        <label>样本，每行「名称,分组,信号,稀释」<textarea id="elisa-samples">${esc(plate.samplesText)}</textarea></label>
        <div class="row"><button type="button" class="btn" data-act="run-elisa">拟合并定量</button><button type="button" class="btn-secondary" data-act="save-assay" data-step="elisa_analysis">保存这次定量</button></div>`;
    }
    return `${plateToolbar(plate,true)}<div class="grid-3"><label>指标<input id="elisa-analyte" value="${esc(plate.analyte)}"></label><label>单位<input id="elisa-unit" value="${esc(plate.unit)}"></label>
      <label>模型<select id="elisa-model"><option value="linear" ${plate.model === "linear" ? "selected" : ""}>线性</option><option value="4pl" ${plate.model === "4pl" ? "selected" : ""}>4PL</option></select></label>
      <label>对照组<input id="elisa-control" value="${esc(plate.control)}" placeholder="C"></label>
      <label>试剂盒<select id="elisa-kit">${categoryOptions("kit", plate.kitId)}</select></label>
      <label>瓶次<select id="elisa-bottle"></select></label>
      <label>试剂用量<span class="qty-pair"><input id="elisa-kit-amount" type="number" min="0" step="any" value="${esc(plate.kitAmount)}"><select id="elisa-kit-unit">${unitOptions(plate.kitUnit)}</select></span></label></div>
      <section id="assay-layout"></section>
      <details><summary>手动表格与旧记录</summary><div class="stack">
      <label>标准品，每行「浓度,信号」<textarea id="elisa-standards">${esc(plate.standardsText)}</textarea></label>
      <label>空白信号，逗号分隔<input id="elisa-blank" value="${esc(plate.blank)}"></label>
      <label>样本布局，每行「名称,分组,孔号,稀释」<textarea id="elisa-layout">${esc(plate.layoutText)}</textarea></label>
      </div></details>
      <label>孔位信号，每行「孔号,信号」。可粘贴，或导入酶标仪矩阵 / 两列表。<textarea id="elisa-signals">${esc(plate.signalsText)}</textarea></label>
      <div class="row">${fileButton()}<button type="button" class="btn-secondary" data-act="check-assay-plate">核对孔位</button>
      <button type="button" class="btn-secondary" data-act="save-assay" data-step="elisa_plate">保存孔板</button><span class="help">8×12 矩阵或「孔,信号」「浓度,信号」两种表都能导入。</span></div><div id="assay-import-state" aria-live="polite"></div>`;
  }
  function proteinLots() {
    return (bridge().state.project.lots || []).filter(lot=>(lot.status || "在库")==="在库" && ["stock","aliquot","derived"].includes(lot.level));
  }
  function bcaForm(data) {
    const plate = data.bca;
    if (data.step === "bca_quant") {
      return `<label>拟合<select id="bca-model"><option value="linear" ${plate.model !== "quadratic" ? "selected" : ""}>线性</option><option value="quadratic" ${plate.model === "quadratic" ? "selected" : ""}>二次</option></select></label>
        <section id="assay-layout"></section>
        <label>孔位信号<textarea id="bca-signals">${esc(plate.signalsText || "")}</textarea></label>
        <div class="row"><button type="button" class="btn-secondary" data-act="check-assay-plate">核对孔位</button></div><div id="assay-import-state" aria-live="polite"></div>
        <details><summary>手动表格与旧记录</summary><div class="stack">
        <label>标准品，每行「浓度,OD」<textarea id="bca-standards">${esc(plate.standardsText)}</textarea></label>
        <label>样本，每行「批次号,OD,稀释」<textarea id="bca-samples">${esc(plate.samplesText)}</textarea></label>
        </div></details><div class="row">${fileButton()}</div>
        <div class="grid-3"><label>上样蛋白 μg<input id="wb-target" type="number" value="${esc(plate.target)}"></label><label>终体积 μL<input id="wb-final" type="number" value="${esc(plate.finalUl)}"></label><label>缓冲液倍数<input id="wb-fold" type="number" value="${esc(plate.fold)}"></label></div>
        <div class="row"><button type="button" class="btn" data-act="run-bca">计算浓度</button><button type="button" class="btn-secondary" data-act="write-bca">回填到批次</button><button type="button" class="btn-secondary" data-act="run-balance">配平</button><button type="button" class="btn-secondary" data-act="save-assay" data-step="bca_quant">保存</button></div>`;
    }
    const lots = proteinLots();
    return `<p class="help">勾选材料后生成蛋白裂解液批次。若项目还没有短码 pr，会自动补上。</p>
      <div class="row"><button id="protein-pick" type="button" class="btn-secondary">分组选样</button>
        <strong id="protein-count">已选 ${plate.lotIds.length} 个批次</strong>${lots.length ? "" : '<span class="help">还没有可派生的材料。</span>'}</div>
      <div class="grid-3"><label>每种取用 μL<input id="bca-used" type="number" value="${esc(plate.used)}"></label><label>得到 μL<input id="bca-out" type="number" value="${esc(plate.out)}"></label></div>
      <button type="button" class="btn" data-act="extract-protein">生成蛋白批次</button>`;
  }
  function wbForm(data) {
    const plate = data.wb;
    if (data.step === "wb_blot") {
      const rows = plate.antibodies.length ? plate.antibodies : [{ reagent_id: "", dilution: "1:1000", amount: "", unit: "μL", deduct: false }];
      return `<p class="help">抗体从台账的抗体分类里选。填了用量并勾选扣减时，保存这次记录会扣库存。</p>
        ${rows.map((row,index) => `<div class="grid-3 option-row" data-wb-antibody="${index}">
          <label>抗体<select data-ab-id>${categoryOptions("antibody", row.reagent_id)}</select></label>
          <label>瓶次<select data-ab-bottle></select></label>
          <label>稀释比<input data-ab-dil value="${esc(row.dilution || "1:1000")}"></label>
          <label>用量<span class="qty-pair"><input data-ab-amount type="number" min="0" step="any" value="${esc(row.amount || "")}"><select data-ab-unit>${unitOptions(row.unit || "μL")}</select></span></label>
          <label class="check"><input data-ab-deduct type="checkbox" ${row.deduct ? "checked" : ""}>扣减库存</label>
          <button type="button" class="btn-ghost small" data-remove-antibody>移除</button>
        </div>`).join("")}
        <button type="button" class="btn-ghost small" data-act="add-wb-antibody">再加一条抗体</button>
        <label>孵育与转膜备注<textarea id="wb-note">${esc(plate.note)}</textarea></label>
        <label>曝光图路径，每行一个<textarea id="wb-images">${esc(plate.images)}</textarea></label>
      <label class="btn-secondary">导入图片随实验备份<input id="wb-attach" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden></label>
      ${(plate.attachments || []).map((item,index)=>`<div class="row"><strong>${esc(item.name)}</strong><img class="analysis-plot" alt="${esc(item.name)}" src="${esc(item.src)}" style="width:112px">
      <button type="button" class="btn-ghost" data-act="remove-blot-image" data-index="${index}">移除</button></div>`).join("")}
        <div class="row"><button type="button" class="btn-ghost" data-act="pick-blot-files" data-desktop-pick hidden>选择曝光图</button><button type="button" class="btn-secondary" data-act="save-assay" data-step="wb_blot">保存抗体与图片</button></div>`;
    }
    if (data.step === "wb_quant") {
      return `<div class="grid-2"><label>膜编号<input id="wb-membrane" value="${esc(plate.membrane || "")}"></label>
        <label>靶标<input id="wb-target-name" value="${esc(plate.targetName || "")}"></label></div>
        <label>对照组<input id="wb-control" value="${esc(plate.control)}"></label>
        <label>灰度，每行「泳道,分组,目的灰度,内参灰度」<textarea id="wb-rows">${esc(plate.rowsText)}</textarea></label>
        <div class="row"><button type="button" class="btn" data-act="run-wb">归一化并出图</button><button type="button" class="btn-secondary" data-act="save-assay" data-step="wb_quant">保存定量</button></div>`;
    }
    return `<div class="grid-2"><label>胶浓度<input id="wb-gel" value="${esc(plate.gel)}"></label></div>
      <div class="row"><label>来源 BCA<select id="wb-bca-run"><option value="">选择已保存的 BCA 运行</option>${availableBca().map((run) =>
        `<option value="${run.id}" ${String(run.id)===String(plate.bcaRun)?"selected":""}>${esc(run.run_date+" · "+run.title+" · #"+run.id)}</option>`).join("")}</select></label>
      <button type="button" class="btn-secondary" data-act="import-bca-lanes">带入此运行</button></div>
      <section id="assay-layout"></section>
      <label>泳道，每行「泳道,批次,分组,上样μL,浓度」<textarea id="wb-lanes">${esc(plate.lanesText)}</textarea></label>
      <button type="button" class="btn-secondary" data-act="save-assay" data-step="wb_gel">保存上样表</button>`;
  }
  async function attachImages(event) {
    const files=[...event.target.files];
    const item=workflow();
    if (!files.length) return;
    try {
      capture();
      const plate=bag().wb;
      const old=plate.attachments || [];
      const size=files.reduce((sum,file)=>sum+file.size,0)+old.reduce((sum,file)=>sum+file.size,0);
      if (size>2200000) throw new Error("随备份保存的曝光图总大小上限为 2.2 MB");
      const added=[];
      for (const file of files) {
        if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error("图片需为 PNG、JPEG、WebP 或 GIF");
        const bytes=new Uint8Array(await file.arrayBuffer());
        let binary="";
        for (let index=0;index<bytes.length;index+=0x8000) binary+=String.fromCharCode(...bytes.subarray(index,index+0x8000));
        added.push({name:file.name,size:file.size,src:`data:${file.type};base64,${btoa(binary)}`});
      }
      if (workflow()?.id!==item.id) return;
      plate.attachments=old.concat(added);
      scheduleDraft();
      render(item);
    } catch (error) { bridge().toast(error.message,true); }
  }

  function removeImage(index) {
    capture();
    bag().wb.attachments?.splice(Number(index),1);
    scheduleDraft();
    render(workflow());
  }

  function observationMatrix(plate) {
    const project=bridge().state.project;
    const flat=pairs(plate.rowsText,4);
    const known=new Map(flat.map((row)=>[row[0]+":"+Number(row[2]),row[3]]));
    const subjects=new Map(project.samples.map((sample)=>[
      sample.subject_id || sample.code,sample.group_code || "",
    ]));
    flat.forEach((row)=>subjects.set(row[0],row[1]));
    const times=[...new Set([...String(plate.times || "0,15,30,60,90,120").split(",").filter((v)=>v.trim()).map(Number),...flat.map((row)=>Number(row[2]))])].filter(Number.isFinite).sort((a,b)=>a-b);
    if (!subjects.size || !times.length) return '<p class="help">登记项目个体后可以直接填写观测矩阵，也可以导入 CSV 或 Excel。</p>';
    return `<div class="table-wrap"><table><thead><tr><th>个体</th><th>分组</th>${times.map((t)=>`<th>${esc(t)}</th>`).join("")}</tr></thead>
      <tbody>${[...subjects].map(([subject,group])=>`<tr><th scope="row">${esc(subject)}</th><td>${esc(group)}</td>
      ${times.map((time)=>`<td><input style="width:78px" type="number" step="any" data-observation
          data-subject="${esc(subject)}" data-group="${esc(group)}" data-time="${time}"
          aria-label="${esc(subject+" "+time)}" value="${esc(known.get(subject+":"+time)||"")}"></td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  function refreshMatrix() {
    capture();
    const plate=bag().animal;
    const raw=field("animal-times").value;
    if (raw.split(",").some((entry)=>!entry.trim()||!Number.isFinite(Number(entry)))) throw new Error("时间点填写用逗号分隔的数字");
    plate.times=raw;
    scheduleDraft();
    render(workflow());
  }

  function animalForm(data) {
    const plate = data.animal;
    if (data.step === "animal_series") {
      return `<div class="grid-3"><label>指标<input id="animal-metric" value="${esc(plate.metric || "血糖")}"></label>
        <label>数值单位<input id="animal-value-unit" value="${esc(plate.valueUnit || "mmol/L")}"></label>
        <label>时间单位<input id="animal-time-unit" value="${esc(plate.timeUnit || "min")}"></label></div>
        <div class="row"><label>对照组<input id="animal-control" value="${esc(plate.control)}"></label>
        <label>时间点<input id="animal-times" value="${esc(plate.times || "0,15,30,60,90,120")}"></label>
        <button type="button" class="btn-secondary" data-act="animal-matrix-refresh">更新矩阵</button></div>
        ${observationMatrix(plate)}
        <details><summary>查看或粘贴纵表</summary><label>个体, 分组, 时间, 数值<textarea id="animal-rows">${esc(plate.rowsText)}</textarea></label></details>
        <div class="row">${fileButton()}<button type="button" class="btn" data-act="run-animal">计算 AUC 并画曲线</button><button type="button" class="btn-secondary" data-act="save-assay" data-step="animal_series">保存曲线</button></div>`;
    }
    const dosing = reagentsOf("diet").concat(reagentsOf("exposure"), reagentsOf("small_molecule"));
    return `<div class="grid-2"><label>受试物<select id="animal-reagent"><option value="">不关联台账</option>${dosing.map((item) => `<option value="${item.id}" ${String(item.id) === String(plate.reagentId) ? "selected" : ""}>${esc(item.name)}</option>`).join("")}</select></label>
      <label>剂量<input id="animal-dose" value="${esc(plate.dose)}" placeholder="50 mg/kg"></label>
      <label>途径<select id="animal-route">${["灌胃", "腹腔", "尾静脉", "吸入"].map((item) => `<option ${item === plate.route ? "selected" : ""}>${item}</option>`).join("")}</select></label>
      <label>频次与周期<input id="animal-schedule" value="${esc(plate.schedule)}" placeholder="每天一次，12 周"></label>
      <label>用量<span class="qty-pair"><input id="animal-amount" type="number" min="0" step="any" value="${esc(plate.amount)}"><select id="animal-unit">${unitOptions(plate.unit)}</select></span></label></div>
      <p class="help">保存本次给药记录时可确认本次用量。监测与重算曲线独立登记。</p>
      <button type="button" class="btn-secondary" data-act="save-assay" data-step="animal_plan">保存给药方案</button>`;
  }
  function cellForm(data) {
    const plate = data.cell;
    return `<div class="grid-2"><label>细胞系<select id="cell-line">${categoryOptions("cell_line", plate.reagentId)}</select></label>
      <label>事件<select id="cell-event">${["复苏","传代","处理","收获"].map((value)=>`<option ${value===(plate.event || "处理")?"selected":""}>${value}</option>`).join("")}</select></label>
      <label>培养批次<input id="cell-culture-lot" value="${esc(plate.cultureLot || "")}"></label>
      <label>代次<input id="cell-passage" value="${esc(plate.passage)}"></label>
      <label>铺板密度<input id="cell-density" value="${esc(plate.density)}"></label></div>
      <label>处理<textarea id="cell-note">${esc(plate.note)}</textarea></label>
      <details><summary>细胞培养板排布</summary><section id="assay-layout"></section></details>
      <label>收获，每行「编号,分组短码」<textarea id="cell-samples">${esc(plate.samplesText)}</textarea></label>
      <div class="row"><button type="button" class="btn-ghost" data-act="cell-fill-roster">带入项目样本</button></div>
      <div class="grid-3"><label class="check"><input id="cell-pellet" type="checkbox" ${plate.pellet !== false ? "checked" : ""}>细胞沉淀</label>
        <label>沉淀份数<input id="cell-pellet-qty" type="number" min="1" value="${esc(plate.pelletQty || 1)}"></label>
        <label>目标冻存盒<select id="cell-box"><option value="">暂不定位</option></select></label>
        <label class="check"><input id="cell-liquid" type="checkbox" ${plate.liquid?"checked":""}>培养上清</label>
        <label>每批上清 μL<input id="cell-liquid-qty" type="number" min="0.001" step="any" value="${esc(plate.liquidQty || "")}"></label></div>
      <div class="row"><button type="button" class="btn" data-act="harvest-cells">预览并收获入库</button><button type="button" class="btn-secondary" data-act="save-assay" data-step="cell_log">保存这次处理</button></div>`;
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
    if (Array.isArray(payload.summary)) {
      blocks.push(table(["样本", "分组", "n", "均值", "CV%", "标记"], payload.summary.map((row) => [row.sample || "", row.group || "", row.n ?? "", num(row.mean), num(row.cv), (row.flags || []).join("、")])));
    } else if (payload.summary && payload.auc) {
      const series = Object.entries(payload.summary).flatMap(([group, values]) =>
        Object.entries(values).sort(([a],[b]) => Number(a)-Number(b))
          .map(([time, stats]) => [group,num(time),num(stats.mean),num(stats.sd),stats.n]));
      blocks.push(table(["分组","时间","均值","SD","n"],series));
    }
    if (payload.rows && payload.rows.some((row) => row.signal_blanked != null || row.ratio != null || row.protein_ul != null)) {
      if (payload.rows.some((row) => row.protein_ul != null)) blocks.push(table(["批次", "浓度", "蛋白 μL", "缓冲液 μL", "补液 μL", "超量"], payload.rows.map((row) => [row.label || "", num(row.concentration), num(row.protein_ul), num(row.buffer_ul), num(row.diluent_ul), row.over ? "是" : ""])));
      else if (payload.rows.some((row) => row.ratio != null)) blocks.push(table(["泳道", "分组", "比值", "相对表达"], payload.rows.map((row) => [row.lane || "", row.group || "", num(row.ratio), num(row.fold)])));
      else blocks.push(table(["样本", "分组", "信号", "浓度", "标记"], payload.rows.map((row) => [row.sample || row.label || "", row.group || "", num(row.signal_blanked), num(row.concentration), row.flag || ""])));
    }
    if (payload.auc) blocks.push(table(["个体","分组","起点","终点","观测数","状态","AUC"],
      payload.auc.map((row)=>[row.subject||"",row.group||"",num(row.time_start),num(row.time_end),row.n??"",row.status||"",num(row.auc)])));
    if (payload.qc_wells?.length) blocks.push(table(["质控孔","原始 OD"],payload.qc_wells.map((row)=>[row.well,num(row.signal)])));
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
    const visual=gridPayload(plate);
    if (visual) return {...visual,model:plate.model,control:plate.control,unit:plate.unit};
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
    const visual = gridPayload(plate);
    const payload = await bridge().api("POST", "/api/assays/bca", {
      ...(visual || {
        standards: pairs(plate.standardsText, 2).map((row) => ({ concentration: Number(row[0]), signal: Number(row[1]) })),
        samples: pairs(plate.samplesText, 2).map((row) => ({ sample: row[0], label: row[0], group: "", signal: Number(row[1]), dilution: Number(row[2] || 1) })),
      }),
      model: plate.model,
    });
    plate.quantifiedLots = Object.fromEntries((visual?.samples||[]).map((row)=>[row.sample,row.lot_id]));
    plate.result = payload;
    bag().export = payload;
    showResult(payload);
  }
  async function writeBca() {
    const item=workflow();
    capture();
    const lots = bridge().state.project.lots || [];
    const items = (bag().bca.result?.summary || []).map((row) => {
      const plate=bag().bca;
      const matching=lots.filter((item) => plate.quantifiedLots?.[row.sample] ? item.id===plate.quantifiedLots[row.sample] : item.lot_code===row.sample);
      if (row.mean == null) return null;
      if (matching.length!==1) throw new Error("批次 "+row.sample+" 缺失或有多个匹配");
      const lot=matching[0];
      return { lot_id:lot.id,concentration:row.mean,label:lot.lot_code,previous:lot.concentration };
    }).filter(Boolean);
    if (!items.length) throw new Error("没有能对上批次号的浓度");
    if (!await root.LabDialogs.ask({
      title: "回填浓度？", message: `将更新 ${items.length} 个批次的浓度（μg/μL）。`,
      details: items.map(item => item.label+"  "+(item.previous??"未登记")+" → "+num(item.concentration)).join("\n"),
      accept: "回填"
    })) return;
    if (workflow()?.id !== item.id) return;
    await bridge().api("POST", "/api/lots/concentrations", { items,project_id:bridge().state.project.project.id });
    if (workflow()?.id!==item.id) return;
    await bridge().reloadProject();
    if (workflow()?.id!==item.id) return;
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
      uses.push({ reagent_id: Number(data.elisa.kitId), bottle_id:data.elisa.bottleId || null, amount: Number(data.elisa.kitAmount), unit: data.elisa.kitUnit });
    }
    if (step === "wb_blot") {
      data.wb.antibodies.filter((row) => row.deduct && row.reagent_id && row.amount).forEach((row) => {
        uses.push({ reagent_id: Number(row.reagent_id), bottle_id:row.bottle_id || null, amount: Number(row.amount), unit: row.unit || "μL" });
      });
    }
    if (step === "animal_plan" && data.animal.reagentId && data.animal.amount) {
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
    const result = {elisa_analysis:data.elisa.result,bca_quant:data.bca.result,wb_quant:data.wb.result,animal_series:data.animal.result}[current];
    const calc = { ...(result || {}) };
    if (data.elisa.activePlate && current.startsWith("elisa")) calc.plate_id=data.elisa.activePlate;
    delete calc.draft;
    calc.draft = {
      elisa: withoutResult(data.elisa),
      bca: withoutResult(data.bca),
      wb: withoutResult(data.wb),
      animal: withoutResult(data.animal),
      cell: withoutResult(data.cell),
    };
    if (current==="bca_quant" && data.bca.balance) calc.balance = data.bca.balance;
    if (data.sopSnapshot) calc.sop_snapshot=data.sopSnapshot;
    const item=workflow();
    const uses=reagentUses(current);
    if (uses.length && !await root.LabDialogs.ask({
      title: "保存实验记录？", message: "保存时将同时登记以下试剂用量。",
      details: uses.map(entry => {
        const label=bridge().state.reagents.find(r=>r.id===entry.reagent_id)?.name || entry.reagent_id;
        return label+" · "+entry.amount+" "+entry.unit+(entry.bottle_id?" · 指定瓶次":"");
      }).join("\n"),
      accept: "保存并登记"
    })) return;
    if (workflow()?.id !== item.id) return;
    const runKey=item.kind==="elisa"?current+":"+String(data.elisa.activePlate || "initial"):current;
    const runId=data.runIds[runKey];
    const body = await operation(data,"save-"+runKey,{
      step:current,title:titleFor(current),run_date:today(),calc,reagents:uses,...(runId?{run_id:runId}:{})
    });
    await saveLocal(item.id,data,false);
    const saved=await bridge().api("POST", `/api/workflows/${item.id}/assay`, body);
    data.runIds[runKey]=saved.id;
    await Promise.all([saveLocal(item.id,data,false), bridge().refreshStockViews()]);
    if (workflow()?.id!==item.id) return;
    await bridge().reloadProject();
    if (workflow()?.id!==item.id) return;
    bridge().toast("已保存");
    render(workflow());
  }
  async function extract() {
    capture();
    const plate = bag().bca;
    if (!plate.lotIds.length) throw new Error("先勾选要裂解的材料");
    if (!await root.LabDialogs.ask({
      title: "建立蛋白裂解液？", message: `将从选中的 ${plate.lotIds.length} 个批次各扣减 ${plate.used} μL。`,
      accept: "扣减并建立"
    })) return;
    const item=workflow(),data=bag();
    const body=await operation(data,"extract",{lot_ids:plate.lotIds,used:plate.used,out_volume:plate.out});
    await saveLocal(item.id,data,false);
    const result=await bridge().api("POST",`/api/workflows/${item.id}/extract`,body);
    plate.lotIds=[];
    if (workflow()?.id!==item.id) return;
    await bridge().reloadProject();
    if (workflow()?.id!==item.id) return;
    bridge().state.step = "bca_quant";
    bridge().toast(`已生成 ${result.created.length} 个蛋白批次`);
    render(workflow());
  }
  function availableBca() {
    return bridge().state.project.workflows.filter((item)=>item.kind==="bca").flatMap((item)=>item.runs)
      .filter((run)=>run.calc?.balance?.length||run.calc?.summary?.length).sort((a,b)=>b.id-a.id);
  }

  async function importBcaLanes() {
    capture();
    const project = bridge().state.project;
    const plate = bag().wb;
    const latest=availableBca().find((run)=>String(run.id)===String(plate.bcaRun));
    if (!latest) throw new Error("选择一个已保存的 BCA 运行");
    if (plate.lanesText && !await root.LabDialogs.ask({
      title: "替换泳道排布？", message: "将使用所选运行替换当前泳道排布。",
      accept: "替换", icon: "layers"
    })) return;
    const source=latest.calc.balance || [];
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
    plate.layout=root.LabLayout.create("lanes");
    lines.slice(0,12).forEach((line,index)=>{
      const code=line.split(",")[1];
      const lot=lots.find((entry)=>entry.lot_code===code);
      if (lot) plate.layout.wells["A"+(index+1)]={role:"sample",lot_id:lot.id,dilution:1};
    });
    scheduleDraft();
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
    payload.previews = (plate.attachments || []).map((image)=>({path:image.name,src:image.src}));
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
    const payload = await bridge().api("POST", "/api/assays/animal", {
      rows,control:plate.control,time_label:`时间（${plate.timeUnit || "min"}）`,
      planned_times:plate.times ? plate.times.split(",") : [],
      value_label:`${plate.metric || "观测值"}（${plate.valueUnit || "未标单位"}）`,
    });
    plate.result = payload;
    bag().export = payload;
    showResult(payload);
  }
  async function fillRoster() {
    capture();
    const plate=bag().cell;
    if (plate.samplesText && !await root.LabDialogs.ask({
      title: "替换收获清单？", message: "将使用项目样本名册替换当前清单。",
      accept: "替换", icon: "layers"
    })) return;
    plate.samplesText=bridge().state.project.samples.filter((item)=>item.group_code).map((item)=>item.code+","+item.group_code).join("\n");
    render(workflow());
    scheduleDraft();
  }

  async function harvest() {
    capture();
    const item=workflow(),data=bag(),plate=data.cell;
    const project=bridge().state.project;
    const groups = Object.fromEntries(project.groups.map((group) => [group.code, group.id]));
    const samples = pairs(plate.samplesText, 2).map((row) => ({
      code:row[0],group_id:groups[row[1]],note:[plate.cultureLot,plate.note].filter(Boolean).join(" · "),
    }));
    if (!samples.length || samples.some((row)=>!row.group_id)) throw new Error("填写收获样本和项目分组短码");
    const outputs=[];
    if (plate.pellet) outputs.push({name:"细胞沉淀",code:"c",amount:Number(plate.pelletQty),unit:"份"});
    if (plate.liquid) outputs.push({name:"培养上清",code:"cs",amount:Number(plate.liquidQty),unit:"μL"});
    if (!outputs.length || outputs.some((out)=>!(out.amount>0))) throw new Error("选择收获产物并填写正数用量");
    const description=outputs.map((out)=>out.name+" "+out.amount+" "+out.unit).join("、");
    if (!await root.LabDialogs.ask({
      title: "确认批量入库？", message: `共 ${samples.length} 个样本，每个样本将入库 ${description}。`,
      accept: "入库", icon: "box"
    })) return;
    if (workflow()?.id !== item.id) return;
    const payload=await operation(data,"harvest",{
      samples,outputs,workflow_id:item.id,box_id:plate.boxId || null,
      received_date:today(),title:plate.cultureLot ? plate.cultureLot+" 收获" : "细胞收获",
      calc:{draft:{cell:withoutResult(plate)},sop_snapshot:data.sopSnapshot},
    });
    await saveLocal(item.id,data,false);
    const result=await bridge().api("POST", `/api/projects/${project.project.id}/harvest`, payload);
    plate.samplesText="";
    await saveLocal(item.id,data,false);
    if (workflow()?.id!==item.id) return;
    await bridge().reloadProject();
    if (workflow()?.id!==item.id) return;
    render(workflow());
    bridge().toast(`已入库 ${result.created.length} 个样本 · ${outputs.length} 种产物`);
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
        data.animal.times = (parsed.times || [...new Set(parsed.rows.map(row=>row.time))]).join(",");
      } else if (parsed.format === "samples") {
        data.animal.rowsText = linesOf(parsed.samples, (row) => [row.sample, row.group || "", "", row.signal].join(","));
      } else throw new Error("动物表需要「个体,分组,时间,数值」");
    } else if (step.startsWith("bca")) {
      if (parsed.format === "wells" || parsed.format === "matrix") data.bca.signalsText = linesOf(parsed.signals,(row)=>`${row.well},${row.signal}`);
      else if (parsed.format === "standards") data.bca.standardsText = linesOf(parsed.standards, (row) => `${row.concentration},${row.signal}`);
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
    data.export=null;
    if (step.startsWith("bca")) { data.bca.result=null;data.bca.balance=null; }
    else if (step.startsWith("elisa")) data.elisa.result=null;
    else if (step.startsWith("animal")) data.animal.result=null;
    render(workflow());
    scheduleDraft();
  }
  async function readAssayFile(file) {
    const body={};
    if (/\.xlsx$/i.test(file.name)) {
      const bytes=new Uint8Array(await file.arrayBuffer());
      let binary="";
      for (let index=0;index<bytes.length;index+=0x8000) binary+=String.fromCharCode(...bytes.subarray(index,index+0x8000));
      body.xlsx_base64=btoa(binary);
    } else body.csv=await file.text();
    const parsed=await bridge().api("POST","/api/assays/parse-table",body);
    const sourceField = {wells:"signalsText",matrix:"signalsText",samples:"samplesText",standards:"standardsText",series:"rowsText"};
    return {raw:{name:file.name,size:file.size,field:sourceField[parsed.format],...body},parsed};
  }

  async function onFile(event) {
    const files=[...event.target.files];
    event.target.value="";
    if (!files.length) return;
    try {
      const current=workflow();
      const step=bridge().state.step;
      const selected=bag().elisa.activePlate;
      const module=step.startsWith("bca")?bag().bca:step.startsWith("animal")?bag().animal:bag().elisa;
      const existing=step.startsWith("elisa")?[
        ...(module.pendingFiles || []).map((file)=>file.raw),
        ...Object.values(module.others || {}).map((other)=>other.rawFile),module.rawFile,
      ].filter(Boolean):[];
      if (files.length>12 || [...existing,...files].reduce((sum,file)=>sum+(file.size || 0),0)>4300000) {
        throw new Error("同一草稿中的原始读数文件合计最多 4.3 MB，每次最多选择 12 份");
      }
      const parsed=[];
      const errors=[];
      for (const file of files) {
        try { parsed.push(await readAssayFile(file)); }
        catch (error) { errors.push(file.name+" · "+error.message); }
      }
      if (workflow()?.id!==current.id || bridge().state.step!==step || bag().elisa.activePlate!==selected) return;
      if (!parsed.length) throw new Error(errors.join("；"));
      capture();
      if (files.length>1 && step.startsWith("elisa")) {
        module.pendingFiles=(module.pendingFiles || []).concat(parsed);
        render(workflow());
        scheduleDraft();
        batchPlates(errors);
        return;
      }
      if (module.rawFile && !await root.LabDialogs.ask({
        title: "替换读数文件？", message: `将使用「${parsed[0].raw.name}」替换「${module.rawFile.name}」。`,
        accept: "替换", icon: "upload"
      })) return;
      if (workflow()?.id!==current.id || bridge().state.step!==step || bag().elisa.activePlate!==selected) return;
      module.rawFile=parsed[0].raw;
      applyParsed(parsed[0].parsed);
      bridge().toast("已导入 "+files[0].name);
    } catch (error) {
      bridge().toast(error.message,true);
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
    const before = current.length;
    (paths || []).forEach((path) => { if (path && !current.includes(path)) current.push(path); });
    bag().wb.images = current.join("\n");
    if (bridge().state.step !== "wb_blot") bridge().state.step = "wb_blot";
    render(workflow());
    if (before !== current.length) scheduleDraft();
  }
  function addAntibody() {
    capture();
    bag().wb.antibodies = readAntibodies();
    bag().wb.antibodies.push({ reagent_id: "", dilution: "1:1000", amount: "", unit: "μL", deduct: false });
    render(workflow());
    scheduleDraft();
  }

  root.LabAssays = {
    render, runElisa, runBca, writeBca, balance, saveAssay, extract, runWb, runAnimal, harvest, importBcaLanes, download, printBalance, pdfBalance, addImagePaths,
    forget(id) {
      cancelDraftTimer(id);
      changedDrafts.delete(id);
      hydrated.delete(id);
      queues.delete(id);
      delete memory[id];
    },
    leave, checkPlate, chooseSop, useSop, refreshMatrix, fillRoster, removeImage, bindReadings,
    newPlate() { switchPlate(crypto.randomUUID()); },
    saveDraft() { capture(); return saveLocal(workflow().id,bag(),false); },
    step(id) { capture(); bridge().state.step = id; render(workflow()); },
    openRun(id) {
      const run = workflow().runs.find((item) => item.id === id);
      if (run) historySheet(run);
    },
    addAntibody,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
