/* Browser tabs keep their own window controls. Only the desktop host installs these. */
(() => {
  function mount() {
    const api = window.pywebview?.api;
    const controls = document.getElementById("window-controls");
    if (!api?.window_control || !controls.hidden) return;
    controls.hidden = false;
    const html = document.documentElement;
    html.classList.add("desktop");
    const maximize = controls.querySelector('[data-window="maximize"]');
    const header = document.querySelector(".app-header");
    const brand = header.querySelector(".brand");
    const describe = (maximized) => {
      html.classList.toggle("maximized", maximized);
      header.classList.toggle("pywebview-drag-region", !maximized);
      brand.classList.toggle("pywebview-drag-region", !maximized);
      maximize.title = maximized ? "还原" : "最大化";
      maximize.setAttribute("aria-label", maximize.title);
    };
    const command = async action => {
      try {
        const active = await api.window_control(action);
        if (typeof active === "boolean") describe(active);
      } catch (error) {
        if (action !== "close") window.LabBridge?.toast("窗口操作未完成",true);
      }
    };
    controls.addEventListener("click", event => {
      const button = event.target.closest("[data-window]");
      if (button) command(button.dataset.window);
    });
    header.addEventListener("dblclick", event => {
      if (event.target === header || event.target === brand) command("maximize");
    });
    // The WebView dimensions are logical pixels, as are the pywebview resize arguments.
    // Coalesce rapid motion to keep the last requested dimensions, never queue stale ones.
    let pending, sending = false, resizing = false, refresh;
    async function request(size) {
      pending = size;
      if (sending) return;
      sending = true;
      try {
        while (pending) {
          const args = pending;
          pending = null;
          await api.resize_edge(...args);
        }
      } finally { sending = false; }
    }
    for (const edge of ["n","s","e","w","ne","se","nw","sw"]) {
      const grip = document.createElement("div");
      grip.className = "window-edge edge-"+edge;
      grip.setAttribute("aria-hidden","true");
      grip.addEventListener("pointerdown", e => {
        if (e.button !== 0 || resizing) return;
        e.preventDefault();
        resizing = true;
        const {screenX:x,screenY:y} = e, width=innerWidth, height=innerHeight;
        const dx = edge.includes("w") ? -1 : Number(edge.includes("e"));
        const dy = edge.includes("n") ? -1 : Number(edge.includes("s"));
        grip.setPointerCapture(e.pointerId);
        grip.onpointermove = event => {
          if (event.pointerId !== e.pointerId) return;
          request([edge, Math.round(width+(event.screenX-x)*dx), Math.round(height+(event.screenY-y)*dy)]);
        };
        grip.onlostpointercapture = () => { resizing=false; grip.onpointermove=null; };
      });
      document.body.appendChild(grip);
    }
    window.addEventListener("resize", () => {
      clearTimeout(refresh);
      if (!resizing) refresh = setTimeout(()=>command("state"),160);
    });
    command("state");
  }
  window.addEventListener("pywebviewready", mount);
  mount();
})();
