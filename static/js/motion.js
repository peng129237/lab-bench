/* The selected button is the source of truth. The rail never intercepts clicks. */
(() => {
  if (!window.ResizeObserver) return;

  function mount(host, previous) {
    const buttons = [...host.querySelectorAll(":scope > button")];
    let last = previous;
    function place({ x, y, w, h }) {
      host.style.setProperty("--pill-x", x + "px");
      host.style.setProperty("--pill-y", y + "px");
      host.style.setProperty("--pill-w", w + "px");
      host.style.setProperty("--pill-h", h + "px");
    }
    function update() {
      const index = buttons.findIndex(b => b.matches('.active,[aria-pressed="true"]'));
      const area = host.getBoundingClientRect();
      const item = buttons[index]?.getBoundingClientRect();
      // In narrow layouts the ledger filters use display:contents.
      if (!area.width || !item?.width) {
        host.removeAttribute("data-rail");
        last = null;
        return;
      }
      const next = {
        x: item.left - area.left - host.clientLeft,
        y: item.top - area.top - host.clientTop,
        w: item.width, h: item.height, index
      };
      const mounted = host.hasAttribute("data-rail");
      if (mounted && last && Object.keys(next).every(k => last[k] === next[k])) return;
      // A tab change can recreate the entire section header. Start the new
      // rail at its former coordinates so only the selection moves.
      const moving = last && last.index !== index;
      if (moving && !mounted && buttons[last.index]) {
        place(last);
        host.dataset.rail = "restore";
        buttons[last.index].setAttribute("data-rail-origin", "");
        void host.offsetWidth;
        buttons[last.index].removeAttribute("data-rail-origin");
      }
      host.dataset.rail = moving ? "slide" : "fixed";
      place(next);
      last = next;
    }
    const layout = new ResizeObserver(update);
    const selection = new MutationObserver(changes => {
      if (changes.some(c => c.oldValue !== c.target.getAttribute(c.attributeName))) update();
    });
    layout.observe(host);
    for (const button of buttons) {
      layout.observe(button);
      selection.observe(button, {attributeOldValue:true, attributeFilter:["class","aria-pressed","hidden"]});
    }
    update();
    return () => {
      layout.disconnect();
      selection.disconnect();
      return last;
    };
  }
  mount(document.getElementById("main-nav"));
  const main = document.getElementById("main");
  let current, detach;
  function bindSection() {
    const host = main.querySelector(".project-sections,.steps,.ledger-alerts");
    if (host === current) return;
    const prior = detach?.();
    const same = current && host && current.className === host.className;
    current = host;
    detach = host && mount(host, same ? prior : null);
  }
  // Only direct page replacements, never edits to rows, cells, or timer ticks.
  new MutationObserver(bindSection).observe(main, {childList:true});
  bindSection();
})();
