"""通用实验记录：建档、扣量、删除退回。只用临时库。"""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import options_store
import server


class RecordTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="lab-bench-records-")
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

    def tearDown(self):
        for override in reversed(self.overrides):
            override.stop()
        for connection in self.connections:
            connection.close()
        self.temp.cleanup()

    def test_generic_record_debits_and_refunds(self):
        created = server.dispatch("POST", f"/api/projects/{self.project_id}/workflows", {"kind": "elisa", "name": "ELISA 预试验"})
        self.assertEqual(created["entity"], "record")
        qpcr = server.dispatch("POST", f"/api/projects/{self.project_id}/workflows", {"kind": "qpcr", "name": "补充 qPCR"})
        self.assertEqual(qpcr["entity"], "workflow")
        self.assertEqual(qpcr["kind"], "qpcr")
        detail = server.dispatch("GET", f"/api/projects/{self.project_id}", {})
        stock = next(item for item in detail["lots"] if item["lot_code"] == "T1b")
        before = stock["remaining_ul"]
        kit = server.dispatch("POST", "/api/reagents", {
            "category": "试剂盒", "name": "ELISA 试剂", "storage": "4℃", "uses": ["elisa"],
            "stock_qty": 5, "stock_unit": "mL",
        })
        saved = server.dispatch("PUT", f"/api/records/{created['id']}", {
            "title": "ELISA 预试验",
            "status": "已完成",
            "objective": "看标准曲线",
            "steps": [{"text": "加样", "done": True}],
            "results_table": {"columns": ["孔", "OD"], "rows": [["A1", "0.2"]]},
            "conclusion": "可用",
            "inputs": [{"lot_id": stock["id"], "amount": 100, "unit": "μL"}],
            "reagents": [{"reagent_id": kit["id"], "amount": 1, "unit": "mL"}],
        })
        self.assertEqual(saved["status"], "已完成")
        self.assertTrue(saved["steps"][0]["done"])
        self.assertIn("可用", server.record_html(saved))
        detail = server.dispatch("GET", f"/api/projects/{self.project_id}", {})
        stock = next(item for item in detail["lots"] if item["id"] == stock["id"])
        self.assertAlmostEqual(stock["remaining_ul"], before - 100)
        reagents = server.dispatch("GET", "/api/bootstrap", {})["reagents"]
        self.assertAlmostEqual(next(item["stock_qty"] for item in reagents if item["id"] == kit["id"]), 4)
        server.dispatch("DELETE", f"/api/records/{created['id']}", {})
        detail = server.dispatch("GET", f"/api/projects/{self.project_id}", {})
        self.assertFalse(any(item["id"] == created["id"] for item in detail["records"]))
        stock = next(item for item in detail["lots"] if item["id"] == stock["id"])
        self.assertAlmostEqual(stock["remaining_ul"], before)
        reagents = server.dispatch("GET", "/api/bootstrap", {})["reagents"]
        self.assertAlmostEqual(next(item["stock_qty"] for item in reagents if item["id"] == kit["id"]), 5)
        options = options_store.load_options()
        options["workflow_types"].append({"id": "custom-assay", "label": "自建测定"})
        with server.connect() as connection:
            options_store.apply_options(connection, options)
            connection.commit()
        custom = server.dispatch("POST", f"/api/projects/{self.project_id}/workflows", {"kind": "custom-assay", "name": "自建测定 1"})
        self.assertEqual(custom["entity"], "record")
        self.assertEqual(custom["kind"], "custom-assay")


if __name__ == "__main__":
    unittest.main()
