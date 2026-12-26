/* Input goes through the existing lot picker / form. Nothing here posts inventory. */
(function (root) {
  "use strict";
  const bridge = () => root.LabBridge;
  const esc = value => bridge().esc(value);
  const ask = options => root.LabDialogs.ask(options);
  const plateBusy = new WeakSet();
  const submitted = new WeakSet();
  const codeHeader = /^(?:编号|样本(?:编号|号|编码|名|名称|id)?|批次(?:号|编号|id)?|材料编号|id|(?:sample|lot|batch)(?:[ _-]?(?:id|code|name|number))?)$/i;
  const toGrid = raw => {
    const text = String(raw).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    if (text.length > 200000) throw Error("请分批粘贴，每次不超过 20 万字符");
    const csv = !text.includes("\t") && /[,，]/.test(text);
    return root.LabRecordTools.parseTable(csv ? text.replace(/[,，]/g, "\t") : text)
      .map(row => row.map(s => s.trim()));
  };
  function indexLots(lots) {
    const byCode = new Map();
    lots.forEach((item, index) => {
      for (const code of new Set([item.lot, item.sample].filter(Boolean))) {
        if (!byCode.has(code)) byCode.set(code, []);
        byCode.get(code).push(index);
      }
    });
    return byCode;
  }
  function resolve(index, key) {
    const hits = index.get(key) || [];
    if (!key) throw Error("编号为空");
    if (!hits.length) throw Error("没有找到「" + key + "」，请核对编号和选样范围");
    if (hits.length > 1) throw Error("「" + key + "」对应多个批次，请改用唯一批次号");
    return hits[0];
  }
  function align(text, items) {
    if (!items.length) throw Error("请先选择样本");
    let grid = toGrid(text);
    const byOrder = grid[0].length === 1;
    if (grid[0].length > 2) throw Error("请只复制浓度一列，或编号和浓度两列");
    const header = /^(浓度|rna\s*浓度|concentration|conc|ng[/／][µμu]l)(?:\s*[（(]?\s*ng[/／][µμu]l[）)]?)?$/i.test(grid[0].at(-1));
    if (header && !byOrder && grid[0][0] && !codeHeader.test(grid[0][0])) {
      throw Error("第一行的浓度不是数值，请核对编号列和浓度列");
    }
    if (!header && !byOrder && !String(text).includes("\t") && grid.every(r => /^\d+$/.test(r[0]))) {
      throw Error("逗号可能是小数点或分隔符。纯数字编号请从 Excel 复制两列，或加上“编号,浓度”表头");
    }
    if (header) grid = grid.slice(1);
    if (!grid.length) throw Error("没有浓度数据");
    if (byOrder && grid.length !== items.length) {
      throw Error(`单列共 ${grid.length} 行，已选 ${items.length} 个材料。请核对行数或粘贴编号和浓度两列`);
    }
    const seen = new Set(), index = indexLots(items);
    const values = [], issues = [];
    grid.forEach((row, line) => {
      try {
        const i = byOrder ? line : resolve(index, row[0]);
        if (seen.has(i)) throw Error("同一材料重复出现");
        seen.add(i);
        const str = row.at(-1);
        if (!str || !/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(str)
            || !Number.isFinite(Number(str)) || Number(str) <= 0) {
          throw Error("请输入大于 0 的浓度，单位 ng/μL");
        }
        // A trailing decimal point is a valid number but an invalid HTML number input.
        values.push({index:i, value:str.replace(/\.(?=e|$)/i,"")});
      } catch (e) {
        issues.push(`第 ${line + 1 + Number(header)} 行 · ${e.message}`);
      }
    });
    if (issues.length) throw Error(issues.slice(0, 8).join("\n") + (issues.length > 8 ? `\n共 ${issues.length} 处需要处理` : ""));
    return {byOrder, values};
  }
  function matchList(text, items) {
    const index = indexLots(items);
    const keys = text.trim().split(/[\r\n,，;\t；]+/).map(s => s.trim()).filter(Boolean);
    if (keys.length > 1 && !index.has(keys[0]) && codeHeader.test(keys[0])) keys.shift();
    if (!keys.length) throw Error("请粘贴样本或批次编号");
    if (keys.length > 1000) throw Error("一次最多选择 1,000 个编号");
    const found = new Set();
    for (const k of keys) {
      const pos = resolve(index, k);
      if (found.has(pos)) throw Error(`「${k}」与之前的编号指向同一批次，请检查重复项`);
      found.add(pos);
    }
    return [...found].map(i => items[i]);
  }
  function plateSettings(run) {
    const genes = [...new Set(run.wells.map(w => w.gene).filter(Boolean))];
    const dilutions = [...new Set(run.wells.map(w => w.dilution).filter(Boolean))];
    return {orientation:run.orientation || "sample_row", blockOrder:run.block_order || "dilution",
      replicates:run.replicates || 2, extra:run.extra_wells || 0, geneText:genes.join("\n"), dilutions};
  }
  function primerChoices(gene, primers) {
    const key = gene.trim().toLowerCase();
    return primers.filter(r => !r.deleted_at && !["用完","已用完","已过期","报废"].includes(r.status)
      && key && (r.gene || "").trim().toLowerCase() === key);
  }
  function geneNames(text, previous) {
    // Preserve historical names that contain spaces unless the list was edited.
    const names = previous.map(g => g.gene);
    if (text === names.join("\n")) return names;
    return text.split(/[\s,，;；]+/).filter(Boolean);
  }
  function plateGenes(text, primers, previous=[]) {
    const names = Array.isArray(text) ? text : geneNames(text, previous);
    const picked = new Map(previous.filter(g=>g.manual).map(g=>[g.gene,g.primer_id]));
    return names.map(gene => {
      const matches = primerChoices(gene, primers);
      const manual = picked.has(gene);
      const found = manual ? matches.find(r=>r.id===picked.get(gene)) : matches.length === 1 ? matches[0] : null;
      return {gene, primer_id:found?.id ?? null, primer_name:found?.name || "", ok:!!found, manual};
    });
  }
  function choosePrimer(draft, position, primerId, primers) {
    const gene = draft.genes[position]?.gene;
    if (!gene) throw Error("基因列表已修改，请重新核对引物");
    const chosen = primerChoices(gene, primers).find(r=>r.id===primerId);
    if (primerId !== null && !chosen) throw Error("引物记录已变化，请重新核对");
    for (const row of draft.genes) if (row.gene === gene) {
      Object.assign(row,{primer_id:primerId, primer_name:chosen?.name || "", ok:!!chosen, manual:true});
    }
    for (const well of draft.wells) if (well.gene === gene) well.primer_id = primerId;
  }
  function reactionSettings(run) {
    const consistent = list => list.length && list[0] != null && list.every(n => n === list[0]) ? list[0] : "";
    const output = consistent((run.outputs || []).map(r => r.volume_ul));
    if (run.step === "rt") return {volume_ul:run.volume_ul, mass_ug:run.mass_ug,
      extra_reactions:run.extra_reactions, cdna_volume:output};
    const inputs = run.inputs || [];
    const unit = consistent(inputs.map(r => r.unit || "μL"));
    return {used:unit ? consistent(inputs.map(r => r.volume_used_ul)) : "",
      used_unit:unit || "μL", out_volume:output};
  }

  function plateWork(draft, flow) {
    if (!draft) return false;
    return !!(draft.lines.length || draft.wells.length || draft.genes.length || draft.geneText || draft.plateToken ||
      draft.dilutions.length || draft.sybr || draft.sybrAmount || draft.ircLotId || draft.ircPoolName ||
      draft.extra || draft.note || draft.replicates !== 2 || draft.orientation !== "sample_row" ||
      draft.blockOrder !== "dilution" || draft.ircPlacement !== "last" ||
      draft.title !== `孔板 ${flow.runs.filter(r=>r.step === "qpcr").length+1}` ||
      draft.date !== bridge().today() || document.querySelector(".plate-settings[data-changed]"));
  }

  async function commitPlate(draft, submit) {
    if (plateBusy.has(draft)) throw Error("排板暂存或提交中，请稍后再试");
    if (submitted.has(draft)) throw Error("这块板已经保存，请重新打开流程");
    if (!bridge().state.editRun) {
      const chosen = new Set(draft.lines.map(line => line.lot_id));
      if (draft.wells.some(w => w.role !== "irc" && !chosen.has(w.lot_id))) {
        throw Error("部分孔位的样本已取消选择，请重新排板或恢复选样");
      }
    }
    plateBusy.add(draft);
    try {
      const result = await submit();
      submitted.add(draft);
      return result;
    } finally { plateBusy.delete(draft); }
  }

  const heading = title => `<div class="sheet-head"><h2>${title}</h2>
    <button type="button" class="icon-close" data-act="close-sheet" aria-label="关闭">${root.LabIcons.icon("x")}</button></div>`;
  function paste(kind, initial="") {
    const b = bridge(), s = b.state, current = s.workflowId, record = s.recordId;
    const isConc = kind === "conc", mode = isConc ? "rna" : kind;
    const project = s.project?.project.id, step = s.step;
    b.entry.sync(mode);
    const items = b.entry.list(mode, isConc);
    if (!items.length) throw Error(isConc ? "请先选择样本，再粘贴浓度" : "还没有可选的批次");
    const selected = b.entry.list(mode, true);
    const hint = isConc ? "粘贴“编号 + 浓度”两列可自动对齐。单列按当前次序填入，单位 ng/μL。" :
      "粘贴一列样本编号或批次号，按原顺序加入已选列表。一个样本有多管时请用批次号。";
    b.openSheet(heading(isConc ? "粘贴 RNA 浓度" : "按编号选样") +
      `<div class="stack data-paste"><p class="help">${hint}</p>
        <textarea id="entry-text" rows="6" spellcheck="false" aria-label="粘贴表格" placeholder="${isConc?"T1    92.1&#10;T2    87.6":"每行一个编号"}"></textarea>
        <div role="status" class="paste-count"></div><div class="paste-preview"></div>
        <div class="row"><button type="button" class="btn" id="apply-paste" disabled>${isConc?"填入浓度":"加入所选"}</button>
        <button class="btn-ghost" type="button" data-act="close-sheet">取消</button></div></div>`);
    const area = document.getElementById("entry-text"), wrap = area.parentElement;
    const status = wrap.querySelector(".paste-count"), preview = wrap.querySelector(".paste-preview");
    const apply = wrap.querySelector("#apply-paste");
    let aligned = null;
    function refresh() {
      apply.disabled = true;
      aligned = null;
      preview.replaceChildren();
      status.classList.remove("bad");
      if (!area.value.trim()) { status.textContent = ""; return; }
      try {
        let rows;
        if (isConc) {
          const match = align(area.value, items);
          aligned = match.values;
          const replaced = aligned.filter(m => items[m.index].conc !== "" && items[m.index].conc != null).length;
          status.textContent = `${match.byOrder?"按当前顺序":"已按编号匹配"} · ${aligned.length} 项，保留其余 ${items.length - aligned.length} 项` + (replaced ? `，将替换 ${replaced} 个已有值` : "");
          rows = aligned.map(m => [items[m.index].lot, items[m.index].conc ?? "", m.value]);
          apply.textContent = replaced ? "确认替换并填入" : "填入浓度";
        } else {
          const matches = matchList(area.value, items);
          const used = new Set(selected.map(r => r.id));
          aligned = matches.filter(m => !used.has(m.id));
          status.textContent = `新增 ${aligned.length} 个，已选 ${matches.length - aligned.length} 个不会重复加入`;
          rows = aligned.map(item => [item.sample, item.lot, item.location || "—"]);
        }
        const labels = isConc ? ["批次", "原浓度", "新浓度"] : ["样本", "批次", "位置"];
        preview.innerHTML = `<table><thead><tr>${labels.map(s=>`<th>${s}</th>`).join("")}</tr></thead><tbody>${rows.map(row =>
          `<tr>${row.map(v=>`<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
        apply.disabled = !aligned.length;
      } catch (e) {
        status.classList.add("bad");
        status.textContent = e.message;
      }
    }
    area.addEventListener("input", refresh);
    apply.addEventListener("click", () => {
      if (apply.disabled || !aligned) return;
      try {
        if (current !== s.workflowId || record !== s.recordId || step !== s.step || project !== s.project?.project.id) {
          throw Error("选样范围已变化，请关掉窗口再试");
        }
        b.entry.sync(mode);
        if (JSON.stringify(selected) !== JSON.stringify(b.entry.list(mode,true)) ||
            (!isConc && JSON.stringify(items) !== JSON.stringify(b.entry.list(mode,false)))) {
          throw Error("已选材料、浓度或可用批次已变化，请重新粘贴");
        }
        if (isConc) {
          aligned.forEach(m => { s.added.rna[m.index].conc = m.value; });
          b.entry.refresh(mode);
        } else {
          b.entry.add(mode, [...selected, ...aligned].map(r => r.id));
        }
        b.closeSheet();
        b.toast(`已填入 ${aligned.length} 项，保存前仍可修改`);
      } catch (e) { status.classList.add("bad"); status.textContent = e.message; }
    });
    area.value = initial;
    refresh();
    area.focus();
  }
  async function reuse(id) {
    const b = bridge(), s = b.state, wf = s.project?.workflows.find(w => w.id === s.workflowId);
    const run = wf?.runs.find(r => r.id === id);
    if (!run || !["qpcr","rna","rt"].includes(run.step)) throw Error("找不到这次实验");
    if (s.editRun) throw Error("请先保存或取消当前修改");
    const isPlate = run.step === "qpcr";
    if (isPlate) b.entry.sync("qpcr");
    const d = s.qpcrDraft;
    if (isPlate && plateBusy.has(d)) throw Error("排板暂存或提交中，请稍后再试");
    const busy = isPlate ? plateWork(d,wf) :
      s.added[run.step].length || document.querySelector(`#${run.step}-form`)?.matches("[data-changed]");
    if (busy && !await ask({title:"替换当前未保存的设置？", message:"只复用已有设置。将清空本步未保存的样本、用量和读数，已保存的记录不会改变。", accept:"复用设置",icon:"copy"})) return;
    if (s.workflowId !== wf.id || s.editRun) return;
    b.closeSheet();
    const settings = isPlate ? plateSettings(run) : reactionSettings(run);
    b.entry.reuse(run, settings);
    b.toast(isPlate ? "已复用方向、重复数、基因与稀释设置，请重新选样并核对引物和 IRC" :
      Object.values(settings).includes("") ? "不同材料的用量或单位不一致，相关项目已留空，请核对" :
      "已复用实验条件，请重新选择样本并核对试剂用量");
  }
  async function mountPlate() {
    const host = document.getElementById("plate-draft-bar");
    if (!host) return;
    const b = bridge(), wf = b.state.workflowId, draft = b.state.qpcrDraft;
    const post = body => b.api("POST","/api/bench/plate-draft",{...body,workflow_id:wf});
    const live = () => host.isConnected && b.state.workflowId === wf && draft === b.state.qpcrDraft;
    const display = entry => {
      if (!live()) return;
      host.innerHTML = `<button class="btn-secondary small" type="button" data-plate-task="store">暂存排板</button>` +
        (entry.token ? `<span class="help">${esc(entry.updated_at)}</span><button type="button" class="btn-ghost small" data-plate-task="load">恢复</button>
          <button type="button" class="btn-ghost small" data-plate-task="discard">丢弃</button>` : "");
      host.onclick = async e => {
        const el = e.target.closest("[data-plate-task]");
        if (!el || host.ariaBusy === "true" || plateBusy.has(draft) || !live()) return;
        if (submitted.has(draft)) return b.toast("这块板已经保存，请重新打开流程",true);
        const op = el.dataset.plateTask;
        host.ariaBusy = "true";
        plateBusy.add(draft);
        try {
          b.entry.sync("qpcr");
          if (op === "store") {
            if (entry.token && entry.token !== draft.plateToken && !await ask({title:"覆盖上次暂存？", message:"现有暂存将被替换，已保存的孔板不受影响。",accept:"覆盖暂存"})) return;
            if (!live()) return;
            const {plateToken, ...snapshot} = draft;
            const saved = await post({draft:snapshot, token:entry.token});
            draft.plateToken = saved.token;
            display(saved);
            if (live()) b.toast("已在当前台账暂存排板，未扣减库存");
          } else if (op === "load") {
            if (plateWork(draft,b.state.project.workflows.find(w=>w.id===wf)) &&
                !await ask({title:"恢复暂存的孔板？", message:"这会替换当前未保存的排板。", accept:"恢复"})) return;
            if (!live()) return;
            const start = JSON.stringify(draft);
            const saved = await post({load:true});
            if (!live()) return;
            b.entry.sync("qpcr");
            if (start !== JSON.stringify(draft)) throw Error("读取时排板内容发生变化，已保留你的当前修改");
            if (!saved.draft || saved.token !== entry.token) throw Error("暂存状态已改变，请重新打开孔板");
            b.state.qpcrDraft = {...saved.draft,plateToken:saved.token};
            b.entry.render();
            b.toast("已恢复排板，请核对样本与试剂");
          } else if (op === "discard" && await ask({title:"丢弃已暂存的排板？", message:"当前正在编辑的表单仍保留。",accept:"丢弃",destructive:true})) {
            if (!live()) return;
            await post({draft:null,token:entry.token});
            delete draft.plateToken;
            display({});
          }
        } catch (error) { b.toast(error.message,true); }
        finally { host.ariaBusy = "false"; plateBusy.delete(draft); }
      };
    };
    try { display(await post({})); } catch (e) { if (live()) host.textContent = e.message; }
  }

  root.LabEntry = {align,matchList,plateSettings,reactionSettings,plateGenes,primerChoices,choosePrimer,
    paste,reuse,mountPlate,commitPlate};
  if (typeof document === "undefined") return;
  document.addEventListener("input", e => {
    e.target.closest("#rna-form,#rt-form,.plate-settings")?.setAttribute("data-changed","");
    if (e.target.id === "gene-text") {
      const status = document.getElementById("gene-check");
      if (status) status.textContent = "生成排布时将重新核对引物。已排好的孔位保持原样，直至重新生成。";
    }
  });
  document.addEventListener("paste", e => {
    if (!e.target.matches('#picked-rna [data-added-field="conc"]')) return;
    const text = e.clipboardData?.getData("text/plain") || "";
    if (!/[\t\n\r]/.test(text.trim())) return;
    e.preventDefault();
    try { paste("conc", text); } catch (err) { bridge().toast(err.message,true); }
  });
})(globalThis);
