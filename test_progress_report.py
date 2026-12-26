"""Synthetic SQLite fixtures only. The browser tests use the same in-memory source."""

from datetime import datetime
from io import BytesIO
from unittest.mock import patch
from xml.etree import ElementTree as ET
from zipfile import ZipFile
import base64
import json
import sqlite3
import unittest
import uuid

import daily_board
import progress_report


NOW = datetime(2028, 3, 2, 10)
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def sample_db():
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.executescript("""
        CREATE TABLE projects(id INTEGER PRIMARY KEY,title,deleted_at);
        CREATE TABLE workflows(id INTEGER PRIMARY KEY,project_id, name);
        CREATE TABLE runs(id INTEGER PRIMARY KEY, workflow_id, run_date, title, status, note, calc_json,
                          step TEXT DEFAULT 'rt');
        CREATE TABLE records(id INTEGER PRIMARY KEY, project_id, record_date, title, status,
                             deleted_at, results, conclusion, attachments);
        CREATE TABLE workspace_preferences(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO projects VALUES (1,'冻存流程优化',''), (2,'培养条件对照',NULL),
                                    (3,'已移除的项目','2028-02-29'), (4,'试运行',NULL);
        INSERT INTO workflows VALUES (5,1,'冻存前质检'), (6,3,'已删除'), (7,2,'批次复核');
        INSERT INTO runs(id,workflow_id,run_date,title,status,note,calc_json) VALUES
            (2,5,'2028-02-29','第二批 · 定量登记','已完成','私人备注','私有数值'),
            (4,5,'2028-02-28','第一批 · 定量登记','已完成',NULL,NULL),
            (6,6,'2028-02-28','项目已删除','已完成',NULL,NULL),
            (7,7,'2028-02-28','','已完成',NULL,NULL),
            (8,7,'2028-02-30','错误日期','已完成',NULL,NULL);
        INSERT INTO records VALUES
            (2,1,'2028-03-01','低温转运时间核对','进行中',NULL,'原始结果','内部结论','附件路径'),
            (3,1,'2028-03-02','复温观察','失败需重做','',NULL,NULL,NULL),
            (4,1,'2028-03-05','备份样品清点','计划中','',NULL,NULL,NULL),
            (5,1,'2028-02-29','回收站','已完成','2028-03-01',NULL,NULL,NULL),
            (6,2,'2028-03-02','培养日志整理','进行中','',NULL,NULL,NULL),
            (7,1,'2028-02-25','批次登记','已完成','',NULL,NULL,NULL),
            (8,1,'2028-02-21','设备状态核对','已完成','',NULL,NULL,NULL),
            (9,1,'2028-03-06','下周事项','计划中','',NULL,NULL,NULL),
            (10,1,'','未填日期','进行中','',NULL,NULL,NULL),
            (11,1,'2028-03-01','首轮冻存条件归档','已完成','',NULL,NULL,NULL);
        INSERT INTO workspace_preferences VALUES ('appearance','unrelated');
    """)
    plans = [(1, "2028-03-02", "核对冰箱温度记录", "done", ""),
             (1, "2028-03-02", "整理第二批冻存清单", "done", "私密交接"),
             (1, "2028-03-03", "确认下批转运时间", "open", ""),
             (1, "2028-02-29", "温控记录复核", "open", ""),
             (1, "2028-03-02", "已撤销的安排", "cancelled", ""),
             (None, "2028-03-02", "未关联项目", "open", ""),
             (2, "2028-03-02", "整理对照清单", "open", "未公开备忘")]
    for idx, (pid, day, title, state, handoff) in enumerate(plans, 1):
        with patch.object(daily_board, "uuid4", return_value=uuid.UUID(int=idx << 104)):
            item = daily_board.route(db, "POST", "plan", {
                "date": day, "project_id": pid, "title": title, "handoff": handoff,
                "start": "14:00" if idx % 2 else "09:30", "end": ""})["items"][0]
        if state != "open":
            daily_board.route(db, "POST", "status", {
                "ref": item["ref"], "rev": item["rev"], "state": state})
    db.commit()
    return db


def request(db, body, action="preview", method="POST", service="progress"):
    module = {"progress": progress_report, "daily": daily_board}[service]
    with patch.object(module, "datetime") as clock:
        clock.now.return_value = NOW
        return module.route(db, method, action, body)


def export_request(view, selected):
    return {"project_id": view["project_id"], "period": "custom", "start": view["start"],
            "end": view["end"], "revision": view["revision"], "selected": selected}


class ProgressTests(unittest.TestCase):
    def setUp(self):
        self.db = sample_db()
        self.addCleanup(self.db.close)

    def test_read_only_scope_and_privacy(self):
        self.db.execute("INSERT INTO workspace_preferences VALUES ('daily.v1.open.2028-02-29.bad','{bad json}')")
        self.db.commit()
        self.db.execute("PRAGMA query_only=ON")
        count = self.db.total_changes
        self.db.execute("BEGIN")
        report = request(self.db, None, method="GET")
        raw = json.dumps(report, ensure_ascii=False)
        for hidden in ("已移除", "项目已删除", "错误日期", "私人备注", "私有数值", "原始结果", "内部结论",
                       "附件路径", "回收站", "私密交接", "未关联项目", "未公开备忘", "已撤销", "未填日期"):
            self.assertNotIn(hidden, raw)
        self.assertEqual({r["project_id"] for r in report["items"]}, {1, 2})
        self.assertIn("【培养条件对照】批次复核 · 反转录", raw)
        rows = request(self.db, {"project_id": 1})["items"]
        self.assertEqual({r["project_id"] for r in rows}, {1})
        self.assertEqual(len(rows), 10)
        self.assertEqual(len({r["key"] for r in rows}), 10)
        self.assertEqual([r["status"] for r in rows if r["group"] == "本期进展"], ["已完成"] * 4)
        self.assertCountEqual([r["status"] for r in rows if r["group"] == "待跟进"],
                              ["进行中", "计划中", "失败需重做", "已完成，待交接", "逾期待办", "待办"])
        self.assertEqual(request(self.db, {"project_id": 4})["items"], [])
        self.assertTrue(self.db.in_transaction)
        self.assertEqual(count, self.db.total_changes)

    def test_inclusive_ranges(self):
        for period, start, end in [("week", "2028-02-28", "2028-03-05"),
                                   ("previous", "2028-02-21", "2028-02-27"),
                                   ("last7", "2028-02-25", "2028-03-02")]:
            result = request(self.db, {"period": period})
            self.assertEqual((result["start"], result["end"]), (start, end))
            self.assertTrue(all(start <= r["date"] <= end for r in result["items"]))
            self.assertIn(start, {r["date"] for r in result["items"]})
        single = request(self.db, {"period": "custom", "start": "2028-02-29", "end": "2028-02-29"})
        self.assertEqual(len(single["items"]), 2)
        self.assertEqual(progress_report._range({}, datetime(2027, 1, 3).date()),
                         ("2026-12-28", "2027-01-03"))

    def test_invalid_input_and_actions(self):
        for body in (None, [], {"project_id": True}, {"project_id": "1"}, {"project_id": 3},
                     {"project_id": 999}, {"period": []}, {"period": "custom"},
                     {"period": "custom", "start": "2027-02-29", "end": "2028-02-28"},
                     {"period": "custom", "start": "2028-02-29", "end": "2028-02-28"}):
            with self.subTest(body=body), self.assertRaises(ValueError):
                request(self.db, body)
        for method, action in (("GET", "export"), ("PUT", "preview"), ("POST", "delete")):
            with self.assertRaises(ValueError):
                request(self.db, {}, action, method)

    def test_export_only_reviewed_rows_and_strings(self):
        self.db.execute("UPDATE projects SET title=? WHERE id=1", ("=1+1",))
        self.db.execute("UPDATE records SET title=? WHERE id=2", ("\t@SUM(A1:B3)\n<abc>&",))
        self.db.execute("UPDATE workflows SET name=? WHERE id=5", ("+123",))
        self.db.execute("UPDATE records SET title=? WHERE id=3", ("-5",))
        view = request(self.db, {"project_id": 1})
        self.db.execute("PRAGMA query_only=ON")
        body = export_request(view, ["record:2", "record:3", "run:2"])
        result = request(self.db, body, "export")
        self.assertTrue(result["filename"].endswith(".xlsx"))
        with ZipFile(BytesIO(base64.b64decode(result["xlsx_base64"]))) as book:
            self.assertIsNone(book.testzip())
            for entry in book.namelist():
                xml = ET.fromstring(book.read(entry))
                self.assertIsNone(xml.find(".//" + NS + "f"))
                self.assertNotIn("externalLinks", entry)
            sheet = ET.fromstring(book.read("xl/worksheets/sheet2.xml"))
            self.assertEqual(len(sheet.findall(".//" + NS + "row")), 4)
            self.assertEqual(sheet.find(NS + "autoFilter").get("ref"), "A1:K4")
            values = {"".join(cell.itertext()) for cell in sheet.iter(NS + "c")
                      if cell.get("t") == "inlineStr"}
            self.assertTrue({"=1+1", "@SUM(A1:B3) <abc>&", "-5"} <= values)
            self.assertTrue(any(s.startswith("+123") for s in values))
            self.assertNotIn("首轮冻存条件归档", values)
            self.assertNotIn("培养日志整理", values)

    def test_stale_forged_duplicate_and_empty_selection(self):
        view = request(self.db, {"project_id": 1})
        for keys in ([], [None], "record:2", ["record:2", "record:2"], ["run:7"], ["record:5"]):
            with self.subTest(keys=keys), self.assertRaises(ValueError):
                request(self.db, export_request(view, keys), "export")
        self.db.execute("UPDATE records SET status='已完成' WHERE id=2")
        with self.assertRaisesRegex(ValueError, "刷新"):
            request(self.db, export_request(view, ["record:2"]), "export")


if __name__ == "__main__":
    unittest.main()
