/* Local, read-only meeting brief. No report text is stored between drawer visits. */
(function (root) {
  "use strict";
  const bridge = () => root.LabBridge;
  const esc = value => bridge().esc(value);
  const icon = (name, size = 16) => root.LabIcons?.icon(name, size) || "";
  const api = (action, body) => bridge().api("POST", "/api/progress/" + action, body);
  const periods = [["week", "本周"], ["previous", "上周"], ["last7", "近七日"], ["custom", "自选"]];
  const dateAttrs = 'type="date" min="1900-01-01" max="9998-12-31" required';
  let resume = null;

  function summary(data, rows) {
    const parts = [data.heading];
    for (const group of data.groups) {
      const selected = rows.filter(r => r.group === group);
      if (selected.length) parts.push([group + "（" + selected.length + " 项）",
        ...selected.map(r => r.line)].join("\n"));
    }
    return parts.join("\n\n");
  }

  function download(file) {
    const blob = new Blob([Uint8Array.from(atob(file.xlsx_base64), c => c.charCodeAt(0))],
      {type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = file.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  // LabDaily.open starts on today. Use its date control without invoking a plan action.
  async function openPlan(row) {
    await root.LabDaily.open();
    const board = document.getElementById("daily-board");
    const input = board?.querySelector("[data-daily-date]");
    if (!input) return;
    if (input.value !== row.date) {
      await new Promise(resolve => {
        function done() { observer.disconnect(); clearTimeout(timeout); resolve(); }
        const observer = new MutationObserver(() => {
          if (!input.isConnected || !board.hasAttribute("aria-busy")) done();
        });
        const timeout = setTimeout(done, 8000);
        observer.observe(board, {subtree:true, childList:true, attributes:true, attributeFilter:["aria-busy"]});
        input.value = row.date;
        input.dispatchEvent(new Event("change", {bubbles:true}));
      });
    }
    if (!board.isConnected || board.closest("[hidden]")) return;
    const item = board.querySelector('[data-daily-id="' + CSS.escape(row.id) + '"]')?.closest("article");
    if (!item) throw Error("找不到原安排，请刷新周报后重试。");
    const details = item.closest("details");
    if (details) details.open = true;
    item.tabIndex = -1;
    item.focus({preventScroll:true});
    item.scrollIntoView({block:"center"});
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      item.animate([{backgroundColor:"var(--accent-soft)"}, {backgroundColor:"transparent"}], 1500);
    }
  }

  function rowHtml(row, index, project, checked, acrossYears) {
    const when = acrossYears ? row.date : row.date.slice(5);
    const status = row.status === "已完成" ? "done" :
      ["失败需重做", "逾期待办"].includes(row.status) ? "urgent" : "pending";
    const attrs = row.kind === "run" ?
      'data-kind="workflow" data-id="' + esc(row.workflow_id) + '" data-run="' + esc(row.id) + '"' : "";
    return '<div class="pr-row">' +
      '<label><input type="checkbox" data-pr-index="' + index + '"' + (checked ? " checked" : "") + '>' +
      '<time datetime="' + esc(row.date) + '">' + esc(when) + '</time>' +
      '<span class="pr-item"><strong>' + esc(row.title) + '</strong><span class="pr-meta">' +
      '<span class="pr-' + status + '">' + esc(row.status) + '</span>' +
      [row.time, project].filter(Boolean).map(value => '<span>' + esc(value) + '</span>').join("") +
      '</span></span></label>' +
      '<button type="button" data-pr="source" data-index="' + index + '" ' + attrs +
      ' aria-label="查看' + esc(row.source) + '，' + esc(row.title) + '">' + esc(row.source) +
      icon("chevron-right", 14) + '</button></div>';
  }

  function layout() {
    return '<section id="progress-report" role="dialog" aria-modal="true" aria-labelledby="pr-title">' +
      '<header class="sheet-head"><h2 id="pr-title" tabindex="-1">项目周报</h2>' +
      '<button type="button" data-pr="refresh" title="重新读取台账">' + icon("rotate") + ' 刷新</button>' +
      '<button type="button" class="icon-close" data-pr="close" aria-label="关闭周报">' + icon("x", 18) + '</button></header>' +
      '<div class="pr-scroll"><div class="pr-filters">' +
      '<label class="pr-project">项目<select aria-label="选择项目" disabled></select></label>' +
      '<div class="pr-dates"><div role="group" aria-label="日期区间" class="pr-periods">' +
      periods.map(([id, title]) => '<button type="button" data-pr="period" data-value="' + id + '">' +
        title + '</button>').join("") + '</div><span class="pr-range"></span></div>' +
      '<form hidden><label>开始日期<input name="start" ' + dateAttrs + '></label>' +
      '<label>结束日期<input name="end" ' + dateAttrs + '></label>' +
      '<button class="btn-secondary" type="submit">查看</button></form></div>' +
      '<div class="pr-content"><p role="status">正在整理周报…</p></div>' +
      '<textarea hidden readonly aria-label="组会提要"></textarea></div>' +
      '<div class="pr-notice" hidden role="alert"></div>' +
      '<footer><label><input data-pr-all type="checkbox" disabled>全选</label>' +
      '<span class="pr-count" aria-live="polite"></span>' +
      '<button type="button" data-pr="preview" aria-pressed="false" disabled>预览提要</button>' +
      '<button type="button" data-pr="export" class="btn-secondary" disabled>' + icon("download") + ' 导出 Excel</button>' +
      '<button type="button" data-pr="copy" class="btn" disabled>' + icon("copy") + ' 复制提要</button>' +
      '</footer></section>';
  }

  async function open(projectId = null) {
    const app = bridge(), previous = document.activeElement;
    const saved = resume && (resume.project_id === projectId ||
      (projectId === null && resume.origin === null)) ? resume : null;
    resume = null;
    const omitted = saved?.omitted || new Set();
    let project = saved ? saved.project_id : projectId;
    let period = saved?.period || "week", data, busy = false, previewing = false, listPosition = 0;
    app.openSheet(layout());
    const panel = document.getElementById("progress-report");
    const find = selector => panel.querySelector(selector);
    const all = selector => [...panel.querySelectorAll(selector)];
    const alive = () => panel.isConnected && !panel.closest("[hidden]");
    const scroll = find(".pr-scroll"), body = find(".pr-content"), box = find("textarea");
    const form = find("form"), select = find("select"), notice = find(".pr-notice");
    const start = form.elements.namedItem("start"), end = form.elements.namedItem("end");
    const active = () => data?.items.filter(item => !omitted.has(item.key)) || [];
    const filters = () => ({project_id:project, period, ...(period === "custom" ?
      {start:start.value, end:end.value} : {})});
    const button = name => find('[data-pr="' + name + '"]');
    start.value = saved?.start || "";
    end.value = saved?.end || "";
    find("h2").focus({preventScroll:true});

    function message(text = "") {
      notice.textContent = text;
      notice.hidden = !text;
    }

    function adjust() {
      const rows = active(), count = rows.length, total = data?.items.length || 0;
      const toggle = (el, n, size) => {
        el.checked = n > 0 && n === size;
        el.indeterminate = n > 0 && n < size;
        el.disabled = !size || previewing;
      };
      toggle(find("[data-pr-all]"), count, total);
      all("[data-pr-group]").forEach(el => {
        const group = data.groups[Number(el.dataset.prGroup)];
        const size = data.items.filter(r => r.group === group).length;
        const n = rows.filter(r => r.group === group).length;
        toggle(el, n, size);
        el.nextElementSibling.textContent = n + " / " + size;
      });
      find(".pr-count").textContent = total ? "已选 " + count + " 项" : "";
      for (const key of ["copy", "export", "preview"]) button(key).disabled = !count;
      button("preview").textContent = previewing ? "返回勾选" : "预览提要";
      button("preview").setAttribute("aria-pressed", String(previewing));
      box.hidden = !previewing;
      body.hidden = previewing;
    }

    function showPreview(show) {
      if (show && !previewing) listPosition = scroll.scrollTop;
      previewing = show;
      adjust();
      scroll.scrollTop = show ? 0 : listPosition;
      if (show) {
        box.value = summary(data, active());
        box.setSelectionRange(0, 0);
        box.scrollTop = 0;
        box.focus({preventScroll:true});
      }
    }

    function render() {
      const projects = new Map(data.projects.map(p => [p.id, p.title]));
      select.innerHTML = '<option value="">全部项目</option>' + data.projects.map(p =>
        '<option value="' + esc(p.id) + '">' + esc(p.title) + '</option>').join("");
      select.value = project ?? "";
      select.disabled = !projects.size;
      start.value = data.start;
      end.value = data.end;
      find(".pr-range").textContent = period === "custom" ? "" : data.start + " 至 " + data.end;
      if (!data.items.length) {
        body.innerHTML = '<div class="pr-empty">' + icon("calendar", 28) + (projects.size ?
          '<strong>这段时间没有可汇报的条目</strong>试试其他日期或项目。仅列出有日期且关联项目的实验、记录和安排。' :
          '<strong>还没有项目</strong>创建项目并登记实验、记录或安排后，即可在这里整理周报。') + '</div>';
        return;
      }
      const across = data.start.slice(0, 4) !== data.end.slice(0, 4);
      body.innerHTML = data.groups.map((group, i) => {
        const rows = data.items.map((row, index) => row.group === group ?
          rowHtml(row, index, project === null ? projects.get(row.project_id) : "",
            !omitted.has(row.key), across) : "").join("");
        return rows ? '<section class="pr-group"><h3><label><input type="checkbox" data-pr-group="' +
          i + '" aria-label="全选' + esc(group) + '">' + esc(group) +
          '<small></small></label><button type="button" data-pr="fold" aria-expanded="true" ' +
          'aria-controls="pr-rows-' + i + '"><span>收起</span>' + icon("chevron-right", 14) +
          '</button></h3><div id="pr-rows-' + i + '">' + rows + '</div></section>' : "";
      }).join("") + '<p class="pr-note">按实验、记录或安排的登记日期归集，显示当前状态。仅含关联项目的条目，分享前请核对标题。</p>';
    }

    function reset(text) {
      data = null;
      previewing = false;
      box.value = "";
      message();
      scroll.scrollTop = 0;
      body.innerHTML = '<p class="pr-info" role="status">' + esc(text) + '</p>';
      find(".pr-range").textContent = "";
      form.hidden = period !== "custom";
      for (const el of all('[data-pr="period"]')) {
        el.setAttribute("aria-pressed", String(period === el.dataset.value));
      }
      adjust();
    }

    // Keep visible filters and selection tied to the exact request in flight.
    async function read(action, params) {
      const focus = document.activeElement;
      const controls = all("select:enabled,input:enabled,form button:enabled,footer button:enabled");
      controls.forEach(el => { el.disabled = true; });
      try {
        return await api(action, params);
      } finally {
        controls.forEach(el => { el.disabled = false; });
        if (alive() && controls.includes(focus) && document.activeElement === document.body) {
          focus.focus({preventScroll:true});
        }
      }
    }

    async function load() {
      reset("正在整理周报…");
      try {
        const next = await read("preview", filters());
        if (!alive()) return;
        data = next;
        render();
      } catch (error) {
        if (!alive()) return;
        reset(error.message || "未能读取条目，请刷新重试。");
        body.innerHTML += '<button type="button" data-pr="refresh" class="btn-secondary">重试</button>' +
          (project !== null ? '<button type="button" data-pr="all-projects">查看全部项目</button>' : "");
      }
    }

    async function run(task) {
      if (busy) return;
      busy = true;
      panel.setAttribute("aria-busy", "true");
      message();
      try {
        await task();
      } catch (error) {
        if (alive()) message(error.message || "操作未完成，请重试。");
        else app.toast(error.message || "无法查看来源。", true);
      } finally {
        busy = false;
        panel.removeAttribute("aria-busy");
        if (alive()) adjust();
      }
    }

    async function act(el) {
      const action = el.dataset.pr;
      if (action === "refresh") return load();
      if (action === "all-projects") { project = null; return load(); }
      if (action === "period") {
        period = el.dataset.value;
        if (period === "custom") {
          form.hidden = false;
          find(".pr-range").textContent = "";
          all('[data-pr="period"]').forEach(b => b.setAttribute("aria-pressed", String(b === el)));
          start.focus();
          return;
        }
        return load();
      }
      if (!data) return;
      if (action === "preview") return showPreview(!previewing);
      if (action === "fold") {
        const rows = find("#" + el.getAttribute("aria-controls"));
        rows.hidden = !rows.hidden;
        el.setAttribute("aria-expanded", String(!rows.hidden));
        el.querySelector("span").textContent = rows.hidden ? "展开" : "收起";
        return;
      }
      if (action === "source") {
        const row = data.items[Number(el.dataset.index)];
        resume = {...filters(), origin:projectId, omitted};
        if (row.kind === "plan") return openPlan(row);
        app.closeSheet();
        if (row.kind === "record") return app.openRecord(row.project_id, row.id);
        return app.openEvent(row.project_id, el);
      }
      const rows = active();
      if (!rows.length) return;
      if (action === "copy") {
        try {
          await navigator.clipboard.writeText(summary(data, rows));
          if (alive()) app.toast("已复制 " + rows.length + " 项组会提要");
        } catch {
          if (!alive()) return;
          showPreview(true);
          box.select();
          message("未获得剪贴板权限，已选中提要。请按 Ctrl+C 复制。");
        }
      }
      if (action === "export") {
        const file = await read("export", {...filters(), revision:data.revision, selected:rows.map(r => r.key)});
        if (alive()) download(file);
      }
    }

    function close() {
      app.closeSheet();
      if (previous?.isConnected && !previous.closest("#sheet")) previous.focus({preventScroll:true});
    }

    panel.addEventListener("click", event => {
      const el = event.target.closest("button[data-pr]");
      if (!el || el.disabled) return;
      if (el.dataset.pr === "close") return close();
      void run(() => act(el));
    });
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (start.value > end.value) return reset("结束日期不能早于开始日期。");
      void run(load);
    });
    form.addEventListener("input", () => reset("选好起止日期后，点击「查看」整理周报。"));
    panel.addEventListener("change", event => {
      const el = event.target;
      if (el === select) {
        if (busy) { select.value = project ?? ""; return; }
        project = select.value ? Number(select.value) : null;
        return void run(load);
      }
      if (!data || el.type !== "checkbox" || busy) return;
      message();
      const group = data.groups[Number(el.dataset.prGroup)];
      for (const input of all("[data-pr-index]")) {
        const row = data.items[Number(input.dataset.prIndex)];
        if ((group && row.group !== group) || (el.hasAttribute("data-pr-index") && el !== input)) continue;
        input.checked = el.checked;
        if (el.checked) omitted.delete(row.key);
        else omitted.add(row.key);
      }
      adjust();
    });
    panel.addEventListener("keydown", event => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        return close();
      }
      if (event.key !== "Tab") return;
      const controls = all("button,input,select,textarea").filter(el => !el.disabled && el.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey ? event.target === first || event.target === find("h2") : event.target === last) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    });
    await run(load);
  }
  root.LabProgress = {open};
})(globalThis);
