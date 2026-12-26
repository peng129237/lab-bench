"""qPCR result preflight and durable analysis drafts, using only synthetic exports."""

import base64
import copy
import io
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import analysis_xlsx
import calc
import server
from test_cq_qc import make_xlsx, HEADERS, GOOD_VALUES


def upload(name, data):
    return {"filename": name, "content_base64": base64.b64encode(data).decode("ascii")}


def inspect_file(name, data):
    return server.dispatch("POST", "/api/qpcr/inspect", upload(name, data))["tables"]


class ResultPreflightTests(unittest.TestCase):
    def test_shared_xlsx_guards_are_opt_in_and_reference_the_bad_cell(self):
        formula = '<row r="4"><c r="D4"><f>1+1</f><v>2</v></c></row>'
        data = make_xlsx(HEADERS + formula, HEADERS + GOOD_VALUES)
        calc.check_xlsx(data)
        unchecked = calc._xlsx_rows(data)
        self.assertEqual(unchecked[0]["rows"][3][3], "2")
        checked = calc._xlsx_rows(data, reject_formulas=True)
        self.assertIn("sheet-0!D4", checked[0]["error"])
        self.assertIn("sheet-1!B3", checked[1]["error"])
        empty = io.BytesIO()
        with zipfile.ZipFile(empty, "w"):
            pass
        with self.assertRaisesRegex(ValueError, "缺少"):
            calc.check_xlsx(empty.getvalue())

    def test_multi_sheet_workbook_keeps_table_names_and_handles_ct_aliases(self):
        data = analysis_xlsx.write_workbook([
            ("导出信息", [["仪器", "示例"]]),
            ("孔板 1", [["Well", "Well Position", "Sample Name", "Target Name", "CT"],
                       [1, "A01", "S01", "REF", 21.3], [2, "A02", "S01", "REF", "Undetermined"]]),
            ("孔板 2", [["孔位", "样本名", "靶标", "Cq 值"], ["B1", "S02", "G", 25.9]]),
        ])
        with patch.object(server, "connect", side_effect=AssertionError("预检不应访问台账")):
            tables = inspect_file("results.XLSX", data)
        self.assertEqual([t["sheet"] for t in tables], ["孔板 1", "孔板 2"])
        self.assertEqual([p["cq"] for p in tables[0]["points"]], [21.3, None])
        first = tables[0]["points"][0]
        self.assertEqual((first["row"], first["col"], first["sample_hint"], first["target_hint"]),
                         ("A", 1, "S01", "REF"))
        self.assertEqual(tables[1]["points"][0]["target_hint"], "G")
        self.assertEqual(calc.parse_cq_file("old.xlsx", data)["sheet"], "孔板 1")

    def test_same_name_single_sheet_exports_keep_sheet_and_label_punctuation(self):
        rows = [["Well", "Cq", "Sample", "Target Name"],
                ["A01", 20, "A1-1", "G-1"], ["A02", 21, "A1.2", "G_1"]]
        for sheet in ("Plate1", "Plate2"):
            with self.subTest(sheet=sheet):
                table, = inspect_file("Results.xlsx", analysis_xlsx.write_workbook([(sheet, rows)]))
                self.assertEqual(table["sheet"], sheet)
                self.assertEqual([(p["sample_hint"], p["target_hint"]) for p in table["points"]],
                                 [("A1-1", "G-1"), ("A1.2", "G_1")])

    def test_duplicate_or_unsupported_wells_do_not_silently_replace_points(self):
        data = analysis_xlsx.write_workbook([
            ("repeat", [["Well", "Ct"], ["A1", 20], ["A01", 22]]),
            ("oversize", [["Well", "Ct"], ["A1", 20], ["A13", 22], ["I3", 24]]),
            ("valid", [["Well", "Ct"], ["H12", 20]]),
        ])
        tables = inspect_file("plates.xlsx", data)
        self.assertIn("重复", tables[0]["error"])
        self.assertIn("A13", tables[1]["error"])
        self.assertEqual(tables[2]["points"][0]["col"], 12)

    def test_tsv_encoding_and_well_id_fallback(self):
        tsv = "Well\tWell ID\tCq\nA1\t1\tN/A\nB2\t2\t0\n"
        table, = inspect_file("结果.tsv", tsv.encode("utf-16"))
        self.assertEqual([p["cq"] for p in table["points"]], [None, 0])
        self.assertEqual(table["points"][0]["cq_raw"], "N/A")

    def test_pasted_tsv_and_excel_are_identical_at_preflight(self):
        data = [["Well", "Cq", "Sample", "Target Name"], ["A01", "24.50", "T1", "G1"],
                ["B02", "Undetermined", "C1", "G2"]]
        text = "\r\n".join("\t".join(row) for row in data)
        with patch.object(server, "connect", side_effect=AssertionError("预检不应访问台账")):
            pasted, = inspect_file("粘贴 01.tsv", text.encode("utf-8"))
            excel, = inspect_file("results.xlsx", analysis_xlsx.write_workbook([("Results", data)]))
            duplicate, = inspect_file("粘贴 02.tsv", (text + "\r\nA1\t22.6").encode("utf-8"))
        self.assertEqual(pasted["points"], excel["points"])
        self.assertIn("重复", duplicate["error"])

    def test_malformed_and_out_of_bounds_sheets_are_isolated(self):
        far = '<row r="2049"><c r="A2049"><v>22</v></c></row>'
        data = make_xlsx(HEADERS + GOOD_VALUES + far, HEADERS + GOOD_VALUES)
        first, second = inspect_file("results.xlsx", data)
        self.assertIn("A2049", first["error"])
        self.assertEqual(len(second["points"]), 2)

    def test_reject_invalid_inputs(self):
        for name, data in (("empty.csv", b""), ("legacy.xls", b"x"), ("~$export.xlsx", b"x"),
                           ("report.csv", b"column1,column2"), ("broken.xlsx", b"not an xlsx")):
            with self.subTest(name=name), self.assertRaises(ValueError):
                inspect_file(name, data)
        for encoded in ("#bad#", "A" * 10_666_672):
            with self.assertRaises(ValueError):
                server.dispatch("POST", "/api/qpcr/inspect", {"filename": "file.csv", "content_base64": encoded})


class AnalysisDraftTests(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        path = Path(temp)
        for target, field, value in (
            (server, "DATA", path), (server, "DB_PATH", path / "lab.sqlite"),
            (server.options_store, "OPTIONS_PATH", path / "options.json"),
        ):
            self.enterContext(patch.object(target, field, value))
        connections = []
        connect = server.connect

        def track():
            connection = connect()
            connections.append(connection)
            return connection

        self.enterContext(patch.object(server, "connect", track))
        self.addCleanup(lambda: [connection.close() for connection in connections])
        self.enterContext(patch.object(server, "analysis_plot", return_value=b"test"))
        server.init_db()
        self.project = server.dispatch("POST", "/api/demo", {})["project_id"]
        self.workflow = self.flow()["id"]
        self.plate = next(r for r in self.flow()["runs"] if r["step"] == "qpcr")
        self.endpoint = f"/api/workflows/{self.workflow}/analysis"
        self.path = self.endpoint + "-draft"
        lines = ["Well,Cq,Sample,Target Name"] + [
            f"{w['row_letter']}{w['col_num']},{20 + i / 20},{w['label']},{w['gene']}"
            for i, w in enumerate(self.plate["wells"])
        ]
        self.csv = "\n".join(lines).encode("utf-8")
        table, = inspect_file("plate.csv", self.csv)
        self.points = table["points"]
        plate_id = self.plate["id"]
        self.data = {
            "workflowId": self.workflow, "editId": None, "plateIds": [plate_id],
            "files": {str(plate_id): {"name": "plate.csv", "points": self.points}},
            "references": ["GAPDH"], "control": "C", "dilution": "10倍", "unmatched": [],
            "title": "复测", "date": "2026-11-04", "note": "操作员标注",
            "excluded": {str(plate_id): "A01"}, "links": {str(plate_id): self.plate["qpcr_revision"]},
        }
        self.body = {
            "title": "复测", "references": ["GAPDH"], "control_group": "C", "dilution": "10倍",
            "plates": [{"run_id": plate_id, "plate_revision": self.plate["qpcr_revision"],
                        "filename": "plate.csv", "points": self.points, "excluded_wells": "A01"}],
        }

    def flow(self):
        return server.dispatch("GET", f"/api/projects/{self.project}", {})["workflows"][0]

    def read(self):
        return server.dispatch("GET", self.path, {})

    def write(self, data, token=None):
        return server.dispatch("PUT", self.path, {"draft": data, "draft_token": token})

    def test_compact_points_match_original_file_analysis_and_preserve_raw_data(self):
        body = copy.deepcopy(self.body)
        del body["plates"][0]["points"]
        body["plates"][0].update(upload("plate.csv", self.csv))
        raw = server.dispatch("POST", self.endpoint, body)
        compact = server.dispatch("POST", self.endpoint, self.body)
        self.assertEqual(compact, raw)
        self.assertEqual(compact["plates"][0]["excluded_wells"], ["A01"])
        self.assertEqual(compact["files"][0]["plate_revision"], self.plate["qpcr_revision"])
        self.assertEqual(compact["files"][0]["points"][0]["cq_raw"], "20.0")

    def test_draft_round_trip_including_pending_rows_with_no_inventory_mutation(self):
        original = self.flow()
        self.data["unmatched"].append({"name": "other.csv", "points": self.points, "target": self.plate["id"]})
        saved = self.write(self.data)
        self.assertEqual(self.read()["draft"], self.data)
        self.assertEqual(self.flow(), original)
        with self.assertRaisesRegex(ValueError, "其他窗口"):
            self.write(None, "stale")
        self.write(None, saved["draft_token"])
        self.assertIsNone(self.read()["draft"])

    def test_stale_or_cross_flow_and_invalid_payloads_never_replace_existing_draft(self):
        token = self.write(self.data)["draft_token"]
        for change in ({"workflowId": self.workflow+1}, {"plateIds": [9999], "links": {"9999": "x"}},
                       {"links": {}}, {"links": {str(self.plate["id"]): "stale"}}, {"raw": "data"},
                       {"unmatched": [{"name": "dup", "points": self.points[:1] * 2}]},
                       {"unmatched": [{"name": "blob", "content": "base64", "points": self.points}]},
                       {"unmatched": [{"name": "wrong", "points": self.points, "target": True}]}):
            with self.subTest(fields=tuple(change)), self.assertRaises(ValueError):
                self.write({**self.data, **change}, token)
        self.assertEqual(self.read()["draft"], self.data)

    def test_save_clears_only_the_associated_version_after_success(self):
        token = self.write(self.data)["draft_token"]
        bad = {**self.body, "analysis_draft_token": token, "save": True, "plates": self.body["plates"] * 2}
        with self.assertRaisesRegex(ValueError, "只能加入一次"):
            server.dispatch("POST", self.endpoint, bad)
        self.assertEqual(self.read()["draft_token"], token)
        server.dispatch("POST", self.endpoint, {**self.body, "save": True})
        self.assertEqual(self.read()["draft_token"], token)
        request = {**self.body, "analysis_draft_token": token, "save": True}
        server.dispatch("POST", self.endpoint, request)
        self.assertIsNone(self.read()["draft"])
        with self.assertRaisesRegex(ValueError, "暂存已变更"):
            server.dispatch("POST", self.endpoint, request)

    def test_plate_edit_blocks_old_staged_points_and_draft_recovery(self):
        token = self.write(self.data)["draft_token"]
        with server.connect() as conn:
            conn.execute("UPDATE plate_wells SET label=? WHERE run_id=?", ("改名", self.plate["id"]))
        self.assertIsNone(self.read()["draft"])
        self.assertIn("修改", self.read()["stale"])
        with self.assertRaisesRegex(ValueError, "孔板设计已更新"):
            server.dispatch("POST", self.endpoint, self.body)
        self.write(None, token)

    def test_changed_source_analysis_blocks_recovery_and_saving_an_old_edit(self):
        run = server.dispatch("POST", self.endpoint, {**self.body, "save": True})
        source = next(r for r in self.flow()["runs"] if r["id"] == run["id"])
        self.data["editId"] = source["id"]
        self.data["links"][str(source["id"])] = source["qpcr_revision"]
        token = self.write(self.data)["draft_token"]
        with server.connect() as conn:
            conn.execute("UPDATE runs SET note='其他窗口' WHERE id=?", (source["id"],))
        self.assertIn("stale", self.read())
        reused = copy.deepcopy(self.body)
        reused["plates"][0].update(source_analysis_id=source["id"],
                                   source_analysis_revision=source["qpcr_revision"])
        with self.assertRaisesRegex(ValueError, "来源分析"):
            server.dispatch("POST", self.endpoint, reused)
        with self.assertRaisesRegex(ValueError, "来源分析"):
            server.dispatch("PUT", f"/api/runs/{source['id']}", {
                **self.body, "analysis_revision": source["qpcr_revision"], "analysis_draft_token": token,
            })

    def test_workflow_deletion_removes_its_draft(self):
        self.write(self.data)
        server.dispatch("DELETE", f"/api/workflows/{self.workflow}", {})
        with server.connect() as conn:
            count, = conn.execute("SELECT COUNT(*) FROM workspace_preferences WHERE key LIKE 'qpcr-analysis:%'").fetchone()
        self.assertEqual(count, 0)


if __name__ == "__main__":
    unittest.main()
