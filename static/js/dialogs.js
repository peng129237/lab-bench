/* One decision at a time. The browser top layer makes sheets and popovers inert
   without unmounting them, so a cancelled action keeps the original form intact. */
(function (root) {
  async function ask({title, message, details = "", accept, destructive = false, icon}) {
    if (document.getElementById("lab-confirm")) return false;
    const box = document.createElement("dialog");
    box.id = "lab-confirm";
    box.setAttribute("role", "alertdialog");
    box.setAttribute("aria-labelledby", "decision-title");
    box.setAttribute("aria-describedby", details ? "decision-message decision-details" : "decision-message");
    box.classList.toggle("is-destructive", destructive);
    box.innerHTML = `<div class="decision-content">
      <div class="decision-heading">
        <span class="decision-symbol">${root.LabIcons.icon(icon || (destructive ? "trash" : "check"), 20)}</span>
        <h2 id="decision-title"></h2>
      </div>
      <div class="decision-text">
        <p id="decision-message"></p>
        <div id="decision-details" class="decision-details"></div>
      </div>
      <div class="decision-actions">
        <button type="button" data-decision="cancel" autofocus>取消</button>
        <button type="button" data-decision="accept"></button>
      </div>
    </div>`;
    const text = box.querySelector(".decision-text");
    const extra = box.querySelector(".decision-details");
    const cancel = box.querySelector("[data-decision=cancel]");
    const submit = box.querySelector("[data-decision=accept]");
    box.querySelector("h2").textContent = title;
    box.querySelector("p").textContent = message;
    extra.hidden = !details;
    extra.textContent = details;
    submit.textContent = accept;
    document.body.append(box);

    let leaving = false, backdrop = false, settle, fallback;
    const closed = new Promise(resolve => { settle = resolve; });
    box.addEventListener("close", () => settle(box.returnValue === "accept"), {once:true});
    function finish(ok) {
      if (leaving) return;
      leaving = true;
      box.classList.add("leaving");
      // Windows can suspend frame-driven events when the WebView is covered
      // or minimized. A confirmed action must not depend on a future paint.
      const close = () => {
        clearTimeout(fallback);
        if (!box.open) return;
        box.close(ok ? "accept" : "cancel");
        settle(ok);
      };
      const exit = box.getAnimations().find(a => a.animationName === "decision-out");
      if (exit && !document.hidden) {
        fallback = setTimeout(close, 220);
        exit.finished.then(close, close);
      } else close();
    }
    // Don't dismiss the timer/appearance panels or activate global shortcuts.
    box.addEventListener("focusin", e => e.stopPropagation());
    box.addEventListener("wheel", e => {
      if (!text.contains(e.target) || text.scrollHeight <= text.clientHeight) e.preventDefault();
    }, {passive:false});
    box.addEventListener("pointerdown", e => {
      e.stopPropagation();
      backdrop = e.target === box;
    });
    box.addEventListener("click", e => {
      e.stopPropagation();
      const choice = e.target.closest("[data-decision]")?.dataset.decision;
      if (choice || (backdrop && e.target === box)) finish(choice === "accept");
    });
    box.addEventListener("keydown", e => {
      e.stopPropagation();
      if (leaving || (e.repeat && ["Enter"," "].includes(e.key)) ||
          ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k")) {
        e.preventDefault();
      } else if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        finish(false);
      } else if (e.key === "Tab") {
        e.preventDefault();
        const order = text.tabIndex === 0 ? [text,cancel,submit] : [cancel,submit];
        const i = order.indexOf(document.activeElement);
        order[(i + (e.shiftKey ? -1 : 1) + order.length) % order.length].focus();
      }
    });
    box.addEventListener("cancel", e => { e.preventDefault(); finish(false); });
    function fit() { text.tabIndex = text.scrollHeight > text.clientHeight ? 0 : -1; }
    const resize = new ResizeObserver(fit);
    try {
      box.showModal();
      resize.observe(text);
      fit();
      return await closed;
    } finally {
      clearTimeout(fallback);
      resize.disconnect();
      box.remove();
    }
  }
  root.LabDialogs = {ask};
})(globalThis);
