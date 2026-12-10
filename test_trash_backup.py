"""回收站、30 天清理、迁移前备份和恢复。只用临时库。"""

from datetime import datetime, timedelta
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import export_settings
import options_store
import server


class TrashBackupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="lab-bench-trash-")
        self.path = Path(self.temp.name)
        self.data = self.path / "data"
        self.data.mkdir()
        self.connections = []
        original = server.connect

        def track_connection():
            connection = original()
            self.connections.append(connection)
            return connection

        self.overrides = [
            patch.object(server, "DATA", self.data),
            patch.object(server, "DB_PATH", self.data / "lab.sqlite"),
            patch.object(options_store, "OPTIONS_PATH", self.data / "options.json"),
            patch.object(export_settings, "DATA", self.data),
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

    def test_restore_reagent_and_purge_old_trash(self):
        server.init_db()
        created = server.dispatch("POST", "/api/reagents", {
            "category": "一般试剂", "name": "可恢复试剂", "storage": "常温", "spec_note": "瓶",
        })
        server.dispatch("DELETE", f"/api/reagents/{created['id']}", {})
        hidden = server.dispatch("GET", "/api/bootstrap", {})
        self.assertFalse(any(item["id"] == created["id"] for item in hidden["reagents"]))
        trash = server.dispatch("GET", "/api/trash", {})
        entry = next(item for item in trash if item["entity"] == "reagent" and item["entity_id"] == created["id"])
        self.assertTrue(entry["restorable"])
        server.dispatch("POST", f"/api/trash/{entry['id']}/restore", {})
        visible = server.dispatch("GET", "/api/bootstrap", {})
        self.assertTrue(any(item["id"] == created["id"] for item in visible["reagents"]))
        audit = server.dispatch("GET", "/api/audit", {})
        self.assertTrue(any(item["entity"] == "reagent" and item["action"] == "restore" for item in audit))
        old = (datetime.now() - timedelta(days=40)).strftime("%Y-%m-%d %H:%M")
        with server.connect() as connection:
            connection.execute(
                "INSERT INTO trash (entity, entity_id, payload_json, deleted_at) VALUES ('run', 1, '{}', ?)",
                (old,),
            )
            connection.commit()
            server.purge_expired(connection)
            connection.commit()
            left = connection.execute("SELECT COUNT(*) FROM trash WHERE entity='run'").fetchone()[0]
        self.assertEqual(left, 0)

    def test_migration_backs_up_before_adding_columns(self):
        setup = sqlite3.connect(server.DB_PATH)
        try:
            setup.execute("CREATE TABLE projects (id INTEGER PRIMARY KEY, title TEXT NOT NULL, project_type TEXT NOT NULL)")
            setup.execute("CREATE TABLE reagents (id INTEGER PRIMARY KEY, category TEXT NOT NULL, name TEXT NOT NULL, kit_for TEXT DEFAULT '')")
            setup.execute("INSERT INTO reagents (category, name, kit_for) VALUES ('试剂盒', '旧试剂', '逆转录')")
            setup.commit()
        finally:
            setup.close()
        server.init_db()
        backups = list((self.path / "导出" / "备份").glob("lab-*.sqlite"))
        self.assertTrue(backups)
        check = sqlite3.connect(server.DB_PATH)
        try:
            columns = {row[1] for row in check.execute("PRAGMA table_info(reagents)")}
        finally:
            check.close()
        self.assertIn("deleted_at", columns)
        self.assertIn("uses", columns)

    def test_restore_round_trip(self):
        server.init_db()
        created = server.dispatch("POST", "/api/reagents", {
            "category": "一般试剂", "name": "备份前", "storage": "常温",
        })
        first = server.backup_now()
        snapshot = sqlite3.connect(first["sqlite"])
        try:
            names = [row[0] for row in snapshot.execute("SELECT name FROM reagents")]
        finally:
            snapshot.close()
        self.assertIn("备份前", names)
        server.dispatch("PUT", f"/api/reagents/{created['id']}", {
            "category": "一般试剂", "name": "备份后", "storage": "常温",
        })
        server.restore_backup(first["sqlite"])
        visible = server.dispatch("GET", "/api/bootstrap", {})
        self.assertTrue(any(item["name"] == "备份前" for item in visible["reagents"]))
        self.assertFalse(any(item["name"] == "备份后" for item in visible["reagents"]))

    def test_restore_v16_backup_is_migrated_before_bootstrap(self):
        server.init_db()
        old = self.path / "v16.sqlite"
        setup = sqlite3.connect(old)
        try:
            setup.execute(
                "CREATE TABLE projects (id INTEGER PRIMARY KEY, title TEXT NOT NULL, project_type TEXT NOT NULL)"
            )
            setup.execute("INSERT INTO projects (title, project_type) VALUES ('旧项目', '人群')")
            setup.execute(
                """CREATE TABLE reagents (
                    id INTEGER PRIMARY KEY,
                    category TEXT NOT NULL,
                    name TEXT NOT NULL,
                    storage TEXT DEFAULT '常温',
                    status TEXT DEFAULT '未开封',
                    kit_for TEXT DEFAULT ''
                )"""
            )
            setup.execute(
                "INSERT INTO reagents (category, name, storage, kit_for) VALUES ('试剂盒', '旧盒', '-20℃', '逆转录')"
            )
            setup.commit()
        finally:
            setup.close()
        server.restore_backup(old)
        data = server.dispatch("GET", "/api/bootstrap", {})
        reagent = next(item for item in data["reagents"] if item["name"] == "旧盒")
        self.assertEqual(reagent["uses"], ["rt"])
        project = next(item for item in data["projects"] if item["title"] == "旧项目")
        self.assertIn("records", project["counts"])
        self.assertEqual(project["counts"]["records"], 0)


if __name__ == "__main__":
    unittest.main()
