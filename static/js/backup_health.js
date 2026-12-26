(function (root) {
  "use strict";
  const bridge = () => root.LabBridge;
  const esc = value => bridge().esc(value);
  const api = (action, method = "GET", body) => bridge().api(method, `/api/safety/${action}`, body);
  const stateLabels = {passed:"核查通过", partial:"有缺项", failed:"未通过核查"};
  const changed = row => row.backup !== row.current;
  const value = n => n == null ? "缺表" : String(n);
  const size = bytes => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ?
    `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`;
  const footer = "未执行恢复。行数包含尚未清除的已删除记录，行数相同也可能有内容差异。";
  let panel = null, returnTo = null, lastDay = "", dailyPending = false;

  function optionsText(r) {
    const diff = r.options_equal == null ? "" : r.options_equal ? "与当前一致" : "与当前不同";
    return r.options === "已包含，格式正常" && diff ? diff : [r.options, diff].filter(Boolean).join("，");
  }

  function attachmentText(data) {
    const r = data.report;
    const stats = r?.rows.length ? `备份中有 ${r.attachments} 条记录引用附件，当前有 ${data.current_attachments} 条。` :
      `当前有 ${data.current_attachments} 条记录引用附件。`;
    return `外部附件仅保存路径，请另存原件和导出文件。${stats}`;
  }

  function originText(report) {
    if (report?.state !== "passed") return "";
    return report.current_origin ? "已核对本机凭据，来源为当前台账。" :
      "这份 ZIP 的来源台账未确认。旧版备份或其他台账的文件仍可核查。";
  }

  function latestText(data) {
    if (data.latest) return `最近通过核查的 ZIP · ${data.latest.time} · ${data.latest.name}`;
    if (!data.files.length) return "还没有标准备份";
    const count = Math.min(data.recent_limit, data.files.filter(f => f.kind === "zip" && f.time <= data.checked_at).length);
    return count ? `最近 ${count} 份 ZIP 均未通过核查` : "没有可核查的 ZIP 备份";
  }

  function notices(data) {
    const r = data.report, issues = [...(r?.issues || [])];
    if (r && r.time > data.checked_at) issues.push("文件名中的备份时间晚于当前时间，请核对本机时钟。");
    if (data.current_warning) issues.push(`当前台账选项异常：${data.current_warning}。`);
    if (data.latest) {
      const days = Math.floor((Date.parse(data.checked_at.replace(" ", "T")) -
        Date.parse(data.latest.time.replace(" ", "T"))) / 86400000);
      if (days >= 7) issues.push(`最近通过核查的备份已过去 ${days} 天，建议再备份一次。`);
    }
    return issues;
  }

  function reportText(data) {
    const r = data.report;
    return [
      `LabBench 备份体检 · ${data.checked_at}`,
      latestText(data), `${r.name} · ${size(r.size)} · ${stateLabels[r.state]}`,
      ...[originText(r), ...notices(data)].filter(Boolean),
      ...(r.rows.length ? ["SQLite 完整性及外键检查通过", `选项：${optionsText(r)}`,
        "数据表\t备份\t当前", ...r.rows.map(row => `${row.label}\t${value(row.backup)}\t${value(row.current)}`)] : []),
      attachmentText(data), footer,
    ].join("\n");
  }

  function comparison(r) {
    if (!r?.rows.length) return "";
    const different = r.rows.filter(changed);
    const visible = r.rows.filter((row,i) => i < 5 || changed(row));
    const remaining = r.rows.filter(row => !visible.includes(row));
    const rows = items => items.map(row =>
      `<tr class="${changed(row) ? "bh-diff" : ""}"><th scope="row">${esc(row.label)}</th>
        <td>${value(row.backup)}</td><td>${value(row.current)}</td></tr>`).join("");
    return `<div class="bh-line">
        <strong>${different.length ? `${different.length} 张表有差异` : "各表行数一致"}</strong>
        <span class="help">共 ${r.rows.length} 张表</span>
      </div>
      <table class="bh-counts" aria-label="备份与当前台账行数">
        <thead><tr><th scope="col">数据表</th><th scope="col">备份</th><th scope="col">当前</th></tr></thead>
        <tbody>${rows(visible)}</tbody>
        <tbody id="bh-more" hidden>${rows(remaining)}</tbody>
      </table>
      ${remaining.length ? `<button class="btn-ghost small bh-more" type="button" data-bh-act="more"
        aria-controls="bh-more" aria-expanded="false">展开其余 ${remaining.length} 张表</button>` : ""}`;
  }

  function dailySetting(enabled) {
    if (enabled == null) return "";
    return `<div class="bh-setting">
      <label><input type="checkbox" data-bh-daily ${enabled ? "checked" : ""} aria-describedby="bh-daily-info">
        每天首次使用时备份</label>
        <p class="help" id="bh-daily-info">从下次打开或次日操作起生效。只有本机确认今天已备份当前台账且 ZIP 核查通过时才会跳过。旧备份会保留。</p>
    </div>`;
  }

  function render(data) {
    const r = data.report, issues = notices(data);
    return `<div class="bh-line bh-lead">
        <div><div class="bh-label">${data.latest ? "最近通过核查的 ZIP" : "本机备份"}</div>
          <strong>${esc(data.latest?.time || latestText(data))}</strong>
          ${data.latest && data.latest.name !== r?.name ? `<button type="button" class="btn-ghost small" data-bh-act="latest"
            title="${esc(data.latest.name)}">查看这份</button>` : ""}</div>
        <button class="btn" type="button" data-bh-act="create">立即备份并核查</button>
      </div>
      <div class="bh-line bh-path"><span>${esc(data.folder)}</span>
        <button class="btn-ghost small" type="button" data-bh-act="path">复制目录</button>
      </div>
      ${r ? `<div class="bh-line bh-pick">
          <select aria-label="选择要核查的备份" data-bh-select>${data.files.map(f =>
            `<option value="${esc(f.name)}" ${f.name === r.name ? "selected" : ""}>${esc(f.name)} · ${size(f.size)}</option>`).join("")}</select>
          <button class="btn-secondary" type="button" data-bh-act="refresh">刷新</button>
        </div>
        <div class="bh-line bh-result">
          <strong class="bh-${r.state}">${data.created ? "已生成 · " : ""}${stateLabels[r.state]}</strong>
          <button class="btn-secondary small" type="button" data-bh-act="copy">复制核查结果</button>
        </div>` : `<div class="bh-line bh-empty"><span>在这里生成第一份 ZIP，或刷新查看已有备份。</span>
          <button type="button" class="btn-secondary" data-bh-act="refresh">刷新</button></div>`}
      ${issues.map(issue => `<p class="bh-warning">${esc(issue)}</p>`).join("")}
      ${r?.rows.length ? `<div class="bh-findings">
        <p>SQLite 完整性及外键检查通过</p>
        ${originText(r) ? `<p class="${r.current_origin ? "" : "bh-partial"}">${esc(originText(r))}</p>` : ""}
        <p class="${r.options_equal === false ? "bh-partial" : ""}">选项 · ${esc(optionsText(r))}</p>
      </div>` : ""}
      <p class="bh-attachments">${esc(attachmentText(data))}</p>
      ${comparison(r)}
      <p class="help bh-foot">${r ? `核查于 ${esc(data.checked_at)}。${footer}备份时间取自文件名，自动回查最近 3 份 ZIP。` : "仅列出当前备份目录中的 LabBench 标准命名 ZIP 和 SQLite 文件。"}</p>
      ${dailySetting(data.daily)}`;
  }

  async function load(host, action, body) {
    if (host.busy) return;
    host.busy = true;
    const box = host.querySelector("[data-bh-content]");
    const status = host.querySelector("[data-bh-status]");
    host.querySelector("[data-bh-manual]").hidden = true;
    box.setAttribute("inert", "");
    box.setAttribute("aria-busy", "true");
    status.textContent = action === "create" ? "正在生成并回读备份…" : "正在核查备份…";
    try {
      const data = await api(action, action === "status" ? "GET" : "POST", body);
      host.report = data;
      box.innerHTML = render(data);
      status.textContent = "";
    } catch (error) {
      const daily = await api("daily").catch(() => ({}));
      host.report = null;
      box.innerHTML = `<p class="bh-warning" role="alert">${esc(error.message)}</p>
        <button type="button" data-bh-act="refresh" class="btn-secondary">重新读取</button>
        ${dailySetting(daily.daily)}`;
      status.textContent = "";
    } finally {
      host.busy = false;
      box.removeAttribute("inert");
      box.removeAttribute("aria-busy");
      if (host.isConnected && host === panel) {
        host.closest(".sheet-card").scrollTop = 0;
        if (action === "check") box.querySelector("[data-bh-select]")?.focus({preventScroll:true});
      }
    }
  }

  async function copy(host, text) {
    const manual = host.querySelector("[data-bh-manual]");
    try {
      await navigator.clipboard.writeText(text);
      manual.hidden = true;
      bridge().toast("已复制");
    } catch {
      manual.hidden = false;
      manual.value = text;
      manual.focus();
      manual.select();
      bridge().toast("无法自动复制，已选中文本，请按 Ctrl+C");
    }
  }

  function open() {
    returnTo = document.activeElement;
    bridge().openSheet(`<div class="sheet-head"><h2 id="bh-title">备份体检</h2>
      <button type="button" data-bh-act="close" class="btn-ghost">关闭</button></div>
      <section class="bh-panel" aria-labelledby="bh-title">
        <p data-bh-status role="status"></p>
        <textarea data-bh-manual aria-label="手动复制核查信息" readonly hidden rows="4"></textarea>
        <div data-bh-content></div>
      </section>`);
    panel = document.querySelector("#sheet-body .bh-panel");
    document.querySelector("#sheet-body [data-bh-act=close]").focus({preventScroll:true});
    return load(panel, "status");
  }

  function mount(host) {
    if (!host || host.querySelector('[data-bh-act="open"]')) return;
    host.insertAdjacentHTML("beforeend", '<button type="button" class="btn-secondary" data-bh-act="open">备份体检</button>');
  }

  document.addEventListener("click", event => {
    const button = event.target.closest("[data-bh-act]");
    if (!button) return;
    const action = button.dataset.bhAct;
    if (action === "open") return open();
    if (action === "close") {
      bridge().closeSheet();
      if (returnTo?.isConnected) returnTo.focus({preventScroll:true});
      return;
    }
    if (!panel?.contains(button) || panel.busy) return;
    if (action === "refresh") return load(panel, "status");
    if (action === "latest") return load(panel, "check", {name:panel.report.latest.name});
    if (action === "create") return load(panel, "create", {});
    if (action === "path") return copy(panel, panel.report.folder);
    if (action === "copy") return copy(panel, reportText(panel.report));
    if (action === "more") {
      const extra = panel.querySelector("#bh-more");
      extra.hidden = !extra.hidden;
      button.setAttribute("aria-expanded", String(!extra.hidden));
      button.textContent = extra.hidden ? `展开其余 ${extra.rows.length} 张表` : "收起其余表";
    }
  });

  document.addEventListener("change", async event => {
    const input = event.target;
    if (!panel?.contains(input) || panel.busy) return;
    if (input.matches("[data-bh-select]")) return load(panel, "check", {name:input.value});
    if (!input.matches("[data-bh-daily]")) return;
    input.disabled = true;
    try {
      const result = await api("daily", "PUT", {enabled:input.checked});
      input.checked = result.daily;
      bridge().toast(result.daily ? "已开启，下次打开或次日操作时检查" : "已关闭每日备份");
    } catch (error) {
      input.checked = !input.checked;
      bridge().toast(error.message, true);
    } finally {
      input.disabled = false;
    }
  });

  // Bootstrap loads options first. The server owns the opt-in and same-day check.
  async function firstUse() {
    if (!bridge()?.state?.options || document.hidden || dailyPending) return;
    const day = new Date().toDateString();
    if (day === lastDay) return;
    lastDay = day;
    dailyPending = true;
    try {
      const data = await api("daily", "POST", {});
      if (data.created) {
        const ok = data.report?.state === "passed";
        bridge().toast(ok ? "今日备份已生成并通过核查" : "今日备份需要检查，请打开备份体检", !ok);
      }
    } catch (error) {
      bridge().toast(`每日备份检查未完成。${error.message}`, true);
    } finally {
      dailyPending = false;
    }
  }

  function initialize() {
    if (bridge()?.state?.options) return firstUse();
    const main = document.getElementById("main");
    if (!main) return;
    const observer = new MutationObserver(() => {
      if (!bridge()?.state?.options) return;
      observer.disconnect();
      firstUse();
    });
    observer.observe(main, {childList:true});
  }

  root.LabBackupHealth = {open, mount};
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initialize, {once:true});
  else initialize();
  for (const event of ["pointerdown", "keydown", "visibilitychange"]) {
    document.addEventListener(event, firstUse, {passive:true});
  }
})(window);
