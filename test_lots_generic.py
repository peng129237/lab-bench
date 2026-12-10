"""样本个体信息、分装和派生。只用临时库。"""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import options_store
import server


class LotGenericTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="lab-bench-lots-")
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

    def tearDown(self):
        for override in reversed(self.overrides):
            override.stop()
        for connection in self.connections:
            connection.close()
        self.temp.cleanup()

    def test_project_type_ids_and_sample_profile(self):
        options_store.OPTIONS_PATH.write_text(json.dumps({"project_types": ["人群", "动物", "细胞"]}, ensure_ascii=False), encoding="utf-8")
        loaded = options_store.load_options()
        ids = {item["label"]: item["id"] for item in loaded["project_types"]}
        self.assertEqual(ids["人群"], "human")
        self.assertEqual(ids["动物"], "animal")
        self.assertTrue(any(item["code"] == "b" for item in loaded["material_templates"]))
        server.init_db()
        project_id = server.dispatch("POST", "/api/demo", {})["project_id"]
        options = options_store.load_options()
        for item in options["project_types"]:
            if item["id"] == "human":
                item["label"] = "队列"
        with server.connect() as connection:
            options_store.apply_options(connection, options)
            connection.commit()
        detail = server.dispatch("GET", f"/api/projects/{project_id}", {})
        self.assertEqual(detail["project"]["project_type"], "队列")
        self.assertEqual(options_store.normalize_pairs(options_store.load_options()["project_types"], options_store.KNOWN_PROJECT_IDS)[0]["id"], "human")
        sample = detail["samples"][0]
        group_id = sample["group_id"]
        material_id = detail["material_types"][0]["id"]
        server.dispatch("POST", f"/api/projects/{project_id}/stock", {
            "sample_code": "H9",
            "group_id": group_id,
            "received_date": "2026-12-01",
            "materials": [{"material_type_id": material_id, "volume": 1, "unit": "mL"}],
            "subject_id": "S9",
            "sex": "女",
            "birth_or_age": "42",
            "attrs": {"note": "不应出现在人群字段外"},
        })
        detail = server.dispatch("GET", f"/api/projects/{project_id}", {})
        created = next(item for item in detail["samples"] if item["code"] == "H9")
        self.assertEqual(created["subject_id"], "S9")
        self.assertEqual(created["sex"], "女")
        server.dispatch("PUT", f"/api/samples/{created['id']}", {"sex": "男", "status": "外送检测", "attrs": {"strain": "C57"}})
        detail = server.dispatch("GET", f"/api/projects/{project_id}", {})
        updated = next(item for item in detail["samples"] if item["id"] == created["id"])
        self.assertEqual(updated["sex"], "男")
        self.assertEqual(updated["status"], "外送检测")
        self.assertEqual(updated["attrs"]["strain"], "C57")

    def test_aliquot_derive_and_rna_source(self):
        server.init_db()
        project_id = server.dispatch("POST", "/api/demo", {})["project_id"]
        detail = server.dispatch("GET", f"/api/projects/{project_id}", {})
        stock = next(item for item in detail["lots"] if item["lot_code"] == "T1b")
        before = stock["remaining_ul"]
        created = server.dispatch("POST", f"/api/lots/{stock['id']}/aliquot", {"count": 2, "amount": 100, "unit": "μL"})
        self.assertEqual(len(created["lot_ids"]), 2)
        serum = server.dispatch("POST", f"/api/projects/{project_id}/materials", {"name": "血清", "code": "s"})
        derived = server.dispatch("POST", f"/api/lots/{stock['id']}/derive", {
            "material_type_id": serum["id"], "used": 50, "used_unit": "μL",
            "out_volume": 40, "out_unit": "μL", "concentration": 12,
        })
        detail = server.dispatch("GET", f"/api/projects/{project_id}", {})
        parent = next(item for item in detail["lots"] if item["id"] == stock["id"])
        self.assertAlmostEqual(parent["remaining_ul"], before - 250)
        children = [item for item in detail["lots"] if item["parent_lot_id"] == stock["id"]]
        codes = {item["lot_code"]: item for item in children}
        self.assertEqual(codes["T1b-a1"]["level"], "aliquot")
        self.assertAlmostEqual(codes["T1b-a1"]["remaining_ul"], 100)
        self.assertEqual(codes["T1b-a2"]["level"], "aliquot")
        self.assertEqual(codes[derived["lot_code"]]["level"], "derived")
        self.assertEqual(codes[derived["lot_code"]]["lot_code"], "T1bs")
        self.assertAlmostEqual(codes[derived["lot_code"]]["concentration"], 12)
        server.dispatch("PUT", f"/api/lots/{stock['id']}", {"status": "外送检测", "status_note": "送检"})
        server.dispatch("POST", f"/api/lots/{codes['T1b-a1']['id']}/aliquot", {"count": 1, "amount": 20, "unit": "μL"})
        detail = server.dispatch("GET", f"/api/projects/{project_id}", {})
        parent = next(item for item in detail["lots"] if item["id"] == stock["id"])
        self.assertEqual(parent["status"], "外送检测")
        self.assertEqual(parent["status_note"], "送检")
        aliquot = next(item for item in detail["lots"] if item["lot_code"] == "T1b-a2")
        workflow_id = detail["workflows"][0]["id"]
        server.dispatch("POST", f"/api/workflows/{workflow_id}/rna", {
            "run_date": "2026-12-04",
            "used": 30,
            "used_unit": "μL",
            "out_volume": 15,
            "items": [{"lot_id": aliquot["id"], "concentration": 20}],
        })
        detail = server.dispatch("GET", f"/api/projects/{project_id}", {})
        aliquot = next(item for item in detail["lots"] if item["id"] == aliquot["id"])
        self.assertAlmostEqual(aliquot["remaining_ul"], 70)
        audit = server.dispatch("GET", "/api/audit", {})
        actions = {item["action"] for item in audit if item["entity"] == "lot"}
        self.assertTrue({"aliquot", "derive"} <= actions)


if __name__ == "__main__":
    unittest.main()
