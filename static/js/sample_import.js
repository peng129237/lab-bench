/* 单项目清单。文件在当前页面读取；仅服务端核对通过的预览可以提交。 */
(function (root) {
  const controllers = new WeakMap();
  const bridge = () => root.LabBridge;
  const esc = value => bridge().esc(value);
  const pageSize = 80;

  function editable(table) {
    return table.map(row => row.map(value => value.includes('"') ? `"${value.replaceAll('"','""')}"` : value).join("\t")).join("\n");
  }

  function inputData(text) {
    if (text.length > 2_000_000) throw Error("粘贴内容过长，请拆分清单");
    if (text.includes("\t") && root.LabRecordTools) {
      try { return {table: root.LabRecordTools.parseTable(text)}; }
      catch {
        // Unlike a rectangular result matrix, a sample may omit the trailing profile columns.
        // The reader will preserve blank lines and report malformed quoting with a line number.
      }
    }
    return {csv:text};
  }

  function sourceLabel(group) {
    return [group.code, group.name].filter(Boolean).join(" · ");
  }

  async function fileData(file) {
    if (!file || !/\.(xlsx|csv|tsv|txt)$/i.test(file.name)) throw Error("请选择 .xlsx、CSV 或制表符文本文件");
    if (file.size > 10 * 1024 * 1024) throw Error("单个文件请控制在 10 MB 以内");
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i+0x8000));
    return {[/\.xlsx$/i.test(file.name) ? "xlsx_base64" : "csv_base64"]:btoa(binary)};
  }

  function mappingMarkup(report) {
    const choices = [["","请选择字段"], ...Object.entries(report.fields), ["-","忽略这列"]];
    const requiredReview = report.errors.length && !report.rows.length && (!report.need_defaults || report.columns.includes(""));
    return `<details class="sample-columns" ${requiredReview ? "open" : ""}>
      <summary>列对应 · ${report.header ? "首行是列名" : "首行是数据"} · ${report.columns.length} 列</summary>
      <div>${report.columns.map((field, index) => `<label>
        <span>${esc(report.labels[index] || `第 ${index+1} 列`)}</span>
        <select data-column="${index}" aria-label="第 ${index+1} 列对应字段">
          ${choices.map(([key,label]) => `<option value="${key}" ${field === key ? "selected" : ""}>${esc(label)}</option>`).join("")}
        </select>
        <small>${esc(report.examples[index] || "空白")}</small>
      </label>`).join("")}</div></details>`;
  }

  function rowMarkup(row, fields) {
    const notes = Object.entries(row.profile).map(([key, value]) => fields[key] + " " + value).join(" · ");
    const state = row.errors.length ? row.errors.join("，") :
      row.stock_count ? "另增同类批次" : row.sample_id ? "追加材料" : "新样本";
    return `<tr class="${row.errors.length ? "sample-conflict" : ""}">
      <td><button type="button" data-line="${row.line}" title="定位到第 ${row.line} 行" aria-label="定位第 ${row.line} 行">${row.line}</button></td>
      <td>${esc(row.code || "—")}${notes ? `<small>${esc(notes)}</small>` : ""}</td>
      <td>${esc([row.group_code,row.group].filter(Boolean).join(" · ") || "—")}</td>
      <td>${esc(row.material || "—")}<small>${esc(row.lot_code)}</small></td>
      <td>${esc([row.amount || "—",row.unit].join(" "))}${row.default_unit ? "<small>默认单位</small>" : ""}</td>
      <td>${esc(row.box_pos || "—")}</td><td>${esc(state)}</td>
    </tr>`;
  }

  function mount(slot, boxesReady) {
    const app = bridge();
    const project = app.state.project;
    const id = project.project.id;
    const path = `/api/projects/${id}/sample-import`;
    const projectCodes = (items, empty) => esc(items.map(sourceLabel).join("，") || empty);
    const choices = items => items.map(item => {
      const code = item.code && items.filter(sibling => sibling.code === item.code).length === 1 ? item.code : item.name;
      return `<option value="${esc(code)}">${esc(sourceLabel(item))}</option>`;
    }).join("");
    const missing = !project.groups.length || !project.material_types.length;
    slot.innerHTML = `<fieldset id="sample-import-controls">
      <div class="row sample-import-head">
        <h2>样本清单</h2>
        <details class="sample-codes"><summary>项目短码</summary>
          <p>分组　${projectCodes(project.groups, "请先添加分组")}</p>
          <p>材料　${projectCodes(project.material_types, "请先添加材料种类")}</p>
        </details>
        <button type="button" class="btn-ghost small right" data-act="sample-template">下载模板</button>
        <button type="button" class="btn-secondary" id="sample-import-choose">${root.LabIcons.icon("upload")} 选择 Excel / CSV</button>
        <input id="sample-import-file" type="file" accept=".xlsx,.csv,.tsv,.txt" hidden>
      </div>
      ${missing ? '<p class="sample-import-issue">请先在「分组」和「材料种类」中补齐本项目的分组与材料，再导入清单。</p>' : ""}
      <div id="sample-import-file-info" hidden>
        <span></span><label hidden>选择工作表<select id="sample-import-sheet"></select></label>
      </div>
      <div class="sample-paste">
        <label for="sample-import-data">从 Excel 粘贴表格，或将文件拖到这里</label>
        <button type="button" class="btn-ghost small" id="sample-import-clear">清空</button>
        <textarea id="sample-import-data" wrap="off" rows="4" spellcheck="false" autocomplete="off"
          placeholder="编号&#9;分组&#9;材料短码&#9;量&#9;单位&#10;可以只粘贴编号，或编号和数量两列。其余空项可在下方统一补齐。"></textarea>
      </div>
      <div class="sample-settings">
        <label>首行<select id="sample-import-header"><option value="auto">自动识别</option><option value="header">列名</option><option value="data">数据</option></select></label>
        <label>冻存盒<select id="sample-import-box" disabled><option value="">不放入冻存盒</option></select></label>
        <label>起始孔位<input id="sample-import-start" placeholder="首个空位" autocomplete="off" disabled></label>
        <button type="button" class="btn-secondary" id="sample-import-preview">重新预览</button>
      </div>
      <div class="sample-review-options">
        <details id="sample-import-defaults"><summary>统一补齐空白项<span></span></summary>
          <div class="sample-default-fields">
            <label>分组<select data-fill="group"><option value="">沿用表格</option>${choices(project.groups)}</select></label>
            <label>材料<select data-fill="material"><option value="">沿用表格</option>${choices(project.material_types)}</select></label>
            <label>数量<input type="number" data-fill="amount" min="0" step="any" placeholder="沿用表格"></label>
            <label>单位<select data-fill="unit"><option value="">空白按 μL</option>
              ${(app.state.options?.quantity_units || ["μL", "mL","g","份"]).map(unit => `<option>${esc(unit)}</option>`).join("")}
            </select></label>
          </div>
        </details>
        <div id="sample-import-columns"></div>
      </div>
      <label class="sample-existing" hidden><input id="sample-import-existing" type="checkbox"><span></span></label>
      <div class="row sample-import-result">
        <span role="status" aria-live="polite" id="sample-import-status"></span>
        <label hidden><input type="checkbox" id="sample-import-only-errors">只看问题行</label>
        <button type="button" class="btn right" id="sample-import-commit" disabled>确认入库</button>
      </div>
      <div id="sample-import-rows"></div>
    </fieldset>`;
    const control = name => slot.querySelector("#sample-import-" + name);
    const fields = control("controls"), editor = control("data"), status = control("status");
    const box = control("box"), start = control("start"), allow = control("existing");
    const header = control("header"), errorsOnly = control("only-errors"), commit = control("commit");
    const rows = control("rows"), columns = control("columns");
    const defaults = control("defaults");
    const fillFields = [...defaults.querySelectorAll("[data-fill]")];
    const getDefaults = () => Object.fromEntries(fillFields.filter(node => node.value).map(node => [node.dataset.fill, node.value]));
    const source = control("file-info"), sheet = control("sheet");
    const live = () => fields.isConnected && app.state.project === project;
    let revision = 0, timer, report = null, prepared = null, mapping = null, workbook = null, page = 0;

    function message(text, error = false) {
      status.textContent = text;
      status.classList.toggle("sample-import-issue", error);
    }
    const boxes = boxesReady.then(items => {
      if (!live()) return;
      box.insertAdjacentHTML("beforeend", items.map(b => {
        const location = [b.name, b.freezer, b.shelf, b.rack, "#" + b.id].filter(Boolean).join(" · ");
        return `<option value="${b.id}">${esc(location)}（空 ${b.capacity-b.occupied}）</option>`;
      }).join(""));
      box.disabled = false;
    }).catch(error => { if (live()) app.toast(error.message, true); });

    function resetReview() {
      clearTimeout(timer);
      revision++;
      prepared = report = null;
      commit.disabled = true;
      commit.textContent = "确认入库";
      errorsOnly.parentNode.hidden = true;
      rows.replaceChildren();
      return revision;
    }
    function resetOptions() {
      mapping = null;
      columns.replaceChildren();
      allow.checked = false;
      allow.parentNode.hidden = true;
      errorsOnly.checked = false;
    }
    function request() {
      const data = {...inputData(editor.value), header:header.value, defaults:getDefaults(), allow_existing:allow.checked,
        box_id:box.value ? Number(box.value) : null, box_start:box.value ? start.value.trim() : ""};
      if (mapping) data.columns = mapping;
      return data;
    }
    function renderRows() {
      if (!report?.rows.length) { rows.replaceChildren(); return; }
      const all = errorsOnly.checked ? report.rows.filter(row => row.errors.length) : report.rows;
      const subset = all.slice(page * pageSize, (page + 1) * pageSize);
      const pages = Math.ceil(all.length / pageSize);
      rows.innerHTML = `<div class="table-wrap"><table aria-label="样本清单预览">
        <thead><tr><th>源行</th><th>样本编号</th><th>分组</th><th>材料与批号</th><th>数量</th><th>孔位</th><th>核对结果</th></tr></thead>
        <tbody>${subset.map(row => rowMarkup(row, report.fields)).join("")}</tbody></table></div>
        ${pages > 1 ? `<div class="row sample-import-pages">
          <button type="button" class="btn-ghost small" data-turn="-1" ${page ? "" : "disabled"}>上一页</button>
          <span>${page+1} / ${pages}</span><button type="button" class="btn-ghost small" data-turn="1" ${page+1 < pages ? "" : "disabled"}>下一页</button>
        </div>` : ""}`;
    }

    async function preview() {
      if (fields.disabled || !live()) return;
      const ticket = resetReview();
      if (!editor.value.trim()) { message(""); return; }
      message("正在核对分组、批次和孔位…");
      try {
        const data = request();
        const result = await app.api("POST", path, {...data, preview:true});
        if (ticket !== revision || !live()) return;
        report = result;
        page = 0;
        if (report.need_defaults) defaults.open = true;
        const wasOpen = columns.querySelector("details")?.open;
        columns.innerHTML = mappingMarkup(result);
        if (wasOpen) columns.querySelector("details").open = true;
        const issues = result.rows.filter(row => row.errors.length).length;
        errorsOnly.parentNode.hidden = !issues;
        if (!issues) errorsOnly.checked = false;
        allow.parentNode.hidden = !result.existing_count;
        allow.nextElementSibling.textContent = `已核对 ${result.existing_count || 0} 行同编号、同材料的已有批次，确认另增批次`;
        renderRows();
        if (!result.valid) {
          message(result.errors.join("。") || `${result.count} 行中有 ${issues} 行需修改。点源行号可定位原文，整批尚未入库。`, true);
          return;
        }
        const destination = result.placement;
        const note = destination ? `${destination.location} #${destination.id} · ${destination.positions[0]} 起，按空位顺排` : "不放入冻存盒";
        message(`新增 ${result.new_samples} 个样本，登记 ${result.count} 个批次。${note}`);
        prepared = {...data, plan_token:result.plan_token, operation_id:
          [...crypto.getRandomValues(new Uint32Array(4))].map(v => v.toString(16).padStart(8,"0")).join("")};
        commit.textContent = `确认入库 ${result.count} 批`;
        commit.disabled = false;
      } catch (error) {
        if (ticket === revision && live()) message(error.message, true);
      }
    }
    function queuePreview() {
      resetReview();
      message(editor.value.trim() ? "等待核对…" : "");
      timer = setTimeout(preview, 250);
    }

    async function load(file, boxId, selected = "") {
      if (fields.disabled || !live()) return;
      const ticket = resetReview();
      resetOptions();
      message("正在读取文件…");
      try {
        if (boxId != null) {
          await boxes;
          if (!live() || ticket !== revision) return;
          box.value = String(boxId || "");
          start.disabled = !box.value;
          if (boxId && !box.value) throw Error("所选冻存盒不可用，请重新选择");
        }
        if (!selected) workbook = file;
        const sourceData = await fileData(file);
        if (!live() || ticket !== revision) return;
        const result = await app.api("POST", path, {...sourceData, read:true, sheet:selected});
        if (!live() || ticket !== revision) return;
        source.hidden = false;
        source.querySelector("span").textContent = file.name;
        sheet.parentNode.hidden = result.sheets.length < 2;
        sheet.innerHTML = '<option value="">请选择工作表</option>' + result.sheets.map(name =>
          `<option value="${esc(name)}">${esc(name)}</option>`).join("");
        sheet.value = result.sheet;
        if (!result.table) {
          editor.value = "";
          message("文件包含多张工作表，请选择要导入的一张。");
          return;
        }
        header.value = "auto";
        editor.value = editable(result.table);
        if (result.sheet) source.querySelector("span").textContent += " · 请核对编号前导零和日期，保留显示格式可直接从 Excel 粘贴";
        await preview();
      } catch (error) {
        if (live() && ticket === revision) {
          if (!selected) { workbook = null; source.hidden = true; }
          message(error.message, true);
        }
      }
    }

    async function submit() {
      if (!live() || slot.hidden || fields.disabled || !prepared || commit.disabled) return;
      const {operation_id, plan_token, ...reviewed} = prepared;
      let updated;
      try { updated = request(); } catch { await preview(); return; }
      if (JSON.stringify(reviewed) !== JSON.stringify(updated)) {
        await preview();
        return;
      }
      fields.disabled = true;
      commit.disabled = true;
      message("正在登记清单…");
      let saved;
      try {
        saved = await app.api("POST", path, {...reviewed, operation_id, plan_token});
      } catch (error) {
        if (live()) {
          fields.disabled = false;
          prepared = null;
          message(error.message + "。请重新预览后再确认。", true);
        }
        return;
      }
      if (!live()) return;
      prepared = null;
      const text = `已登记 ${saved.count} 个批次${saved.placed.length ? "并写入冻存盒" : ""}`;
      try {
        await app.openProject(id, "samples", {mode:slot.hidden ? app.state.sampleMode : "inventory"});
        app.toast(text);
      } catch {
        message(text + "。列表刷新失败，请重新打开项目核对。", true);
      }
    }

    control("choose").onclick = () => control("file").click();
    control("file").onchange = event => {
      const file = event.target.files[0];
      event.target.value = "";
      if (file) load(file);
    };
    for (const event of ["dragover", "dragleave", "drop"]) slot.addEventListener(event, e => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      if (fields.disabled) return;
      slot.classList.toggle("sample-drag", event === "dragover");
      if (event === "drop") {
        if (e.dataTransfer.files.length !== 1) {
          resetReview();
          message("一次请拖入一张清单。多张工作表可在文件读取后选择。", true);
        } else load(e.dataTransfer.files[0]);
      }
    });
    sheet.onchange = () => {
      if (sheet.value && workbook) {
        editor.value = "";
        load(workbook, undefined, sheet.value);
      } else {
        resetReview(); resetOptions(); editor.value = "";
        message("请选择要导入的工作表。");
      }
    };
    control("clear").onclick = () => {
      resetReview(); resetOptions(); editor.value = "";
      header.value = "auto"; workbook = null; source.hidden = true;
      for (const node of fillFields) node.value = "";
      defaults.querySelector("span").textContent = "";
      message(""); editor.focus();
    };
    editor.addEventListener("input", e => {
      if (e.isComposing) { resetReview(); return; }
      if (source.hidden === false) {
        source.querySelector("span").textContent = "已编辑 · 当前按文本框内容预览";
      }
      if (mapping && editor.value.trim() && report?.header &&
          editor.value.split("\n").find(line => line.trim())?.split("\t").length !== mapping.length) resetOptions();
      if (!editor.value.trim() || e.inputType === "insertFromPaste") resetOptions();
      allow.checked = false;
      queuePreview();
    });
    editor.addEventListener("compositionend", () => { allow.checked = false; queuePreview(); });
    defaults.addEventListener("input", () => {
      allow.checked = false;
      const values = Object.values(getDefaults());
      defaults.querySelector("span").textContent = values.length ? "　" + values.join(" · ") : "";
      queuePreview();
    });
    columns.addEventListener("change", () => {
      mapping = Array.from(columns.querySelectorAll("[data-column]"), node => node.value);
      allow.checked = false;
      preview();
    });
    header.onchange = () => { resetOptions(); preview(); };
    allow.onchange = preview;
    box.onchange = () => { start.disabled = !box.value; start.value = ""; preview(); };
    start.oninput = queuePreview;
    errorsOnly.onchange = () => { page = 0; renderRows(); };
    rows.onclick = event => {
      const target = event.target.closest("button");
      if (!target) return;
      if (target.dataset.turn) { page += Number(target.dataset.turn); renderRows(); return; }
      const index = Number(target.dataset.line) - 1;
      const lines = editor.value.split("\n");
      const offset = lines.slice(0,index).reduce((n,line) => n + line.length + 1, 0);
      editor.focus();
      editor.setSelectionRange(offset, offset + (lines[index] || "").length);
      editor.scrollTop = Math.max(0, index-1) * parseFloat(getComputedStyle(editor).lineHeight);
    };
    control("preview").onclick = preview;
    commit.onclick = submit;
    controllers.set(slot, {load});
  }

  function importFile(slot, file, boxId) {
    const controller = controllers.get(slot);
    if (!controller) throw Error("请重新打开样本清单");
    return controller.load(file, boxId);
  }

  root.LabSampleImport = {mount, importFile, editable, inputData};
})(globalThis);
