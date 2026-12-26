/* Each import is a read-only staging operation. Nothing is written until Save. */
(function (root) {
  "use strict";
  const natural = new Intl.Collator("zh-CN", {numeric:true, sensitivity:"base"});
  const supported = /\.(xlsx|csv|tsv|txt)$/i;
  const byId = id => document.getElementById(id);
  // This label is also retained in saved analyses and local snapshots. A single
  // result sheet still identifies the source, even in a one-sheet workbook.
  const nameOf = file => {
    const base = file?.sourceName || file?.name || file?.filename || "";
    const suffix = file?.sheet ? " · " + file.sheet : "";
    return suffix && !base.endsWith(suffix) ? base + suffix : base;
  };
  const active = draft => root.LabBridge.state.analysisDraft === draft && !!byId("analysis-form");
  const record = (draft, id) => draft.files[id] || draft.stored[id];
  const key = well => (well.row || well.row_letter) + Number(well.col || well.col_num);
  const normalize = s => String(s || "").normalize("NFKC").toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");
  // Labels are identifiers, not filename keywords: A1-1 and A11 may be
  // different participants. Preserve punctuation and internal spacing.
  const hintKey = s => String(s ?? "").normalize("NFC").trim().toUpperCase();
  const titleOf = plate => `${plate.run_date || "未填日期"} · ${plate.title || "孔板"}`;
  const relativeNames = new WeakMap();
  const clipboardFiles = new WeakSet();

  // Only route Excel's text/plain representation. The regular TSV inspector
  // remains responsible for parsing values, well addresses and sample labels.
  function clipboardTables(value) {
    if (!value?.includes("\t")) return [];
    if (value.length > 8000000) throw Error("粘贴内容超过 8 MB，请分批粘贴");
    const text = value.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const blocks = [];
    let start = -1, line = 0, quoted = false, wellColumns = [];
    function boundary(end) {
      const row = text.slice(line,end);
      if (!row.trim()) return;
      const labels = row.split("\t").map(s => s.trim().replace(/^"(.*)"$/, "$1")
        .trim().toLowerCase().replace(/[\s_]+/g, " "));
      if (wellColumns.some(i=>/^[a-z] ?\d{1,3}$/.test(labels[i]))) return;
      const wells = labels.filter(k=>k==="well").length;
      const positions = labels.filter(k=>/^(well (position|location|id)|孔位|孔号)$/.test(k)).length;
      const results = labels.filter(k=>/^(c[qt]( value| ?值)?|c\([qt]\))$/.test(k)).length;
      if (!(wells || positions) || !results) {
        if (start >= 0 && (wells || positions || results)) {
          throw Error("另一张表的表头不完整，请为每张表保留 Well 和 Cq 两列");
        }
        return;
      }
      if (wells > 1 || positions > 1 || results > 1) {
        throw Error("一行有多组孔位或 Cq 列，请逐表复制，或将表格上下排列");
      }
      if (start !== -1) blocks.push(text.slice(start,line));
      start = line;
      wellColumns = labels.flatMap((v,i)=>/^(well( position| location| id)?|孔位|孔号)$/.test(v) ? [i] : []);
    }
    // A quoted Excel cell can contain line breaks, including header-like text.
    for (let i=0; i<=text.length; i++) {
      const ch = text[i];
      if (ch === '"') {
        if (quoted && text[i+1] === '"') { i++; continue; }
        if (quoted || i === line || text[i-1] === "\t") quoted = !quoted;
      }
      if (!quoted && (ch === "\n" || i === text.length)) {
        boundary(i);
        if (start < 0 && text.slice(line,i).trim()) return [];
        line = i + 1;
      }
    }
    if (start < 0) return [];
    if (quoted) throw Error("有单元格的引号未闭合，请重新复制完整表格");
    blocks.push(text.slice(start));
    if (new TextEncoder().encode(text).length > 8000000) throw Error("粘贴内容超过 8 MB，请分批粘贴");
    return blocks;
  }

  function compare(file, plate) {
    const design = new Map((plate.wells || []).filter(w => w.gene && !w.empty).map(w => [key(w), w]));
    const samples = new Set(), genes = new Set(), conflicts = [];
    let valid = 0, overlap = 0;
    for (const point of file?.points || []) {
      const well = design.get(key(point));
      if (!well) continue;
      overlap++;
      if (Number.isFinite(point.cq)) valid++;
      for (const [hint, expected, matches] of [
        [point.sample_hint, well.label, samples], [point.target_hint, well.gene, genes],
      ]) {
        const observed = hintKey(hint), designed = hintKey(expected);
        if (!observed || !designed) continue;
        if (observed === designed) matches.add(observed);
        else conflicts.push(`${key(point)} 结果为 ${hint}，设计为 ${expected}`);
      }
    }
    return {valid, overlap, total:design.size, extra:(file?.points?.length || 0) - overlap, conflicts,
      distinctive:!conflicts.length && (samples.size >= 2 || genes.size >= 2)};
  }

  // A date, a bare digit, or a common gene in a filename alone is insufficient.
  function identity(value) {
    const text = String(value || "").normalize("NFKC").toLowerCase();
    const indices = new Set(), dates = new Set();
    for (const token of text.matchAll(/(?:^|[^0-9])((?:19|20)\d\d)[-_.年]?(\d{2})[-_.月]?(\d{2})(?![0-9])/g)) {
      dates.add(token[1] + "-" + token[2] + "-" + token[3]);
    }
    const noDates = text.replace(/(?:19|20)\d\d[-_.年]?\d{2}[-_.月]?\d{2}日?/g," ");
    for (const token of noDates.matchAll(/(?:孔板|实验|板号?|(?:^|[^a-z0-9])(?:plate|p)|#)[\s._-]*0*(\d{1,3})(?!\d)|(?:^|[^\d])0*(\d{1,3})\s*(?:号板?|板)/g)) {
      indices.add(Number(token[1] || token[2]));
    }
    return {indices, dates};
  }

  function detect(file, plates, single) {
    // A clipboard counter has no relationship to a saved plate's title.
    // Higher-level folders distinguish sources but are not plate hints.
    const stem = file.fromClipboard ? "" : (file.sourceName || file.name).split("/").slice(-2).join("/").replace(/\.[^.]+$/, "");
    const label = [stem, file.sheet].filter(Boolean).join(" ");
    const {indices, dates} = identity(label);
    const exact = [stem, file.sheet].map(normalize);
    const words = text => String(text || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const text = " " + words(label) + " ";
    if (indices.size > 1 || dates.size > 1) return {reason:"文件标有不同板号或日期"};
    const names = plates.filter(plate => {
      const title = normalize(plate.title), ids = identity(plate.title).indices;
      const named = title.length > 1 && !/^\d+$/.test(title) && !["孔板","实验","PLATE","RESULTS"].includes(title) &&
        (exact.includes(title) || text.includes(" " + words(plate.title) + " "));
      return named ||
        (ids.size === 1 && indices.has([...ids][0]));
    });
    const candidates = (names.length ? names : plates).filter(p => !dates.size || !p.run_date || dates.has(p.run_date));
    if (names.length && !candidates.length) return {reason:"文件日期与孔板日期不符"};
    if (indices.size && !names.length) return {reason:"此流程中没有同号孔板"};
    const signature = candidates.filter(p => compare(file, p).distinctive);
    if (signature.length === 1) return {plate:signature[0], basis:"样本或靶标与孔位一致"};
    if (candidates.length === 1 && (names.length || single && plates.length === 1)) {
      return {plate:candidates[0], basis:names.length ? "文件名或工作表匹配" : "单板导入"};
    }
    return {reason:names.length > 1 ? "同名或同号的孔板不止一块" : "无法唯一判断孔板，请指定"};
  }

  function caution(file, plate) {
    const result = compare(file, plate);
    if (!result.overlap) return "没有与设计重合的孔位";
    if (result.conflicts.length) return `${result.conflicts.length} 处样本或靶标不符，${result.conflicts[0]}`;
    if (!result.valid) return "已登记孔位均无有效 Cq";
    return "";
  }

  function fingerprint(file) {
    return JSON.stringify((file.points || []).map(p => [key(p), p.cq ?? p.cq_raw, p.sample_hint || "", p.target_hint || ""])
      .sort((a,b) => a[0].localeCompare(b[0])));
  }

  // Resolve the entire incoming batch together. A collision must not depend on
  // which file was read first, and existing or pending work always takes priority.
  function plan(items, draft, plates) {
    const assigned = [], pending = [], skipped = [], proposed = new Map(), seen = new Map(), batch = new Map();
    const prior = plates.map(p => [record(draft,p.id),p.id])
      .concat((draft.unmatched || []).map(item => [item,item.target || item.intended]));
    for (const [item,target] of prior) {
      if (!item?.points) continue;
      const signature = fingerprint(item);
      if (!seen.has(signature)) seen.set(signature,[]);
      seen.get(signature).push({name:nameOf(item),target});
    }
    for (const item of items) {
      if (item.error) { pending.push(item); continue; }
      const signature = fingerprint(item), name = nameOf(item);
      if (!batch.has(signature)) batch.set(signature,new Map());
      // A repeat drop is harmless. Explicitly choosing a different destination
      // for the same data, however, must remain visible for review.
      const source = JSON.stringify([name,item.intended || null]);
      const repeat = seen.get(signature)?.some(old=>old.name === name && (!item.intended || item.intended === old.target));
      if (repeat || batch.get(signature).has(source)) {
        skipped.push(`${name}（已导入）`);
      } else batch.get(signature).set(source,item.name === name ? item : {...item,name});
    }
    for (const [signature, group] of batch) {
      if (seen.has(signature) || group.size > 1) {
        for (const item of group.values()) {
          const duplicate = seen.get(signature)?.[0]?.name || [...group.values()].find(other => other !== item)?.name;
          pending.push({...item, duplicate, reason:`孔位结果与「${duplicate}」相同`});
        }
        continue;
      }
      const item = group.values().next().value;
      if (!item) continue;
      const match = item.intended ? {plate:plates.find(p => p.id === item.intended), basis:"指定孔板"} :
        detect(item, plates, batch.size === 1);
      if (!match.plate) { pending.push({...item, reason:match.reason || "原孔板已不存在"}); continue; }
      const {plate, basis} = match;
      const known = record(draft, plate.id);
      const indicated = item.intended && !item.sourceId ? detect(item,plates,false) : null;
      const warning = caution(item, plate) ||
        (indicated?.plate && indicated.plate.id !== plate.id ? "文件指向其他孔板，请核对" : "") ||
        (/日期|没有同号/.test(indicated?.reason || "") ? indicated.reason : "");
      if (known || warning || draft.unmatched?.some(other => Number(other.target) === plate.id)) {
        const reason = warning || (known ? `${plate.title} 已有「${nameOf(known)}」` : "这块板还有待确认的配对");
        pending.push({...item, target:compare(item,plate).overlap ? plate.id : null, reason});
        continue;
      }
      if (!proposed.has(plate.id)) proposed.set(plate.id, []);
      proposed.get(plate.id).push({...item, basis});
    }
    for (const [id, files] of proposed) {
      if (files.length === 1) assigned.push([id, files[0]]);
      else for (const item of files) pending.push({...item, reason:"多份结果指向同一块板，请核对"});
    }
    return {assigned, pending, skipped};
  }

  function prefill(draft, plates) {
    const rows = draft.unmatched.filter(i => !i.error && !i.target && !i.duplicate);
    const taken = new Set(draft.unmatched.map(i => i.target));
    const available = plates.filter(p => !record(draft, p.id) && !taken.has(p.id));
    const selected = available.filter(p => draft.plateIds.includes(p.id));
    const targets = selected.length ? selected : available;
    if (!rows.length) throw new Error("没有可按顺序配对的文件");
    if (rows.length !== targets.length) throw new Error(`有 ${rows.length} 份待配结果，请勾选同等数量的空板`);
    rows.sort((a,b) => natural.compare(a.name,b.name));
    targets.sort((a,b) => natural.compare(titleOf(a),titleOf(b)) || a.id - b.id);
    rows.forEach((item,i) => { item.target = targets[i].id; item.byOrder = true; });
  }

  function commit(draft, id, item) {
    const previous = draft.files[id];
    draft.files[id] = {...item, previous};
    if (!draft.plateIds.includes(id)) draft.plateIds.push(id);
  }

  function invalidate(draft) {
    draft.revision = (draft.revision || 0) + 1;
    draft.preview = null;
    if (active(draft)) {
      byId("analysis-preview").replaceChildren();
      for (const well of document.querySelectorAll(".cq-positions .cq-flagged")) well.classList.remove("cq-flagged");
    }
  }

  function refresh(draft, changed = true) {
    if (changed) invalidate(draft);
    if (!active(draft)) return;
    document.querySelectorAll("[data-analysis-plate]").forEach(box => {
      box.checked = draft.plateIds.includes(Number(box.value));
    });
    refreshAnalysisPanels();
  }

  async function droppedFiles(transfer) {
    const files = [...(transfer.files || [])];
    const entries = [...(transfer.items || [])].map(item => item.webkitGetAsEntry?.()).filter(Boolean);
    if (!entries.some(item => item.isDirectory)) return files;
    const found = [];
    async function collect(entry) {
      if (entry.isFile) {
        try {
          const file = await new Promise((ok, fail) => entry.file(ok,fail));
          relativeNames.set(file,entry.fullPath);
          found.push(file);
        }
        catch { found.push({name:entry.name, error:"无法读取，请重新选择文件"}); }
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        for (;;) {
          const page = await new Promise((ok,fail) => reader.readEntries(ok,fail));
          if (!page.length) break;
          for (const child of page) await collect(child);
        }
      }
    }
    for (const entry of entries) await collect(entry);
    return found;
  }

  function progress(draft) {
    if (!active(draft)) return;
    const status = byId("cq-progress");
    status.textContent = draft.progress || "";
    status.hidden = !draft.progress;
    const busy = !!draft.progress || draft.saving;
    for (const button of document.querySelectorAll("#analysis-form [data-act], #analysis-form [data-cq-action]")) {
      if (!button.dataset.busy) button.disabled = !!busy || !!button.dataset.unavailable;
    }
  }

  function sourceOf(file) {
    // Directory entries use a virtual root. Retain only the selected tree;
    // browser file paths outside that tree are never a data source.
    const path = relativeNames.get(file)?.replace(/^\//,"") || file.webkitRelativePath || "";
    const parts = path.split("/");
    const base = file.name.split(/[\\/]/).pop();
    if (parts.at(-1)!==base || parts.some(p=>!p || p==="." || p===".." || /[:\\]/.test(p))) return base;
    return path;
  }

  async function readOne(file, intended) {
    const sourceName = sourceOf(file);
    try {
      if (file.error) throw new Error(file.error);
      if (file.size > 8000000) throw new Error("超过 8 MB，请另存为 CSV");
      const result = await api("POST", "/api/qpcr/inspect", {filename:sourceName.split("/").pop(), content_base64:await readFileBase64(file)});
      return result.tables.map(table => {
        const name = nameOf({sourceName,sheet:table.sheet});
        return table.error ? {name, error:table.error, sheet:table.sheet, retry:file, intended} :
          {name, sourceName, sheet:table.sheet, points:table.points, skippedRows:table.skipped_rows,
            fromClipboard:clipboardFiles.has(file), intended};
      });
    } catch (error) {
      return [{name:sourceName, error:error.message || "无法读取文件", retry:file, intended}];
    }
  }

  async function take(list, intended, replace) {
    const draft = state.analysisDraft, plates = analysisPlates();
    if (!draft || !active(draft)) return;
    if (!plates.length) throw new Error("先在孔板设计中保存至少一块板");
    if (draft.progress || draft.saving) throw new Error("请等本次读取或保存完成，再追加文件");
    draft.progress = "正在检查所选文件…";
    progress(draft);
    try {
      const incoming = [], skipped = [];
      for (const file of await list) {
        if (file.name.startsWith("~$") || !supported.test(file.name)) {
          skipped.push(file.name + (/\.xls$/i.test(file.name) ? "（请另存为 XLSX）" : ""));
        } else incoming.push(file);
      }
      const items = [];
      for (const [i, file] of incoming.entries()) {
        draft.progress = `正在读取 ${i+1} / ${incoming.length}　${file.name}`;
        progress(draft);
        const tables = await readOne(file, intended);
        const retried = replace?.retry === file && replace?.sheet && tables.find(t => t.sheet === replace.sheet);
        if (retried) items.push(retried);
        else items.push(...tables);
      }
      if (active(draft)) syncAnalysisDraft();
      const result = plan(items, draft, plates);
      if (replace && items.length) draft.unmatched = draft.unmatched.filter(item => item !== replace);
      for (const [id, file] of result.assigned) commit(draft,id,file);
      draft.unmatched.push(...result.pending);
      draft.skipped = skipped.concat(result.skipped);
      refresh(draft, !!result.assigned.length);
      if (active(draft) && !incoming.length) toast("未找到 XLSX、CSV、TSV 或 TXT 结果文件",true);
      return result;
    } finally {
      draft.progress = "";
      progress(draft);
    }
  }

  async function importTables(draft, blocks, replace) {
    if (!blocks.length) throw Error("请从 Excel 复制含表头的区域，第一行需要 Well 和 Cq 两列");
    if (!active(draft)) return;
    const occupied = new Set([...Object.values(draft.files), ...Object.values(draft.stored), ...draft.unmatched].map(nameOf));
    let order = draft.pasteCount || 0;
    for (const name of occupied) {
      const id = /^粘贴 (\d{1,8})\.tsv$/.exec(name);
      if (id) order = Math.max(order,Number(id[1]));
    }
    const files = blocks.map(text=>{
      let name;
      do { name = `粘贴 ${String(++order).padStart(2,"0")}.tsv`; } while (occupied.has(name));
      const file = new File([text], name, {type:"text/tab-separated-values;charset=utf-8"});
      clipboardFiles.add(file);
      return file;
    });
    const result = await take(files,replace?.intended,replace);
    if (!result) return;
    draft.pasteCount = order;
    if (active(draft)) {
      const failed = result.pending.filter(item=>item.error).length;
      const review = result.pending.length - failed;
      const counts = [`已粘贴 ${files.length} 份`, result.assigned.length && `已匹配 ${result.assigned.length} 份`,
        review && `待核对 ${review} 份`, failed && `未读到结果 ${failed} 份`,
        result.skipped.length && `已跳过 ${result.skipped.length} 份`];
      toast(counts.filter(Boolean).join("，"), !!failed);
    }
  }

  function pasteTarget(event, form) {
    const target = event.target, focused = document.activeElement;
    const editor = "input,textarea,select,[role=textbox],[contenteditable]:not([contenteditable=false])";
    const outside = el => el && el !== document.body && el !== document.documentElement && !form.contains(el);
    if (event.defaultPrevented || event.isComposing || outside(target) || outside(focused)) return false;
    if ([target,focused].some(el=>el?.isContentEditable || el?.closest?.(editor))) return false;
    if (document.querySelector("dialog[open],.sheet:not([hidden]),.modal:not([hidden]),[role=dialog]:not([hidden]),[role=alertdialog]:not([hidden])")) return false;
    return true;
  }

  function finishPasteFirst(draft) {
    if (!draft.pasteText?.trim()) return;
    byId("cq-paste-text")?.focus();
    throw Error("还有正在编辑的粘贴内容，请先导入表格或取消");
  }

  // Listen to an actual paste gesture, never read the system clipboard or bind
  // Ctrl+V. Text fields, input methods and other dialogs keep native behavior.
  if (typeof document !== "undefined") {
    let composing = null;
    document.addEventListener("compositionstart",event=>{ composing = event.target; },true);
    for (const name of ["compositionend","focusout"]) document.addEventListener(name,event=>{
      if (event.target === composing) composing = null;
    },true);
    document.addEventListener("paste",event=>{
      const form = byId("analysis-form");
      if (!form || !byId("cq-paste") || composing?.isConnected || !pasteTarget(event,form)) return;
      const draft = root.LabBridge.state.analysisDraft;
      if (!draft || !active(draft)) return;
      try {
        const blocks = clipboardTables(event.clipboardData?.getData("text/plain"));
        if (!blocks.length) return;
        event.preventDefault();
        importTables(draft,blocks).catch(error=>{ if (active(draft)) toast(error.message,true); });
      } catch (error) { toast(error.message,true); }
    });
  }

  function panel(plates, runs) {
    const history = runs.filter(r => r.step === "analysis" && r.calc?.files?.some(f => f.points?.length));
    return `<div id="analysis-drop" class="cq-drop">
      <div class="cq-intro">${root.LabIcons.icon("upload",23)}<div>
        <div class="cq-topic"><strong>批量导入 Cq 结果</strong>
          ${plates.length ? '<button type="button" class="btn-ghost small" data-cq-action="paste" aria-controls="cq-paste" aria-expanded="false">粘贴表格 <kbd>Ctrl+V</kbd></button>' : ""}
        </div><p class="help">拖入文件或文件夹，自动匹配孔板。支持 XLSX、CSV、TSV、TXT。</p>
      </div></div>
      ${plates.length ? `<div class="row">
        <button type="button" class="btn" data-cq-action="files">选择多个文件</button>
        <button type="button" class="btn-ghost" data-cq-action="folder">${navIcon("folder")}选择文件夹</button>
      </div>` : '<button type="button" class="btn" data-act="step" data-step="qpcr">先设计孔板</button>'}
      <input id="analysis-drop-input" type="file" accept=".xlsx,.csv,.tsv,.txt" multiple hidden>
      <input id="cq-folder" type="file" webkitdirectory multiple hidden>
      <input id="cq-retry" type="file" accept=".xlsx,.csv,.tsv,.txt" hidden>
    </div>
    ${plates.length ? `<div id="cq-paste" hidden>
      <label for="cq-paste-text">从 Excel 复制结果，第一行包含 Well 和 Cq。多张表可上下粘贴，每张保留表头。</label>
      <textarea id="cq-paste-text" rows="4" spellcheck="false" wrap="off" placeholder="Well&#9;Cq&#10;A1&#9;22.6&#10;A2&#9;23.1"></textarea>
      <div class="row"><button type="button" class="btn small" data-cq-action="paste-apply">导入表格</button>
        <button type="button" class="btn-ghost small" data-cq-action="paste-cancel">取消</button>
        <span id="cq-paste-status" class="help" role="status"></span>
      </div>
    </div>` : ""}
    <div id="cq-progress" role="status" hidden></div>
    <div class="cq-toolbar">
      <div id="cq-status" role="status"></div>
      ${history.length ? `<details class="cq-history"><summary>复用已保存的 Cq</summary>
        <div class="row"><select id="cq-history" aria-label="来源分析">${history.map(r =>
          `<option value="${r.id}">${esc(titleOf(r))} · #${r.id} · ${r.calc.files.length} 块板</option>`).join("")}</select>
        <button type="button" class="btn-ghost small" data-cq-action="reuse">填入空板</button></div>
        <p class="help">只读取来源分析中的原始 Cq，不带入旧的排除孔或参数。</p></details>` : ""}
    </div>
    <div id="analysis-unmatched"></div>
    <details id="cq-choices" ${plates.length < 4 ? "open" : ""}>
      <summary>选择孔板（${plates.length}）</summary>
      <div class="row">
        <button type="button" class="btn-ghost small" data-act="select-all-plates">全选</button>
        <button type="button" class="btn-ghost small" data-cq-action="ready">只选已有结果</button>
        <button type="button" class="btn-ghost small" data-act="clear-plates">取消全选</button>
      </div>
      <div class="analysis-plates">${analysisPlateChoices()}</div>
    </details>
    <div id="analysis-files"></div>`;
  }

  function rowHtml(draft, plate) {
    const {id} = plate, file = record(draft,id), staged = draft.files[id];
    const stats = compare(file, plate);
    const source = file?.basis || (file ? "已保存" : "");
    const note = file ? `${source} · ${stats.valid}/${stats.total} 孔有数值${stats.extra ? ` · 忽略 ${stats.extra} 个额外孔` : ""}` : "";
    const warning = file ? caution(file,plate) : "";
    return `<div class="cq-file" data-cq-row="${id}">
      <div class="cq-file-info">
        <div><strong>${esc(plate.title || "孔板")}</strong><p class="help">${esc(plate.run_date)} · #${id}</p></div>
        <div><span data-cq-name="${id}">${esc(nameOf(file) || "待添加结果")}</span>
          <p class="help">${esc(note)}${file?.skippedRows ? ` · 跳过 ${file.skippedRows} 行无效孔位` : ""}</p>
          ${warning ? `<p class="cq-warning">${esc(warning)}</p>` : ""}</div>
        <div class="row">
          <button type="button" class="btn-ghost small" data-cq-action="replace" data-id="${id}">${file ? "更换" : "选文件"}</button>
          <input type="file" accept=".csv,.txt,.tsv,.xlsx" data-cq-run="${id}" hidden>
          ${staged ? `<button type="button" class="btn-ghost small" data-cq-action="reassign" data-id="${id}">改派</button>
            <button type="button" class="btn-ghost small" data-cq-action="clear" data-id="${id}">${staged.previous || draft.stored[id] ? "还原" : "清除"}</button>` : ""}
        </div>
      </div>
      ${plate.wells?.length ? `<details class="cq-wells" data-cq-details="${id}" ${draft.openWells?.has(id) ? "open" : ""}>
        <summary>核对孔位与排除项<span data-cq-exclusion-count>${exclusionCount(draft.excluded[id])}</span></summary>
        <div class="cq-matrix"></div>
        <label>本次分析排除的孔位<input type="text" data-analysis-excluded="${id}" value="${esc(draft.excluded[id])}" placeholder="点孔排除或恢复，也可输入 A1、H12"></label>
      </details>` : ""}
    </div>`;
  }

  function queueHtml(draft, plates) {
    const rows = draft.unmatched, count = rows.filter(r => !r.error).length;
    const sequential = rows.filter(r => !r.error && !r.duplicate && !r.target).length > 1;
    const ignored = draft.skipped || [];
    return `${ignored.length ? `<details class="cq-skipped"><summary>已跳过 ${ignored.length} 个重复或非结果文件</summary>
      <p class="help">${esc(ignored.join("、"))}</p></details>` : ""}
      ${rows.length ? `<section class="cq-review">
        <div class="row"><strong>待核对 ${rows.length} 份</strong>
        ${sequential ? `<button type="button" class="btn-ghost small right" data-cq-action="prefill">按文件名顺序预填</button>` : ""}
        ${count ? `<button type="button" class="btn small ${sequential ? "" : "right"}" data-cq-action="apply">确认配对</button>` : ""}
        </div>
        ${sequential ? `<p class="help">顺序预填会按文件名排序，对应按日期、板名排序的空板。请核对后确认。</p>` : ""}
        ${rows.map((item,i) => `<div class="cq-item">
          <div><strong>${esc(item.name)}</strong><p class="cq-warning">${esc(item.error || item.reason)}</p></div>
          ${item.error ? `<div class="row">
            ${clipboardFiles.has(item.retry) ? `<button type="button" class="btn-ghost small" data-cq-action="paste-retry" data-index="${i}">修改表格</button>` :
               item.retry ? `<button type="button" class="btn-ghost small" data-cq-action="retry" data-index="${i}">重试</button>` : ""}
            <button type="button" class="btn-ghost small" data-cq-action="choose-again" data-index="${i}">另选文件</button></div>` :
            `<div><select data-unmatched="${i}" aria-label="${esc(item.name)} 对应孔板">
              <option value="">选择孔板</option>
              ${plates.map(plate => `<option value="${plate.id}" ${item.target === plate.id ? "selected" : ""}>${esc(titleOf(plate))} · #${plate.id}${record(draft,plate.id) ? "（已有结果）" : ""}</option>`).join("")}
            </select><p class="help" data-cq-match="${i}"></p></div>`}
          <button type="button" class="btn-ghost small" data-cq-action="remove" data-index="${i}">移除</button>
        </div>`).join("")}
      </section>` : ""}`;
  }

  function reviewChoices(draft, plates) {
    let assigned = 0;
    draft.unmatched.forEach((item,i) => {
      const hint = document.querySelector(`[data-cq-match="${i}"]`);
      if (!hint) return;
      const plate = plates.find(p => p.id === item.target);
      if (!plate) { hint.textContent = ""; return; }
      assigned++;
      const stats = compare(item,plate);
      const warning = caution(item,plate);
      hint.textContent = [item.byOrder && "顺序预填", `${stats.valid}/${stats.total} 孔有数值`, warning].filter(Boolean).join(" · ");
      hint.classList.toggle("cq-warning", !!warning);
    });
    const apply = document.querySelector('[data-cq-action="apply"]');
    if (apply) {
      apply.textContent = assigned ? `确认配对（${assigned}）` : "确认配对";
      apply.dataset.unavailable = assigned ? "" : "true";
      apply.disabled = !assigned || !!draft.progress || !!draft.saving;
    }
  }

  function exclusionSet(value) {
    return new Set(String(value || "").toUpperCase().trim().split(/[\s,，、;；]+/).filter(Boolean)
      .map(token => token.replace(/^([A-H])0+([1-9]|1[0-2])$/, "$1$2")));
  }
  function exclusionCount(value) {
    const count = exclusionSet(value).size;
    return count ? ` · 已排除 ${count} 孔` : "";
  }
  function drawWells(details, draft, plates) {
    const id = Number(details.dataset.cqDetails);
    const plate = plates.find(p => p.id === id);
    if (!plate) return;
    const excluded = exclusionSet(draft.excluded[id]);
    const design = new Map(plate.wells.filter(w => w.gene).map(w => [key(w), w]));
    const points = new Map((record(draft,id)?.points || []).map(point => [key(point), point]));
    const columns = Array.from({length:12}, (_,i) => i+1);
    const html = ["<span></span>", ...columns.map(n => `<span>${n}</span>`)];
    for (const row of "ABCDEFGH") {
      html.push(`<span>${row}</span>`);
      for (const column of columns) {
        const well = row + column, item = design.get(well), point = points.get(well);
        const pressed = excluded.has(well);
        const value = Number.isFinite(point?.cq) ? num(point.cq) : "—";
        const info = [well, item?.label, item?.gene, item ? `Cq ${point?.cq_raw || value}` : "未登记"].filter(Boolean).join(" · ");
        html.push(item
          ? `<button type="button" data-cq-well="${well}" title="${esc(info)}" aria-label="${esc(info)}" aria-pressed="${pressed}" class="${value === "—" ? "cq-missing" : ""}">${esc(value)}</button>`
          : `<span class="cq-empty" title="${well} 未登记">${point ? "×" : ""}</span>`);
      }
    }
    details.querySelector(".cq-matrix").innerHTML = `<p class="help">点孔排除，再点恢复。划线表示已排除，— 表示无数值，× 表示未登记的额外孔。</p>
      <div class="cq-matrix-scroll"><div class="cq-positions">${html.join("")}</div></div>`;
    if (draft.preview) markQc(draft.preview);
  }

  function markQc(result) {
    for (const row of result.well_qc || []) {
      if (["used","manual_excluded"].includes(row.status)) continue;
      const well = keyFromId(row.well_id);
      if (well) document.querySelector(`[data-cq-details="${Number(row.plate_id)}"] [data-cq-well="${well}"]`)?.classList.add("cq-flagged");
    }
  }

  function keyFromId(id) {
    const match = /^([A-H])0*([1-9]|1[0-2])$/.exec(id);
    return match ? match[1] + match[2] : "";
  }

  function locate(id, address, draft, plates) {
    const well = keyFromId(address);
    const details = document.querySelector(`[data-cq-details="${id}"]`);
    if (!details || !well) return;
    details.open = true;
    if (!details.querySelector(".cq-positions")) drawWells(details,draft,plates);
    const cell = details.querySelector(`[data-cq-well="${well}"]`);
    cell?.scrollIntoView({block:"center",inline:"nearest"});
    cell?.focus({preventScroll:true});
  }

  function render(draft, plates) {
    draft.unmatched ||= [];
    const selected = plates.filter(p => draft.plateIds.includes(p.id));
    const ready = selected.filter(p => record(draft,p.id));
    const available = plates.filter(p => record(draft,p.id)).length;
    byId("cq-status").innerHTML = `已选 ${selected.length} 块板　${ready.length} 块已有结果${available > ready.length ? `　另有 ${available-ready.length} 块未选` : ""}
      ${available && (ready.length !== available || ready.length !== selected.length) ? '<button type="button" class="btn-ghost small" data-cq-action="ready">只选已有结果</button>' : ""}`;
    byId("analysis-unmatched").innerHTML = queueHtml(draft,plates);
    reviewChoices(draft,plates);
    byId("analysis-files").innerHTML = selected.map(p => rowHtml(draft,p)).join("");
    for (const details of document.querySelectorAll("[data-cq-details][open]")) drawWells(details,draft,plates);
    progress(draft);
  }

  async function apply(draft, plates) {
    const chosen = draft.unmatched.filter(item => item.target && !item.error);
    if (!chosen.length) throw new Error("请先选择要配对的孔板");
    const warnings = [], valid = [], issues = [];
    for (const item of chosen) {
      const plate = plates.find(p => p.id === item.target);
      if (!plate) throw new Error("孔板已变更，请重新选择");
      if (chosen.some(other => item !== other && other.target === item.target)) {
        issues.push(`多份结果指向「${plate.title}」，请分别选择不同的板`);
        continue;
      }
      if (!compare(item,plate).overlap) {
        issues.push(`「${item.name}」与「${plate.title}」没有重合孔位，请重新选择`);
        continue;
      }
      valid.push(item);
      const prior = record(draft,plate.id);
      const warning = caution(item,plate);
      const notes = [prior && `将替换「${nameOf(prior)}」`, warning, item.duplicate && `与「${item.duplicate}」数据相同`,
        draft.excluded[plate.id] && `保留手动排除的孔 ${draft.excluded[plate.id]}`].filter(Boolean);
      if (notes.length) warnings.push(`${item.name} → ${titleOf(plate)}，${notes.join("，")}`);
    }
    if (!valid.length) throw new Error(issues[0]);
    if (warnings.length && !await root.LabDialogs.ask({
      title:"确认这些配对？", message:"以下结果会替换已有文件，或与孔板设计不完全一致。",
      details:warnings.join("\n"), accept:"按所选配对", icon:"alert"
    })) return;
    if (!active(draft)) return;
    for (const item of valid) commit(draft,item.target,{...item,basis:"手动配对"});
    draft.unmatched = draft.unmatched.filter(item => !valid.includes(item));
    refresh(draft);
    if (issues.length) toast(`已配对 ${valid.length} 份。${issues[0]}`,true);
  }

  function reuse(draft, plates) {
    const run = currentWorkflow().runs.find(r => r.id === Number(byId("cq-history").value) && r.step === "analysis");
    if (!run) throw new Error("请重新选择来源分析");
    const files = [];
    for (const file of run.calc.files) {
      const plate = plates.find(p => p.id === file.run_id);
      if (!plate || !file.points?.length || record(draft,plate.id)) continue;
      const item = {name:file.filename || "已保存的 Cq", points:file.points, sourceId:run.id,
        intended:plate.id, basis:`来自「${run.title}」`};
      if (!file.plate_revision || plate.qpcr_revision !== file.plate_revision) {
        item.reason = file.plate_revision ? "原孔板设计已变更，请核对" : "旧版分析未记录孔板版本，请核对";
        item.target = plate.id;
      }
      files.push(item);
    }
    if (!files.length) throw new Error("没有可复用的空板，现有结果已保留");
    const result = plan(files.filter(f => !f.reason),draft,plates);
    for (const [id, file] of result.assigned) commit(draft,id,{...file,basis:`来自「${run.title}」`});
    draft.unmatched.push(...result.pending, ...files.filter(f => f.reason && !draft.unmatched.some(item => item.sourceId === run.id && item.intended === f.intended)));
    refresh(draft,!!result.assigned.length);
  }

  async function action(node, draft, plates) {
    const command = node.dataset.cqAction, id = Number(node.dataset.id), index = Number(node.dataset.index);
    const item = draft.unmatched[index];
    if (draft.progress || draft.saving) return;
    if (command === "paste" || command.startsWith("paste-")) {
      const pane = byId("cq-paste"), area = byId("cq-paste-text"), status = byId("cq-paste-status");
      const toggle = document.querySelector("[data-cq-action=paste]");
      if (command === "paste" || command === "paste-retry") {
        if (command === "paste-retry" && draft.pasteReplacement !== item) {
          if (area.value.trim()) throw Error("请先导入或取消正在编辑的表格");
          const source = await item.retry.text();
          if (!pane.isConnected || area.value || !draft.unmatched.includes(item)) return;
          area.value = draft.pasteText = source;
          draft.pasteReplacement = item;
          status.textContent = item.error;
        }
        pane.hidden = false;
        toggle.setAttribute("aria-expanded","true");
        area.focus();
        pane.scrollIntoView({block:"nearest"});
        return;
      }
      if (command === "paste-apply") {
        try {
          area.readOnly = true;
          await importTables(draft, clipboardTables(area.value), draft.pasteReplacement);
        } catch (error) {
          status.textContent = error.message;
          area.focus();
          return;
        } finally { area.readOnly = false; }
      }
      area.value = "";
      delete draft.pasteText;
      delete draft.pasteReplacement;
      status.textContent = "";
      pane.hidden = true;
      toggle.setAttribute("aria-expanded","false");
      if (pane.isConnected) toggle.focus({preventScroll:true});
      return;
    }
    if (command === "locate") return locate(id,node.dataset.well,draft,plates);
    if (command === "files" || command === "folder") {
      byId(command === "files" ? "analysis-drop-input" : "cq-folder").click();
      return;
    }
    if (command === "replace") {
      document.querySelector(`[data-cq-run="${id}"]`).click();
      return;
    }
    if (command === "choose-again") {
      byId("cq-retry").dataset.index = index;
      byId("cq-retry").click();
      return;
    }
    syncAnalysisDraft();
    if (command === "retry") return take([item.retry], item.intended, item);
    if (command === "apply") return apply(draft,plates);
    if (command === "reuse") return reuse(draft,plates);
    if (command === "prefill") { prefill(draft,plates); return refresh(draft,false); }
    if (command === "remove") { draft.unmatched.splice(index,1); return refresh(draft,false); }
    if (command === "ready") {
      draft.plateIds = plates.filter(p => record(draft,p.id)).map(p => p.id);
      return refresh(draft);
    }
    if (command === "reassign" || command === "clear") {
      const current = draft.files[id];
      if (current.previous) draft.files[id] = current.previous;
      else delete draft.files[id];
      if (command === "reassign") {
        draft.unmatched.push({...current,previous:null,target:null,intended:null,reason:"请重新指定孔板"});
        if (!draft.stored[id] && !draft.files[id]) draft.plateIds = draft.plateIds.filter(n => n !== id);
      }
      return refresh(draft);
    }
    if (command.startsWith("draft-")) return draftAction(command,draft);
  }

  function bind() {
    const form = byId("analysis-form"), zone = byId("analysis-drop");
    if (!form || !zone) return;
    const draft = state.analysisDraft, plates = analysisPlates();
    const fail = error => { if (active(draft)) toast(error.message,true); };
    // Keep unfinished edits only in the current in-memory form. Local snapshots
    // and analysis payloads contain inspected points, never raw clipboard text.
    if (draft.pasteText && byId("cq-paste")) {
      byId("cq-paste-text").value = draft.pasteText;
      byId("cq-paste").hidden = false;
      form.querySelector("[data-cq-action=paste]").setAttribute("aria-expanded","true");
    }
    zone.addEventListener("dragover",event => { event.preventDefault(); zone.classList.add("dragover"); });
    zone.addEventListener("dragleave",event => {
      if (!zone.contains(event.relatedTarget)) zone.classList.remove("dragover");
    });
    zone.addEventListener("drop",event => {
      event.preventDefault(); zone.classList.remove("dragover");
      take(droppedFiles(event.dataTransfer)).catch(fail);
    });
    form.addEventListener("click",event => {
      const actionNode = event.target.closest("[data-cq-action]");
      if (actionNode) { action(actionNode,draft,plates).catch(fail); return; }
      if (plates.length && zone.contains(event.target) && !event.target.closest("input") && !draft.progress && !draft.saving) {
        byId("analysis-drop-input").click();
        return;
      }
      const button = event.target.closest("[data-cq-well]");
      if (!button) return;
      const details = button.closest("[data-cq-details]");
      const input = details.querySelector("[data-analysis-excluded]");
      const excluded = exclusionSet(input.value), well = button.dataset.cqWell;
      if (excluded.has(well)) excluded.delete(well);
      else excluded.add(well);
      input.value = [...excluded].sort(natural.compare).join("、");
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    form.addEventListener("toggle",event => {
      const details = event.target;
      if (!details.matches("[data-cq-details]")) return;
      const id = Number(details.dataset.cqDetails);
      draft.openWells ||= new Set();
      if (details.open) {
        draft.openWells.add(id);
        if (!details.querySelector(".cq-positions")) drawWells(details,draft,plates);
      }
      else draft.openWells.delete(id);
    },true);
    form.addEventListener("input",event => {
      const field = event.target;
      if (field.id === "cq-paste-text") {
        draft.pasteText = field.value;
        byId("cq-paste-status").textContent = "";
      } else if (field.matches("[data-analysis-excluded]")) {
        draft.excluded[field.dataset.analysisExcluded] = field.value;
        const details = field.closest("details"), excluded = exclusionSet(field.value);
        details.querySelector("[data-cq-exclusion-count]").textContent = exclusionCount(field.value);
        for (const button of details.querySelectorAll("[data-cq-well]")) button.setAttribute("aria-pressed",String(excluded.has(button.dataset.cqWell)));
        invalidate(draft);
      } else if (field.matches("[data-ref-gene],#analysis-control,#analysis-dilution")) {
        syncAnalysisDraft();
        invalidate(draft);
      }
    });
    form.addEventListener("change", event => {
      const field = event.target;
      if (field.matches("[data-unmatched]")) {
        const item = draft.unmatched[Number(field.dataset.unmatched)];
        item.target = Number(field.value) || null;
        item.byOrder = false;
        reviewChoices(draft,plates);
      } else if (field.matches("#analysis-drop-input,#cq-folder,#cq-retry,[data-cq-run]")) {
        const files = [...field.files];
        field.value = "";
        if (!files.length) return;
        const replace = field.id === "cq-retry" ? draft.unmatched[Number(field.dataset.index)] : null;
        take(files,Number(field.dataset.cqRun) || replace?.intended,replace).catch(fail);
      }
    });
    loadDraft(draft).catch(fail);
  }

  async function open(projectId, workflowId, runId = null, files = []) {
    const incoming = [...(files || [])];
    if (!await root.LabBridge.openWorkflow(Number(projectId),Number(workflowId),"analysis")) return false;
    const draft = state.analysisDraft;
    if (!draft || !active(draft) || state.editRun) {
      toast("还有正在修改的实验，请先完成修改或取消编辑",true);
      return false;
    }
    if (runId) {
      const plate = analysisPlates().find(p => p.id === Number(runId));
      if (!plate) { toast("未找到这块 qPCR 板，请重新选择",true); return false; }
      if (!draft.plateIds.includes(plate.id)) { draft.plateIds.push(plate.id); refresh(draft); }
    }
    byId("analysis-drop").scrollIntoView({block:"nearest"});
    if (incoming.length) await take(incoming);
    return true;
  }

  const draftPath = () => `/api/workflows/${state.workflowId}/analysis-draft`;
  function snapshot(draft) {
    const {title,date,note,plateIds,references,control,dilution,excluded} = draft;
    const editId = editing("analysis")?.id || null;
    const ids = new Set([...plateIds,...Object.keys(draft.files).map(Number),...Object.keys(excluded).map(Number)]);
    if (editId) ids.add(editId);
    const slim = item => {
      const {name,points,reason,basis,duplicate,sourceId,target} = item;
      if (sourceId) ids.add(sourceId);
      if (target) ids.add(target);
      return {name,points,reason,basis,duplicate,sourceId,target};
    };
    const files = Object.fromEntries(Object.entries(draft.files).map(([id,item]) => [id,slim(item)]));
    const unmatched = draft.unmatched.filter(item => !item.error).map(slim);
    const links = Object.fromEntries([...ids].map(id => [id,draft.revisions[id]]));
    return {workflowId:state.workflowId,editId,title,date,note,plateIds,references,control,dilution,excluded,files,unmatched,links};
  }

  function showDraft(draft) {
    if (!active(draft)) return;
    const entry = draft.entry;
    const label = entry?.stale || (entry?.draft_token ? `暂存于 ${entry.updated_at} · ${entry.draft.title || "未命名分析"}` : "");
    byId("cq-draft").innerHTML = `${label ? `<span class="${entry.stale ? "cq-warning" : "help"}">${esc(label)}</span>` : ""}
      <button type="button" class="btn-ghost small" data-cq-action="draft-save">暂存到本机</button>
      ${entry?.draft ? '<button type="button" class="btn-ghost small" data-cq-action="draft-restore">恢复暂存</button>' : ""}
      ${entry?.draft_token ? '<button type="button" class="btn-ghost small" data-cq-action="draft-delete">删除暂存</button>' : ""}`;
    progress(draft);
  }

  async function loadDraft(draft) {
    draft.revisions ||= {};
    for (const run of currentWorkflow().runs) {
      if (run.qpcr_revision) draft.revisions[run.id] ||= run.qpcr_revision;
    }
    draft.initial ||= JSON.stringify(snapshot(draft));
    if (!draft.entry) draft.entry = await api("GET",draftPath());
    showDraft(draft);
  }

  async function draftAction(command,draft) {
    if (command === "draft-save") finishPasteFirst(draft);
    if (!draft.entry) throw new Error("尚未读取本机暂存，请稍后重试");
    const entry = draft.entry;
    const token = entry.draft_token;
    if (command === "draft-restore") {
      if (draft.pasteText?.trim() || JSON.stringify(snapshot(draft)) !== draft.initial || draft.unmatched.length || editing("analysis")) {
        if (!await root.LabDialogs.ask({title:"恢复暂存并替换当前表单？",
          message:"尚未暂存的改动将丢失，已保存的分析记录不受影响。",accept:"恢复暂存",icon:"rotate"})) return;
      }
      if (!active(draft)) return;
      const latest = await api("GET",draftPath());
      if (!active(draft)) return;
      if (!latest.draft || latest.draft_token !== token) {
        draft.entry = latest;
        showDraft(draft);
        throw new Error(latest.stale || "暂存已变更，请重新选择");
      }
      const saved = latest.draft;
      const runs = currentWorkflow().runs;
      if (Object.entries(saved.links).some(([id,revision]) => runs.find(r => r.id === Number(id))?.qpcr_revision !== revision)) {
        throw new Error("来源记录与当前界面不一致，请重新打开流程");
      }
      const edit = runs.find(r => r.id === saved.editId);
      const stored = Object.fromEntries((edit?.calc?.files || []).map(f => [f.run_id,f]));
      state.editRun = edit || null;
      state.analysisDraft = {...saved, stored, preview:null, entry:latest, savedToken:token};
      renderWorkflow();
      toast(edit ? "已恢复对原分析的修改" : "已恢复本机暂存");
      return;
    }
    const remove = command === "draft-delete";
    if (remove || (token && token !== draft.savedToken)) {
      if (!await root.LabDialogs.ask({title:remove ? "删除本机暂存？" : "替换已有的分析暂存？",
        message:"每条 qPCR 流程保留一份分析暂存。已保存的分析记录不受影响。",
        accept:remove ? "删除暂存" : "替换暂存",destructive:remove})) return;
    }
    if (!active(draft)) return;
    draft.progress = remove ? "正在删除暂存…" : "正在暂存到本机…";
    progress(draft);
    try {
      const data = remove ? null : snapshot(draft);
      const response = await api("PUT",draftPath(),{draft:data,draft_token:token});
      draft.savedToken = response.draft_token;
      draft.entry = {...response,draft:data};
      showDraft(draft);
      if (active(draft)) toast(remove ? "已删除暂存，当前表单保留" :
        draft.unmatched.some(f => f.error) ? "已暂存，读取失败的文件需要重新选择" : "已暂存，重启后可在本流程恢复");
    } finally {
      draft.progress = "";
      progress(draft);
    }
  }

  function ready(draft) {
    if (draft.progress || draft.saving) throw new Error("正在读取或保存，请稍候");
    if (draft.savedRunId) throw new Error("这次分析已保存，请重新打开流程");
    if (!draft.plateIds.length) throw new Error("先导入 Cq 文件或选择已有结果的孔板");
    const missing = draft.plateIds.filter(id => !record(draft,id)?.points?.length);
    if (missing.length) throw new Error(`还有 ${missing.length} 块板没有结果，请补充文件或点击「只选已有结果」`);
  }

  async function confirmSave(draft) {
    finishPasteFirst(draft);
    ready(draft);
    const count = draft.unmatched.length;
    if (count && !await root.LabDialogs.ask({title:"只保存已配对的结果？",
      message:`${count} 份待核对或读取失败的结果不会参与计算，保存后会从本次导入中移除。`,
      accept:"保存已配对结果",icon:"alert"})) return false;
    return active(draft);
  }

  root.LabQpcrBatch = {open,panel,render,bind,invalidate,ready,confirmSave,progress,take,markQc,droppedFiles};
  if (typeof module === "object" && module.exports) module.exports = {compare,detect,plan,prefill,exclusionSet,clipboardTables,droppedFiles,sourceOf};
})(globalThis);
