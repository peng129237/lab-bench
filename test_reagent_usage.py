"""试剂用量扣减与删除退回。只用临时库。"""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import options_store
import server


class ReagentUsageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="lab-bench-usage-")
        path = Path(self.temp.name)
        self.connections = []
        original = server.connect

        def track_connection():
            connection = original()
            self.connections.append(connection)
            return connection

        self.overrides = [
            patch.object(server, "DATA", path),
            patch.object(server, "DB_PATH", path / "check.sqlite"),
            patch.object(options_store, "OPTIONS_PATH", path / "options.json"),
            patch.object(server, "connect", track_connection),
        ]
        for override in self.overrides:
            override.start()
        server.init_db()
        self.project_id = server.dispatch("POST", "/api/demo", {})["project_id"]
        detail = server.dispatch("GET", f"/api/projects/{self.project_id}", {})
        self.workflow_id = detail["workflows"][0]["id"]
        self.stock = next(item for item in detail["lots"] if item["level"] == "stock")

    def tearDown(self):
        for override in reversed(self.overrides):
            override.stop()
        for connection in self.connections:
            connection.close()
        self.temp.cleanup()

    def stock_of(self, reagent_id):
        data = server.dispatch("GET", "/api/bootstrap", {})
        return next(item["stock_qty"] for item in data["reagents"] if item["id"] == reagent_id)

    def test_volume_converts_and_delete_refunds(self):
        kit = server.dispatch("POST", "/api/reagents", {
            "category": "试剂盒", "name": "用量试剂", "storage": "-20℃", "uses": ["rna_extract"],
            "stock_qty": 5, "stock_unit": "mL",
        })
        before = self.stock["remaining_ul"]
        saved = server.dispatch("POST", f"/api/workflows/{self.workflow_id}/rna", {
            "run_date": "2026-12-01",
            "reagent_id": kit["id"],
            "reagent_amount": 500,
            "reagent_unit": "μL",
            "used": 100,
            "used_unit": "μL",
            "out_volume": 20,
            "items": [{"lot_id": self.stock["id"], "concentration": 40}],
        })
        self.assertAlmostEqual(self.stock_of(kit["id"]), 4.5)
        usage = server.dispatch("GET", f"/api/reagents/{kit['id']}/usage", {})
        self.assertEqual(len(usage), 1)
        self.assertTrue(usage[0]["deducted"])
        self.assertIn("RNA", usage[0]["experiment"])
        server.dispatch("DELETE", f"/api/runs/{saved['id']}", {})
        self.assertAlmostEqual(self.stock_of(kit["id"]), 5)
        self.assertEqual(server.dispatch("GET", f"/api/reagents/{kit['id']}/usage", {}), [])
        detail = server.dispatch("GET", f"/api/projects/{self.project_id}", {})
        restored = next(item["remaining_ul"] for item in detail["lots"] if item["id"] == self.stock["id"])
        self.assertAlmostEqual(restored, before)

    def test_incompatible_unit_is_logged_without_deduction(self):
        kit = server.dispatch("POST", "/api/reagents", {
            "category": "试剂盒", "name": "克试剂", "storage": "常温", "uses": ["other"],
            "stock_qty": 2, "stock_unit": "g",
        })
        server.dispatch("POST", f"/api/workflows/{self.workflow_id}/rna", {
            "run_date": "2026-12-02",
            "reagent_id": kit["id"],
            "reagent_amount": 1,
            "reagent_unit": "μL",
            "used": 50,
            "used_unit": "μL",
            "out_volume": 20,
            "items": [{"lot_id": self.stock["id"], "concentration": 40}],
        })
        self.assertAlmostEqual(self.stock_of(kit["id"]), 2)
        usage = server.dispatch("GET", f"/api/reagents/{kit['id']}/usage", {})
        self.assertEqual(usage[0]["amount"], 1)
        self.assertFalse(usage[0]["deducted"])

    def test_insufficient_stock_rolls_back(self):
        kit = server.dispatch("POST", "/api/reagents", {
            "category": "试剂盒", "name": "不够的试剂", "storage": "-20℃", "uses": ["rt"],
            "stock_qty": 0.2, "stock_unit": "mL",
        })
        before = server.dispatch("GET", f"/api/projects/{self.project_id}", {})
        remaining = next(item["remaining_ul"] for item in before["lots"] if item["id"] == self.stock["id"])
        with self.assertRaises(ValueError):
            server.dispatch("POST", f"/api/workflows/{self.workflow_id}/rt", {
                "save": True,
                "run_date": "2026-12-03",
                "reagent_id": kit["id"],
                "reagent_amount": 1,
                "reagent_unit": "mL",
                "volume_ul": 25,
                "mass_ug": 0.5,
                "extra_reactions": 0,
                "cdna_volume": 25,
                "lot_ids": [next(item["id"] for item in before["lots"] if item["level"] == "rna")],
            })
        self.assertAlmostEqual(self.stock_of(kit["id"]), 0.2)
        after = server.dispatch("GET", f"/api/projects/{self.project_id}", {})
        self.assertAlmostEqual(next(item["remaining_ul"] for item in after["lots"] if item["id"] == self.stock["id"]), remaining)


if __name__ == "__main__":
    unittest.main()
