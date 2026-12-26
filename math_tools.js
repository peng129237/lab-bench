// All work stays in the open dialog. No LabBridge, server, or saved history.
(() => {
  "use strict";

  // Integer multipliers within one dimension, relative to its smallest unit.
  const groups = {
    volume: {mL: 1e6, "μL": 1e3, L: 1e9, nL: 1},
    mass: {mg: 1e6, g: 1e9, "μg": 1e3, ng: 1, kg: 1e12},
    massConc: {"mg/mL": 1e9, "μg/mL": 1e6, "ng/mL": 1e3, "μg/μL": 1e9,
      "ng/μL": 1e6, "g/L": 1e9, "mg/L": 1e6, "μg/L": 1e3, "ng/L": 1},
    molar: {"mmol/L": 1e6, "μmol/L": 1e3, "mol/L": 1e9, "nmol/L": 1},
    same: {"同单位": 1},
  };
  const kinds = {volume: "体积", mass: "质量", massConc: "质量浓度", molar: "物质的量浓度"};
  const modes = {convert: "单位换算", ratio: "比例计算", batch: "份数汇总", split: "分装"};
  const quantities = ["volume", "mass"];
  const concentrations = ["same", "massConc", "molar"];
  const SCALE = 10n ** 12n;
  const precisions = ["auto", ...Array.from({length: 13}, (_, i) => String(i))];

  class InputError extends Error {
    constructor(key, message, missing = false) {
      super(message);
      this.key = key;
      this.missing = missing;
    }
  }

  // Parse once as a fixed-point integer. Never pass pasted text through Number or parseFloat.
  function read(raw, key, label, allowZero = false) {
    const text = typeof raw === "string" ? raw.trim().replace(/[０-９．]/g,
      c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)) : "";
    if (!text) throw new InputError(key, `请输入${label}。`, true);
    if (!/^(?:[0-9]{1,15}(?:\.[0-9]{1,12})?|\.[0-9]{1,12})$/.test(text)) {
      throw new InputError(key, `${label}请填非负数，整数最多 15 位，小数最多 12 位。`);
    }
    const [whole, fraction = ""] = text.split(".");
    const value = BigInt(whole + fraction.padEnd(12, "0"));
    if (!value && !allowZero) throw new InputError(key, `${label}必须大于 0。`);
    return value;
  }

  function factor(unit, allowed, key) {
    const group = allowed.find(name => typeof unit === "string" &&
      Object.hasOwn(groups, name) && Object.hasOwn(groups[name], unit));
    if (!group) throw new InputError(key, "请核对单位，所选单位不适用。");
    return {group, scale: BigInt(groups[group][unit])};
  }

  function pair(a, b, allowed, keyA, keyB) {
    const left = factor(a, allowed, keyA);
    const right = factor(b, allowed, keyB);
    if (left.group !== right.group) {
      throw new InputError(keyB, left.group === "same" || right.group === "same"
        ? "请为 C₁ 和 C₂ 分别选择单位，或同时选“同单位”。"
        : "单位类型不同，不能直接换算。");
    }
    return [left.scale, right.scale];
  }

  // All fractions in one calculation use a common denominator. Round only for display.
  function results(precision, denominator, items, {sum, upper} = {}) {
    const auto = precision === "auto";
    function format(digits) {
      const scale = 10n ** BigInt(digits);
      const rounded = n => (2n * n * scale + denominator) / (2n * denominator);
      const rows = items.map(([label, n, unit]) => {
        const q = rounded(n);
        if (n && !q) throw new InputError("precision", "当前精度会把正数舍为 0，请提高小数位数或改用更小的单位。");
        let value = String(q / scale);
        if (digits) {
          let fraction = String(q % scale).padStart(digits, "0");
          if (auto) fraction = fraction.replace(/0+$/, "");
          if (fraction) value += "." + fraction;
        }
        return {label, value, unit, approximate: q * denominator !== n * scale};
      });
      if (sum !== undefined && rounded(sum) !== rounded(items.at(-1)[1]) + rounded(items.at(-2)[1])) {
        throw new InputError("precision", "舍入后分项之和与总量不符，请提高小数位数或改用自动。");
      }
      if (upper !== undefined && rounded(items[0][1]) >= rounded(upper)) {
        throw new InputError("precision", "舍入后余量达到每份用量，请提高小数位数或改用自动。");
      }
      return rows;
    }
    if (!auto) return format(Number(precision));
    // 26 places cover 12 decimal places each for amount and percentage, plus /100.
    // Only a ratio can have a longer expansion. Avoid misleading zeroes or rounded totals.
    for (const digits of [12, 26]) {
      try {
        const rows = format(digits);
        if (digits === 26 || !rows.some(row => row.approximate)) return rows;
        const exactAt26 = items.every(([, n]) => n * 10n ** 26n % denominator === 0n);
        if (!exactAt26) return rows;
      } catch (error) {
        if (!(error instanceof InputError)) throw error;
      }
    }
    throw new InputError("precision", "结果超出自动显示精度，请核对数值和单位。");
  }

  function calculate(mode, f, precision = "auto") {
    if (!precisions.includes(precision)) throw new InputError("precision", "请选择小数位数。");
    switch (mode) {
      case "convert": {
        const n = read(f.amount, "amount", "数值", true);
        const [a, b] = pair(f.from, f.to, Object.keys(kinds), "from", "to");
        return results(precision, SCALE * b, [["换算结果", n * a, f.to]]);
      }
      case "ratio": {
        const [a, b] = pair(f.unit1, f.unit2, concentrations, "unit1", "unit2");
        const c1 = read(f.c1, "c1", "初始值 C₁") * a;
        const c2 = read(f.c2, "c2", "目标值 C₂") * b;
        if (c2 > c1) throw new InputError("c2", "换算后 C₂ 大于 C₁，所需体积会超过总体积。");
        const total = read(f.total, "total", "总体积");
        const [v, out] = pair(f.volumeUnit, f.outputUnit, ["volume"], "volumeUnit", "outputUnit");
        const sum = total * v * c1;
        const part = total * v * c2;
        return results(precision, SCALE * out * c1,
          [["所需体积 V₁", part, f.outputUnit], ["差额 V₂ − V₁", sum - part, f.outputUnit]], {sum});
      }
      case "batch": {
        factor(f.unit, quantities, "unit");
        const per = read(f.each, "each", "每份用量");
        const qty = read(f.count, "count", "份数");
        if (qty % SCALE) throw new InputError("count", "份数必须是正整数。");
        const extra = read(f.extra === "" ? "0" : f.extra, "extra", "余量比例", true);
        const base = per * (qty / SCALE);
        const normal = base * 100n * SCALE;
        const added = base * extra;
        return results(precision, SCALE * 100n * SCALE, [
          ["含余量总计", normal + added, f.unit], ["基础量", normal, f.unit], ["另加余量", added, f.unit],
        ], {sum: normal + added});
      }
      case "split": {
        const [a, b] = pair(f.totalUnit, f.eachUnit, quantities, "totalUnit", "eachUnit");
        const total = read(f.total, "total", "总量") * a;
        const per = read(f.each, "each", "每份用量") * b;
        if (per > total) throw new InputError("each", "总量不足一份，请核对数值和单位。");
        const remainder = results(precision, SCALE * a, [["剩余量", total % per, f.totalUnit]], {upper: per});
        return [{label: "可分整份", value: String(total / per), unit: "份", approximate: false}, ...remainder];
      }
      default: throw new InputError("mode", "请选择计算类型。");
    }
  }

  if (typeof module !== "undefined" && module.exports && typeof window === "undefined") {
    module.exports = {calculate};
    return;
  }

  // Only the static labels and unit tables enter these templates.
  const option = (key, text = key) => `<option value="${key}">${text}</option>`;
  const select = (key, label, options) =>
    `<select data-math-field="${key}" aria-label="${label}">${options}</select>`;
  function unitSelect(key, label, allowed) {
    const options = allowed.map(group => {
      const units = Object.keys(groups[group]).map(unit => option(unit)).join("");
      return allowed.length > 1 && group !== "same"
        ? `<optgroup label="${kinds[group]}">${units}</optgroup>` : units;
    }).join("");
    return select(key, label, options);
  }
  function field(key, label, suffix, placeholder = "") {
    return `<div class="math-row">
      <label for="lb-math-${key}">${label}</label>
      <input id="lb-math-${key}" data-math-field="${key}" type="text"
        inputmode="${key === "count" ? "numeric" : "decimal"}" placeholder="${placeholder}"
        autocomplete="off" spellcheck="false" aria-describedby="lb-math-message">
      ${suffix}
    </div>`;
  }
  const svg = paths => `<svg viewBox="0 0 24 24" width="19" height="19" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
    aria-hidden="true"><path d="${paths}"/></svg>`;
  function fields(mode) {
    switch (mode) {
      case "convert": return `
        <div class="math-row"><span>换算类型</span>
          ${select("kind", "换算类型", Object.entries(kinds).map(([id, name]) => option(id, name)).join(""))}
        </div>
        ${field("amount", "原数值", unitSelect("from", "原单位", ["volume"]))}
        <div class="math-row"><span>换算为</span>
          <button type="button" data-math-action="swap" title="对调单位，保留原数值">
            ${svg("M4 8h16l-4-4M20 16H4l4 4")}对调</button>
          ${unitSelect("to", "目标单位", ["volume"])}
        </div>`;
      case "ratio": return `
        <div class="math-rule">C₁ × V₁ = C₂ × V₂<span>求 V₁ 和体积差</span></div>
        ${field("c1", "初始 C₁", unitSelect("unit1", "C₁ 单位", concentrations))}
        ${field("c2", "目标 C₂", unitSelect("unit2", "C₂ 单位", concentrations))}
        ${field("total", "总体积 V₂", unitSelect("volumeUnit", "总体积单位", ["volume"]))}
        <div class="math-row"><span>结果单位</span>${unitSelect("outputUnit", "结果单位", ["volume"])}</div>`;
      case "batch": return `
        ${field("each", "每份用量", unitSelect("unit", "每份单位", quantities))}
        ${field("count", "份数", "<span>份</span>")}
        ${field("extra", "另加余量", "<span>%</span>", "0")}
        <div class="math-rule">总计 = 每份用量 × 份数 × (1 + 余量比例)</div>`;
      case "split": return `
        ${field("total", "总量", unitSelect("totalUnit", "总量单位", quantities))}
        ${field("each", "每份用量", unitSelect("eachUnit", "每份单位", quantities))}
        <div class="math-rule">按整份计算，剩余量沿用总量单位。</div>`;
    }
  }

  function markup() {
    return `<div class="math-panel">
      <div class="math-heading">
        <h2 id="lb-math-title" tabindex="-1" autofocus>
          ${svg("M3 7h8M7 3v8M15 7h6M4 15l6 6m0-6-6 6m11-5h6m-6 4h6")}随手计算
        </h2>
        <button type="button" data-math-action="clear">清空</button>
        <button type="button" data-math-action="close" aria-label="关闭随手计算">${svg("M6 6l12 12M18 6 6 18")}</button>
      </div>
      <div class="math-body">
        <div class="math-modes" role="group" aria-label="计算类型">
          ${Object.entries(modes).map(([id, name]) =>
            `<button type="button" data-math-mode="${id}">${name}</button>`).join("")}
        </div>
        <div class="math-fields"></div>
        <div data-math-long></div>
        <div class="math-output" aria-live="polite" aria-atomic="true">
          <div data-math-results></div>
          <div id="lb-math-message"></div>
        </div>
        <div class="math-footer">
          <span>小数位</span>
          ${select("precision", "结果小数位", precisions.map(n => option(n, n === "auto" ? "自动" : n)).join(""))}
          <button type="button" data-math-action="copy" disabled>
            ${svg("M9 9h12v12H9zM15 5V3H3v12h2")}<span>复制结果</span>
          </button>
        </div>
        <div data-math-feedback role="status"></div>
        <textarea readonly hidden data-math-manual aria-label="请手动复制结果"></textarea>
      </div>
    </div>`;
  }

  function open() {
    const previous = document.getElementById("lb-math");
    if (previous?.open) return;
    previous?.remove();
    const box = document.createElement("dialog");
    box.id = "lb-math";
    box.setAttribute("aria-labelledby", "lb-math-title");
    box.innerHTML = markup();
    const find = selector => box.querySelector(selector);
    const control = key => find(`[data-math-field="${key}"]`);
    const panel = find(".math-fields");
    const output = find("[data-math-results]");
    const message = find("#lb-math-message");
    const copy = find('[data-math-action="copy"]');
    const feedback = find("[data-math-feedback]");
    const manual = find("[data-math-manual]");
    const longValues = find("[data-math-long]");
    const drafts = new Map();
    let mode, text, revision = 0, backdrop = false;

    function values() {
      return Object.fromEntries(Array.from(panel.querySelectorAll("[data-math-field]"),
        el => [el.dataset.mathField, el.value]));
    }
    // Narrow input fields scroll horizontally, which can hide a decimal point or leading zeroes.
    function revealClippedValues() {
      longValues.replaceChildren();
      for (const input of panel.querySelectorAll("input")) {
        if (input.scrollWidth <= input.clientWidth || input.value.length > 28) continue;
        const row = document.createElement("div");
        row.textContent = input.labels[0].textContent + "  " + input.value;
        longValues.append(row);
      }
    }
    function refresh() {
      revision++;
      text = "";
      copy.disabled = true;
      find('[data-math-action="copy"] span').textContent = "复制结果";
      feedback.textContent = manual.value = message.textContent = "";
      manual.hidden = true;
      output.replaceChildren();
      longValues.replaceChildren();
      message.classList.remove("math-error");
      box.querySelectorAll("[aria-invalid]").forEach(el => el.removeAttribute("aria-invalid"));
      let rows;
      try {
        rows = calculate(mode, values(), control("precision").value);
      } catch (error) {
        if (!(error instanceof InputError)) throw error;
        message.textContent = error.message;
        if (!error.missing) {
          message.classList.add("math-error");
          control(error.key)?.setAttribute("aria-invalid", "true");
        }
        return;
      }
      revealClippedValues();
      const lines = rows.map(({label, value, approximate, unit}) => {
        const line = document.createElement("div");
        const name = document.createElement("span");
        const number = document.createElement("strong");
        const result = (approximate ? "≈ " : "") + value + " " + unit;
        name.textContent = label;
        number.textContent = result;
        line.append(name, number);
        output.append(line);
        return label + " " + result;
      });
      if (rows.some(row => row.approximate)) message.textContent = "≈ 表示已四舍五入。";
      text = modes[mode] + "\n" + lines.join("\n");
      copy.disabled = false;
    }

    function resetUnits() {
      const group = groups[control("kind").value];
      const options = Object.keys(group).map(unit => option(unit)).join("");
      control("from").innerHTML = control("to").innerHTML = options;
      control("to").selectedIndex = 1;
    }
    function switchMode(next) {
      if (next === mode) return;
      if (mode) drafts.set(mode, values());
      mode = next;
      box.querySelectorAll("[data-math-mode]").forEach(el =>
        el.setAttribute("aria-pressed", String(el.dataset.mathMode === mode)));
      panel.innerHTML = fields(mode);
      const draft = drafts.get(mode);
      if (mode === "convert") {
        if (draft) control("kind").value = draft.kind;
        resetUnits();
      }
      if (draft) for (const [key, value] of Object.entries(draft)) control(key).value = value;
      refresh();
    }

    async function copyResult() {
      if (!text || copy.disabled) return;
      const current = revision;
      copy.disabled = true;
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        if (current !== revision || !box.open) return;
        // Mobile HTTP and embedded webviews can lack the async clipboard API.
        manual.value = text;
        manual.hidden = false;
        manual.focus();
        manual.select();
        let copied = false;
        try { copied = document.execCommand("copy"); } catch { /* manual selection stays available */ }
        if (!copied) {
          feedback.textContent = "未能自动复制，请手动复制下方结果。";
          copy.disabled = false;
          return;
        }
      }
      if (current !== revision || !box.open) return;
      manual.hidden = true;
      feedback.textContent = "";
      copy.disabled = false;
      find('[data-math-action="copy"] span').textContent = "已复制";
      copy.focus({preventScroll: true});
    }

    for (const event of ["focusin", "keyup", "pointerup", "submit"]) {
      box.addEventListener(event, e => e.stopPropagation());
    }
    box.addEventListener("pointerdown", e => {
      e.stopPropagation();
      backdrop = e.target === box;
    });
    box.addEventListener("click", e => {
      e.stopPropagation();
      const button = e.target.closest("button");
      if (backdrop && e.target === box) return box.close();
      if (!button) return;
      if (button.dataset.mathMode) return switchMode(button.dataset.mathMode);
      switch (button.dataset.mathAction) {
        case "close": box.close(); break;
        case "copy": void copyResult(); break;
        case "clear":
          panel.querySelectorAll("input").forEach(el => { el.value = ""; });
          refresh();
          panel.querySelector("input").focus();
          break;
        case "swap": {
          const a = control("from"), b = control("to");
          [a.value, b.value] = [b.value, a.value];
          refresh();
          break;
        }
      }
    });
    for (const event of ["input", "change"]) {
      box.addEventListener(event, e => {
        e.stopPropagation();
        if (!e.target.dataset.mathField) return;
        if (e.target.dataset.mathField === "kind") resetUnits();
        refresh();
      });
    }
    // Single-line text inputs otherwise silently turn a pasted column such as "1\n2" into "12".
    function guardColumn(e) {
      e.stopPropagation();
      const pasted = (e.clipboardData || e.dataTransfer)?.getData("text/plain").trim();
      if (!e.target.matches("input") || !pasted || !/[\r\n]/.test(pasted)) return;
      e.preventDefault();
      e.target.value = pasted.replace(/[\r\n]+/g, " ");
      refresh();
      e.target.setAttribute("aria-invalid", "true");
      message.classList.add("math-error");
      message.textContent = "一次只能粘贴一个数值。";
    }
    box.addEventListener("paste", guardColumn);
    box.addEventListener("drop", guardColumn);
    box.addEventListener("keydown", e => {
      e.stopPropagation();
      if (e.isComposing) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") e.preventDefault();
      if (e.key === "Escape") {
        e.preventDefault();
        box.close();
      } else if (e.key === "Enter" && e.target.matches("input")) {
        e.preventDefault();
        const fields = Array.from(panel.querySelectorAll("input"));
        (fields[fields.indexOf(e.target) + 1] || find("[aria-invalid]") ||
          fields.find(input => !input.value && input !== control("extra")) ||
          (copy.disabled ? e.target : copy)).focus();
      }
    });
    box.addEventListener("cancel", e => {
      e.stopPropagation();
      e.preventDefault();
      box.close();
    });
    const viewport = window.visualViewport;
    function fit() {
      if (!viewport) return;
      box.style.setProperty("--math-top", viewport.offsetTop + "px");
      box.style.setProperty("--math-height", viewport.height + "px");
      if (text) revealClippedValues();
    }
    box.addEventListener("close", () => {
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
      box.remove();
    }, {once: true});
    switchMode("convert");
    document.body.append(box);
    fit();
    box.showModal();
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
  }

  window.LabMath = Object.freeze({open});
})();
