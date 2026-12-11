"""ELISA / BCA 标曲、配平和 Excel。不经过真实台账。"""

import base64
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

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
            saved = server.dispatch("POST", f"/api/workflows/{study['id']}/assay", {
                "step": "bca_quant", "title": "定量", "run_date": "2026-12-01", "calc": {"fit": {"r2": 0.99}},
            })
            self.assertTrue(saved["id"])
        finally:
            for override in reversed(overrides):
                override.stop()
            for connection in connections:
                connection.close()
            temp.cleanup()


if __name__ == "__main__":
    unittest.main()
