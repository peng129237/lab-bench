"""Regression coverage for layout privacy, reloading and full 96-well Excel files."""
import base64
import json
import unittest

import analysis_xlsx
import calc
import server
import test_records


class LayoutTemplates(unittest.TestCase):
    setUp = test_records.RecordTests.setUp
    tearDown = test_records.RecordTests.tearDown
    root = "/api/assays/templates/"

    def test_scope_reload_remove_and_minimal_data(self):
        path = self.root + "elisa"
        source = {"type": "plate96", "signal": "private", "rawFile": {"contents": "private"}, "wells": {
            "A1": {"role": "standard", "concentration": 0, "signal": 0.9, "lot_id": 122},
            "A2": {"role": "sample", "label": "private", "lot_id": 1, "dilution": 3},
            "A3": {"role": "qc", "sample": "private"}, "H12": {"role": "blank"},
        }}
        saved = server.dispatch("POST", path, {"name": "A · 标准", "layout": source})
        self.assertEqual(saved["layout"]["wells"], {
            "A1": {"role": "standard", "concentration": 0},
            "A3": {"role": "qc"}, "H12": {"role": "blank"},
        })
        self.assertNotIn("private", json.dumps(saved))
        self.assertNotIn("signal", json.dumps(saved))
        self.assertEqual(server.dispatch("GET", path, {}), [saved])
        self.assertEqual(server.dispatch("GET", self.root + "bca", {}), [])
        with self.assertRaises(ValueError):
            server.dispatch("POST", path, {"name": "ａ · 标准", "layout": source})
        with self.assertRaises(ValueError):
            server.dispatch("DELETE", self.root + "bca/" + saved["id"], {})
        self.assertEqual(server.dispatch("GET", path, {}), [saved])
        server.dispatch("DELETE", path + "/" + saved["id"], {})
        self.assertEqual(server.dispatch("GET", path, {}), [])

    def test_layout_coordinates_and_concentrations_checked_on_server(self):
        for kind, layout in (
            ("qpcr", {"type": "plate96"}),
            ("wb", {"type": "plate96"}),
            ("bca", {"type": "strip8", "strips": 1.5}),
            ("elisa", {"type": "strip8", "strips": 2, "wells": {"A3": {"role": "qc"}}}),
            ("cell_culture", {"type": "plate6", "wells": {"C1": {"role": "blank"}}}),
            ("bca", {"type": "plate96", "wells": {"H13": {"role": "sample"}}}),
            ("bca", {"type": "plate96", "wells": {"A1": {"role": "standard", "concentration": -1}}}),
            ("bca", {"type": "plate96", "wells": {"A1": {"role": "standard", "concentration": True}}}),
            ("bca", {"type": "plate96", "wells": {"A1": {"role": "standard", "concentration": float("nan")}}}),
        ):
            with self.subTest(kind=kind, layout=layout), self.assertRaises(ValueError):
                server.dispatch("POST", self.root + kind, {"name": "无效模板", "layout": layout})
        for kind, plate in (("wb", "lanes"), ("cell_culture", "plate6"), ("bca", "strip8")):
            source = {"type": plate, "wells": {"A1": {"role": "marker" if kind == "wb" else "qc"}}}
            saved = server.dispatch("POST", self.root + kind, {"name": "本地模板", "layout": source})
            self.assertEqual(saved["layout"]["type"], plate)
            self.assertEqual(server.dispatch("GET", self.root + kind, {}), [saved])


class ExcelBoundaries(unittest.TestCase):
    def test_matrix_zero_and_explicit_coordinates(self):
        parse = server.assay_service.parse_signal_table
        plain = [[0] * 12, [""] * 12] + [[1] * 12 for _ in range(6)]
        signals = parse(plain)["signals"]
        self.assertEqual(signals[0], {"well": "A1", "signal": 0})
        self.assertEqual(signals[12], {"well": "C1", "signal": 1})
        labelled = parse([["", "3", "7"], ["B", "0", "1"]])["signals"]
        self.assertEqual([row["well"] for row in labelled], ["B3", "B7"])
        for invalid in ([["A", "1", "?", "2"]], [["A1", "1"], ["A01", "2"]],
                        [["B1", "0"], ["B2", "1"], ["B3", "invalid"]]):
            with self.assertRaises(ValueError):
                parse(invalid)

    def test_blank_time_column_is_not_a_complete_series(self):
        parsed = server.dispatch("POST", "/api/assays/parse-table", {
            "csv": "个体,分组,0,15,30\nT1,T,0,1,\nC1,C,0,2,\n",
        })
        self.assertEqual(parsed["times"], [0, 15, 30])
        result = server.dispatch("POST", "/api/assays/animal", {
            "rows": parsed["rows"], "planned_times": parsed["times"],
        })
        self.assertTrue(all(row["status"] == "时间点不全" and row["auc"] is None for row in result["auc"]))
        with self.assertRaisesRegex(ValueError, "重复"):
            server.dispatch("POST", "/api/assays/animal", {"rows": parsed["rows"], "planned_times": [0, "0.0"]})

    def test_two_column_plate_keeps_last_well_and_zero(self):
        rows = [["孔号", "信号"]] + [[chr(65 + i // 12) + str(i % 12 + 1), i] for i in range(96)]
        book = analysis_xlsx.write_workbook([("读数", rows)])
        parsed = server.dispatch("POST", "/api/assays/parse-table", {"xlsx_base64": base64.b64encode(book).decode()})
        self.assertEqual(len(parsed["signals"]), 96)
        self.assertEqual(parsed["signals"][0], {"well": "A1", "signal": 0})
        self.assertEqual(parsed["signals"][-1], {"well": "H12", "signal": 95})

    def test_oversize_sheet_rejected_instead_of_silently_clipped(self):
        rows = [["孔号", "信号"], ["A1", 0], ["A2", 1] + [""] * 126 + ["越界数据"]]
        book = analysis_xlsx.write_workbook([("读数", rows)])
        with self.assertRaisesRegex(ValueError, "超过"):
            server.dispatch("POST", "/api/assays/parse-table", {"xlsx_base64": base64.b64encode(book).decode()})
        self.assertNotIn("error", calc._xlsx_rows(book)[0])
        self.assertIn("error", calc._xlsx_rows(book, strict_bounds=True)[0])
