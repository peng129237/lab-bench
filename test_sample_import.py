"""Temporary-notebook tests for sample spreadsheet reading, review and commit."""

import base64
import io
import tempfile
import unittest
import zipfile
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import analysis_xlsx
import options_store
import server


def encoded(blob):
    return base64.b64encode(blob).decode("ascii")


class SampleImportTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="labbench-samples-")
        self.addCleanup(temp.cleanup)
        path = Path(temp.name)
        opened = []
        original = server.connect

        def connect():
            db = original()
            opened.append(db)
            return db

        self.addCleanup(lambda: [db.close() for db in opened])
        for override in (patch.object(server, "DATA", path), patch.object(server, "DB_PATH", path / "test.sqlite"),
                         patch.object(options_store, "OPTIONS_PATH", path / "options.json"),
                         patch.object(server, "connect", connect)):
            override.start()
            self.addCleanup(override.stop)
        server.init_db()
        self.pid = server.dispatch("POST", "/api/projects", {"title": "模拟项目", "project_type": "人群"})["id"]
        self.path = f"/api/projects/{self.pid}"
        self.sequence = 0
        self.group = server.dispatch("POST", self.path + "/groups", {"name": "处理组", "code": "T"})["id"]
        server.dispatch("POST", self.path + "/groups", {"name": "对照组", "code": "C"})
        for name, code in [("血清", "s"), ("血浆", "p")]:
            server.dispatch("POST", self.path + "/materials", {"name": name, "code": code})
        self.box = server.dispatch("POST", "/api/boxes", {"name": "试验盒", "rows": 2, "cols": 3})["id"]

    def call(self, body):
        return server.dispatch("POST", self.path + "/sample-import", body)

    def pending(self, body):
        self.sequence += 1
        preview = self.call({**body, "preview": True})
        self.assertTrue(preview["valid"], preview)
        return {**body, "plan_token": preview["plan_token"], "operation_id": f"manifest-test-{self.sequence}"}

    def state(self):
        return server.dispatch("GET", self.path, {})

    def test_xlsx_sheet_choice_and_row_numbers(self):
        workbook = analysis_xlsx.write_workbook([
            ("说明", [["说明文字"]]),
            ("待入库", [["材料", "体积", "编号", "组别", "单位"], ["血清", 1.5, "001", "T", "mL"], [],
                        ["p", 5, "002", "对照组", "μL"]]),
        ])
        body = {"xlsx_base64": encoded(workbook)}
        sample = self.call({**body, "read": True})
        self.assertIsNone(sample["table"])
        self.assertEqual(sample["sheets"], ["说明", "待入库"])
        with self.assertRaisesRegex(ValueError, "请选择"):
            self.call({**body, "preview": True})
        with self.assertRaisesRegex(ValueError, "不存在"):
            self.call({**body, "read": True, "sheet": "不存在"})
        raw = self.call({**body, "sheet": "待入库", "read": True})
        body = {"table": raw["table"]}
        preview = self.call({**body, "preview": True})
        self.assertEqual([r["line"] for r in preview["rows"]], [2, 4])
        self.assertEqual([r["lot_code"] for r in preview["rows"]], ["001s", "002p"])
        self.assertEqual(self.state()["samples"], [])
        self.call(self.pending(body))
        data = self.state()
        self.assertEqual({row["code"] for row in data["samples"]}, {"001", "002"})
        self.assertEqual({row["lot_code"]: row["remaining_ul"] for row in data["lots"]}, {"001s": 1500, "002p": 5})

    def test_rejects_bad_workbooks_and_cached_formulas(self):
        original = analysis_xlsx.write_workbook([("样本", [["编号", "分组", "材料", "量"], ["A", "T", "s", 5]])])
        for payload in (b"not XLSX", b""):
            with self.assertRaises(ValueError):
                self.call({"read": True, "xlsx_base64": encoded(payload)})
        output = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(original)) as source, zipfile.ZipFile(output, "w") as target:
            for entry in source.namelist():
                raw = source.read(entry).replace(b"<v>5</v>", b"<f>2+3</f><v>5</v>")
                target.writestr(entry, raw)
        with self.assertRaisesRegex(ValueError, "D2"):
            self.call({"read": True, "xlsx_base64": encoded(output.getvalue())})
        self.assertEqual(self.state()["lots"], [])

    def test_text_encodings_and_headerless_paste(self):
        text = "编号,分组,材料短码,量,单位\r\nT1,T,p,1,份"
        for codec in ("utf-8-sig", "gb18030", "utf-16"):
            table = self.call({"read": True, "csv_base64": encoded(text.encode(codec))})["table"]
            self.assertEqual(table[1], ["T1", "T", "p", "1", "份"])
        body = {"csv": "T2\tT\ts\t230\nT2\t处理组\tp\t3\tmL\tS-01\n"}
        preview = self.call({**body, "preview": True})
        self.assertFalse(preview["header"])
        self.assertEqual(preview["new_samples"], 1)
        self.assertTrue(preview["rows"][0]["default_unit"])
        self.assertEqual(preview["rows"][0]["profile"]["subject_id"], "S-01")
        self.call(self.pending(body))
        self.assertEqual(len(self.state()["lots"]), 2)
        self.assertEqual(self.state()["samples"][0]["subject_id"], "S-01")

    def test_unmapped_and_duplicate_columns_require_explicit_resolution(self):
        body = {"csv": "自定义名称,分组,材料,体积,体积\nT1,T,s,20,30"}
        preview = self.call({**body, "preview": True})
        self.assertFalse(preview["valid"])
        self.assertTrue(any("重复对应" in error for error in preview["errors"]))
        self.assertTrue(any("未识别" in error for error in preview["errors"]))
        body["columns"] = ["code", "group", "material", "-", "amount"]
        self.call(self.pending(body))
        self.assertEqual(self.state()["lots"][0]["volume_ul"], 30)

    def test_two_columns_and_shared_defaults_only_fill_missing_cells(self):
        source = {"csv": "A1\t0.2\nA2\t0.4"}
        initial = self.call({**source, "preview": True})
        self.assertTrue(initial["need_defaults"])
        self.assertEqual(initial["columns"], ["code", "amount"])
        defaults = {"group": "T", "material": "s", "unit": "mL", "amount": "0.5"}
        self.call(self.pending({**source, "defaults": defaults}))
        self.call(self.pending({"csv": "样本编号\nA3\nA4", "defaults": defaults}))
        self.call(self.pending({"csv": "A5,C,p,10,μL", "defaults": defaults}))
        stored = self.state()
        self.assertEqual({row["lot_code"]: row["volume_ul"] for row in stored["lots"]},
                         {"A1s": 200, "A2s": 400, "A3s": 500, "A4s": 500, "A5p": 10})
        self.assertNotEqual(next(s for s in stored["samples"] if s["code"] == "A5")["group_id"], self.group)

    def test_same_input_and_duplicate_commits_recheck_destination(self):
        source = {"csv": "B1,T,s,20\nB2,T,s,30", "box_id": self.box}
        pending = self.pending(source)
        before = self.state()
        with self.assertRaises(ValueError):
            self.call({**pending, "box_start": "B2"})
        self.assertEqual(self.state()["lots"], before["lots"])
        self.call(pending)
        with self.assertRaises(ValueError):
            self.call({**pending, "operation_id": "another-task-55"})
        self.assertEqual(len(self.state()["samples"]), 2)

    def test_invalid_rows_block_whole_import_and_identify_conflicts(self):
        text = ("编号,分组,材料短码,量,单位,个体编号\n"
                "T1,T,s,20,μL,001\nT1,T,血清,0,μL,001\nT1,C,p,50,mL,002\n"
                "T 2,T,错误,NaN,杯,\nT3,X,s,1e999,mL,\nt1,T,p,3,μL,")
        preview = self.call({"csv": text, "preview": True})
        self.assertFalse(preview["valid"])
        rows = preview["rows"]
        for row in rows:
            self.assertTrue(row["errors"], row)
        self.assertIn("第 3 行", str(rows[0]["errors"]))
        self.assertIn("第 2 行", str(rows[1]["errors"]))
        self.assertIn("个体编号", str(rows[2]["errors"]))
        self.assertIn("单位", str(rows[3]["errors"]))
        self.assertIn("有限数字", str(rows[4]["errors"]))
        with self.assertRaises(ValueError):
            self.call({"csv": text})
        self.assertEqual(self.state()["samples"], [])
        self.assertEqual(self.state()["lots"], [])

    def test_legacy_csv_dedup_and_controlled_append(self):
        original = {"csv": "编号,分组,材料短码,量,个体编号\nT1,T,s,20,X1"}
        self.call(original)
        with self.assertRaisesRegex(ValueError, "已有"):
            self.call(original)
        append = {**original, "allow_existing": True}
        with self.assertRaisesRegex(ValueError, "预览"):
            self.call(append)
        self.call(self.pending(append))
        self.assertEqual({r["lot_code"] for r in self.state()["lots"]}, {"T1s", "T1s-2"})
        for row in ("T1,C,p,20,X1", "T1,T,p,20,X2", "t1,T,p,20,X1"):
            preview = self.call({"csv": original["csv"].split("\n")[0] + "\n" + row, "preview": True})
            self.assertFalse(preview["valid"])
        self.call(self.pending({"csv": "T1,T,p,5"}))
        self.assertEqual(len(self.state()["samples"]), 1)

    def test_box_plan_optimistic_lock_and_idempotent_retry(self):
        initial = {"csv": "A,T,s,100", "box_id": self.box, "box_start": "a02"}
        with self.assertRaisesRegex(ValueError, "预览"):
            self.call(initial)
        expected = self.pending({"csv": "B,T,s,100\nC,T,p,20", "box_id": self.box})
        first = self.call(self.pending(initial))
        self.assertEqual(first["placed"][0]["box_pos"], "A2")
        with self.assertRaisesRegex(ValueError, "已变化"):
            self.call(expected)
        self.assertEqual(len(self.state()["lots"]), 1)
        occupied = self.call({"csv": "D,T,p,1", "preview": True, "box_id": self.box, "box_start": "A2"})
        self.assertFalse(occupied["valid"])
        self.assertIn("已占用", str(occupied["errors"]))
        payload = self.pending({"csv": "B,T,s,100\nC,T,p,20", "box_id": self.box})
        created = self.call(payload)
        self.assertEqual([row["box_pos"] for row in created["placed"]], ["A1", "A3"])
        self.assertEqual(created, self.call(payload))
        with self.assertRaisesRegex(ValueError, "其他内容"):
            self.call({**payload, "csv": "D,T,s,8"})
        self.assertEqual(len(self.state()["lots"]), 3)

    def test_rejects_changed_rows_groups_and_trashed_project(self):
        pending = self.pending({"csv": "A,T,s,20"})
        with self.assertRaisesRegex(ValueError, "已变化"):
            self.call({**pending, "csv": "A,T,s,21"})
        server.dispatch("PUT", f"/api/groups/{self.group}", {"name": "改名"})
        with self.assertRaisesRegex(ValueError, "已变化"):
            self.call(pending)
        server.dispatch("POST", self.path + "/groups", {"name": "另一组", "code": "T"})
        ambiguous = self.call({"csv": "A,T,s,20", "preview": True})
        self.assertIn("匹配到多项", str(ambiguous["rows"][0]["errors"]))
        server.dispatch("DELETE", self.path, {})
        with self.assertRaisesRegex(ValueError, "实验项目"):
            self.call(pending)

    def test_placement_failure_rolls_back_all_rows_and_operation(self):
        pending = self.pending({"csv": "A,T,s,20\nB,C,p,30", "box_id": self.box})
        with patch("storage_service.place_lots", return_value={"placed": []}):
            with self.assertRaisesRegex(ValueError, "孔位"):
                self.call(pending)
        self.assertEqual(self.state()["samples"], [])
        with closing(server.connect()) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM workspace_operations").fetchone()[0], 0)
        self.assertEqual(self.call(pending)["count"], 2)

    def test_codes_and_field_lengths_are_bounded(self):
        for bad in ({"csv": ""}, {"csv": "A,T,s,\"unterminated"}, {"table": [["x"] * 100]},
                    {"table": [["x"]] * 5002}, {"csv": "A,T,s,\"20\n30\""},
                    {"table": [["A", "T", "s", "10", "\ufffd"]]}, {"csv": "A,T,s,1", "table": []}):
            with self.assertRaises(ValueError):
                self.call({**bad, "preview": True})
