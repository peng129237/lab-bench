/* Appearance and guarded loading for the desktop workspace. */
(function (root) {
  const bridge = () => root.LabBridge;
  const panel = () => document.getElementById("appearance-panel");
  let saveQueue = Promise.resolve();

  function apply(theme) {
    document.documentElement.dataset.theme = theme;
    for (const item of panel().querySelectorAll("[data-look]")) {
      item.setAttribute("aria-pressed", String(item.dataset.look === theme));
    }
  }

  async function initialize() {
    const launch = document.getElementById("appearance-open");
    if (!launch) return;
    launch.disabled = true;
    apply(document.documentElement.dataset.theme);
    const setExpanded = value => {
      panel().hidden = !value;
      launch.setAttribute("aria-expanded", String(value));
    };
    launch.addEventListener("click", () => setExpanded(panel().hidden));
    document.addEventListener("click", (event) => {
      if (panel().hidden || launch.contains(event.target) || event.composedPath().includes(panel())) return;
      setExpanded(false);
    });
    document.addEventListener("keydown", (event) => {
      if (panel().hidden) return;
      if (event.key === "Escape") {
        setExpanded(false);
        launch.focus();
      } else if (panel().contains(event.target) && ["ArrowRight", "ArrowLeft"].includes(event.key)) {
        event.preventDefault();
        const item = panel().querySelector("[aria-pressed=false]");
        item.focus();
        item.click();
      }
    });
    let savedTheme = document.documentElement.dataset.theme;
    let revision = 0;
    panel().addEventListener("click", (event) => {
      const item = event.target.closest("[data-look]");
      if (!item || item.getAttribute("aria-pressed") === "true") return;
      const theme = item.dataset.look, current = ++revision;
      apply(theme);
      saveQueue = saveQueue.then(async () => {
        try {
          await bridge().api("PUT", "/api/workspace/appearance", {theme});
          savedTheme = theme;
        } catch (error) {
          if (current !== revision) return;
          apply(savedTheme);
          bridge().toast("未能保存外观，已恢复上次选择。"+error.message, true);
        }
      });
    });
    try {
      const saved = await bridge().api("GET", "/api/workspace/appearance");
      if (saved.theme) {
        savedTheme = saved.theme === "graphite-dark" ? "graphite-dark" : "graphite";
        apply(savedTheme);
      }
    } finally { launch.disabled = false; }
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
