/* Physical coordinates remain stable when the display is transposed. */
(function (root) {
  const presets = {
    plate96: ["96 孔板",8,12], strip8:["八联排",8,2],
    plate24:["24 孔板",4,6], plate12:["12 孔板",3,4], plate6:["6 孔板",2,3],
    lanes:["电泳泳道",1,12],
  };
  const roles = {sample:"样本",standard:"标准",blank:"空白",qc:"质控",marker:"Marker"};
  const esc = (value) => root.LabBridge.esc(value);
  const letter = (row) => String.fromCharCode(65 + row);
  const coordinate = (row,col) => letter(row) + (col+1);

  function shape(config) {
    const preset = presets[config.type] || presets.plate96;
    return [preset[1],config.type === "strip8" ? Math.max(1, Math.min(12, Number(config.strips) || 2)) : preset[2]];
  }

  function coordinates(config) {
    const [rows,cols] = shape(config);
    return Array.from({length:rows*cols},(_,i) => coordinate(Math.floor(i/cols), i%cols));
  }

  function create(type = "plate96") {
    return {type,strips:2,transpose:type === "strip8",shape:"round",labels:"address",wells:{}};
  }

  // Templates include only geometry and fixed controls. Do not copy arbitrary
  // properties from a live layout, even when exporting an older JSON file.
  function template(source, allowed = Object.keys(presets), omitSamples = true) {
    if (!source || !allowed.includes(source.type)) throw Error("模板规格不适用");
    const next = create(source.type);
    if (next.type === "strip8") {
      next.strips = Number(source.strips ?? 2);
      if (!Number.isInteger(next.strips) || next.strips < 1 || next.strips > 12) throw Error("请输入 1 到 12 的整数条数");
    }
    next.transpose = source.transpose === true;
    next.shape = source.shape === "square" ? "square" : "round";
    next.labels = source.labels === "name" ? "name" : "address";
    const valid = new Set(coordinates(next));
    if (!source.wells || typeof source.wells !== "object" || Array.isArray(source.wells)) throw Error("模板缺少有效排布");
    for (const [position, well] of Object.entries(source.wells)) {
      if (omitSamples && well?.role === "sample") continue;
      if (!valid.has(position) || !["standard","blank","marker","qc"].includes(well?.role)) throw Error("无法使用孔位 "+position);
      next.wells[position] = {role:well.role};
      if (well.role === "standard") {
        if (!Number.isFinite(well.concentration) || well.concentration < 0) throw Error("模板标准浓度无效");
        next.wells[position].concentration = well.concentration;
      }
    }
    return next;
  }

  function describe(layout) {
    const wells = Object.entries(layout.wells);
    const type = presets[layout.type][0] + (layout.type === "strip8" ? ` · ${layout.strips} 条` : "");
    const lines = wells.map(([id, well]) => `<span>${esc(id)}　${esc(roles[well.role])}${well.role==="standard"?" "+esc(well.concentration):""}</span>`);
    return `<p>${type} · ${wells.length} 个固定位置</p>${lines.length
      ? `<div class="template-positions">${lines.join("")}</div>`
      : '<p class="help">仅保存规格和显示方式。样本位置会留空。</p>'}`;
  }

  function matches(config, text) {
    const signals = new Map(), invalid = [];
    String(text || "").split(/\r?\n/).forEach((line,index) => {
      if (!line.trim() || /^\s*(well|孔号|孔)\s*[,\t，]/i.test(line)) return;
      const [key,value,...rest] = line.split(/[,\t，]/).map((v) => v.trim());
      const well = key.toUpperCase().replace(/^([A-H])0+(\d+)$/,"$1$2");
      if (!/^[A-H](?:[1-9]|1[0-2])$/.test(well) || !value || rest.length || !Number.isFinite(Number(value))) {
        invalid.push("第 "+(index+1)+" 行无效");
      } else if (signals.has(well)) {
        invalid.push(well+" 重复");
      } else {
        signals.set(well,Number(value));
      }
    });
    const wells = Object.entries(config.wells || {});
    const missing = wells.filter(([well]) => !signals.has(well)).map(([well]) => well);
    return {
      invalid, missing, extra:[...signals.keys()].filter((well) => !config.wells[well]),
      assigned: wells.filter(([well]) => signals.has(well)).map(([well, design]) => ({well, ...design, signal:signals.get(well)})),
    };
  }

  function mount(host, config, lots, onChange, allowed, label, kind, captureExtra) {
    if (!host) return;
    const choices = [...new Set(allowed || ["plate96","strip8","plate24","plate12","plate6"])];
    let selected = coordinates(config)[0], message = "", history = [];
    const option = (value, name, active) => '<option value="'+esc(value)+'" '+(String(value)===String(active)?"selected":"")+'>'+esc(name)+'</option>';
    const button = (name, action, attrs = "") => '<button type="button" class="btn-secondary small" data-grid="'+action+'" '+attrs+'>'+name+'</button>';
    const byId = new Map(lots.map(lot=>[Number(lot.id),lot]));
    const findLot = id => byId.get(Number(id));
    const samples = root.LabGroups.projectIndex(root.LabBridge.state.project).sampleMap;
    const lotOption = (lot,active) => option(lot.id,[lot.lot_code,samples.get(lot.sample_id)?.group_code,lot.location].filter(Boolean).join(" · "),active);
    const compact = lots.length>24;
    const save = () => {
      history.push({config:JSON.parse(JSON.stringify(config)), extra:captureExtra?.()});
      if (history.length > 30) history.shift();
    };
    function render(focus) {
      const [rows,cols] = shape(config);
      const t = Boolean(config.transpose);
      const h = t ? rows : cols, v = t ? cols : rows;
      const grid = ['<span></span>'];
      for (let i=0;i<h;i+=1) grid.push('<span class="physical-axis">'+(t ? letter(i) : i+1)+'</span>');
      for (let i=0;i<v;i+=1) {
        grid.push('<span class="physical-axis">'+(t ? i+1 : letter(i))+'</span>');
        for (let j=0;j<h;j+=1) {
          const pos = t ? coordinate(j,i) : coordinate(i,j);
          const well = config.wells[pos];
          const detail = well ? (findLot(well.lot_id)?.lot_code || roles[well.role]) : "空孔";
          const cellLabel = config.labels==="name" && well ? String(detail).slice(-5) : pos;
          grid.push('<button type="button" class="physical-well" data-grid="select" data-pos="'+pos+'" data-role="'+esc(well?.role||"free")+
            '" aria-label="'+esc(pos+" "+detail)+'" aria-pressed="'+(pos===selected)+'">'+esc(cellLabel)+'</button>');
        }
      }
      const current = config.wells[selected] || {};
      const role = current.role || "sample";
      const opt = (caption, key, markup) => '<label>'+caption+'<select data-grid-setting="'+key+'">'+markup+'</select></label>';
      const sourceOptions = (compact?[findLot(current.lot_id)].filter(Boolean):lots).map(lot=>lotOption(lot,current.lot_id)).join("");
      host.innerHTML = '<div class="physical-editor"><div class="card stack">'+
        '<div class="page-head"><div><h2>'+esc(label || "耗材排布")+'</h2><p class="help">'+Object.keys(config.wells).length+
        ' / '+rows*cols+' 孔已分配</p></div>'+'<div class="row">'+button("撤销","undo",history.length?"":"disabled")+
        '<button type="button" class="btn-secondary small" data-act="focus-layout" aria-pressed="'+host.classList.contains("bench-focus")+'">'+
        (host.classList.contains("bench-focus")?"收起 · Esc":"放大排布")+'</button></div></div>' +
        '<div class="workbench-filter">'+opt("规格","type",choices.map((key) => option(key,presets[key][0],config.type)).join(""))+
        (config.type==="strip8"?'<label>条数<input type="number" min="1" max="12" data-grid-setting="strips" value="'+esc(config.strips)+'"></label>':"")+
        opt("方向","transpose",option("false","列号在上",String(t))+option("true","字母在上",String(t)))+
        opt("孔形","shape",option("round","圆孔",config.shape)+option("square","圆角孔",config.shape))+
        opt("孔内","labels",option("address","孔号",config.labels)+option("name","内容",config.labels))+
        '</div><div class="row template-actions">'+
        (kind ? button("模板库","library")+button("存为模板","store") : "")+
        button("导出 JSON","export")+'<label class="btn-secondary small">导入 JSON<input type="file" accept=".json" hidden data-grid-import></label></div>'+
        '<div class="physical-case"><div class="physical-grid '+(config.type==="strip8"?"is-strip ":"")+(t?"transposed":"")+'" data-shape="'+esc(config.shape)+
        '" style="--columns:'+h+'">'+grid.join("")+'</div></div>'+
        '<p class="help">样本（绿） · 标准（蓝） · 质控（黄） · 空白（虚线） <span class="mono">'+esc(message)+'</span></p>'+
        (lots.length?'<details><summary>按批次顺排</summary><div class="stack"><label>勾选批次<select multiple size="4" data-grid-batch>'+(compact?"":lots.map(lot=>lotOption(lot,null)).join(""))+'</select></label>'+button("分组多选","choose-many")+
        '<label>每批复孔<input type="number" data-grid-replicates min="1" max="8" value="2"></label>'+button("排入空孔","batch")+'</div></details>':"")+
        '</div><div class="card physical-details"><h3>'+selected+' · '+esc(roles[current.role] || "待分配")+'</h3>'+
        opt("用途","role",Object.entries(roles).map(([key,name]) => option(key,name,role)).join(""))+
        '<label data-grid-role="sample">批次<select data-grid-lot>'+option("","选择项目批次",current.lot_id)+sourceOptions+'</select></label>'+button("分组选样","choose-one",'data-grid-role="sample"')+
        '<label data-grid-role="sample">稀释倍数<input data-grid-dilution type="number" min="0.000001" step="any" value="'+esc(current.dilution ?? 1)+'"></label>'+
        '<label data-grid-role="standard">浓度<input data-grid-concentration type="number" min="0" step="any" value="'+esc(current.concentration ?? "")+'"></label>'+
        '<div class="row">'+button("应用到此孔","apply")+button("清空此孔","clear",current.role?"":"disabled")+'</div>'+
        (current.lot_id ? '<button type="button" class="btn-ghost" data-grid="lot">查看来源批次</button>':"")+
        '</div></div>';
      updateRole(role);
      const target = focus && host.querySelector(focus);
      if (target) target.focus({preventScroll:true});
    }

    function updateRole(role) {
      host.querySelectorAll("[data-grid-role]").forEach((node) => { node.hidden = node.dataset.gridRole !== role; });
    }

    function complete(note, restore) {
      message = note;
      onChange(config, restore);
      render('[data-grid="select"][data-pos="'+selected+'"]');
    }

    const endpoint = "/api/assays/templates/" + kind;
    async function useTemplate(next, name) {
      if (!host.isConnected) return;
      if (Object.keys(config.wells).length && !await root.LabDialogs.ask({
        title:"替换当前排布？", message:`将套用「${name}」，当前样本位置会被清空。可以撤销。`,
        accept:"替换", icon:"grid",
      })) return false;
      if (!host.isConnected) return;
      save();
      Object.assign(config,next);
      selected = coordinates(next)[0];
      complete("已套用模板，样本需重新选择");
    }
    function storeTemplate(empty=false) {
      const layout = template(config, choices);
      root.LabRecordEditor.dialog(empty ? "模板库为空，保存当前排布" : "存为排布模板",
        `<label>模板名称<input name="name" required maxlength="60" autofocus placeholder="输入便于查找的名称"></label>
          ${describe(layout)}<p class="help">保存在本机台账，同类实验均可使用。不保存样本、批次、读数或原始文件。</p>`,
        "保存模板", async box => {
          if (!host.isConnected) throw Error("已离开这项实验");
          await root.LabBridge.api("POST", endpoint, {name:box.querySelector("input").value.trim(), layout});
          root.LabBridge.toast("已存入模板库");
        });
    }
    async function library() {
      const templates = await root.LabBridge.api("GET", endpoint);
      if (!host.isConnected) return;
      if (!templates.length) { storeTemplate(true); return; }
      const {box, report, accept} = root.LabRecordEditor.dialog("排布模板库",
        `<label>选择模板<select autofocus>${templates.map(item=>option(item.id,item.name,templates[0].id)).join("")}</select></label>
          <div class="stack" data-description></div>
          <div class="row"><p class="help" data-saved-at></p><button type="button" class="right btn-ghost small" data-delete-template>删除模板</button></div>
          <p class="help">套用后按新排布重新选样。已有孔位读数保留，请在计算前核对。</p>`,
        "套用模板", () => useTemplate(template(current().layout, choices, false), current().name));
      const select = box.querySelector("select"), remove = box.querySelector("[data-delete-template]");
      const current = () => templates.find(item=>item.id===select.value);
      function show() {
        const item = current();
        report("");
        box.querySelector("[data-description]").innerHTML = describe(template(item.layout, choices, false));
        box.querySelector("[data-saved-at]").textContent = "保存于 " + item.updated_at;
      }
      select.addEventListener("change", show);
      remove.addEventListener("click", async () => {
        const item = current();
        if (!await root.LabDialogs.ask({
          title:"删除模板？", message:`「${item.name}」将从模板库移除。已套用的实验不受影响。`,
          accept:"删除模板", destructive:true,
        })) return;
        remove.disabled = select.disabled = accept.disabled = true;
        try {
          await root.LabBridge.api("DELETE", endpoint + "/" + item.id);
          if (!box.open) return;
          select.selectedOptions[0].remove();
          if (select.options.length) show(); else box.close();
          root.LabBridge.toast("已删除模板");
        } catch (error) { report(error.message); }
        finally { remove.disabled = select.disabled = accept.disabled = false; }
      });
      show();
    }

    host.addEventListener("change",async (event) => {
      if (event.target.matches("[data-grid-import]")) {
        const file=event.target.files[0];
        if (!file) return;
        try {
          if (file.size>64000) throw new Error("排布模板过大");
          const contents=JSON.parse(await file.text());
          if (contents.schema!=="labbench-layout-v1" || !choices.includes(contents.type)) throw new Error("模板版本或规格不适用");
          await useTemplate(template(contents, choices, false), file.name);
        } catch(error) { root.LabBridge.toast(error.message,true); }
        finally { event.target.value = ""; }
        return;
      }
      const key = event.target.dataset.gridSetting;
      if (!key) return;
      if (key === "role") { updateRole(event.target.value); return; }
      if (key === "strips" && (!event.target.value || !event.target.checkValidity())) {
        root.LabBridge.toast("请输入 1 到 12 的整数条数",true);
        event.target.value = config.strips;
        return;
      }
      const next = {...config,[key]:key==="transpose"?event.target.value==="true":event.target.value};
      const valid = new Set(coordinates(next));
      const invalid = Object.keys(config.wells).filter((pos) => !valid.has(pos));
      if (invalid.length && !await root.LabDialogs.ask({
        title: "更改规格？", message: `切换后将移除 ${invalid.length} 个超出范围的孔位。`,
        details: invalid.join("、"), accept: "更改规格", destructive: true, icon: "grid"
      })) {
        render('[data-grid-setting="'+key+'"]');
        return;
      }
      save();
      Object.assign(config,next);
      invalid.forEach((pos) => delete config.wells[pos]);
      if (!valid.has(selected)) selected = coordinates(config)[0];
      onChange(config);
      render('[data-grid-setting="'+key+'"]');
    });

    host.addEventListener("click",async (event) => {
      const node = event.target.closest("[data-grid]");
      if (!node) return;
      try {
        const action = node.dataset.grid;
        if (action==="choose-one" || action==="choose-many") {
          const single=action==="choose-one";
          const select=host.querySelector(single?"[data-grid-lot]":"[data-grid-batch]");
          root.LabGroups.choose({
            lots,single,selected:[...select.selectedOptions].map(opt=>Number(opt.value)).filter(Boolean),
            heading:single ? "选择一个批次" : "按勾选顺序选择批次",
            button:"确认选择",
            apply(chosen) {
              if (!select.isConnected) return;
              if (single) {
                if (compact) select.innerHTML=option("","选择项目批次","")+chosen.map(lot=>lotOption(lot,lot.id)).join("");
                select.value=chosen[0]?.id || "";
              } else {
                const marked=new Set(chosen.map(lot=>lot.id));
                select.innerHTML=chosen.map(lot=>lotOption(lot,lot.id)).join("")+
                  (compact?"":lots.filter(lot=>!marked.has(lot.id)).map(lot=>lotOption(lot,null)).join(""));
              }
            },
          });
        } else if (action==="select") {
          selected=node.dataset.pos;
          render('[data-grid="select"][data-pos="'+selected+'"]');
        } else if (action==="store") {
          storeTemplate();
        } else if (action==="library") {
          await library();
        } else if (action==="export") {
          const blob=new Blob([JSON.stringify({schema:"labbench-layout-v1",...template(config,choices)},null,2)],{type:"application/json"});
          const url=URL.createObjectURL(blob),link=document.createElement("a");
          link.href=url;link.download="LabBench-排布模板.json";link.click();
          setTimeout(()=>URL.revokeObjectURL(url),2000);
          root.LabBridge.toast("模板已生成。项目样本批次不随模板复制。");
        } else if (action==="undo") {
          const previous = history.pop();
          if (!previous) return;
          Object.assign(config,previous.config);
          if (!coordinates(config).includes(selected)) selected=coordinates(config)[0];
          complete("已撤销", previous.extra);
        } else if (action==="lot") {
          const projectId = root.LabBridge.state.project.project.id;
          await root.LabBridge.openSample(projectId,null,config.wells[selected].lot_id);
        } else if (action==="clear") {
          save();
          delete config.wells[selected];
          complete("已清空 "+selected);
        } else if (action==="apply") {
          const role=host.querySelector('[data-grid-setting="role"]').value;
          const well={role};
          if (role==="sample") {
            const lot=findLot(host.querySelector("[data-grid-lot]").value);
            const dilution=Number(host.querySelector("[data-grid-dilution]").value);
            if (!lot || !(dilution>0)) throw new Error("选择项目批次并输入有效稀释倍数");
            Object.assign(well,{lot_id:lot.id,dilution});
          }
          if (role==="standard") {
            const raw=host.querySelector("[data-grid-concentration]").value;
            const value=Number(raw);
            if (!raw.trim() || !Number.isFinite(value) || value<0) throw new Error("填写标准浓度");
            well.concentration=value;
          }
          save();
          config.wells[selected]=well;
          complete("已保存 "+selected);
        } else if (action==="batch") {
          const ids=[...host.querySelector("[data-grid-batch]").selectedOptions].map((option) => Number(option.value));
          const copies=Number(host.querySelector("[data-grid-replicates]").value);
          const open=coordinates(config).filter((pos) => !config.wells[pos]);
          if (!ids.length || !Number.isInteger(copies) || copies<1 || copies>8) throw new Error("选择批次和 1–8 个复孔");
          if (ids.length*copies>open.length) throw new Error("空孔不足，调整复孔数或规格");
          save();
          ids.forEach((id,index) => {
            for (let rep=0;rep<copies;rep+=1) config.wells[open[index*copies+rep]]={role:"sample",lot_id:id,dilution:1};
          });
          complete("已排入 "+ids.length*copies+" 孔");
        }
      } catch (error) {
        root.LabBridge.toast(error.message,true);
      }
    });
    render();
  }

  root.LabLayout = {create,mount,matches,coordinates,template};
})(globalThis);
