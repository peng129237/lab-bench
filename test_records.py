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
        created = server.dispatch("POST", f"/api/projects/{self.project_id}/workflows", {"kind": "histology", "name": "ELISA 预试验"})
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

    def test_soft_deleted_usage_hides_until_restore_and_type_cannot_be_removed(self):
        created = server.dispatch("POST", f"/api/projects/{self.project_id}/workflows", {"kind": "histology", "name": "ELISA 用量"})
        kit = server.dispatch("POST", "/api/reagents", {
            "category": "试剂盒", "name": "隐藏用量", "storage": "4℃", "uses": ["elisa"],
            "stock_qty": 3, "stock_unit": "mL",
        })
        server.dispatch("PUT", f"/api/records/{created['id']}", {
            "title": "ELISA 用量",
            "reagents": [{"reagent_id": kit["id"], "amount": 1, "unit": "mL"}],
            "tags": "预实验 标准曲线",
        })
        visible = server.dispatch("GET", f"/api/reagents/{kit['id']}/usage", {})
        self.assertEqual(len(visible), 1)
        server.dispatch("DELETE", f"/api/records/{created['id']}", {})
        self.assertEqual(server.dispatch("GET", f"/api/reagents/{kit['id']}/usage", {}), [])
        trash = server.dispatch("GET", "/api/trash", {})
        entry = next(item for item in trash if item["entity"] == "record" and item["entity_id"] == created["id"])
        server.dispatch("POST", f"/api/trash/{entry['id']}/restore", {})
        self.assertEqual(len(server.dispatch("GET", f"/api/reagents/{kit['id']}/usage", {})), 1)
        listed = server.dispatch("GET", "/api/bootstrap", {})
        project = next(item for item in listed["projects"] if item["id"] == self.project_id)
        self.assertGreaterEqual(project["counts"]["records"], 1)
        options = options_store.load_options()
        options["workflow_types"] = [item for item in options["workflow_types"] if item["id"] != "histology"]
        with self.assertRaises(ValueError) as caught:
            with server.connect() as connection:
                options_store.apply_options(connection, options)
        self.assertIn("通用记录", str(caught.exception))
        import reagent_schema
        cell_fields = {field["name"] for field in reagent_schema.CATEGORY_FIELDS["cell_line"]}
        plasmid_fields = {field["name"]: field for field in reagent_schema.CATEGORY_FIELDS["plasmid"]}
        chemical_fields = {field["name"] for field in reagent_schema.CATEGORY_FIELDS["chemical"]}
        self.assertIn("mycoplasma_date", cell_fields)
        self.assertEqual(plasmid_fields["seq_verified"]["options"], ["已验证", "未验证", "未知"])
        self.assertTrue({"mw", "controlled"} <= chemical_fields)


if __name__ == "__main__":
    unittest.main()
