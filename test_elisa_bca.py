"""ELISA / BCA 标曲、配平和 Excel。不经过真实台账。"""

import base64
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import assay_service
import calc_assays
import options_store
import server
import xlsx_assays


class AssayMathTests(unittest.TestCase):
    def test_linear_is_exact_and_quadratic_recovers_curve(self):
        xs = [0, 1, 2, 4, 8]
        ys = [0.05 + 0.2 * value for value in xs]
        fit = calc_assays.linear_fit(xs, ys)
        self.assertAlmostEqual(fit["slope"], 0.2, places=9)
        self.assertAlmostEqual(fit["intercept"], 0.05, places=9)
        self.assertAlmostEqual(fit["r2"], 1, places=9)
        self.assertAlmostEqual(calc_assays.linear_invert(0.45, fit), 2, places=9)
        quad_y = [0.1 + 0.3 * value + 0.02 * value ** 2 for value in xs]
        quad = calc_assays.quadratic_fit(xs, quad_y)
        self.assertGreater(quad["r2"], 0.999999)
        self.assertAlmostEqual(quad["square"], 0.02, places=6)

    def test_four_pl_recovers_known_curve(self):
        fit_true = {"a": 0.08, "b": 1.15, "c": 12, "d": 2.4}
        xs = [0.5, 1, 2, 5, 10, 20, 40, 80]
        ys = calc_assays.four_pl(xs, fit_true["a"], fit_true["b"], fit_true["c"], fit_true["d"]).tolist()
        fitted = calc_assays.fit_4pl(xs, ys)
        self.assertGreater(fitted["r2"], 0.999)
        self.assertAlmostEqual(fitted["c"], 12, delta=0.5)
        back = calc_assays.invert_4pl(calc_assays.four_pl([12], * [fit_true[key] for key in ("a", "b", "c", "d")])[0], fit_true)
        self.assertAlmostEqual(back, 12, places=5)

    def test_blank_cv_flags_and_group_test(self):
        standards = [{"concentration": value, "signal": 0.05 + 0.2 * value} for value in (0, 2, 4, 8)]
        samples = [
            {"sample": "A", "group": "C", "signal": 0.05 + 0.4, "dilution": 2},
            {"sample": "A", "group": "C", "signal": 0.05 + 0.4, "dilution": 2},
            {"sample": "B", "group": "T", "signal": 0.05 + 1.2, "dilution": 1},
            {"sample": "C", "group": "T", "signal": 0.05 + 1.2, "dilution": 1},
        ]
        result = calc_assays.quantify(standards, samples, "linear", blank_signals=[0.05])
        summary = calc_assays.replicate_summary(result["rows"])
        sample_a = next(row for row in summary if row["sample"] == "A")
        self.assertAlmostEqual(sample_a["mean"], 4, places=6)
        self.assertFalse(sample_a["cv_high"])
        high = calc_assays.replicate_summary([
            {"sample": "Z", "group": "C", "concentration": 10, "flag": ""},
            {"sample": "Z", "group": "C", "concentration": 20, "flag": ""},
        ])
        self.assertTrue(high[0]["cv_high"])

    def test_loading_balance_and_workbook(self):
        plan = calc_assays.loading_plan(2, 20, 20, 5)
        self.assertAlmostEqual(plan["protein_ul"], 10)
        self.assertAlmostEqual(plan["buffer_ul"], 4)
        self.assertAlmostEqual(plan["diluent_ul"], 6)
        self.assertFalse(plan["over"])
        self.assertTrue(calc_assays.loading_plan(0.5, 20, 20, 5)["over"])
        blob = xlsx_assays.elisa_workbook({
            "fit": {"model": "linear", "r2": 1},
            "rows": [{"sample": "A", "group": "C", "signal_blanked": 0.4, "concentration": 4, "flag": ""}],
            "summary": [],
            "comparisons": [],
        })
        self.assertTrue(blob.startswith(b"PK"))
        import zipfile
        import io
        with zipfile.ZipFile(io.BytesIO(blob)) as book:
            workbook = book.read("xl/workbook.xml").decode("utf-8")
        self.assertIn("标曲参数", workbook)
        self.assertIn("孔位明细", workbook)
        balance = xlsx_assays.balance_workbook([{"label": "P1", **plan, "concentration": 2}])
        self.assertTrue(balance.startswith(b"PK"))
        self.assertGreater(len(base64.b64encode(balance)), 100)


class AssayRecordTests(unittest.TestCase):
    def test_protein_extract_and_concentration_writeback(self):
        temp = tempfile.TemporaryDirectory(prefix="lab-bench-assay-")
        path = Path(temp.name)
        connections = []
        original = server.connect

        def track_connection():
            connection = original()
            connections.append(connection)
            return connection

        overrides = [
            patch.object(server, "DATA", path),
            patch.object(server, "DB_PATH", path / "lab.sqlite"),
            patch.object(options_store, "OPTIONS_PATH", path / "options.json"),
            patch.object(server, "connect", track_connection),
        ]
        for override in overrides:
            override.start()
        try:
            server.init_db()
            project = server.dispatch("POST", "/api/projects", {"title": "蛋白", "project_type": "动物"})
            group = server.dispatch("POST", f"/api/projects/{project['id']}/groups", {"name": "对照", "code": "C"})
            server.dispatch("POST", f"/api/projects/{project['id']}/materials", {"name": "肝组织", "code": "l"})
            material = server.dispatch("GET", f"/api/projects/{project['id']}", {})["material_types"][0]
            stock = server.dispatch("POST", f"/api/projects/{project['id']}/stock", {
                "sample_code": "C1", "group_id": group["id"],
                "materials": [{"material_type_id": material["id"], "volume": 100, "unit": "μL"}],
            })
            study = server.dispatch("POST", f"/api/projects/{project['id']}/workflows", {"kind": "bca", "name": "BCA"})
            self.assertEqual(study["entity"], "workflow")
            extracted = server.dispatch("POST", f"/api/workflows/{study['id']}/extract", {
                "lot_ids": stock["lot_ids"], "used": 20, "out_volume": 80,
            })
            self.assertTrue(extracted["created"][0]["lot_code"].endswith("pr"))
            server.dispatch("POST", "/api/lots/concentrations", {"items": [{"lot_id": extracted["created"][0]["lot_id"], "concentration": 2.5}]})
            detail = server.dispatch("GET", f"/api/projects/{project['id']}", {})
            protein = next(item for item in detail["lots"] if item["id"] == extracted["created"][0]["lot_id"])
            self.assertAlmostEqual(protein["concentration"], 2.5)
            kit = server.dispatch("POST", "/api/reagents", {
                "category": "试剂盒", "name": "BCA 试剂", "storage": "4℃", "uses": ["bca"],
                "stock_qty": 5, "stock_unit": "mL",
            })
            saved = server.dispatch("POST", f"/api/workflows/{study['id']}/assay", {
                "step": "bca_quant", "title": "定量", "run_date": "2026-12-01", "calc": {"fit": {"r2": 0.99}},
                "reagents": [{"reagent_id": kit["id"], "amount": 1, "unit": "mL"}],
            })
            self.assertTrue(saved["id"])
            listed = server.dispatch("GET", "/api/bootstrap", {})
            found = next(item for item in listed["reagents"] if item["id"] == kit["id"])
            self.assertAlmostEqual(found["stock_qty"], 4)
        finally:
            for override in reversed(overrides):
                override.stop()
            for connection in connections:
                connection.close()
            temp.cleanup()


class TableParseTests(unittest.TestCase):
    def test_matrix_two_columns_and_series(self):
        matrix = assay_service.parse_signal_table(assay_service.grid_from_csv(
            "A,0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8\n"
        ))
        self.assertEqual(matrix["format"], "matrix")
        self.assertEqual(matrix["signals"][0], {"well": "A1", "signal": 0.1})
        self.assertEqual(matrix["signals"][7]["well"], "A8")
        wells = assay_service.parse_signal_table(assay_service.grid_from_csv("孔,信号\nA01,0.5\nB2,0.6\n"))
        self.assertEqual(wells["format"], "wells")
        self.assertEqual([item["well"] for item in wells["signals"]], ["A1", "B2"])
        standards = assay_service.parse_signal_table(assay_service.grid_from_csv("浓度,信号\n0,0.1\n10,0.8\n"))
        self.assertEqual(standards["format"], "standards")
        self.assertEqual(standards["standards"][1]["concentration"], 10)
        series = assay_service.parse_signal_table(assay_service.grid_from_csv("个体,分组,时间,数值\nM1,C,0,5\nM1,C,30,9\n"))
        self.assertEqual(series["format"], "series")
        self.assertEqual(series["rows"][0]["group"], "C")
        self.assertEqual(series["rows"][1]["value"], 9)
        samples = assay_service.parse_signal_table(assay_service.grid_from_csv("批次,OD,稀释\nC1pr,0.4,2\n"))
        self.assertEqual(samples["format"], "samples")
        self.assertEqual(samples["samples"][0]["sample"], "C1pr")
        self.assertEqual(samples["samples"][0]["dilution"], 2)

    def test_headerless_well_pairs(self):
        parsed = assay_service.parse_signal_table([["A1", "0.2"], ["A2", "0.3"]])
        self.assertEqual(parsed["format"], "wells")
        self.assertEqual(parsed["signals"][1], {"well": "A2", "signal": 0.3})


if __name__ == "__main__":
    unittest.main()
