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
  let audio = null;
  const tools = root.LabRecordTools;
  const toneToggle = () => panel.querySelector("#timer-sound");
  async function setSound() {
    const toggle = toneToggle();
    toggle.disabled = true;
    try {
      if (!toggle.checked) {
        const old = audio;
        audio = null;
        await old?.close();
        return;
      }
      // A deliberate gesture activates sound for this window only.
      const Context = root.AudioContext || root.webkitAudioContext;
      if (!Context) throw Error("此设备不支持提示音");
      audio = new Context();
      await audio.resume();
      if (audio.state !== "running") throw Error("当前窗口不支持提示音");
    } catch (error) {
      toggle.checked = false;
      audio?.close().catch(() => {});
      audio = null;
      bridge().toast("提示音未开启，仍会显示到时提醒。" + error.message, true);
    } finally { toggle.disabled = false; }
  }
  function chime() {
    if (!audio || audio.state !== "running") return;
    for (const [offset, hz] of [[0,660],[0.22,880]]) {
      const start = audio.currentTime + offset;
      const osc = audio.createOscillator(), gain = audio.createGain();
      osc.frequency.value = hz;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.075, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.35);
      osc.connect(gain).connect(audio.destination);
      osc.start(start); osc.stop(start + 0.36);
    }
  }

  function tick() {
    const now = Date.now();
    const due = items.filter(item => left(item, now) === 0);
    const active = items.filter(item => item.end > now).sort((a,b) => a.end - b.end);
    const label = due.length ?  "到时 " + due.length : active.length ? clock(left(active[0], now)) :
      items.length ? "暂停 " + items.length : "计时器";
    button.classList.toggle("due", !!due.length);
    if (readout.textContent !== label) readout.textContent = label;
    const title = due.length ? due.map(item => item.label).join("、") + " 已到时" :
      active.length ? active[0].label + " · " + active.length + " 项计时中" : "计时器";
    if (button.title !== title) button.title = title;
    if (due.length > previousDue) { bridge().toast(title); chime(); }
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
  async function start(label, length) {
    if (busy) return bridge().toast("正在更新计时，请稍候");
    if (!Number.isInteger(length) || length < 1000 || length > 86400000) return bridge().toast("请选择 1 秒到 24 小时",true);
    if (items.length >= 8) return bridge().toast("最多同时保留 8 项，请先移除不再需要的计时", true);
    label = Array.from(label.trim() || "计时任务").slice(0,64).join("");
    const previous = items;
    if (items.some(item => item.label === label && item.length === length && left(item,Date.now()) > 0) &&
        !await root.LabDialogs.ask({
          title:"另开一个相同计时？", message:`「${label}」已有 ${tools.formatDuration(length)} 的计时未结束。`,
          accept:"另开一个", icon:"plus"
        })) return;
    if (previous !== items || busy) return;
    return save([...items, {label, length, end:Date.now()+length, left:null}]);
  }
  async function startStep(trigger) {
    const row = trigger.closest("[data-step-row],li");
    const text = row?.querySelector("[data-step-text]")?.value ?? row?.querySelector("[data-sop-label]")?.textContent;
    const length = tools.durationMs(text);
    if (!length) return bridge().toast("步骤时长不明确，请手动设置计时", true);
    const name = row.matches("li") ? row.closest("[data-sop-title]")?.dataset.sopTitle || document.querySelector("#sop-detail h2")?.textContent : document.getElementById("record-title")?.value;
    const label = name ? Array.from(name).slice(0,20).join("") + " · " + text : text;
    trigger.disabled = true;
    try {
      if (await start(label, length)) bridge().toast(`已开始 ${tools.formatDuration(length)} 计时`);
    } finally { trigger.disabled = false; }
  }
  async function initialize() {
    button.disabled = true;
    panel.innerHTML = `<div class="row timer-heading"><h2>并行计时</h2>
        <label class="check right" title="仅本次打开窗口时播放到时提示音"><input type="checkbox" id="timer-sound">到时提示音</label>
      </div>
      <form id="timer-form" class="stack">
        <label>名称<input id="timer-label" maxlength="64" autocomplete="off"></label>
        <div><p class="help">一键开始</p><div class="timer-presets">
          ${[30,60,180,300,600,900,1800,3600].map(s => `<button type="button" class="btn-secondary small" data-quick-seconds="${s}">${tools.formatDuration(s*1000)}</button>`).join("")}
        </div></div>
        <div class="row">
          <label>分<input type="number" required id="timer-min" min="0" max="1440" value="5"></label>
          <label>秒<input type="number" required id="timer-sec" min="0" max="59" value="0"></label>
          <button type="submit" class="btn">开始</button>
        </div>
      </form><div id="timer-list"></div>
      <p class="help">本机最多 8 项。提示音仅限本次打开，关闭窗口后不提醒，重开可查看进度。</p>`;
    items = (await bridge().api("GET",endpoint)).items;
    button.disabled = false;
    toneToggle().addEventListener("change", setSound);
    button.addEventListener("click", () => toggle(panel.hidden));
    document.addEventListener("click", e => {
      if (!panel.hidden && !e.composedPath().includes(panel) && !button.contains(e.target)) toggle(false);
      const trigger = e.target.closest("[data-step-time]");
      if (trigger) void startStep(trigger);
    });
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && !panel.hidden) { toggle(false); button.focus(); }
    });
    async function fromForm(length) {
      const input = document.getElementById("timer-label");
      if (await start(input.value.trim() || input.placeholder, length)) input.value = "";
    }
    panel.querySelector(".timer-presets").addEventListener("click", e => {
      const quick = e.target.closest("[data-quick-seconds]");
      if (quick) void fromForm(Number(quick.dataset.quickSeconds)*1000);
    });
    panel.querySelector("form").addEventListener("submit", e => {
      e.preventDefault();
      const length = (Number(document.getElementById("timer-min").value)*60 +
                      Number(document.getElementById("timer-sec").value))*1000;
      void fromForm(length);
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
