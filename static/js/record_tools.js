/* Standalone helpers shared by the desktop editor and phone. No storage or DOM access. */
(function (root) {
  function durationMs(text) {
    const line = String(text ?? "").normalize("NFKC").trim();
    const unit = /(\d+(?:\.\d+)?)\s*(小时|分钟|秒钟?|分(?=\s*\d+\s*秒)|hours?|hrs?|h|minutes?|mins?|seconds?|secs?|s)(?![a-z])/gi;
    const matches = Array.from(line.matchAll(unit));
    if (!matches.length || matches.length > 3) return null;
    const before = line.slice(0, matches[0].index).trimEnd();
    const last = matches.at(-1);
    const after = line.slice(last.index + last[0].length).trimStart();
    // Never turn a range, rate, ratio, repeated cycle, or ambiguous sequence into a timer.
    if (/[~至到±<>≥≤≈约\/:：×*+\-–—.]$|(?:至少|最多|不超过|超过|不少于|大于|小于|少于|大约|以上|以下)$|\d\s*x$/i.test(before) ||
        /^(?:[~至到±<>≥≤≈\/:：×*+\-–—]|以上|以下|左右|以内|以外|或|x\s*\d)/i.test(after) ||
        /[a-z\d.]$/i.test(line.slice(0, matches[0].index).replace(/°C$/i, " ")) ||
        /(?:每|重复)\s*\d+\s*(?:次|轮)/.test(line)) return null;
    let seconds = 0, previous = Infinity, pos;
    for (const item of matches) {
      if (pos != null && line.slice(pos, item.index).trim()) return null;
      const factor = /^(?:小时|h)/i.test(item[2]) ? 3600 : /^(?:分|m)/i.test(item[2]) ? 60 : 1;
      const count = Number(item[1]);
      if (factor >= previous || (pos != null && count >= 60) ||
          (item !== last && !Number.isInteger(count))) return null;
      seconds += count * factor;
      previous = factor;
      pos = item.index + item[0].length;
    }
    return seconds >= 1 && seconds <= 86400 && Number.isInteger(seconds) ? seconds * 1000 : null;
  }

  function formatDuration(ms) {
    if (!Number.isInteger(ms) || ms < 1000 || ms > 86400000 || ms % 1000) return "";
    const s = ms / 1000, h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    return [h && h + " 小时", m && m + " 分", s % 60 && s % 60 + " 秒"].filter(Boolean).join(" ");
  }

  function repeatPlan(source, title, date) {
    if (!String(title).trim() || !date) throw Error("请填写标题和日期");
    return {
      kind:source.kind, title:title.trim(), record_date:date, status:"计划中",
      objective:source.objective || "", protocol:source.protocol || "", tags:source.tags || "",
      steps:(source.steps || []).map(step => ({text:step.text, done:false})),
      results_table:{columns:[...(source.results_table?.columns || [])], rows:[]},
      inputs:[], reagents:[], attachments:[], results:"", conclusion:"",
    };
  }

  function parseSteps(text) {
    const steps = String(text).split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
    if (!steps.length) throw Error("请每行粘贴一个步骤");
    if (steps.length > 500) throw Error("一次最多追加 500 个步骤");
    return steps;
  }

  // Excel copies cells as TSV, with double quotes escaped inside quoted fields.
  // A record cell is a single-line input. Reject rather than flatten a multiline value.
  function parseTable(text) {
    const raw = String(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\n$/, "");
    if (!raw.trim()) throw Error("请先在 Excel 里复制单元格，再粘贴到这里");
    if (raw.length > 2_000_000) throw Error("粘贴内容过大，请分批粘贴");
    const rows = [];
    let row = [], value = "", inside = false, closed = false;
    for (let i = 0; i <= raw.length; i++) {
      const ch = i === raw.length ? "\n" : raw[i];
      if (inside) {
        if (ch === '"') {
          if (raw[i + 1] === '"') { value += '"'; i++; }
          else { inside = false; closed = true; }
        } else if (ch === "\n") throw Error(`第 ${rows.length + 1} 行有单元格换行或引号未闭合，请在 Excel 中检查`);
        else value += ch;
      } else if (ch === "\t" || ch === "\n") {
        row.push(value);
        if (row.length > 256) throw Error("结果表一次最多粘贴 256 列");
        value = ""; closed = false;
        if (ch === "\n") {
          if (rows.length && row.length !== rows[0].length) {
            throw Error(`第 ${rows.length + 1} 行有 ${row.length} 列，首行有 ${rows[0].length} 列，请检查列数`);
          }
          rows.push(row);
          if (rows.length > 5001 || rows.length * row.length > 20000 + row.length) throw Error("请缩小粘贴范围，最多 5,000 行或 20,000 个单元格");
          row = [];
        }
      } else if (closed) throw Error(`第 ${rows.length + 1} 行引号后有额外内容，请检查单元格`);
      else if (ch === '"' && !value) inside = true;
      else value += ch;
    }
    return rows;
  }

  function sameColumns(a, b) {
    return a.length === b.length && a.every((value, i) => value.trim() === b[i].trim());
  }

  function mergeTable(current, grid, header, replace) {
    const width = grid[0].length;
    const rows = grid.slice(header ? 1 : 0);
    if (!rows.length) throw Error("没有数据行，如首行为数据请取消勾选「第一行是列名」");
    const existing = !replace && current.rows.length;
    if (existing && current.columns.length !== width) throw Error(`原表有 ${current.columns.length} 列，新数据有 ${width} 列。请检查粘贴范围或选择替换整表`);
    let columns = header ? grid[0].map(name => name.trim()) :
      current.columns.length === width ? current.columns.slice() : grid[0].map((_, i) => `列 ${i + 1}`);
    if (columns.some(name => !name.trim())) throw Error("列名不能为空，请补全列名或取消勾选「第一行是列名」");
    if (existing && !sameColumns(columns, current.columns)) throw Error("列名或顺序与原表不同，请调整列顺序或选择替换整表");
    const merged = existing ? [...current.rows, ...rows] : rows;
    if (merged.length > 5000 || merged.length * width > 20000) throw Error("粘贴后的结果表不能超过 5,000 行或 20,000 个单元格");
    return {columns, rows:merged, added:rows.length};
  }

  root.LabRecordTools = {durationMs, formatDuration, repeatPlan, parseSteps, parseTable, mergeTable, sameColumns};
})(globalThis);
