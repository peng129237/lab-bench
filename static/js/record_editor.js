/* Desktop affordances for generic records and SOPs. Bind only to the visible form. */
(function (root) {
  const tools = root.LabRecordTools;
  const bridge = () => root.LabBridge;
  const esc = value => bridge().esc(value);
  const byId = id => document.getElementById(id);
  const preparations = new WeakMap();

  function timerButton(text) {
    const ms = tools.durationMs(text);
    if (!ms) return "";
    const label = tools.formatDuration(ms);
    return `<button type="button" data-step-time class="btn-secondary small" title="立即开始 ${label} 计时">计时 ${label}</button>`;
  }
  function stepsHtml(steps) {
    return steps.map((step, index) => `<div class="added-row" data-step-row>
      <label class="check"><input data-step-done type="checkbox" ${step.done ? "checked" : ""}>完成</label>
      <input data-step-text aria-label="步骤 ${index+1}" value="${esc(step.text)}">
      <span data-step-clock>${timerButton(step.text)}</span>
      <button type="button" class="btn-ghost small" data-act="remove-step" data-index="${index}">移除</button>
    </div>`).join("");
  }

  // Native dialogs leave the underlying record or SOP sheet mounted and inert.
  function dialog(title, content, action, apply) {
    const box = document.createElement("dialog");
    box.className = "record-pop";
    box.setAttribute("aria-labelledby", "record-pop-title");
    box.innerHTML = `<form class="stack" autocomplete="off">
      <h2 id="record-pop-title">${title}</h2>${content}
      <p class="help" role="alert" hidden></p>
      <div class="row"><button type="button" class="btn-ghost right" data-cancel>取消</button>
        <button type="submit" class="btn">${action}</button></div></form>`;
    const error = box.querySelector('[role="alert"]');
    const accept = box.querySelector('[type="submit"]');
    const cancel = box.querySelector("[data-cancel]");
    function report(message) {
      error.hidden = !message;
      error.textContent = message || "";
    }
    cancel.onclick = () => box.close();
    box.addEventListener("close", () => box.remove(), {once:true});
    box.addEventListener("cancel", event => { if (cancel.disabled) event.preventDefault(); });
    box.addEventListener("keydown", event => {
      event.stopPropagation();
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") event.preventDefault();
    });
    box.addEventListener("submit", async event => {
      event.preventDefault();
      if (accept.disabled) return;
      report("");
      accept.disabled = cancel.disabled = true;
      try {
        if (await apply(box) === false) {
          accept.disabled = cancel.disabled = false;
          return;
        }
        box.close();
      } catch (failure) {
        report(failure.message);
        accept.disabled = cancel.disabled = false;
      }
    });
    document.body.append(box);
    box.showModal();
    return {box, accept, report};
  }

  function bindStepPaste(form, selector, append) {
    function show(text) {
      const {box, accept, report} = dialog("批量添加步骤",
        `<label>每行一个步骤<textarea rows="6" autofocus placeholder="粘贴步骤，空行会跳过"></textarea></label>
          <p class="help" data-count></p>`, "追加步骤", () => {
          if (!form.isConnected) throw Error("已离开原来的编辑页");
          append(tools.parseSteps(input.value));
        });
      const input = box.querySelector("textarea");
      const count = box.querySelector("[data-count]");
      input.value = text;
      function preview() {
        report("");
        count.textContent = "保留原有步骤和顺序。";
        accept.disabled = true;
        if (!input.value.trim()) return;
        try {
          const lines = tools.parseSteps(input.value);
          const timed = lines.filter(line => tools.durationMs(line)).length;
          count.textContent = `追加 ${lines.length} 个步骤${timed ? `，其中 ${timed} 个可以一键计时` : ""}。保留已有步骤。`;
          accept.disabled = false;
        } catch (error) { report(error.message); }
      }
      input.addEventListener("input", preview);
      preview();
    }
    form.querySelector("[data-paste-steps]").addEventListener("click", () => show(""));
    form.addEventListener("paste", event => {
      if (!event.target.matches(selector)) return;
      const text = event.clipboardData?.getData("text/plain") || "";
      if (text.trim().match(/\r|\n/)) { event.preventDefault(); show(text); }
    });
  }

  function bindTable(form, draft, editor) {
    const undo = form.querySelector("[data-undo-table]");
    const table = () => ({columns:draft.columns, rows:draft.rows});
    function paint(next) {
      draft.columns = next.columns;
      draft.rows = next.rows;
      editor.table();
      undo.hidden = !draft.beforePaste;
    }
    function show(text) {
      editor.read();
      const old = table();
      const {box, accept, report} = dialog("粘贴 Excel 结果",
        `<label>从表格复制一块连续区域<textarea rows="4" autofocus placeholder="在这里按 Ctrl + V"></textarea></label>
          <div class="row">
            <label class="check"><input type="checkbox" data-header>第一行是列名</label>
            ${old.rows.length ? `<label class="right"><select data-mode aria-label="粘贴方式"><option value="append">追加到表尾</option><option value="replace">替换整表</option></select></label>` : ""}
          </div>
          <p class="help" data-summary aria-live="polite"></p>
          <div class="table-wrap" data-preview hidden></div>`, "粘贴到记录", () => {
          if (!form.isConnected) throw Error("已离开原来的实验记录");
          const next = merge();
          draft.beforePaste = old;
          paint(next);
          bridge().toast(`已粘贴 ${next.added} 行，保存记录后生效`);
        });
      const input = box.querySelector("textarea");
      const header = box.querySelector("[data-header]");
      const mode = box.querySelector("[data-mode]");
      const summary = box.querySelector("[data-summary]");
      const preview = box.querySelector("[data-preview]");
      let guessed = false;
      function merge() {
        return tools.mergeTable(old, tools.parseTable(input.value), header.checked, mode?.value === "replace");
      }
      function refresh() {
        report("");
        preview.hidden = true;
        accept.disabled = true;
        const replacing = mode?.value === "replace";
        summary.textContent = "按列预览，确认后才会改动当前表格。";
        if (!input.value.trim()) return;
        try {
          if (!guessed) {
            const grid = tools.parseTable(input.value);
            header.checked = grid.length > 1 && (tools.sameColumns(grid[0],old.columns) ||
              /^(编号|项目|序号|样本|样本编号|孔位|孔号|name|id|sample|sample id|well)$/i.test(grid[0][0].trim()));
            guessed = true;
          }
          const next = merge();
          const rows = next.rows.slice(-next.added).slice(0, 6);
          const changes = replacing ? `将替换原表的 ${old.rows.length} 行。` : old.rows.length ? `追加后共 ${next.rows.length} 行。` : "";
          summary.textContent = `${next.added} 行 × ${next.columns.length} 列。${changes}${next.added > 6 ? "预览前 6 行。" : ""}`;
          preview.innerHTML = `<table><thead><tr>${next.columns.map(name => `<th>${esc(name)}</th>`).join("")}</tr></thead>
            <tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${esc(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
          preview.hidden = false;
          accept.textContent = replacing ? "确认替换整表" : `粘贴 ${next.added} 行`;
          accept.disabled = false;
        } catch (error) { report(error.message); }
      }
      input.addEventListener("input", refresh);
      header.addEventListener("change", () => { guessed = true; refresh(); });
      mode?.addEventListener("change", refresh);
      input.value = text;
      refresh();
    }
    function invalidate() {
      delete draft.beforePaste;
      undo.hidden = true;
    }
    undo.hidden = !draft.beforePaste;
    undo.addEventListener("click", () => {
      if (!draft.beforePaste) return;
      const original = draft.beforePaste;
      invalidate();
      paint(original);
      bridge().toast("已恢复粘贴前的表格");
    });
    form.querySelector("[data-paste-table]").addEventListener("click", () => show(""));
    const area = byId("record-table");
    area.addEventListener("input", invalidate);
    form.addEventListener("click", event => {
      if (event.target.closest('[data-act="add-result-column"],[data-act="add-result-row"],[data-act="remove-result-row"]')) invalidate();
    });
    area.addEventListener("paste", event => {
      const text = event.clipboardData?.getData("text/plain") || "";
      if (/[\t\r\n]/.test(text)) { event.preventDefault(); show(text); }
    });
    return invalidate;
  }

  function repeatRecord(record, dirty, form) {
    const project = bridge().state.project;
    const assigned = new Set(project.records.map(other => other.title));
    const base = record.title.replace(/ · 复做 \d+$/, "");
    let n = 1;
    while (assigned.has(`${base} · 复做 ${n}`)) n++;
    dialog("再做一次",
      `<label>新记录标题<input name="title" required autofocus value="${esc(`${base} · 复做 ${n}`)}"></label>
        <label>日期<input type="date" name="date" required value="${bridge().today()}"></label>
        <p>沿用已保存的目的、方案、步骤、表头和标签。新记录为「计划中」，所有步骤重新开始。</p>
        <p class="help">不复制结果、附件、SOP 引用、样本或试剂，不扣库存。</p>
        ${dirty ? '<p class="record-caution">当前改动还未正式保存，不会带入新记录。返回原记录可继续编辑。</p>' : ""}`,
      "创建并打开", async box => {
        if (!form.isConnected || project !== bridge().state.project) throw Error("已离开原记录，请重新打开");
        const plan = tools.repeatPlan(record, box.querySelector('[name="title"]').value, box.querySelector('[name="date"]').value);
        const saved = await bridge().api("POST", `/api/projects/${project.project.id}/records`, plan);
        if (!form.isConnected || project !== bridge().state.project) return;
        try { await bridge().openRecord(project.project.id, saved.id); }
        catch (error) { bridge().toast("已创建记录，打开失败。可在实验列表中找到它。" + error.message, true); }
      });
  }

  function mount(record, editor) {
    const form = byId("record-form");
    const draft = bridge().state.recordDraft;
    const bar = byId("record-draft-bar");
    const path = `/api/records/${record.id}/draft`;
    const guard = () => form.isConnected && draft === bridge().state.recordDraft;
    draft.baseline ??= JSON.stringify(editor.read());
    const dirty = () => draft.baseline !== JSON.stringify(editor.read());
    document.querySelector("[data-repeat-record]").addEventListener("click", () => repeatRecord(record, dirty(), form));
    const invalidate = bindTable(form, draft, editor);
    bindStepPaste(form, "[data-step-text]", lines => {
      editor.read();
      draft.steps = draft.steps.filter(step => step.text).concat(lines.map(text => ({text, done:false})));
      editor.steps();
    });
    form.addEventListener("input", event => {
      if (event.target.matches("[data-step-text]")) {
        const clock = event.target.closest("[data-step-row]").querySelector("[data-step-clock]");
        clock.innerHTML = timerButton(event.target.value);
      }
    });

    let stored, loading, busy = false;
    const stamp = () => ({record_revision:draft.revision, draft_token:stored?.draft_token});
    function status() {
      const pending = stored?.draft_token && stored.draft_token !== draft.acknowledged;
      const info = stored?.draft_token ? `${stored.stale ? "原记录已更新" : pending ? "有待恢复草稿" : "上次暂存"} · ${stored.updated_at}` : "仅存本机 · 暂存不扣用量";
      bar.innerHTML = `<span class="help">${esc(info)}</span>
        ${stored?.draft_token ? `<button type="button" class="btn-secondary small" data-restore>${stored.stale ? "查看旧草稿" : "恢复草稿"}</button>
          <button type="button" class="btn-ghost small" data-discard>删除草稿</button>` : ""}
        <button type="button" class="btn-secondary small right" data-stash title="暂存当前内容到本机台账（Ctrl + S）">暂存草稿</button>`;
    }
    async function load() {
      bar.innerHTML = '<span class="help">正在检查本机草稿…</span>';
      try {
        const item = await bridge().api("GET", path);
        if (!guard()) return;
        if (item.record_revision !== draft.revision) throw Error("原记录已更新，请重新打开并核对");
        stored = item;
        status();
      } catch (error) {
        if (guard()) bar.innerHTML = `<span class="record-caution">${esc(error.message)}</span><button type="button" class="btn-secondary small" data-retry>重试</button>`;
      }
    }
    async function confirmPending(text) {
      if (!stored.draft_token || stored.draft_token === draft.acknowledged) return true;
      return root.LabDialogs.ask({title:"还有未恢复的草稿", message:`${text}将覆盖 ${stored.updated_at} 的草稿，是否继续？`, accept:text});
    }
    async function restore() {
      if (stored.stale) {
        const {box} = dialog("旧草稿仅供核对",
          '<p>原记录已经更新。可复制需要的内容，当前表单和库存保持不变。</p><label>草稿内容<textarea rows="10" readonly></textarea></label>',
          "知道了", () => {});
        box.querySelector("textarea").value = JSON.stringify(stored.draft,null,2);
        return;
      }
      if (dirty() && !await root.LabDialogs.ask({
        title:"恢复暂存草稿？", message:"当前表单里未暂存的修改会被替换。正式记录和库存保持不变。", accept:"恢复草稿",
      })) return;
      if (!guard()) return;
      const fresh = await bridge().api("GET", path);
      if (!guard()) return;
      if (fresh.stale || fresh.draft_token !== stored.draft_token || fresh.record_revision !== draft.revision || !fresh.draft) {
        throw Error("草稿或记录已更新，请重新打开后核对");
      }
      const item = fresh.draft;
      const lots = bridge().state.project.lots;
      const fields = ["title","status","objective","protocol","results","conclusion","tags"];
      fields.forEach(key => { byId("record-" + key).value = item[key] ?? ""; });
      byId("record-date").value = item.record_date || "";
      byId("record-attachments").value = (item.attachments || []).join("\n");
      Object.assign(draft, {
        steps:item.steps || [], columns:item.results_table?.columns || [], rows:item.results_table?.rows || [],
        inputs:(item.inputs || []).map(link => ({...link, sample_id:lots.find(lot => lot.id === link.lot_id)?.sample_id})),
        reagents:item.reagents || [], sop_ref:item.sop_ref || "", sopId:item.sop_id,
        reapplySop:item.reapply_sop, acknowledged:fresh.draft_token,
      });
      if (byId("sop-ref")) byId("sop-ref").value = draft.sop_ref;
      invalidate();
      editor.steps(); editor.table(); editor.links();
      status();
      bridge().toast("已恢复到表单，尚未正式保存或扣减用量");
    }

    async function operate(button) {
      if (busy || !guard()) return;
      if (button.hasAttribute("data-retry")) { loading = load(); return; }
      busy = true;
      button.disabled = true;
      try {
        if (button.hasAttribute("data-restore")) return await restore();
        const discard = button.hasAttribute("data-discard");
        if (discard && !await root.LabDialogs.ask({
          title:"删除暂存草稿？", message:"这份草稿将无法恢复。当前表单和正式记录保持不变。", accept:"删除草稿", destructive:true,
        })) return;
        if (!discard && !await confirmPending("暂存")) return;
        if (!guard()) return;
        const body = { ...stamp(), draft:discard ? null : editor.read() };
        const saved = await bridge().api("PUT", path, body);
        if (!guard()) return;
        stored = saved;
        draft.acknowledged = saved.draft_token;
        status();
        bridge().toast(discard ? "已删除暂存草稿" : "已暂存到本机台账，未扣减用量");
      } catch (error) { bridge().toast(error.message, true); }
      finally { busy = false; button.disabled = false; }
    }
    bar.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (button) void operate(button);
    });
    form.addEventListener("keydown", event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s" && !event.isComposing) {
        event.preventDefault();
        if (!event.repeat) bar.querySelector("[data-stash]")?.click();
      }
    });
    loading = load();
    preparations.set(form, async () => {
      await loading;
      if (!guard()) return;
      if (!stored) throw Error("未能核对草稿，请重试");
      if (busy) throw Error("正在更新草稿，请稍候");
      if (!await confirmPending("保存记录") || !guard()) return;
      const payload = editor.read();
      payload.inputs = payload.inputs.filter(item => item.amount !== "");
      payload.reagents = payload.reagents.filter(item => item.amount !== "");
      return {...payload, ...stamp(), kind:record.kind};
    });
  }

  root.LabRecordEditor = {
    mount, timerButton, bindStepPaste, stepsHtml, dialog,
    prepareSave:form => preparations.get(form)?.(),
  };
})(globalThis);
