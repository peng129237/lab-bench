/* Ctrl+K 全局检索。输入过程中只更新结果列表。 */
(function (root) {
  var timer = 0, revision = 0, shown = [], active = false, previous = null;

  function panel() { return document.getElementById("cmdk"); }
  function input() { return document.getElementById("cmdk-input"); }
  function results() { return document.getElementById("cmdk-results"); }

  function isOpen() {
    var node = panel();
    return Boolean(active && node && !node.hidden);
  }

  function open() {
    var node = panel();
    if (!node || !root.LabBridge) return;
    var ticket = ++revision;
    if (!active) previous = document.activeElement;
    active = true;
    node.inert = false;
    node.hidden = false;
    requestAnimationFrame(function () { requestAnimationFrame(function () { if (ticket === revision) node.classList.add("open"); }); });
    var box = input();
    if (box) {
      box.value = "";
      box.focus();
    }
    paint("");
  }

  function close() {
    var node = panel();
    if (!node || !active) return;
    active = false;
    node.inert = true;
    if (previous?.isConnected) previous.focus({preventScroll:true});
    previous = null;
    var ticket = ++revision;
    clearTimeout(timer);
    timer = 0;
    node.classList.remove("open");
    window.setTimeout(function () {
      if (revision === ticket) node.hidden = true;
    }, 180);
  }

  function toggle() {
    if (isOpen()) close();
    else open();
  }

  function esc(value) {
    return root.LabBridge ? root.LabBridge.esc(value) : String(value ?? "");
  }

  function icon(name) {
    return root.LabIcons ? root.LabIcons.icon(name, 16) : "";
  }

  function kindIcon(kind) {
    return { reagent: "flask", sample: "grid", lot: "box", box: "box", sop: "book", record: "book", workflow: "chart", project: "folder" }[kind] || "search";
  }

  function hitButton(hit) {
    const id = shown.push(hit)-1;
    const attrs = `data-act="cmdk-go" data-hit="${id}" data-kind="${esc(hit.kind)}" data-id="${esc(hit.id)}" data-project="${esc(hit.project_id || "")}"`;
    const side = hit.kind==="reagent" ? ["use","领用"] : hit.kind==="lot" && hit.box_id ? ["box","看孔位"] :
      hit.kind==="sample" ? ["pick","找管"] : (hit.flow_kind==="qpcr" || hit.kind==="run" && hit.step==="qpcr") ? ["cq","导入结果"] : null;
    const btn = `<button type="button" class="cmdk-hit" ${attrs}>${icon(hit.sign || kindIcon(hit.kind))}
      <span><strong>${esc(hit.title)}</strong>${hit.meta?`<em>${esc(hit.meta)}</em>`:""}</span></button>`;
    return !side ? btn : `<div class="cmd-pair">${btn}<button type="button" class="cmd-side" ${attrs} data-do="${side[0]}" aria-label="${esc(hit.title)} · ${side[1]}">${side[1]}</button></div>`;
  }

  function groupHtml(label, items) {
    if (!items || !items.length) return "";
    return '<section class="cmdk-group' + (items[0].kind==="command"?" cmd-actions":"") + '"><h3>' + esc(label) + '</h3>' + items.map(hitButton).join("") + '</section>';
  }

  function localGroups() {
    var bridge = root.LabBridge;
    var reagents = bridge.visibleReagents().slice(0, 6).map(function (item) {
      return { kind: "reagent", id: item.id, title: item.name, meta: [item.category, item.catalog_no, item.lot].filter(Boolean).join(" · ") };
    });
    var projects = (bridge.state.projects || []).map(function (item) {
      return { kind: "project", id: item.id, title: item.title, meta: item.project_type || "" };
    });
    const top = root.LabShortcuts.matches("");
    top.push({kind:"command", id:"more", sign:"more", title:"全部操作"});
    return groupHtml("常用操作", top) +
      '<div class="cmd-drafts"></div>' + groupHtml("最近打开", root.LabShortcuts.recentItems()) +
      groupHtml("切换项目", projects) + groupHtml("试剂", reagents);
  }

  function paint(query) {
    var box = results();
    if (!box) return;
    var needle = String(query || "").trim();
    shown = [];
    box.scrollTop = 0;
    if (!needle) {
      box.innerHTML = localGroups() || '<p class="help">输入名称、货号、样本编号或方案。</p>';
      const slot=box.querySelector(".cmd-drafts");
      root.LabShortcuts.info().then(data=>{
        if (slot?.isConnected && !input().value.trim()) slot.innerHTML = groupHtml("继续草稿",data.drafts.slice(0,3).map(root.LabShortcuts.draftHit));
      }).catch(()=>{});
      return;
    }
    box.innerHTML = '<p class="help">正在查找…</p>';
    const ticket = revision;
    root.LabBridge.api("POST", "/api/search", { q: needle }).then(function (payload) {
      if (ticket !== revision || input().value.trim() !== needle) return;
      const cmds = root.LabShortcuts.matches(needle);
      const groups = payload.groups || [];
      const exact = groups.some(g=>g.items.some(r=>r.title.toLowerCase()===needle.toLowerCase()));
      const data = groups.map(function (group) { return groupHtml(group.label, group.items); }).join("");
      const actions = groupHtml("操作",cmds);
      var html = exact ? data+actions : actions+data;
      box.innerHTML = html || '<p class="help">没有找到「' + esc(needle) + '」。</p>';
    }).catch(function (error) {
      if (ticket === revision && input().value.trim() === needle) box.innerHTML = '<p class="help">' + esc(error.message) + '</p>';
    });
  }

  function schedule(value) {
    clearTimeout(timer);
    timer = window.setTimeout(function () { timer = 0; paint(value); }, 120);
  }

  async function go(node) {
    var bridge = root.LabBridge;
    const hit = shown[Number(node.dataset.hit)];
    if (!hit || timer) return;
    var kind = node.dataset.kind;
    var id = Number(node.dataset.id);
    var projectId = Number(node.dataset.project);
    close();
    if (kind==="command") return root.LabShortcuts.run(hit.id);
    root.LabShortcuts.remember(hit);
    if (node.dataset.do==="use") return root.LabLedgerQuick.openUse(id);
    if (node.dataset.do==="box") return bridge.openView("boxes",{boxId:hit.box_id,lotId:id});
    if (node.dataset.do==="pick") return root.LabField.lookup(hit.title,projectId);
    if (node.dataset.do==="cq") return root.LabQpcrBatch.open(projectId,id,hit.run_id);
    if (kind==="run") return bridge.openEvent(projectId,{dataset:{kind:"workflow",id,run:hit.run_id}});
    if (kind === "reagent") bridge.openReagent(id);
    else if (kind === "project") await bridge.openProject(id, "overview");
    else if (kind === "sample") await bridge.openSample(projectId,id,null);
    else if (kind === "lot") await bridge.openSample(projectId,null,id);
    else if (kind === "workflow") await bridge.openWorkflow(projectId, id, hit.step);
    else if (kind === "record") await bridge.openRecord(projectId, id);
    else if (kind === "box") bridge.openView("boxes",{boxId:id});
    else if (kind === "sop") bridge.openView("sops",{sopId:id});
  }

  function bind() {
    var box = input();
    if (!box || box.dataset.bound === "1") return;
    box.dataset.bound = "1";
    box.addEventListener("input", function (event) {
      if (event.isComposing) return;
      schedule(box.value);
    });
    box.addEventListener("compositionend", function () { schedule(box.value); });
    panel().addEventListener("keydown", function (event) {
      if (event.isComposing) return;
      const hits = Array.from(results().querySelectorAll("button"));
      if (event.key === "Enter" && event.target === box && hits.length && !timer) {
        event.preventDefault();
        hits[0].click();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const index = hits.indexOf(event.target);
        (hits[index + (event.key === "ArrowDown" ? 1 : -1)] || box).focus();
      }
    });
    document.getElementById("cmdk-open")?.addEventListener("click", open);
  }

  root.LabCmdk = { open: open, close: close, toggle: toggle, isOpen: isOpen, go: go, bind: bind };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})(typeof globalThis !== "undefined" ? globalThis : this);
