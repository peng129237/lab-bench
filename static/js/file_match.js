/* 孔板文件匹配。纯函数，供 qPCR / ELISA / BCA 批量导入共用。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.FileMatch = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var TIE_REASON = "与多块孔板同分并列（如同一天多板），请手动指定";
  var SAME_PLATE_REASON = "多份文件同时匹配同一孔板，请手动确认";
  var LOSER_REASON = "目标孔板已被更高匹配文件占用";
  var NONE_REASON = "未找到匹配孔板";

  function fileNameOf(file) {
    if (!file) return "";
    if (typeof file === "string") return file;
    return String(file.name || file.filename || "");
  }

  function stemOf(fileName) {
    return String(fileName || "").replace(/\.[^.\\/]+$/, "").toLowerCase();
  }

  function normalizeKey(value) {
    return String(value || "").toLowerCase().replace(/[\s_\-]+/g, "");
  }

  function stripDates(text) {
    return String(text || "")
      .replace(/\d{4}-\d{1,2}-\d{1,2}/g, " ")
      .replace(/(^|[^0-9])\d{8}(?!\d)/g, "$1 ");
  }

  function extractIndexes(title) {
    var text = String(title || "").toLowerCase();
    var found = {};
    var patterns = [
      /(?:板|实验)\s*0*(\d{1,3})(?!\d)/g,
      /(?:^|[^a-z0-9])p\s*0*(\d{1,3})(?!\d)/g,
      /plate\s*0*(\d{1,3})(?!\d)/g,
      /#\s*0*(\d{1,3})(?!\d)/g,
      /(\d{1,3})\s*号/g,
    ];
    patterns.forEach(function (pattern) {
      var match;
      pattern.lastIndex = 0;
      while ((match = pattern.exec(text))) found[String(Number(match[1]))] = true;
    });
    return Object.keys(found);
  }

  function filenameHasIndex(fileStem, index) {
    var n = String(Number(index));
    if (!n || n === "NaN") return false;
    var text = stripDates(String(fileStem || "").toLowerCase());
    var tests = [
      new RegExp("板\\s*0*" + n + "(?!\\d)"),
      new RegExp("(?:^|[^a-z0-9])p\\s*0*" + n + "(?!\\d)"),
      new RegExp("plate\\s*0*" + n + "(?!\\d)"),
      new RegExp("#\\s*0*" + n + "(?!\\d)"),
      new RegExp("(?:^|[\\s_\\-])0*" + n + "(?!\\d)"),
      new RegExp("(?:^|[^0-9])0*" + n + "\\s*号"),
    ];
    return tests.some(function (pattern) { return pattern.test(text); });
  }

  function pushTerm(bag, value) {
    var token = String(value || "").trim().toLowerCase();
    if (token.length >= 2) bag[token] = true;
  }

  function plateTerms(plate) {
    var bag = {};
    (plate.genes || []).forEach(function (gene) { pushTerm(bag, gene); });
    (plate.targets || []).forEach(function (target) { pushTerm(bag, target); });
    (plate.wells || []).forEach(function (well) {
      pushTerm(bag, well && well.gene);
      pushTerm(bag, well && well.target);
    });
    return bag;
  }

  function uniqueTerms(plate, plates) {
    var mine = plateTerms(plate);
    var others = {};
    (plates || []).forEach(function (other) {
      if (String(other.id) === String(plate.id)) return;
      var terms = plateTerms(other);
      Object.keys(terms).forEach(function (term) { others[term] = true; });
    });
    return Object.keys(mine).filter(function (term) { return !others[term]; });
  }

  function stemHasTerm(stem, term) {
    if (!term || term.length < 2) return false;
    if (term.length >= 3) return stem.indexOf(term) !== -1;
    var escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp("(?:^|[^a-z0-9])" + escaped + "(?![a-z0-9])", "i").test(stem);
  }

  function scoreFileForPlate(fileName, plate, plates) {
    var stem = stemOf(fileName);
    var title = String((plate && plate.title) || "").trim();
    var titleKey = title.toLowerCase();
    var date = String((plate && (plate.run_date || plate.date)) || "").slice(0, 10);
    var score = 0;
    if (titleKey.length > 1 && stem.indexOf(titleKey) !== -1) score += 10;
    var normalizedTitle = normalizeKey(title);
    if (normalizedTitle.length > 1 && normalizeKey(stem).indexOf(normalizedTitle) !== -1) score += 8;
    var indexes = extractIndexes(title);
    if (indexes.some(function (index) { return filenameHasIndex(stem, index); })) score += 6;
    var stemLower = stem.toLowerCase();
    if (uniqueTerms(plate || {}, plates || [plate]).some(function (term) { return stemHasTerm(stemLower, term); })) score += 4;
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && (stem.indexOf(date) !== -1 || stem.indexOf(date.replace(/-/g, "")) !== -1)) score += 3;
    return score;
  }

  function readExisting(existing) {
    var map = {};
    if (!existing) return map;
    if (typeof existing.forEach === "function" && typeof existing.get === "function") {
      existing.forEach(function (value, key) { map[String(key)] = labelOf(value); });
      return map;
    }
    if (typeof existing.forEach === "function" && typeof existing.has === "function") {
      existing.forEach(function (id) { map[String(id)] = "已有文件"; });
      return map;
    }
    if (Object.prototype.toString.call(existing) === "[object Array]") {
      existing.forEach(function (id) { map[String(id)] = "已有文件"; });
      return map;
    }
    if (typeof existing === "object") {
      Object.keys(existing).forEach(function (key) { map[String(key)] = labelOf(existing[key]); });
    }
    return map;
  }

  function labelOf(value) {
    if (typeof value === "string" && value) return value;
    if (value && value.name) return String(value.name);
    return "已有文件";
  }

  function candidate(plate) {
    return { id: plate.id, title: plate.title || "" };
  }

  function pack(file, reason, candidates) {
    var copy = {};
    if (file && typeof file === "object") {
      Object.keys(file).forEach(function (key) { copy[key] = file[key]; });
    }
    copy.name = fileNameOf(file);
    copy.reason = reason;
    copy.candidates = candidates || [];
    return copy;
  }

  function occupiedReason(plate, previous) {
    return "目标孔板「" + (plate.title || plate.id) + "」已有文件「" + (previous || "已有文件") + "」，可点击覆盖或改派其它孔板";
  }

  function matchFilesToPlates(incomingFiles, plates, existingAssignedIds) {
    var files = (incomingFiles || []).slice();
    var board = (plates || []).slice();
    var existing = readExisting(existingAssignedIds);
    var assigned = {};
    var unmatched = [];

    if (board.length === 1 && files.length === 1 && !Object.prototype.hasOwnProperty.call(existing, String(board[0].id))) {
      assigned[board[0].id] = files[0];
      return { assigned: assigned, unmatched: unmatched, matched: 1 };
    }

    var proposals = [];
    files.forEach(function (file) {
      var scored = board.map(function (plate) {
        return { plate: plate, score: scoreFileForPlate(fileNameOf(file), plate, board) };
      });
      var maxScore = scored.reduce(function (best, item) { return Math.max(best, item.score); }, 0);
      if (!maxScore) {
        unmatched.push(pack(file, NONE_REASON, []));
        return;
      }
      var top = scored.filter(function (item) { return item.score === maxScore; });
      if (top.length >= 2) {
        unmatched.push(pack(file, TIE_REASON, top.map(function (item) { return candidate(item.plate); })));
        return;
      }
      proposals.push({ file: file, plate: top[0].plate, score: maxScore });
    });

    var groups = {};
    proposals.forEach(function (item) {
      var key = String(item.plate.id);
      if (!groups[key]) groups[key] = [];
      groups[key].push(item);
    });
    Object.keys(groups).forEach(function (key) {
      var group = groups[key];
      var plate = group[0].plate;
      if (Object.prototype.hasOwnProperty.call(existing, key)) {
        group.forEach(function (item) {
          unmatched.push(pack(item.file, occupiedReason(plate, existing[key]), [candidate(plate)]));
        });
        return;
      }
      var best = group.reduce(function (max, item) { return Math.max(max, item.score); }, 0);
      var winners = group.filter(function (item) { return item.score === best; });
      if (winners.length !== 1) {
        group.forEach(function (item) {
          unmatched.push(pack(item.file, SAME_PLATE_REASON, [candidate(plate)]));
        });
        return;
      }
      assigned[plate.id] = winners[0].file;
      group.forEach(function (item) {
        if (item !== winners[0]) unmatched.push(pack(item.file, LOSER_REASON, [candidate(plate)]));
      });
    });
    return { assigned: assigned, unmatched: unmatched, matched: Object.keys(assigned).length };
  }

  return {
    scoreFileForPlate: scoreFileForPlate,
    matchFilesToPlates: matchFilesToPlates,
    reasons: {
      tie: TIE_REASON,
      samePlate: SAME_PLATE_REASON,
      loser: LOSER_REASON,
      none: NONE_REASON,
    },
  };
});
