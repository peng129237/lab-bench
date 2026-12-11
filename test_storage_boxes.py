"""材料模板、分组因子、冻存盒顺排和样本导入。只用临时库。"""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import options_store
import server


class StorageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="lab-bench-box-")
        path = Path(self.temp.name)
        self.connections = []
        original = server.connect

        def track_connection():
            connection = original()
            self.connections.append(connection)
            return connection

        self.overrides = [
            patch.object(server, "DATA", path),
            patch.object(server, "DB_PATH", path / "lab.sqlite"),
            patch.object(options_store, "OPTIONS_PATH", path / "options.json"),
            patch.object(server, "connect", track_connection),
        ]
        for override in self.overrides:
            override.start()
        server.init_db()

    def tearDown(self):
        for override in reversed(self.overrides):
            override.stop()
        for connection in self.connections:
            connection.close()
        self.temp.cleanup()

    def test_templates_factors_boxes_import_and_labels(self):
        templates = options_store.load_options()["material_templates"]
        codes = {item["code"] for item in templates}
        self.assertGreaterEqual(len(templates), 30)
        self.assertTrue({"pb", "pr", "rn", "ba"} <= codes)
        project = server.dispatch("POST", "/api/projects", {"title": "冻存", "project_type": "动物"})
        group = server.dispatch("POST", f"/api/projects/{project['id']}/groups", {
            "name": "高脂", "code": "T", "factors": {"处理": "HFD+TiO2", "剂量": "50mg/kg", "时间点": "12w", "多余": "丢掉"},
        })
        detail = server.dispatch("GET", f"/api/projects/{project['id']}", {})
        saved = next(item for item in detail["groups"] if item["id"] == group["id"])
        self.assertEqual(saved["factors"]["处理"], "HFD+TiO2")
        self.assertNotIn("多余", saved["factors"])
        server.dispatch("POST", f"/api/projects/{project['id']}/materials", {"name": "血清", "code": "s"})
        box = server.dispatch("POST", "/api/boxes", {"name": "血清盒1", "temp": "-80℃", "freezer": "1号冰箱", "rack": "A架", "rows": 9, "cols": 9})
        created = server.dispatch("POST", f"/api/projects/{project['id']}/stock-batch", {
            "codes": ["T1", "T2", "T3"],
            "group_id": group["id"],
            "materials": [{"material_type_id": detail["material_types"][0]["id"] if False else server.dispatch("GET", f"/api/projects/{project['id']}", {})["material_types"][0]["id"], "volume": 100, "unit": "μL"}],
            "box_id": box["id"],
        })
        self.assertEqual(created["count"], 3)
        placed = server.dispatch("GET", f"/api/boxes/{box['id']}", {})
        self.assertEqual([item["box_pos"] for item in placed["lots"]], ["A1", "A2", "A3"])
        self.assertIn("血清盒1 [A1]", placed["lots"][0]["sample_code"] and server.dispatch("GET", f"/api/projects/{project['id']}", {})["lots"][0]["location"])
        lots = server.dispatch("GET", f"/api/projects/{project['id']}", {})["lots"]
        self.assertIn("血清盒1 [A1]", lots[0]["location"])
        extra = server.dispatch("POST", f"/api/projects/{project['id']}/stock", {
            "sample_code": "T4", "group_id": group["id"],
            "materials": [{"material_type_id": lots[0]["material_type_id"], "volume": 50, "unit": "μL"}],
            "box_id": box["id"],
        })
        placed = server.dispatch("GET", f"/api/boxes/{box['id']}", {})
        self.assertIn("A4", [item["box_pos"] for item in placed["lots"]])
        self.assertEqual(extra["lot_ids"][0], next(item["id"] for item in placed["lots"] if item["box_pos"] == "A4"))
        imported = server.dispatch("POST", f"/api/projects/{project['id']}/sample-import", {
            "csv": "编号,分组,材料短码,量,单位,个体编号\nT5,T,s,20,μL,M5\n",
        })
        self.assertEqual(imported["count"], 1)
        labels = server.dispatch("POST", "/api/labels", {"lot_ids": imported["lot_ids"]})
        self.assertIn("T5", labels["html"])
        self.assertIn("T5s", labels["html"])
        unboxed = server.dispatch("GET", "/api/lots/unboxed", {})
        unboxed_codes = {item["lot_code"] for item in unboxed}
        self.assertIn("T5s", unboxed_codes)
        self.assertNotIn("T1s", unboxed_codes)
        exact = server.dispatch("POST", f"/api/boxes/{box['id']}/place", {"lot_ids": imported["lot_ids"], "at": "B1"})
        self.assertEqual(exact["placed"][0]["box_pos"], "B1")
        detail = server.dispatch("GET", f"/api/boxes/{box['id']}", {})
        parked = next(item for item in detail["lots"] if item["box_pos"] == "B1")
        self.assertEqual(parked["sample_code"], "T5")
        self.assertEqual(parked["group_code"], "T")
        with self.assertRaises(ValueError):
            server.dispatch("POST", f"/api/boxes/{box['id']}/place", {"lot_ids": imported["lot_ids"], "at": "A1"})

    def test_missing_box_table_is_pending(self):
        with server.connect() as connection:
            connection.execute("DROP TABLE storage_boxes")
            connection.commit()
            self.assertTrue(server.migration_pending(connection))
        server.init_db()
        with server.connect() as connection:
            self.assertFalse(server.migration_pending(connection))


if __name__ == "__main__":
    unittest.main()
