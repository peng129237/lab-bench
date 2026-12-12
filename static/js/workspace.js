/* Appearance and guarded loading for the desktop workspace. */
(function (root) {
  const themes = [
    ["vector", "极地钴蓝", "#174cff"], ["ion", "离子深空", "#4fffe1"],
    ["pine", "暖纸松绿", "#225947"], ["blue", "冰川蓝灰", "#275589"],
    ["clay", "陶土杏白", "#8b4939"], ["night", "深夜靛蓝", "#b7d1ff"],
    ["mist", "雾蓝", "#2e6689"], ["slate", "灰蓝", "#3e627c"],
    ["sea", "石青", "#2f6f66"], ["paper", "暖纸", "#8a6a45"],
  ];
  let preferences = { theme: "vector", density: "normal", accents: {} };
  let saveQueue = Promise.resolve();
  const bridge = () => root.LabBridge;
  const panel = () => document.getElementById("appearance-panel");

  function apply() {
    const el = document.documentElement;
    el.dataset.theme = preferences.theme;
    try { localStorage.setItem("lab-bench-theme", preferences.theme); } catch {}
    el.dataset.density = preferences.density;
    const accent = preferences.accents[preferences.theme];
    if (!accent) {
      el.style.removeProperty("--button-accent");
      el.style.removeProperty("--button-ink");
    } else {
      const channels = [1,3,5].map((start) => {
        const c = Number.parseInt(accent.slice(start,start+2),16) / 255;
        return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
      });
      const luminance = channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
      el.style.setProperty("--button-accent", accent);
      el.style.setProperty("--button-ink", luminance > .179 ? "#000" : "#fff");
    }
  }
  function persist() {
    const snapshot = { ...preferences, accents: { ...preferences.accents } };
    saveQueue = saveQueue.catch(() => {}).then(() => bridge().api("PUT", "/api/workspace/appearance", snapshot));
    saveQueue.catch((error) => bridge().toast(error.message, true));
  }
  function repaint() {
    const active = themes.find(([id]) => id === preferences.theme) || themes[0];
    panel().innerHTML = '<h2>主题与密度</h2><div class="theme-options">' +
      themes.map(([id,label,color]) => '<button type="button" data-look="'+id+'" aria-pressed="'+(id === preferences.theme)+
        '"><i style="--swatch:'+color+'"></i>'+label+'</button>').join("") +
      '</div><label class="appearance-field">主按钮颜色<input data-look-accent type="color" value="'+
      (preferences.accents[preferences.theme] || active[2])+'"></label>'+
      '<label class="appearance-field">列表行距<select data-look-density><option value="normal">标准</option><option value="compact"'+
      (preferences.density==="compact"?" selected":"")+'>紧凑</option></select></label>'+
      '<button type="button" class="btn-ghost" data-look-reset>恢复默认颜色</button>';
  }
  async function initialize() {
    const launch = document.getElementById("appearance-open");
    if (!launch) return;
    launch.disabled = true;
    repaint();
    launch.addEventListener("click", () => {
      panel().hidden = !panel().hidden;
      launch.setAttribute("aria-expanded", String(!panel().hidden));
    });
    document.addEventListener("click", (event) => {
      if (panel().hidden || launch.contains(event.target) || event.composedPath().includes(panel())) return;
      panel().hidden = true;
      launch.setAttribute("aria-expanded", "false");
    });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || panel().hidden) return;
      panel().hidden = true;
      launch.setAttribute("aria-expanded", "false");
      launch.focus();
    });
    panel().addEventListener("click", (event) => {
      const selected = event.target.closest("[data-look]");
      const reset = event.target.closest("[data-look-reset]");
      if (selected) preferences.theme = selected.dataset.look;
      else if (reset) delete preferences.accents[preferences.theme];
      else return;
      apply(); repaint(); persist();
      panel().querySelector(selected ? '[data-look="'+preferences.theme+'"]' : "[data-look-reset]")?.focus();
    });
    panel().addEventListener("input", (event) => {
      if (!event.target.matches("[data-look-accent]")) return;
      preferences.accents[preferences.theme] = event.target.value;
      apply();
    });
    panel().addEventListener("change", (event) => {
      if (event.target.matches("[data-look-density]")) preferences.density = event.target.value;
      else if (!event.target.matches("[data-look-accent]")) return;
      apply(); persist();
    });
    let saved;
    try { saved = await bridge().api("GET", "/api/workspace/appearance"); }
    finally { launch.disabled = false; }
    const previous = document.documentElement.dataset.theme;
    if (saved.theme) preferences = saved;
    else if (themes.some(([id]) => id === previous)) preferences.theme = previous;
    apply(); repaint();
  }

  function screen(title, retry, body) {
    const host = bridge().main();
    host.innerHTML = '<div class="page-head"><h1>'+bridge().esc(title)+'</h1></div>'+
      '<section class="card stack" data-screen-loading aria-live="polite"><p>正在读取…</p></section>';
    const slot = host.querySelector("[data-screen-loading]");
    const current = () => slot.isConnected;
    return body(current).catch((error) => {
      if (!current()) return;
      slot.innerHTML = '<p role="alert">'+bridge().esc(error.message)+'</p><button class="btn-secondary" type="button">重试</button>';
      slot.querySelector("button").addEventListener("click", retry);
    });
  }

  // Expand the same DOM nodes so every uncommitted form value and physical coordinate survives.
  function focusLayout(button) {
    const region = button.closest("#assay-layout, #plate-design");
    if (!region) return;
    const on = region.classList.toggle("bench-focus");
    if (on) region.dataset.scroll = window.scrollY;
    button.textContent = on ? "收起 · Esc" : "放大排布";
    button.setAttribute("aria-pressed",String(on));
    window.scrollTo(0,on ? 0 : Number(region.dataset.scroll || 0));
    button.focus({preventScroll:true});
  }
  root.LabWorkspace = { initialize, screen, focusLayout };
})(globalThis);
