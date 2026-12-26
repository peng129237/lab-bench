/* 本机日程。日期来自台账服务，日历使用本地浮动时间，跨日只做日历运算。 */
(function (root) {
  "use strict";
  const bridge = () => root.LabBridge;
  const esc = value => bridge().esc(value);
  const icon = (name, size = 16) => root.LabIcons?.icon(name, size) || "";
  const api = (method, action, body) => bridge().api(method, "/api/daily/" + action, body);
  const isOpen = p => p.state === "open";
  const needsHandoff = p => p.state !== "cancelled" && p.handoff && !p.handed;
  const machineOf = (data, p) => data.instruments.find(m => m.id === p.instrument_id);
  const projectOf = (data, p) => data.projects.find(x => x.id === p.project_id)?.title ||
    (p.project_id ? "原项目已移除" : "");
  const blocked = (data, p) => p.instrument_id && machineOf(data, p)?.status !== "可用";
  const hours = p => p.start ? p.start + (p.end ? "–" + p.end : "") : "未定时";
  const join = (...values) => values.filter(Boolean).join(" · ");
  const pad = n => String(n).padStart(2, "0");

  function shift(day, delta) {
    const d = new Date(day + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + delta);
    return d.toISOString().slice(0, 10);
  }

  function localDay(now) {
    return [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join("-");
  }

  function slots(data, id) {
    return data.items.filter(p => isOpen(p) && p.date === data.date && p.instrument_id === id)
      .sort((a, b) => a.start.localeCompare(b.start));
  }

  function nextSlot(busy, day, now = new Date()) {
    // Propose up to one hour in the next free space. Endpoints can touch.
    const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
    const text = n => pad(Math.floor(n / 60)) + ":" + pad(n % 60);
    let cursor = day === localDay(now) ? Math.ceil((now.getHours() * 60 + now.getMinutes()) / 5) * 5 : 8 * 60;
    for (const p of busy) {
      if (cursor < minutes(p.start)) return {start:text(cursor), end:text(Math.min(cursor + 60, minutes(p.start)))};
      cursor = Math.max(cursor, minutes(p.end));
    }
    return cursor < 1439 ? {start:text(cursor), end:text(Math.min(cursor + 60, 1439))} : {start:"", end:""};
  }

  function handoffText(data) {
    const lines = data.items.filter(needsHandoff).map(p => {
      const m = machineOf(data, p);
      return "□ " + join(p.date, hours(p), p.title, projectOf(data, p), m?.name,
        blocked(data, p) && m?.status, isOpen(p) ? "待办" : "已完成") + "\n  " + p.handoff.replace(/\n/g, "\n  ");
    });
    return lines.length ? ["实验交接清单 · " + data.date, ...lines].join("\n") : "";
  }

  function icsText(value) {
    return value.replace(/\\/g, "\\\\").replace(/\r\n?|\n/g, "\\n").replace(/([;,])/g, "\\$1");
  }

  function fold(line) {
    // RFC 5545 limits each physical line to 75 octets, including the continuation space.
    let size = 0, out = "";
    for (const char of line) {
      const point = char.codePointAt(0);
      const bytes = point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
      if (size + bytes > 75) {
        out += "\r\n ";
        size = 1;
      }
      out += char;
      size += bytes;
    }
    return out;
  }

  const exportable = data => data.items.filter(p => p.date === data.date && isOpen(p) && !blocked(data, p));

  function calendar(data, now = new Date()) {
    const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, "") + "Z";
    const compact = day => day.replace(/-/g, "");
    const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//LabBench//Daily//ZH", "CALSCALE:GREGORIAN"];
    for (const p of exportable(data)) {
      const day = compact(p.date);
      lines.push("BEGIN:VEVENT", "UID:" + p.id + "@daily.labbench.local", "DTSTAMP:" + stamp,
        "SEQUENCE:" + p.rev, "SUMMARY:" + icsText(p.title));
      if (p.start) {
        lines.push("DTSTART:" + day + "T" + p.start.replace(":", "") + "00");
        if (p.end) lines.push("DTEND:" + day + "T" + p.end.replace(":", "") + "00");
      } else {
        lines.push("DTSTART;VALUE=DATE:" + day, "DTEND;VALUE=DATE:" + compact(shift(p.date, 1)));
      }
      const m = machineOf(data, p);
      if (m) lines.push("LOCATION:" + icsText(m.name));
      if (p.project_id) lines.push("DESCRIPTION:" + icsText(projectOf(data, p)));
      lines.push("END:VEVENT");
    }
    return [...lines, "END:VCALENDAR", ""].map(fold).join("\r\n");
  }

  function download(data) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([calendar(data)], {type:"text/calendar;charset=utf-8"}));
    link.download = "实验安排-" + data.date + ".ics";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  async function count() {
    return (await api("GET", "count")).count;
  }

  // A successful save replaces the form. Only a retry of unchanged fields
  // on the same form reuses the receipt, even when the first response was lost.
  const attempts = new WeakMap();
  function newPlan(form, values) {
    const fields = JSON.stringify(values);
    if (attempts.get(form)?.fields !== fields) {
      const bytes = root.crypto.getRandomValues(new Uint8Array(16));
      const token = Array.from(bytes, n=>n.toString(16).padStart(2,"0")).join("");
      attempts.set(form,{fields, token});
    }
    return {...values, operation_id:attempts.get(form).token};
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {shift, localDay, slots, nextSlot, calendar, handoffText, count, newPlan};
  }
  if (!root.document) return;

  const button = (action, label, id = "", cls = "", attrs = "") =>
    `<button type="button" class="${cls}" data-daily-action="${action}" data-daily-id="${esc(id)}" ${attrs}>${label}</button>`;
  const empty = text => `<p class="daily-empty">${text}</p>`;
  const group = (title, rows, render, red = false) => rows.length ?
    `<section class="daily-group"><h3 class="${red ? "daily-alert" : ""}">${title} <span>${rows.length}</span></h3>
     ${rows.map(render).join("")}</section>` : "";
  const dateAttrs = 'min="1900-01-01" max="9998-12-31" required';
  const selectOption = (value, text, selected, disabled = false) =>
    `<option value="${esc(value)}"${selected ? " selected" : ""}${disabled ? " disabled" : ""}>${esc(text)}</option>`;

  function row(data, p, handover = false) {
    const open = isOpen(p), m = machineOf(data, p), late = p.date < data.today;
    const state = open ? "" : p.state === "done" ? "已完成" : "已取消";
    const name = join(projectOf(data, p), m?.name);
    const warning = open && blocked(data, p);
    return `<article class="daily-row${open ? "" : " daily-finished"}">
      <div class="daily-when">
        ${late && open ? `<b class="daily-alert">${p.date === data.date ? "逾期" : esc(p.date)}</b>` : ""}
        ${!open && p.date !== data.date ? esc(p.date) : ""}
        <time>${esc(hours(p))}</time>
      </div>
      <div class="daily-main">
        <strong>${esc(p.title)}</strong>
        ${name ? `<div class="daily-muted">${esc(name)}</div>` : ""}
        ${warning ? `<div class="daily-alert">仪器${esc(m?.status || "不可用")}，请调整预约</div>` : ""}
        ${p.handoff && p.state !== "cancelled" ?
          `<div class="daily-note"><b>${p.handed ? "已交接" : "待交接"}</b> ${esc(p.handoff)}</div>` : ""}
        <div class="daily-links">
          ${open ? button("edit", "修改", p.id) : `<span>${state}</span>`}
          ${button("copy", "复制", p.id)}
          ${!handover && p.handed && p.state !== "cancelled" ? button("unhand", "撤回交接", p.id) : ""}
        </div>
      </div>
      ${handover ? button(p.handed ? "unhand" : "hand", p.handed ? "撤回交接" : "确认交接", p.id, "daily-minor") :
        button(open ? "done" : "restore", open ? icon("check", 15) + " 完成" : "恢复", p.id, "daily-minor",
          `aria-label="${open ? "完成" : "恢复"} ${esc(p.title)}"`)}
    </article>`;
  }

  function agenda(data) {
    const active = data.items.filter(isOpen);
    const due = active.filter(p => p.date < data.today);
    const scheduled = active.filter(p => p.date >= data.today);
    const closed = data.items.filter(p => !isOpen(p) && p.date === data.date);
    const eligible = exportable(data);
    const blockedCount = active.filter(p => p.date === data.date && blocked(data, p)).length;
    const render = p => row(data, p);
    const dateName = data.date === data.today ? "今天" : "当日";
    return `<form data-daily-form="quick" class="daily-quick">
        <input name="title" maxlength="120" aria-label="快速添加事项" placeholder="添加事项，如复测、取样…" required>
        <input name="start" type="time" aria-label="安排时间，可留空">
        <button type="submit" class="daily-primary">添加</button>
      </form>
      <div class="daily-toolbar">
        ${button("new", icon("plus") + " 详细安排", "", "daily-link")}
        ${button("calendar", icon("download") + " 导出日历 · " + eligible.length + " 项", "", "daily-link",
          (eligible.length ? "" : "disabled ") + 'title="下载所选日有效待办的 .ics 日历，不含交接内容和往日逾期"')}
      </div>
      ${blockedCount ? '<p class="daily-alert">停用或维护中的预约已从日历导出中排除。</p>' : ""}
      ${group("逾期未完成", due, render, true)}
      ${group(dateName + "待办", scheduled, render)}
      ${!active.length ? empty(dateName + "没有待办。输入事项按回车即可添加。") : ""}
      ${closed.length ? `<details data-daily-closed><summary>已完成 / 已取消 · ${closed.length}</summary>
        ${closed.map(render).join("")}</details>` : ""}
      ${data.records.length ? `<details open data-daily-records><summary>进行中的实验记录 · ${data.records.length}</summary>
        ${data.records.map(r => button("record", `<span>${esc(r.title || "未命名记录")}
          <small>${esc(join(projectOf(data, r), r.date))}</small></span>${icon("chevron-right")}`,
          r.id, "daily-record")).join("")}</details>` : ""}`;
  }

  function instruments(data) {
    return `<div class="daily-toolbar"><span>当日预约 · ${data.instruments.length} 台仪器</span>
      ${button("machine", icon("plus") + " 新增仪器", "", "daily-minor")}</div>
      ${data.instruments.length ? data.instruments.map(m => {
        const busy = slots(data, m.id), available = m.status === "可用";
        const free = nextSlot(busy, data.date);
        return `<section class="daily-machine">
          <div class="daily-machine-head">
            <strong>${esc(m.name)}</strong>
            <span class="${available ? "daily-ok" : "daily-alert"}">${esc(m.status)}</span>
            ${button("machine", "管理", m.id, "daily-link")}
            ${button("book", "预约", m.id, "daily-minor", available ? "" : "disabled")}
          </div>
          ${busy.map(p => button("edit", `<time>${esc(hours(p))}</time><span>${esc(p.title)}</span>${icon("chevron-right")}`,
            p.id, "daily-slot")).join("")}
          <p class="daily-muted">${!available ? (busy.length ? "已有预约保留，请调整时段或更换仪器。" : "暂停预约") :
            !busy.length ? "当日暂无预约" : free.start ? "建议空档 " + hours(free) : "当日晚些时候已无空档"}</p>
        </section>`;
      }).join("") : empty("先添加仪器名称和编号，就可以查看空档并预约。")}
      <p class="daily-muted">仅显示未完成的预约，完成或取消后即释放时段。请在使用前核实仪器现场状态。</p>`;
  }

  function handoffs(data) {
    const pending = data.items.filter(needsHandoff);
    const sent = data.items.filter(p => p.handed && p.state !== "cancelled");
    const render = p => row(data, p, true);
    return `<div class="daily-toolbar"><span>待交接 · ${pending.length} 项</span>
        ${button("clipboard", icon("copy") + " 复制交接清单", "", "daily-minor", pending.length ? "" : "disabled")}
      </div>
      <p class="daily-muted">复制后仍需确认交接。完成任务不会自动清除待交接事项。</p>
      <textarea readonly data-daily-fallback hidden aria-label="手动复制交接清单"></textarea>
      ${pending.map(render).join("") || empty("没有待交接事项。在详细安排中填写交接内容即可加入清单。")}
      ${sent.length ? `<details><summary>已交接 · ${sent.length}</summary>${sent.map(render).join("")}</details>` : ""}`;
  }

  function overview(data, tab) {
    const weekday = "日一二三四五六"[new Date(data.date + "T00:00Z").getUTCDay()];
    const tabs = [["agenda", "安排", data.items.filter(isOpen).length],
      ["instruments", "仪器预约", null], ["handoffs", "待交接", data.items.filter(needsHandoff).length]];
    return `<div class="daily-date">
        ${button("prev", icon("chevron-right"), "", "daily-arrow", 'aria-label="前一天"' + (data.date === "1900-01-01" ? " disabled" : ""))}
        <input type="date" value="${esc(data.date)}" data-daily-date ${dateAttrs} aria-label="查看日期">
        <span>周${weekday}</span>
        ${button("next", icon("chevron-right"), "", "daily-arrow", 'aria-label="后一天"' + (data.date === "9998-12-31" ? " disabled" : ""))}
        ${button("today", "今天", "", "daily-link", 'aria-pressed="' + (data.date === data.today) + '"')}
        ${button("refresh", icon("rotate"), "", "daily-arrow", 'aria-label="刷新日程" title="刷新日程"')}
      </div>
      <div class="daily-tabs" role="group" aria-label="日程视图">
        ${tabs.map(([key, label, n]) => button("tab", label + (n === null ? "" : ` <b>${n}</b>`),
          key, "", `aria-pressed="${tab === key}"`)).join("")}
      </div>
      ${({agenda, instruments, handoffs})[tab](data)}`;
  }

  function planEditor(data, fields, edit) {
    const missing = fields.project_id && !data.projects.some(p => p.id === fields.project_id);
    return `<form class="daily-form" data-daily-form="plan">
      <label>事项<input name="title" value="${esc(fields.title)}" maxlength="120" required placeholder="如取样、复测、整理结果"></label>
      <div class="daily-pair">
        <label>安排日期<input name="date" type="date" ${dateAttrs} value="${esc(fields.date)}"></label>
        <label>关联项目<select name="project_id">
          <option value="">不关联</option>
          ${missing ? '<option value="missing" selected>原项目已移除，请改选</option>' : ""}
          ${data.projects.map(p => selectOption(p.id, p.title, p.id === fields.project_id)).join("")}
        </select></label>
      </div>
      <label>预约仪器<select name="instrument_id">
        <option value="">不预约</option>
        ${data.instruments.map(m => selectOption(m.id, join(m.name, m.status !== "可用" && m.status),
          fields.instrument_id === m.id, m.status !== "可用" && fields.instrument_id !== m.id)).join("")}
      </select></label>
      <div class="daily-pair">
        <label>开始时间<input type="time" name="start" value="${esc(fields.start)}"></label>
        <label>结束时间<input type="time" name="end" value="${esc(fields.end)}"></label>
      </div>
      <p class="daily-muted" data-daily-hint></p>
      ${!edit ? `<div class="daily-pair">
        <label>总次数（含本次）<input type="number" name="count" value="1" min="1" max="30" required></label>
        <label>间隔天数<input type="number" name="interval" value="1" min="1" max="365" required></label>
      </div><p class="daily-muted" data-daily-repeat hidden></p>` : ""}
      <label>交接内容（可选）<textarea name="handoff" maxlength="600" placeholder="写明交给谁、还需做什么、注意事项">${esc(fields.handoff)}</textarea></label>
      ${edit && fields.handed ? '<p class="daily-muted">修改后需要重新确认交接。</p>' : ""}
      <div class="daily-actions">
        ${edit ? button("cancel", "取消安排", fields.id, "daily-link daily-alert") : ""}
        ${button("back", "返回", "", "daily-minor")}
        <button type="submit" class="daily-primary">${edit ? "保存修改" : "保存安排"}</button>
      </div>
    </form>`;
  }

  function machineEditor(m) {
    return `<form class="daily-form" data-daily-form="instrument">
      <label>仪器名称与编号<input name="name" maxlength="60" required value="${esc(m?.name)}" placeholder="如离心机 02"></label>
      <label>使用状态<select name="status">
        ${["可用", "维护中", "停用"].map(s => selectOption(s, s, m?.status === s)).join("")}
      </select></label>
      <p class="daily-muted">维护中或停用时不能新增或恢复预约，已有预约保留并标记提醒。</p>
      <div class="daily-actions">${button("back", "返回", "", "daily-minor")}
        <button class="daily-primary" type="submit">保存仪器</button>
      </div></form>`;
  }

  function updateHints(form, data, original) {
    const {instrument_id, date, start, end, count, interval} = form.elements;
    const hint = form.querySelector("[data-daily-hint]");
    start.required = !!instrument_id.value || !!end.value;
    end.required = !!instrument_id.value;
    const machine = data.instruments.find(m => m.id === instrument_id.value);
    const busy = machine && date.value === data.date ?
      slots(data, machine.id).filter(p => p.id !== original?.id) : [];
    const collision = busy.find(p => p.start < end.value && p.end > start.value);
    const warning = (machine && machine.status !== "可用" && "当前" + machine.status + "，请更换仪器。") ||
      (start.value && end.value && end.value <= start.value && "结束时间须晚于开始时间，跨日请分开安排。") ||
      (collision && "与 " + hours(collision) + " 的预约冲突，请调整。");
    hint.classList.toggle("daily-alert", !!warning);
    hint.textContent = warning || (machine ? (busy.length ? "已约 " + busy.map(hours).join("、") :
      "请填写同一天的起止时间，保存时核对冲突。") : data.instruments.length ?
      "取样、复测等单个时间点只需填开始时间。" : "可只填开始时间。先在「仪器预约」中添加仪器，才能预约。");
    if (count) {
      const repeat = form.querySelector("[data-daily-repeat]");
      repeat.hidden = !(count.valueAsNumber > 1 && count.validity.valid && interval.validity.valid && date.validity.valid);
      if (!repeat.hidden) repeat.textContent = "末次 " +
        shift(date.value, (count.valueAsNumber - 1) * interval.valueAsNumber) + "，每次可单独修改。任一次冲突都不会保存。";
    }
  }

  const identity = item => ({ref:item.ref, rev:item.rev});
  const confirmAction = (title, message, accept) =>
    root.LabDialogs.ask({title, message, accept, destructive:true});

  async function open() {
    const previous = document.activeElement;
    bridge().openSheet(`<section id="daily-board" role="dialog" aria-modal="true" aria-labelledby="daily-title">
      <div class="sheet-head"><h2 id="daily-title" tabindex="-1">今日安排</h2>
        ${button("close", "×", "", "icon-close", 'aria-label="关闭日程"')}</div>
      <div class="daily-notice" role="alert" hidden></div>
      <div data-daily-content>正在读取日程…</div>
      <footer>按本机时间安排，仅在当前台账生效，不会实时同步。</footer>
    </section>`);
    const panel = document.getElementById("daily-board");
    const sheet = panel.closest("#sheet");
    const content = panel.querySelector("[data-daily-content]");
    const title = panel.querySelector("h2");
    const notice = panel.querySelector(".daily-notice");
    let tab = "agenda", data, editing = null, busy = false, dirty = false;
    let lastPosition = 0, lastFocus = "", lastDay = localDay(new Date());
    const alive = () => panel.isConnected && !sheet.hidden;
    const lookup = id => data.items.find(p => p.id === id);
    const find = selector => panel.querySelector(selector);
    const actionSelector = (name, id = "") => `[data-daily-action="${name}"][data-daily-id="${id}"]`;
    const activeTab = () => actionSelector("tab", tab);
    const askDiscard = () => !dirty || confirmAction("放弃未保存的内容？", "当前输入的内容尚未保存。", "放弃更改");
    title.focus({preventScroll:true});

    function showError(error) {
      if (!alive()) return;
      notice.textContent = error.message || "日程操作未完成，请重试。";
      notice.hidden = false;
      notice.scrollIntoView({block:"center"});
    }

    function paint(heading, html, focus, position = 0) {
      dirty = false;
      title.textContent = heading;
      notice.hidden = true;
      content.innerHTML = html;
      panel.parentElement.scrollTop = position;
      const target = (focus && find(focus)) || title;
      target.focus({preventScroll:true});
    }

    function showBoard(focus, position) {
      editing = null;
      paint(data.date === data.today ? "今日安排" : "每日安排", overview(data, tab), focus || activeTab(), position);
    }

    async function load(date, focus, position, changed = false) {
      const next = await (date ? api("POST", "board", {date}) : api("GET", "board"));
      // The dashboard stays mounted under the drawer. Keep its existing entry in sync.
      const home = document.getElementById("desk-today");
      if (home) {
        const badge = home.querySelector("b");
        if (next.count) (badge || home.appendChild(document.createElement("b"))).textContent = next.count;
        else badge?.remove();
      }
      if (changed) root.dispatchEvent(new CustomEvent("labdaily:changed", {detail:{count:next.count, today:next.today}}));
      if (!alive()) return;
      data = next;
      lastDay = localDay(new Date());
      showBoard(focus, position);
    }

    function retry() {
      paint("每日安排", button("refresh", "重新读取日程", "", "daily-minor"), actionSelector("refresh"));
    }

    function editPlan(fields, source = null) {
      editing = source;
      const heading = source ? "修改安排" : fields.id ? "复制安排" : fields.instrument_id ? "预约仪器" : "详细安排";
      paint(heading, planEditor(data, fields, !!source), '[name="title"]');
      updateHints(find("form"), data, source);
    }

    async function save(method, action, body, day, message, focus, position) {
      const result = await api(method, action, body);
      dirty = false;
      if (action === "plan" && !focus) {
        tab = "agenda";
        focus = actionSelector("edit", result.items[0].id);
      }
      bridge().toast(message);
      try {
        await load(day, focus, position, true);
      } catch (_) {
        if (!alive()) return;
        retry();
        showError(new Error("已保存，但未能刷新列表。请重新读取日程。"));
      }
    }

    async function submit(form) {
      const type = form.dataset.dailyForm;
      const values = Object.fromEntries(new FormData(form));
      if (type === "instrument") {
        if (editing && editing.status === "可用" && values.status !== "可用" &&
            !await confirmAction("暂停这台仪器的预约？", "所有日期的现有预约均会保留，并提示使用人调整。", "暂停预约")) return;
        const body = editing ? {...values, id:editing.id, rev:editing.rev} : values;
        return save(editing ? "PUT" : "POST", "instrument", body, data.date, "仪器已保存");
      }
      if (type === "quick") {
        return save("POST", "plan", newPlan(form,{...values, date:data.date}), data.date, "已添加安排", '[name="title"]');
      }
      if (values.project_id === "missing") throw new Error("原项目已移除，请改选有效项目或不关联。");
      const body = {...values, project_id:values.project_id ? Number(values.project_id) : null,
        instrument_id:values.instrument_id || null, count:Number(values.count || 1), interval:Number(values.interval || 1)};
      if (editing) Object.assign(body, identity(editing));
      return save(editing ? "PUT" : "POST", "plan", editing ? body : newPlan(form,body), body.date,
        editing ? "已保存修改" : "已添加 " + body.count + " 项安排");
    }

    async function act(action, id = "") {
      if (action === "clipboard") {
        const text = handoffText(data);
        try {
          await navigator.clipboard.writeText(text);
          bridge().toast("已复制待交接清单");
        } catch (_) {
          const box = find("[data-daily-fallback]");
          box.value = text;
          box.hidden = false;
          box.focus();
          box.select();
          bridge().toast("请按 Ctrl+C 复制已选中的清单");
        }
        return;
      }
      if (action === "calendar") return download(data);
      if (action === "new") {
        const fields = Object.fromEntries(new FormData(find("form")));
        const wasDirty = dirty;
        lastPosition = panel.parentElement.scrollTop;
        lastFocus = actionSelector("new");
        editPlan({...fields, date:data.date});
        dirty = wasDirty;
        return;
      }
      if (action === "cancel") {
        if (!await confirmAction("取消这条安排？", "取消后不再占用仪器时段，可在原日期恢复。未保存的修改会丢失。", "取消安排")) return;
      } else if (!await askDiscard()) return;
      if (action === "close") {
        cleanup();
        bridge().closeSheet();
        previous?.focus?.({preventScroll:true});
        return;
      }
      if (action === "back") return showBoard(lastFocus, lastPosition);
      if (action === "refresh") return load(data?.date, actionSelector("refresh"));
      if (action === "today") return load(null, actionSelector("today"));
      if (action === "date") return load(id, "[data-daily-date]");
      if (action === "next" || action === "prev") {
        return load(shift(data.date, action === "next" ? 1 : -1), actionSelector(action));
      }
      if (action === "tab") {
        tab = id;
        return showBoard();
      }
      if (action === "record") {
        const record = data.records.find(r => r.id === Number(id));
        if (await bridge().openRecord(record.project_id, record.id) !== false && alive()) {
          cleanup();
          bridge().closeSheet();
        }
        return;
      }
      const p = lookup(id);
      const m = data.instruments.find(item => item.id === id);
      if (["edit", "copy", "machine", "book"].includes(action)) {
        lastPosition = panel.parentElement.scrollTop;
        lastFocus = actionSelector(action, id);
        if (action === "machine") {
          editing = m;
          return paint(m ? "管理仪器" : "新增仪器", machineEditor(m), '[name="name"]');
        }
        if (action === "book") return editPlan({date:data.date, instrument_id:id,
          ...nextSlot(slots(data, id), data.date)});
        if (action === "edit") return editPlan(p, p);
        return editPlan({...p, date:p.date < data.today ? data.today :
          p.date === "9998-12-31" ? p.date : shift(p.date, 1)});
      }
      const change = {
        done:[{state:"done"}, "已完成，原日期可恢复"], restore:[{state:"open"}, "已恢复安排"],
        cancel:[{state:"cancelled"}, "已取消安排"], hand:[{handed:true}, "已确认交接"],
        unhand:[{handed:false}, "已撤回交接"],
      }[action];
      if (p && change) {
        const position = editing ? lastPosition : panel.parentElement.scrollTop;
        return save("POST", "status", {...identity(p), ...change[0]}, data.date, change[1], activeTab(), position);
      }
    }

    async function run(operation) {
      if (busy || !alive()) return;
      busy = true;
      panel.setAttribute("aria-busy", "true");
      notice.hidden = true;
      try {
        await operation();
      } catch (error) {
        if (!data && alive()) retry();
        if (alive() && data && find("[data-daily-date]")) find("[data-daily-date]").value = data.date;
        showError(error);
      } finally {
        busy = false;
        panel.removeAttribute("aria-busy");
      }
    }

    panel.addEventListener("click", event => {
      const el = event.target.closest("[data-daily-action]");
      if (el && panel.contains(el)) void run(() => act(el.dataset.dailyAction, el.dataset.dailyId));
    });
    panel.addEventListener("submit", event => {
      event.preventDefault();
      void run(() => submit(event.target));
    });
    panel.addEventListener("input", event => {
      const form = event.target.closest("form");
      if (!form) return;
      dirty = true;
      if (form.dataset.dailyForm === "plan") updateHints(form, data, editing);
    });
    panel.addEventListener("change", event => {
      const el = event.target;
      if (el.matches("[data-daily-date]")) {
        if (el.validity.valid) void run(async () => {
          await act("date", el.value);
          el.value = data.date;
        });
        else el.value = data.date;
      }
    });
    function backdrop(event) {
      if (alive() && event.target.matches(".sheet-backdrop")) {
        event.preventDefault();
        event.stopPropagation();
        void run(() => act("close"));
      }
    }
    function keydown(event) {
      if (!alive() || document.querySelector("dialog[open]")) return;
      if (busy && event.key !== "Tab") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        void run(() => act(find(".daily-form") ? "back" : "close"));
      } else if (event.key === "Tab") {
        const tabbable = [...panel.querySelectorAll("button,input,select,textarea,summary")]
          .filter(el => !el.disabled && el.getClientRects().length);
        const first = tabbable[0], last = tabbable.at(-1);
        if (!panel.contains(event.target) || (event.shiftKey ? event.target === first || event.target === title :
            event.target === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }
    }
    const observer = new MutationObserver(() => {
      if (!alive()) cleanup();
    });
    function cleanup() {
      observer.disconnect();
      clearInterval(midnight);
      sheet.removeEventListener("click", backdrop, true);
      sheet.removeEventListener("keydown", keydown, true);
    }
    observer.observe(sheet, {attributes:true, attributeFilter:["hidden"]});
    observer.observe(panel.parentElement, {childList:true});
    sheet.addEventListener("click", backdrop, true);
    sheet.addEventListener("keydown", keydown, true);
    const midnight = setInterval(() => {
      if (data && localDay(new Date()) !== lastDay && !dirty && !find(".daily-form")) {
        void run(() => load(data.date === data.today ? null : data.date, activeTab(), 0, true));
      }
    }, 30000);
    await run(() => load(null, '[name="title"]'));
  }

  root.LabDaily = {open, count};
})(globalThis);
