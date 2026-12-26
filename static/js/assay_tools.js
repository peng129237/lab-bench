/* Explicit column contracts for clipboard imports. The regular analysis code still computes results. */
(function (root) {
  const esc = text => root.LabBridge.esc(text);
  const records = root.LabRecordTools;
  const formats = {
    signals:{label:"孔位信号", headers:["孔号","信号"], key:"signalsText", hint:"孔号、信号两列，或 8 × 12 矩阵。局部矩阵请带行号和列号。"},
    standards:{label:"标准品", headers:["浓度","信号"], key:"standardsText", hint:"浓度、信号两列，保留所有重复测量。"},
    elisa:{label:"样本", headers:["样本","分组","信号","稀释"], key:"samplesText", hint:"依次为样本、分组、信号、稀释。省略稀释时按 1 处理。"},
    bca:{label:"批次", headers:["批次","信号","稀释"], key:"samplesText", hint:"依次为批次、信号、稀释。省略稀释时按 1 处理。"},
    wb:{label:"灰度", headers:["泳道","分组","目的灰度","内参灰度"], key:"rowsText", hint:"依次为泳道、分组、目的灰度、内参灰度。"},
    series:{label:"观测值", headers:["个体","分组","时间","数值"], key:"rowsText", hint:"个体、分组、时间、数值四列，或带时间列名的观测矩阵。"},
    roster:{label:"收获清单", headers:["编号","分组短码"], key:"samplesText", hint:"编号、分组短码两列。粘贴只更新清单，需另行确认入库。"},
  };
  const choices = {
    elisa_plate:["signals","standards","elisa"], elisa_analysis:["elisa","standards","signals"],
    bca_quant:["signals","standards","bca"], wb_quant:["wb"], animal_series:["series"], cell_log:["roster"],
  };
  const fieldModes = {
    "elisa-signals":"signals", "bca-signals":"signals", "elisa-standards":"standards",
    "bca-standards":"standards", "elisa-samples":"elisa", "bca-samples":"bca",
    "wb-rows":"wb", "animal-rows":"series", "cell-samples":"roster",
  };
  const alias = {
    "孔号":["well","wellid","孔","孔位"], "信号":["读数","吸光度","od","od562","od450","signal","value","数值"],
    "浓度":["concentration","conc","std"], "样本":["样本编号","名称","sample","sampleid","编号"],
    "批次":["批次号","批号","lot","lotcode","sample","样本"], "分组":["group","组","组别","分组短码"],
    "稀释":["稀释倍数","dilution"], "泳道":["lane","泳道号"], "目的灰度":["目的","target","靶标灰度","目标灰度"],
    "内参灰度":["内参","reference","ref"], "个体":["subject","样本","sample","动物","id"],
    "时间":["time","min","分钟","时间点"], "数值":["value","signal","观测值","读数"],
    "编号":["id","sample","sampleid","样本编号"], "分组短码":["group","分组","组别"],
  };
  function named(text,key) {
    return [key, ...(alias[key] || [])].includes(String(text).normalize("NFKC").toLowerCase().replace(/\s+/g,""));
  }
  function decimal(value) {
    return /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value));
  }
  function fail(row, message) { throw Error(`第 ${row} 行${message}`); }
  function asWell(value) {
    const id = /^([A-H])0*([1-9]|1[0-2])$/i.exec(value);
    return id ? id[1].toUpperCase() + id[2] : "";
  }
  function matrix(grid) {
    const rows = [], first = grid[0], seen = new Set();
    let skip = 0, omitted = 0;
    const plain = first.length === 12 && grid.length === 8 && !/^[A-H]$/i.test(first[0]);
    let cols;
    if (plain) {
      cols = first.map((_,i) => i+1);
    } else {
      if (!/^[A-H]$/i.test(first[0])) {
        if (first[0] && !named(first[0],"孔号")) throw Error("矩阵需要 A 至 H 的行号，或完整的 8 × 12 数值区域");
        cols = first.slice(1).map(Number);
        skip = 1;
        if (cols.some(n => !Number.isInteger(n) || n<1 || n>12) || new Set(cols).size !== cols.length) {
          throw Error("矩阵列号必须是 1 至 12 中不重复的整数");
        }
      } else if (first.length === 13) cols = Array.from({length:12}, (_,i)=>i+1);
      else throw Error("局部矩阵请复制行号 A–H 和列号 1–12，左上角留空");
    }
    grid.slice(skip).forEach((row,index) => {
      const rowId = plain ? String.fromCharCode(65+index) : row[0].toUpperCase();
      const nth = index + skip + 1;
      if (!/^[A-H]$/.test(rowId) || seen.has(rowId)) fail(nth, "的矩阵行号无效或重复");
      seen.add(rowId);
      cols.forEach((col,i) => {
        const v = row[plain ? i : i+1];
        if (!v) { omitted++; return; }
        if (!decimal(v)) fail(nth, `的 ${rowId}${col} 读数无效`);
        rows.push([rowId+col, v]);
      });
    });
    return {rows, omitted};
  }

  function parse(mode, text, groups) {
    const fmt = formats[mode];
    if (!fmt) throw Error("不支持的粘贴类型");
    const grid = records.parseTable(text).map(row=>row.map(cell=>cell.trim()));
    const first = grid[0], width = first.length;
    const expected = fmt.headers.length;
    const names = first.every((value,i)=>i < expected && named(value,fmt.headers[i]));
    const wide = mode === "series" && width > 2 && named(first[0],"个体") && named(first[1],"分组") && first.slice(2).every(decimal);
    const seen = new Set(), membership = new Map(), times = new Set();
    let rows = [], omitted = 0;
    function series(subject,group,time,value,nth) {
      if (!subject || !group || !decimal(time) || !decimal(value)) fail(nth,"请检查个体、分组、时间和观测值");
      if (membership.has(subject) && membership.get(subject)!==group) fail(nth,`的 ${subject} 分组与前文不一致`);
      membership.set(subject,group);
      const id = JSON.stringify([subject,Number(time)]);
      if (seen.has(id)) fail(nth,`的 ${subject} 在 ${time} 有重复读数`);
      seen.add(id);
      times.add(Number(time));
      rows.push([subject,group,time,value]);
    }
    if (mode==="signals" && (width!==2 || !first[0])) {
      ({rows, omitted} = matrix(grid));
    } else {
      const optional = mode === "elisa" || mode === "bca";
      if (wide) {
        first.slice(2).forEach(value => times.add(Number(value)));
        if (times.size !== width-2) throw Error("存在重复时间列，请先核对");
      } else if (width !== expected && (!optional || width !== expected - 1)) {
        throw Error(`已粘贴 ${width} 列。${fmt.hint}`);
      }
      const start = wide || names ? 1 : 0;
      for (let index=start; index<grid.length; index++) {
        const row = grid[index], nth = index+1;
        if (row.some(cell=>/[,，\t\r\n]/.test(cell))) fail(nth,"的内容带有分隔符，请移除单元格内的逗号或制表符");
        if (!row[0]) fail(nth,"缺少首列内容");
        if (mode==="series") {
          if (!wide) series(...row, nth);
          else {
            if (!row[1]) fail(nth,"缺少分组");
            for (let j=2;j<width;j++) {
              if (!row[j]) { omitted++; continue; }
              series(row[0],row[1],first[j],row[j],nth);
            }
          }
          continue;
        }
        if (mode==="signals") {
          const well = asWell(row[0]);
          if (!well || !decimal(row[1])) fail(nth,"孔位或读数无效");
          if (seen.has(well)) fail(nth,"孔位 "+well+" 重复");
          seen.add(well); row[0] = well;
        } else if (mode==="standards") {
          if (!decimal(row[0]) || Number(row[0])<0 || !decimal(row[1])) fail(nth,"浓度或读数无效");
        } else if (optional) {
          if (!decimal(row[expected-2])) fail(nth,"读数无效");
          if (mode==="elisa" && !row[1]) fail(nth,"缺少分组");
          if (!row[expected-1]) row[expected-1] = "1";
          if (!decimal(row[expected-1]) || Number(row[expected-1])<=0) fail(nth,"稀释倍数应大于 0");
        } else if (mode==="wb") {
          if (!row[1] || !decimal(row[2]) || !decimal(row[3]) || Number(row[2])<0 || Number(row[3])<=0) fail(nth,"分组或灰度无效，内参需大于 0");
          if (seen.has(row[0])) fail(nth,"的泳道重复");
          seen.add(row[0]);
        } else if (mode==="roster") {
          if (!row[1] || (groups && !groups.has(row[1]))) fail(nth,"分组短码不在当前项目中");
          if (seen.has(row[0])) fail(nth,"的编号重复");
          seen.add(row[0]);
        }
        rows.push(row);
      }
    }
    if (!rows.length) throw Error("没有可用的数据行");
    const changes = {[fmt.key]:rows.map(row=>row.join(",")).join("\n")};
    if (mode==="series") changes.times = [...times].sort((a,b)=>a-b).join(",");
    return {headers:fmt.headers, rows, changes, omitted};
  }

  const undos = new WeakMap();
  function bindPaste(form, step, module, apply) {
    const available = choices[step];
    if (!available) return;
    const visual = () => (step.startsWith("elisa") || step === "bca_quant") && Object.keys(module.layout?.wells || {}).length;
    const bar = document.createElement("div");
    bar.className = "row assay-paste-bar";
    bar.innerHTML = `<button type="button" class="btn-secondary small" data-assay-paste>粘贴 Excel</button>
      <span class="help"></span>
      <button type="button" class="btn-ghost small" data-assay-undo hidden>撤销粘贴</button>`;
    form.prepend(bar);
    const describe = () => {
      bar.querySelector(".help").textContent = visual() ? "使用当前孔板的排布" : available.map(m=>formats[m].label).join(" / ");
    };
    describe();
    form.addEventListener("assaylayout", describe);
    const undo = bar.querySelector("[data-assay-undo]");
    const ready = saved => saved && saved.plate === module.activePlate && Object.entries(saved.after).every(([key,value])=>module[key]===value);
    undo.hidden = !ready(undos.get(module));
    undo.addEventListener("click", () => {
      const saved = undos.get(module);
      if (!ready(saved)) return root.LabBridge.toast("当前数据已变化，不能撤销旧粘贴", true);
      undos.delete(module);
      apply(saved.before, saved.mode);
      root.LabBridge.toast("已恢复粘贴前的数据");
    });
    form.addEventListener("input", event => {
      if (fieldModes[event.target.id] || event.target.matches("[data-observation],#animal-times")) {
        undos.delete(module); undo.hidden = true;
      }
    });

    function open(initial="", source) {
      const modes = visual() ? ["signals"] : available;
      if (source && !modes.includes(source)) {
        root.LabBridge.toast("当前使用可视化排布，请粘贴孔位信号，或先清空排布再填写手动表格。", true);
        return;
      }
      const groups = new Set(root.LabBridge.state.project.groups.map(g=>g.code));
      const {box, accept, report} = root.LabRecordEditor.dialog("粘贴 Excel 数据",
        `<div class="row"><label ${modes.length<2?"hidden":""}>写入<select data-format>
          ${modes.map(m=>`<option value="${m}" ${source===m?"selected":""}>${formats[m].label}</option>`).join("")}
        </select></label><p class="help" data-hint></p></div>
        <label>粘贴连续单元格，可含列名<textarea autofocus rows="4" placeholder="在这里按 Ctrl + V"></textarea></label>
        <p class="help" data-summary aria-live="polite"></p><p class="record-caution" data-warning hidden></p>
        <div class="table-wrap" data-preview hidden></div>`, "应用", () => {
          if (!form.isConnected) throw Error("已离开该实验");
          const mode = select.value;
          const {changes, rows} = parse(mode, area.value, groups);
          if (detach(mode)) changes.rawFile = null;
          const before = Object.fromEntries(Object.keys(changes).map(key=>[key,module[key]]));
          undos.set(module, {mode, before, after:changes, plate:module.activePlate});
          apply(changes, mode);
          root.LabBridge.toast(`已写入 ${rows.length} 条${formats[mode].label}，可撤销`);
        });
      const area = box.querySelector("textarea"), select = box.querySelector("select");
      const preview = box.querySelector("[data-preview]"), warning = box.querySelector("[data-warning]");
      const summary = box.querySelector("[data-summary]");
      function detach(mode) {
        return module.rawFile && (!module.rawFile.field || module.rawFile.field===formats[mode].key);
      }
      function update() {
        report("");
        const mode = select.value;
        box.querySelector("[data-hint]").textContent = formats[mode].hint;
        preview.hidden = warning.hidden = accept.disabled = true;
        summary.textContent = "";
        if (!area.value.trim()) return;
        try {
          const {headers, rows, omitted} = parse(mode, area.value, groups);
          const replacing = Boolean(module[formats[mode].key]?.trim());
          summary.textContent = `${rows.length} 条${formats[mode].label}${omitted ? `，跳过 ${omitted} 个空白读数` : ""}${rows.length>6?"，预览前 6 条":""}`;
          warning.textContent = [replacing ? `将替换当前${formats[mode].label}。` : "",
            detach(mode) ? `草稿将解除与「${module.rawFile.name}」的关联，不修改源文件。` : ""].join("");
          warning.hidden = !warning.textContent;
          preview.innerHTML = `<table><thead><tr>${headers.map(h=>`<th>${esc(h)}</th>`).join("")}</tr></thead>
            <tbody>${rows.slice(0,6).map(row=>`<tr>${row.map(cell=>`<td>${esc(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
          preview.hidden = false;
          accept.disabled = false;
          accept.textContent = (replacing ? "确认替换" : "写入") + formats[mode].label;
        } catch (error) { report(error.message); }
      }
      area.value = initial;
      area.addEventListener("input", update);
      select.addEventListener("change", update);
      update();
    }
    bar.querySelector("[data-assay-paste]").addEventListener("click", () => open());
    form.addEventListener("paste", event => {
      const mode = fieldModes[event.target.id];
      if (!mode && !event.target.matches("[data-observation]")) return;
      const text = event.clipboardData?.getData("text/plain") || "";
      if (text.includes("\t")) { event.preventDefault(); open(text,mode || "series"); }
    });
  }
  const plateKey = text => String(text || "").trim().normalize("NFKC").toLowerCase();
  function planPlates(plate) {
    const seen = new Map(), names = new Set();
    const signature = rows => JSON.stringify(rows.map(([id,signal])=>[id,Number(signal)]).sort(([a],[b])=>a.localeCompare(b)));
    function existing(name, readings) {
      names.add(plateKey(name || ""));
      if (!readings) return;
      try { seen.set(signature(parse("signals",readings.replace(/[,，]/g,"\t")).rows),name); }
      catch { /* Older, incomplete drafts are never modified by this operation. */ }
    }
    existing(plate.plateName,plate.signalsText);
    Object.values(plate.others || {}).forEach(item=>existing(item.name,item.signalsText));
    return (plate.pendingFiles || []).map((file,index) => {
      const source = file.raw.name;
      const item = {source,index};
      if (!["wells","matrix"].includes(file.parsed.format)) return {...item, reason:"非孔位信号表，可单独绑定"};
      try {
        const parsed = parse("signals",file.parsed.signals.map(row=>`${row.well}\t${row.signal}`).join("\n"));
        const key = signature(parsed.rows);
        if (seen.has(key)) return {...item, reason:`读数与「${seen.get(key)}」相同`};
        const base = source.replace(/\.[^.]+$/, "").trim().slice(0,60) || "孔板";
        let name = base, n = 2;
        while (names.has(plateKey(name))) name = `${base} (${n++})`;
        names.add(plateKey(name));
        seen.set(key,name);
        return {...item, name, count:parsed.rows.length, signalsText:parsed.changes.signalsText};
      } catch (error) { return {...item, reason:error.message}; }
    });
  }

  function plateDialog(plate, commit, failures=[]) {
    const rows = planPlates(plate);
    const names = [plate.plateName,...Object.values(plate.others || {}).map(item=>item.name)];
    const fixed = plate.layout && Object.keys(root.LabLayout.template(plate.layout).wells).length;
    const {box, accept, report} = root.LabRecordEditor.dialog("按文件新建孔板",
      `<p class="help">每份孔位信号表新建一块板，不覆盖现有孔板。未勾选和重复的文件继续留在待指定列表。</p>
        ${failures.length ? `<details><summary class="record-caution">${failures.length} 份未读入，查看原因</summary>
          ${failures.map(reason=>`<p class="help">${esc(reason)}</p>`).join("")}</details>` : ""}
        <div class="plate-candidates">${rows.map(item=>`<div class="plate-candidate">
          <label class="check"><input type="checkbox" data-file-index="${item.index}" ${item.reason?"disabled":"checked"}>
          <span>${esc(item.source)}${item.count?`<small>${item.count} 孔</small>`:""}</span></label>
          ${item.reason ? `<span class="help">${esc(item.reason)}</span>` :
            `<label>新板名称<input maxlength="70" value="${esc(item.name)}" data-plate-index="${item.index}"></label>`}
        </div>`).join("")}</div>
        ${fixed ? `<label class="check"><input type="checkbox" data-copy-fixed>沿用当前板的 ${fixed} 个固定位置，不带入样本和用量</label>` : ""}`,
      "新建孔板", () => commit(selected(), Boolean(box.querySelector("[data-copy-fixed]")?.checked)));
    box.classList.add("batch-plates");
    function selected() {
      const used = new Set(names.map(plateKey)), chosen = [];
      for (const input of box.querySelectorAll("[data-file-index]:checked")) {
        const index = Number(input.dataset.fileIndex);
        const name = box.querySelector(`[data-plate-index="${index}"]`).value.trim();
        if (!name || used.has(plateKey(name))) throw Error("板名不能为空，也不能与现有板名或其他新板重复");
        used.add(plateKey(name));
        chosen.push({...rows[index],name});
      }
      return chosen;
    }
    function update() {
      report("");
      accept.disabled = true;
      try {
        const count = selected().length;
        accept.textContent = `新建 ${count} 块孔板`;
        accept.disabled = !count;
      } catch (error) { report(error.message); }
    }
    box.addEventListener("input", update);
    update();
  }
  root.LabAssayTools = {parse, bindPaste, planPlates, plateDialog};
})(globalThis);
