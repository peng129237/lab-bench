/* 冻存管标签。台账只传入已查好的批次，纸面和离线稿共用同一组矢量图。 */
(function (root) {
  "use strict";

  const presets = [[30,15], [25,12], [32,13], [38,13], [40,20], [50,25]];
  const fields = [
    ["code", "批次编号", true], ["sample", "样本编号"],
    ["material", "材料", true], ["box", "盒号与孔位", true],
    ["location", "存放位置"], ["status", "批次状态"]
  ];
  const inputs = [
    ["width", "宽度", 30, 20, 100], ["height", "高度", 15, 10, 60],
    ["columns", "每行列数", 6, 1, 10], ["gapX", "列间距", 2, 0, 30], ["gapY", "行间距", 2, 0, 30],
    ["marginX", "左右边距", 10, 0, 95], ["marginY", "上下边距", 10, 0, 140]
  ];
  const font = "Arial, 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif";
  const esc = text => root.LabBridge.esc(text);
  const icon = name => root.LabIcons?.icon(name, 16) || "";

  function payload(lot) {
    const valid = id => /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id));
    if (!valid(lot?.project_id) || !valid(lot?.id) || typeof lot?.code !== "string" || !lot.code.trim()) {
      throw new Error("缺少有效的项目、批次 ID 或批次编号");
    }
    return `LB1:LOT:${lot.project_id}:${lot.id}:${encodeURIComponent(lot.code)}`;
  }

  function makeQR(lot) {
    const qr = root.qrcode(0, "M");
    qr.addData(payload(lot), "Byte");
    qr.make();
    const n = qr.getModuleCount();
    // 四个模块的留白。每行连续黑块合并成一个矩形，避免缩放后出现竖缝。
    let path = "";
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n;) {
        if (!qr.isDark(y, x)) { x++; continue; }
        const start = x++;
        while (x < n && qr.isDark(y, x)) x++;
        path += `M${start+4} ${y+4}h${x-start}v1h-${x-start}Z`;
      }
    }
    return {size:n + 8, path};
  }

  // 统一用 0.1 mm 做整数运算，确保刚好排满的行不会受浮点误差影响。
  function layout(settings, count) {
    const units = {};
    for (const [name, label, , min, max] of inputs) {
      const value = settings[name];
      const scale = name === "columns" ? 1 : 10;
      if (!Number.isInteger(value * scale) || !Number.isFinite(value) || value < min || value > max) {
        throw new Error(`${label}需为 ${min}–${max}${scale === 1 ? " 的整数" : " mm，最多一位小数"}`);
      }
      units[name] = value * scale;
    }
    const {width, height, marginX, marginY, gapX, gapY, columns} = units;
    const limit = Math.floor((2100 - 2*marginX + gapX) / (width + gapX));
    const rows = Math.floor((2970 - 2*marginY + gapY) / (height + gapY));
    if (!limit || !rows) throw new Error("边距过大，A4 纸放不下一张标签。请减小边距或标签尺寸。");
    if (columns > limit) throw new Error(`当前尺寸每行最多排 ${limit} 列。请减少列数、列间距或左右边距。`);
    const capacity = columns * rows;
    return {...units, rows, capacity, pages:Math.ceil(count / capacity)};
  }

  function textLines(lot, selected) {
    const lines = [];
    for (const [key, label] of fields) {
      if (!selected.includes(key)) continue;
      const value = key === "box" ? [lot.box, lot.pos].filter(Boolean).join(" · ") : lot[key];
      const text = String(value ?? "").trim().replace(/\s+/g, " ");
      if (text) lines.push({key, label, text});
    }
    return lines;
  }

  function labelArt(lot, qr, spec, selected, context) {
    const {width:w, height:h} = spec;
    const lines = textLines(lot, selected);
    const side = Math.min(h - 8, lines.length ? Math.floor(w * .47) : w - 8);
    const left = lines.length ? 4 : (w - side) / 2;
    let art = `<path transform="translate(${left} ${(h-side)/2}) scale(${side/qr.size})" d="${qr.path}"/>`;
    const dense = side / qr.size < 2.5;
    const clipped = [];
    if (!lines.length) return {art, dense, clipped};

    const x = left + side + 3, space = w - x - 8;
    const rows = [];
    const maxRows = Math.floor((h - 10) / 22);
    for (const {key, label, text} of lines) {
      if (rows.length >= maxRows) { clipped.push(label); continue; }
      const bold = key === "code";
      context.font = `${bold ? 700 : 400} 100px ${font}`;
      const measure = str => context.measureText(str).width / 100;
      let rest = text;
      const available = bold ? Math.min(2, Math.max(1, maxRows - lines.length + 1)) : 1;
      for (let part = 0; part < available && rest; part++) {
        const size = Math.min(bold ? 29 : 24, (h - 10) / (1.24 * Math.min(maxRows, lines.length + available - 1)));
        const minSize = Math.min(18, size);
        let str = rest;
        if (measure(rest) * minSize > space) {
          const chars = Array.from(rest);
          const suffix = part + 1 === available ? "…" : "";
          let lo = 0, hi = chars.length;
          while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (measure(chars.slice(0, mid).join("") + suffix) * minSize <= space) lo = mid;
            else hi = mid - 1;
          }
          str = chars.slice(0, lo).join("") + suffix;
          rest = chars.slice(lo).join("");
          if (suffix) clipped.push(label);
        } else rest = "";
        const em = measure(str);
        rows.push({str, bold, size:Math.min(size, space / (em || 1)), em});
      }
    }
    const pitch = Math.min((h - 10) / rows.length, 35);
    rows.forEach(({str, bold, size, em}, i) => {
      const y = (h - rows.length*pitch) / 2 + (i+.5)*pitch + size*.35;
      art += `<text x="${x}" y="${y.toFixed(2)}" font-family="${font}" font-size="${size.toFixed(2)}" font-weight="${bold ? 700 : 400}" textLength="${(size*em).toFixed(2)}" lengthAdjust="spacingAndGlyphs">${esc(str)}</text>`;
    });
    return {art, dense, clipped};
  }

  function pageSVG(labels, spec, page, active = -1) {
    const {capacity, columns, width, height, marginX, marginY, gapX, gapY} = spec;
    const start = page * capacity;
    const preview = active >= 0;
    let body = "";
    const end = preview ? start + capacity : Math.min(start + capacity, labels.length);
    for (let i = start; i < end; i++) {
      const x = marginX + (i - start) % columns * (width + gapX);
      const y = marginY + Math.floor((i - start) / columns) * (height + gapY);
      const attr = preview && labels[i] ? ` data-tl-index="${i}"` : "";
      body += `<g transform="translate(${x} ${y})"${attr}>`;
      if (preview) {
        const stroke = i === active ? "var(--rose)" : labels[i] ? "#95969c" : "#e2e2e6";
        body += `<rect width="${width}" height="${height}" fill="white" stroke="${stroke}" stroke-width="${i === active ? 6 : 2}"/>`;
      }
      body += (labels[i]?.art || "") + "</g>";
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2100 2970" fill="#000">${body}</svg>`;
  }

  // 纸面样式随稿件一起保存。命名页和独立容器避免覆盖原有的横向、纵向打印。
  const paperStyle = `
    @page lb-tube-page {size:210mm 297mm; margin:0}
    @media print {
      html:has(#lb-tube-print), body:has(> #lb-tube-print) {
        page:lb-tube-page; margin:0!important; padding:0!important; background:white!important;
        height:auto!important; overflow:visible!important; display:block!important;
      }
      body:has(> #lb-tube-print) > :not(#lb-tube-print), #lb-tube-dialog::backdrop {display:none!important}
      #lb-tube-print {display:block!important; page:lb-tube-page}
      #lb-tube-print > div {position:relative; width:210mm; height:296mm; break-inside:avoid}
      #lb-tube-print > div + div {break-before:page}
      #lb-tube-print > div > svg {position:absolute; inset:0; width:210mm; height:297mm}
    }`;

  function offlineHTML(pages, count) {
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>冻存管标签 · ${count} 张</title><style>${paperStyle}
@media screen {
  body{margin:0;background:#e9eaed;font:14px/1.6 "Microsoft YaHei UI",sans-serif;color:#202126}
  header{position:sticky;top:0;background:#191a1d;color:#fff;padding:12px;text-align:center}
  #lb-tube-print>div{margin:16px auto;width:min(210mm,96vw);background:#fff;box-shadow:0 2px 16px #0001}
  svg{display:block;width:100%}
}</style></head><body><header>冻存管标签 · ${count} 张　按 Ctrl + P 打印　A4 纵向 · 缩放 100% · 无边距 · 关闭页眉页脚</header>
<div id="lb-tube-print">${pages}</div></body></html>`;
  }

  async function saveFile(pages, count) {
    const blob = new Blob([offlineHTML(pages, count)], {type:"text/html;charset=utf-8"});
    const name = `冻存管标签_${count}张_${Date.now()}.html`;
    if (root.showSaveFilePicker) {
      const handle = await root.showSaveFilePicker({suggestedName:name,
        types:[{description:"离线打印稿", accept:{"text/html":[".html"]}}]});
      const stream = await handle.createWritable();
      await stream.write(blob);
      await stream.close();
      return "已保存离线打印稿。";
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    return "已请求下载，请在下载目录确认文件。";
  }

  function controls() {
    const number = ([key, label, value, min, max]) => `<label>${label}
      <input type="number" data-tl-value="${key}" value="${value}" min="${min}" max="${max}" step="${key === "columns" ? 1 : .1}" required></label>`;
    return `<header class="tl-head"><h2>冻存管二维码标签</h2><span data-tl-count></span>
      <button type="button" class="icon-close" data-tl-act="close" aria-label="关闭标签预览">×</button></header>
      <div class="tl-work">
        <div class="tl-settings">
          <div class="tl-sub"><strong>标签尺寸</strong><span>单位 mm</span></div>
          <label><select data-tl-size aria-label="常用尺寸">
            ${presets.map(([w,h], i) => `<option value="${i}">${w} × ${h} mm</option>`).join("")}
            <option value="custom">自定义尺寸</option>
          </select></label>
          <div class="tl-nums">${inputs.slice(0,2).map(number).join("")}</div>
          <div class="tl-sub"><strong>A4 排版</strong><span data-tl-capacity></span></div>
          <div class="tl-nums tl-three">${inputs.slice(2,5).map(number).join("")}</div>
          <div class="tl-nums">${inputs.slice(5).map(number).join("")}</div>
          <div class="tl-sub"><strong>标签文字</strong><span>可全部取消，只印二维码</span></div>
          <div class="tl-fields">${fields.map(([key, label, checked]) => `<label>
            <input type="checkbox" data-tl-field="${key}"${checked ? " checked" : ""}>${label}</label>`).join("")}</div>
          <p>二维码只含项目 ID、批次 ID 和批次编号。离线稿会保留所选文字，请妥善保管。</p>
        </div>
        <div class="tl-preview">
          <div class="tl-bar"><strong>单张预览</strong><span data-tl-dim></span>
            <button type="button" data-tl-act="prev" aria-label="上一张">‹</button>
            <span data-tl-index-label></span><button type="button" data-tl-act="next" aria-label="下一张">›</button>
          </div>
          <div class="tl-stage" data-tl-label></div>
          <div class="tl-bar"><strong>整页预览</strong><span data-tl-grid></span>
            <button type="button" data-tl-act="back" aria-label="上一页">‹</button>
            <span data-tl-page></span><button type="button" data-tl-act="forward" aria-label="下一页">›</button>
          </div>
          <div class="tl-sheet" data-tl-sheet tabindex="0" aria-label="A4 预览，可滚动查看整页"></div>
        </div>
      </div>
      <div class="tl-notice" role="status" hidden><span data-tl-message></span>
        <button type="button" data-tl-act="issue" hidden>查看问题标签</button></div>
      <footer class="tl-foot"><span>选 A4 纵向、无边距、缩放 100%，关闭页眉页脚。建议先试印一页。</span>
        <button type="button" class="btn-ghost" data-tl-act="save" disabled>${icon("download")} 保存离线稿</button>
        <button type="button" class="btn" data-tl-act="print" disabled>打印标签</button></footer>`;
  }

  function open(lots) {
    if (!Array.isArray(lots) || !lots.length) return root.LabBridge.toast("请先选择要打印的批次。", true);
    if (typeof root.qrcode !== "function") return root.LabBridge.toast("未加载本地二维码组件，请重新打开实验登记本。", true);
    if (document.getElementById("lb-tube-dialog")) return;
    const items = lots.map(lot => ({...lot}));
    const dialog = document.createElement("dialog");
    dialog.id = "lb-tube-dialog";
    dialog.setAttribute("aria-label", "冻存管二维码标签");
    dialog.innerHTML = controls();
    const print = document.createElement("div");
    print.id = "lb-tube-print";
    print.hidden = true;
    const style = document.createElement("style");
    style.textContent = paperStyle;
    const find = selector => dialog.querySelector(selector);
    const action = name => find(`[data-tl-act="${name}"]`);
    const input = name => find(`[data-tl-value="${name}"]`);
    const context = document.createElement("canvas").getContext("2d");
    const codes = [];
    let spec, labels = [], active = 0, issues = [], saving = false;
    find("[data-tl-count]").textContent = `${items.length} 张`;
    for (const key of ["prev","next","back","forward"]) action(key).disabled = true;

    function notice(message = "", kind = "") {
      const bar = find(".tl-notice");
      bar.hidden = !message;
      bar.dataset.tlKind = kind;
      find("[data-tl-message]").textContent = message;
      action("issue").hidden = kind !== "warn";
    }

    function refresh() {
      if (!labels.length) return;
      const {capacity, columns, rows, width, height, pages} = spec;
      const page = Math.floor(active / capacity);
      const label = labels[active];
      find("[data-tl-dim]").textContent = `${width/10} × ${height/10} mm`;
      find("[data-tl-index-label]").textContent = `${active+1} / ${items.length}`;
      find("[data-tl-page]").textContent = `${page+1} / ${pages} 页`;
      find("[data-tl-grid]").textContent = `${columns} 列 × ${rows} 行 · 边框不打印`;
      find("[data-tl-capacity]").textContent = `每页 ${capacity} 张`;
      action("prev").disabled = active === 0;
      action("next").disabled = active === items.length - 1;
      action("back").disabled = page === 0;
      action("forward").disabled = page === pages - 1;
      const focus = find("[data-tl-label]");
      focus.innerHTML = `<svg viewBox="0 0 ${width} ${height}" fill="black">${label.art}</svg>`;
      focus.title = label.clipped.length ? textLines(items[active], spec.selected).map(line => `${line.label}　${line.text}`).join("\n") : "";
      const sheet = find("[data-tl-sheet]");
      sheet.innerHTML = pageSVG(labels, spec, page, active);
      const mark = sheet.querySelector(`[data-tl-index="${active}"]`);
      const rect = mark.getBoundingClientRect(), area = sheet.getBoundingClientRect();
      if (rect.top < area.top || rect.bottom > area.bottom) {
        sheet.scrollTop += rect.top - area.top - Math.max(0, (area.height-rect.height)/2);
      }
      const warnings = [];
      if (issues.length) {
        const example = issues.includes(active) ? active : issues[0];
        const {clipped, dense} = labels[example];
        if (clipped.length) warnings.push(`${clipped.join("、")}显示不全，请放大尺寸或减少文字`);
        if (dense) warnings.push("二维码较密，请增大尺寸或试印扫码");
        notice(`${issues.length} 张需核对。第 ${example+1} 张的${warnings.join("。")}`, "warn");
      } else notice();
    }

    function render() {
      if (codes.length !== items.length) return;
      try {
        const values = Object.fromEntries(inputs.map(([key]) => [key, input(key).valueAsNumber]));
        const selected = Array.from(dialog.querySelectorAll("[data-tl-field]:checked"), box => box.dataset.tlField);
        spec = layout(values, items.length);
        spec.selected = selected;
        labels = items.map((lot, i) => labelArt(lot, codes[i], spec, selected, context));
        issues = labels.flatMap((label, i) => label.clipped.length || label.dense ? [i] : []);
        print.innerHTML = Array.from({length:spec.pages}, (_, page) => `<div>${pageSVG(labels, spec, page)}</div>`).join("");
        refresh();
        action("save").disabled = saving;
        action("print").disabled = false;
      } catch (error) {
        labels = [];
        print.replaceChildren();
        find("[data-tl-label]").removeAttribute("title");
        for (const key of ["label","sheet","capacity","dim","page","grid","index-label"]) find(`[data-tl-${key}]`).replaceChildren();
        for (const key of ["save","print","prev","next","back","forward"]) action(key).disabled = true;
        notice(error.message, "error");
      }
    }

    function prepare() {
      if (!dialog.open) return;
      const deadline = performance.now() + 35;
      try {
        do { codes.push(makeQR(items[codes.length])); }
        while (codes.length < items.length && performance.now() < deadline);
      } catch (error) {
        const reason = error?.message || "编号过长，无法生成二维码";
        notice(`第 ${codes.length + 1} 个批次无法生成标签。${reason}。请核对后重新选择。`, "error");
        return;
      }
      if (codes.length === items.length) return render();
      notice(`正在生成二维码　${codes.length} / ${items.length}`);
      setTimeout(prepare, 0);
    }

    dialog.addEventListener("input", event => {
      event.stopPropagation();
      const el = event.target;
      if (el.hasAttribute("data-tl-size") && el.value !== "custom") {
        const [width, height] = presets[Number(el.value)];
        input("width").value = width;
        input("height").value = height;
        const margin = input("marginX").valueAsNumber, gap = input("gapX").valueAsNumber;
        if (Number.isFinite(margin + gap)) input("columns").value = Math.max(1, Math.floor((210-2*margin+gap)/(width+gap) + 1e-8));
      } else if (["width","height"].includes(el.dataset.tlValue)) find("[data-tl-size]").value = "custom";
      render();
    });
    dialog.addEventListener("change", event => event.stopPropagation());
    dialog.addEventListener("keydown", event => {
      event.stopPropagation();
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p") {
        event.preventDefault();
        action("print").click();
      }
    });
    dialog.addEventListener("click", async event => {
      event.stopPropagation();
      const target = event.target.closest("[data-tl-act],[data-tl-index]");
      if (!target) return;
      const act = target.dataset.tlAct;
      if (act === "close") return dialog.close();
      if (!labels.length) return;
      if (act === "print") return root.print();
      if (act === "save") {
        saving = action("save").disabled = true;
        try {
          const message = await saveFile(print.innerHTML, items.length);
          if (dialog.open && !issues.length) notice(message);
        } catch (error) {
          if (dialog.open && error.name !== "AbortError") notice("未能保存打印稿，请检查文件夹权限或换个位置重试。", "error");
        } finally {
          saving = false;
          action("save").disabled = !labels.length;
        }
        return;
      }
      if (act === "issue") active = issues.find(i => i > active) ?? issues[0];
      else if (act === "prev") active--;
      else if (act === "next") active++;
      else if (act === "back") active = (Math.floor(active/spec.capacity) - 1) * spec.capacity;
      else if (act === "forward") active = (Math.floor(active/spec.capacity) + 1) * spec.capacity;
      else active = Number(target.dataset.tlIndex);
      refresh();
    });
    dialog.addEventListener("close", () => { print.remove(); style.remove(); dialog.remove(); }, {once:true});
    document.head.append(style);
    document.body.append(dialog, print);
    dialog.showModal();
    prepare();
  }

  root.LabTubeLabels = {open};
  if (typeof module === "object" && module.exports) module.exports = {payload, layout, textLines, makeQR, labelArt, pageSVG, offlineHTML};
})(globalThis);
