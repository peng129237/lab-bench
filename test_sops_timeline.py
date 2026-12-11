"""SOP 套用、回收站和项目时间线。只用临时库。"""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import options_store
import server


class SopTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="lab-bench-sop-")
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

    def test_copy_restore_apply_and_timeline(self):
        sop = server.dispatch("POST", "/api/sops", {
            "title": "ELISA 标准方案", "kind": "elisa", "version": "1",
            "objective": "测 GLP-1", "protocol": "按说明书",
            "steps": [{"text": "加样", "done": False}],
        })
        copied = server.dispatch("POST", f"/api/sops/{sop['id']}/copy", {})
        self.assertEqual(copied["version"], "2")
        self.assertEqual(copied["objective"], "测 GLP-1")
        server.dispatch("DELETE", f"/api/sops/{sop['id']}", {})
        trash = server.dispatch("GET", "/api/trash", {})
        item = next(entry for entry in trash if entry["entity"] == "sop")
        self.assertTrue(item["restorable"])
        server.dispatch("POST", f"/api/trash/{item['id']}/restore", {})
        titles = [entry["title"] for entry in server.dispatch("GET", "/api/sops", {})]
        self.assertIn("ELISA 标准方案", titles)
        project = server.dispatch("POST", "/api/projects", {"title": "时间线", "project_type": "人群"})
        group = server.dispatch("POST", f"/api/projects/{project['id']}/groups", {"name": "对照", "code": "C"})
        server.dispatch("POST", f"/api/projects/{project['id']}/materials", {"name": "血清", "code": "s"})
        material = server.dispatch("GET", f"/api/projects/{project['id']}", {})["material_types"][0]
        server.dispatch("POST", f"/api/projects/{project['id']}/stock", {
            "sample_code": "C1", "group_id": group["id"], "received_date": "2026-12-01",
            "materials": [{"material_type_id": material["id"], "volume": 100, "unit": "μL"}],
        })
        record = server.dispatch("POST", f"/api/projects/{project['id']}/records", {
            "kind": "elisa", "title": "第一次 ELISA", "record_date": "2026-12-02", "status": "已完成",
            "objective": "测 GLP-1", "inputs": [], "reagents": [], "sop_ref": "ELISA 标准方案 v1",
        })
        self.assertEqual(record["sop_ref"], "ELISA 标准方案 v1")
        line = server.dispatch("GET", f"/api/projects/{project['id']}/timeline", {})
        self.assertEqual(line["stats"]["groups"], 1)
        self.assertGreaterEqual(line["stats"]["lots"], 1)
        self.assertTrue(any(item["type"] == "入库" for item in line["events"]))
        self.assertTrue(any(item["title"] == "第一次 ELISA" for item in line["events"]))
        kit = server.dispatch("POST", "/api/reagents", {
            "category": "抗体", "name": "β-actin", "storage": "4℃", "uses": ["wb"],
        })
        with_reagents = server.dispatch("POST", "/api/sops", {
            "title": "WB 方案", "kind": "wb", "version": "1",
            "steps": [{"text": "转膜", "done": False}],
            "default_reagents": [{"reagent_id": kit["id"], "amount": 2, "unit": "μL"}],
        })
        self.assertEqual(with_reagents["default_reagents"][0]["reagent_id"], kit["id"])
        copied_reagents = server.dispatch("POST", f"/api/sops/{with_reagents['id']}/copy", {})
        self.assertEqual(copied_reagents["default_reagents"][0]["amount"], 2)

    def test_missing_sop_table_is_pending(self):
        with server.connect() as connection:
            connection.execute("DROP TABLE sops")
            connection.commit()
            self.assertTrue(server.migration_pending(connection))
        server.init_db()
        with server.connect() as connection:
            self.assertFalse(server.migration_pending(connection))


if __name__ == "__main__":
    unittest.main()
