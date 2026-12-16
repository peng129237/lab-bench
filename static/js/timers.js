/* Local wall-clock timers. Only explicit user actions write to the notebook. */
(function (root) {
  const endpoint = "/api/workspace/timers";
  const button = document.getElementById("timer-open");
  const panel = document.getElementById("timer-panel");
  const readout = document.getElementById("timer-readout");
  const bridge = () => root.LabBridge;
  const left = (item, now) => item.left ?? Math.max(0, item.end - now);
  const pad = (n) => String(n).padStart(2, "0");
  function clock(ms) {
    const n = Math.ceil(ms / 1000);
    return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60].map(pad).join(":");
  }
  let items = [], busy = false, previousDue = 0;

  function tick() {
    const now = Date.now();
    const due = items.filter(item => left(item, now) === 0);
    const active = items.filter(item => item.end > now).sort((a,b) => a.end - b.end);
    const label = due.length ?  "到时 " + due.length : active.length ? clock(left(active[0], now)) :
      items.length ? "暂停 " + items.length : "计时器";
    button.classList.toggle("due", !!due.length);
    if (readout.textContent !== label) {
      readout.textContent = label;
      button.title = due.length ? due.map(item => item.label).join("、") + " 已到时" :
        active.length ? active[0].label + " · " + active.length + " 项计时中" : "计时器";
    }
    if (due.length > previousDue) bridge().toast(button.title);
    previousDue = due.length;
    if (panel.hidden) return;
    panel.querySelectorAll("[data-timer-row]").forEach((row, i) => {
      const item = items[i];
      const ms = left(item, now);
      row.classList.toggle("due", !ms);
      const timer = row.querySelector("time");
      const text = ms ? (item.left ? "已暂停 " : "") + clock(ms) : "已到时";
      if (timer.textContent !== text) timer.textContent = text;
      row.querySelector("progress").value = Math.max(0, item.length - ms);
      row.querySelector("[data-timer=toggle]").hidden = !ms;
    });
  }
  function render() {
    panel.querySelector("#timer-list").innerHTML = items.map((item,i) => `
      <div data-timer-row="${i}">
        <div class="row"><strong>${bridge().esc(item.label)}</strong><time></time></div>
        <progress max="${item.length}" aria-label="计时进度"></progress>
        <div class="row"><span class="help mono">${clock(item.length)}</span>
          <button type="button" class="btn-ghost small right" data-timer="toggle">${item.left ? "继续" : "暂停"}</button>
          <button type="button" class="btn-secondary small" data-timer="restart">重计</button>
          <button type="button" class="btn-ghost small" data-timer="remove">移除</button>
        </div>
      </div>`).join("") || '<p class="help">还没有计时任务。</p>';
    tick();
  }
  function toggle(open) {
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) {
      const {project,workflowId,recordId} = bridge().state;
      const input = document.getElementById("timer-label");
      input.placeholder = (project?.workflows.find(w => w.id === workflowId)?.name ||
        project?.records.find(r => r.id === recordId)?.title || project?.project.title || "计时任务").slice(0,64);
      render();
      input.focus();
    }
  }
  async function save(next) {
    if (busy) return;
    busy = true;
    panel.setAttribute("aria-busy","true");
    try {
      items = (await bridge().api("PUT", endpoint, {items:next})).items;
      render();
      return true;
    } catch(error) { bridge().toast(error.message, true); }
    finally { busy = false; panel.removeAttribute("aria-busy"); }
  }
  async function initialize() {
    button.disabled = true;
    panel.innerHTML = `<h2>并行计时</h2>
      <form id="timer-form" class="stack">
        <label>名称<input id="timer-label" maxlength="64" autocomplete="off"></label>
        <div class="row">
          <label>分<input type="number" required id="timer-min" min="0" max="1440" value="5"></label>
          <label>秒<input type="number" required id="timer-sec" min="0" max="59" value="0"></label>
          <button type="submit" class="btn">开始</button>
        </div>
      </form><div id="timer-list"></div>
      <p class="help">保存在本机，最多 8 项。仅在窗口内提示，关闭后重新打开可查看进度。</p>`;
    items = (await bridge().api("GET",endpoint)).items;
    button.disabled = false;
    button.addEventListener("click", () => toggle(panel.hidden));
    document.addEventListener("click", e => {
      if (!panel.hidden && !e.composedPath().includes(panel) && !button.contains(e.target)) toggle(false);
    });
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && !panel.hidden) { toggle(false); button.focus(); }
    });
    panel.querySelector("form").addEventListener("submit",async e => {
      e.preventDefault();
      const input = document.getElementById("timer-label");
      const length = (Number(document.getElementById("timer-min").value)*60 +
                      Number(document.getElementById("timer-sec").value))*1000;
      if (length < 1000 || length > 86400000) return bridge().toast("请选择 1 秒到 24 小时",true);
      const timer = {label:input.value.trim() || input.placeholder, length, end:Date.now()+length,left:null};
      if (await save([...items, timer])) input.value = "";
    });
    panel.addEventListener("click", async e => {
      const action = e.target.closest("[data-timer]")?.dataset.timer;
      if (!action || busy) return;
      const i = Number(e.target.closest("[data-timer-row]").dataset.timerRow);
      const next = items.slice(), item = next[i], now = Date.now();
      if (action === "remove") {
        if (left(item,now) && !await root.LabDialogs.ask({
          title: "移除计时任务？", message: `「${item.label}」尚未结束。移除后将停止计时，无法恢复。`,
          accept: "移除", destructive: true
        })) return;
        next.splice(i,1);
      } else if (action === "restart") {
        if (left(item,now) && !await root.LabDialogs.ask({
          title: "重新计时？", message: `「${item.label}」将从 ${clock(item.length)} 重新开始，当前进度会清零。`,
          accept: "重新计时", icon: "rotate"
        })) return;
        next[i] = {...item,end:Date.now()+item.length,left:null};
      } else if (item.left) next[i] = {...item,end:now+item.left,left:null};
      else if (left(item,now)) next[i] = {...item,left:Math.min(item.length,left(item,now)),end:null};
      else return;
      if (item !== items[i] || busy) return;
      if (await save(next) && !panel.hidden) {
        const row = panel.querySelector(`[data-timer-row="${Math.min(i,items.length-1)}"]`);
        (row?.querySelector(`[data-timer="${action}"]:not([hidden])`) || panel.querySelector("#timer-label")).focus({preventScroll:true});
      }
    });
    tick();
    setInterval(tick, 500);
    document.addEventListener("visibilitychange",tick);
  }
  root.LabTimers = {initialize};
})(globalThis);
