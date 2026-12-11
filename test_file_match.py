"""同日多板文件匹配。直接执行 static/js/file_match.js，避免和界面各写一套规则。"""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parent
JS_PATH = ROOT / "static" / "js" / "file_match.js"
MARKER = "FILE_MATCH_RESULT "
HARNESS = r"""
window.__results = [];
function check(name, ok, detail) {
  window.__results.push({ name: name, ok: !!ok, detail: detail || "" });
}
function pendingReason(items, needle) {
  return items.length && items.every(function (item) { return item.reason.indexOf(needle) !== -1; });
}
try {
  var sameDayPlates = [
    { id: 1, title: "孔板 1", run_date: "2026-12-02", genes: ["GAPDH"] },
    { id: 2, title: "孔板 2", run_date: "2026-12-02", genes: ["GAPDH"] }
  ];
  var sameDay = FileMatch.matchFilesToPlates([
    { name: "QuantStudio_2026-12-02.csv", content: "a" },
    { name: "20261202_results.csv", content: "b" }
  ], sameDayPlates, {});
  check("同日两板都不自动分配", !sameDay.assigned[1] && !sameDay.assigned[2]);
  check("同日两文件都进入待指定", sameDay.unmatched.length === 2 && pendingReason(sameDay.unmatched, "同分并列"));
  check("并列原因带上候选孔板", sameDay.unmatched.every(function (item) { return item.candidates.length === 2; }));

  var occupied = FileMatch.matchFilesToPlates(
    [{ name: "孔板 1.csv", content: "new" }],
    [{ id: 1, title: "孔板 1", run_date: "2026-12-02", genes: ["Actb"] }],
    { 1: "old.csv" }
  );
  check("已有文件不被静默覆盖", !occupied.assigned[1] && occupied.unmatched.length === 1);
  check("已有文件提示写明旧文件名", occupied.unmatched[0] && occupied.unmatched[0].reason.indexOf("old.csv") !== -1 && occupied.unmatched[0].reason.indexOf("已有文件") !== -1);

  var clear = FileMatch.matchFilesToPlates([
    { name: "20261202_孔板1_Tnf.csv" },
    { name: "plate2_Il6_2026-12-02.csv" }
  ], [
    { id: 1, title: "孔板 1", run_date: "2026-12-02", genes: ["Gapdh", "Tnf"] },
    { id: 2, title: "孔板 2", run_date: "2026-12-02", genes: ["Gapdh", "Il6"] }
  ], {});
  check("标题和序号能一对一", clear.unmatched.length === 0 && clear.assigned[1] && clear.assigned[1].name.indexOf("孔板1") !== -1 && clear.assigned[2] && clear.assigned[2].name.indexOf("plate2") !== -1);

  var tied = FileMatch.matchFilesToPlates(
    [{ name: "实验1_a.csv" }, { name: "实验1_b.csv" }],
    [{ id: 3, title: "实验1", run_date: "2026-12-01", genes: [] }],
    {}
  );
  check("同分争抢同一板全部拦截", !tied.assigned[3] && tied.unmatched.length === 2 && pendingReason(tied.unmatched, "请手动确认"));

  var winner = FileMatch.matchFilesToPlates(
    [{ name: "实验1.csv" }, { name: "2026-12-01.csv" }],
    [{ id: 3, title: "实验1", run_date: "2026-12-01", genes: [] }],
    {}
  );
  check("高分胜出低分待指定", winner.assigned[3] && winner.assigned[3].name === "实验1.csv" && winner.unmatched.length === 1 && winner.unmatched[0].reason.indexOf("更高匹配") !== -1);

  var alone = FileMatch.matchFilesToPlates(
    [{ name: "export.csv" }],
    [{ id: 7, title: "上午", run_date: "2026-01-05", genes: [] }],
    {}
  );
  check("仅一块空板且只有一个文件时自动绑定", alone.assigned[7] && alone.assigned[7].name === "export.csv" && alone.unmatched.length === 0);

  var crowded = FileMatch.matchFilesToPlates(
    [{ name: "a.csv" }, { name: "b.csv" }],
    [{ id: 7, title: "上午", run_date: "2026-01-05", genes: [] }],
    {}
  );
  check("单板多文件不盲绑", !crowded.assigned[7] && crowded.unmatched.length === 2);

  check("序号 1 不误伤 12", FileMatch.scoreFileForPlate("plate12.csv", { id: 1, title: "板1", run_date: "" }, [{ id: 1, title: "板1" }]) < 6);
  check("序号 12 能识别 plate12", FileMatch.scoreFileForPlate("plate12.csv", { id: 1, title: "板12", run_date: "" }, [{ id: 1, title: "板12" }]) >= 6);
  check("日期里的 1 不算板号", FileMatch.scoreFileForPlate("20261201.csv", { id: 1, title: "板1", run_date: "2026-12-01" }, [{ id: 1, title: "板1" }]) === 3);
} catch (error) {
  check("脚本异常", false, String(error && error.stack || error));
}
var packed = JSON.stringify(window.__results);
document.documentElement.setAttribute("data-result", packed);
document.title = "FILE_MATCH_RESULT " + packed;
"""


def browser_path():
    candidates = [
        shutil.which("msedge"),
        shutil.which("chrome"),
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ]
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return candidate
    return ""


class FileMatchTests(unittest.TestCase):
    def test_script_exports_required_rules(self):
        source = JS_PATH.read_text(encoding="utf-8")
        for token in (
            "function matchFilesToPlates",
            "function scoreFileForPlate",
            "与多块孔板同分并列",
            "已有文件",
            "多份文件同时匹配同一孔板",
            "目标孔板已被更高匹配文件占用",
            "未找到匹配孔板",
        ):
            self.assertIn(token, source)

    def test_same_day_ties_existing_files_and_unique_titles(self):
        browser = browser_path()
        if not browser:
            self.fail("没有找到 Edge 或 Chrome，无法执行 file_match.js")
        profile = tempfile.TemporaryDirectory(prefix="lab-bench-match-")
        page = Path(profile.name) / "run.html"
        page.write_text(
            "<!DOCTYPE html><meta charset=\"utf-8\"><title>pending</title><body><script>\n"
            + JS_PATH.read_text(encoding="utf-8")
            + "\n</script><script>\n"
            + HARNESS
            + "\n</script></body>",
            encoding="utf-8",
        )
        try:
            completed = subprocess.run(
                [
                    browser,
                    "--headless=new",
                    "--disable-gpu",
                    "--no-first-run",
                    "--disable-extensions",
                    f"--user-data-dir={Path(profile.name) / 'profile'}",
                    "--dump-dom",
                    page.as_uri(),
                ],
                check=False,
                capture_output=True,
                timeout=40,
            )
        finally:
            try:
                profile.cleanup()
            except OSError:
                pass
        output = completed.stdout.decode("utf-8", "replace")
        title = ""
        for line in output.splitlines():
            if "<title>" in line:
                title = line
                break
        start = title.find(MARKER)
        end = title.rfind("</title>")
        self.assertGreater(start, 0, output[-800:])
        payload = title[start + len(MARKER): end if end > start else None].strip()
        results = json.loads(payload)
        failed = [item for item in results if not item["ok"]]
        self.assertFalse(failed, failed)


if __name__ == "__main__":
    unittest.main()
