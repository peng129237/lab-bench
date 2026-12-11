"""v1.7 库升级到 v2.0：只加表加列，不丢旧行。只用临时库。"""

import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import options_store
import release_update
import server


class V20MigrationTests(unittest.TestCase):
    def test_version_and_old_database_keeps_rows(self):
        self.assertGreaterEqual(release_update.version_tuple(release_update.VERSION), (2, 0, 0))
        temp = tempfile.TemporaryDirectory(prefix="lab-bench-v20-")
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
            connection = server.connect()
            server.schema(connection)
            server.ensure_reagent_columns(connection)
            server.ensure_sample_columns(connection)
            server.ensure_lot_columns(connection)
            server.ensure_lot_unit(connection)
            server.ensure_usage_columns(connection)
            server.ensure_project_columns(connection)
            server.ensure_block_order(connection)
            server.ensure_well_role(connection)
            connection.execute("INSERT INTO projects (title, project_type) VALUES ('旧项目', '人群')")
            connection.execute("INSERT INTO reagents (category, name, storage) VALUES ('一般试剂', '旧试剂', '常温')")
            connection.commit()
            self.assertTrue(server.migration_pending(connection))
            self.assertNotIn("sops", server.table_names(connection))
            self.assertNotIn("reagent_bottles", server.table_names(connection))
            self.assertNotIn("storage_boxes", server.table_names(connection))
            connection.close()
            server.init_db()
            with server.connect() as upgraded:
                names = server.table_names(upgraded)
                self.assertTrue({"sops", "reagent_bottles", "storage_boxes"} <= names)
                reagent_usage = {row["name"] for row in server.rows(upgraded, "PRAGMA table_info(reagent_usage)")}
                groups = {row["name"] for row in server.rows(upgraded, "PRAGMA table_info(groups)")}
                lots = {row["name"] for row in server.rows(upgraded, "PRAGMA table_info(lots)")}
                records = {row["name"] for row in server.rows(upgraded, "PRAGMA table_info(records)")}
                self.assertIn("bottle_id", reagent_usage)
                self.assertIn("factors_json", groups)
                self.assertTrue({"box_id", "box_pos"} <= lots)
                self.assertIn("sop_ref", records)
                kept = server.one(upgraded, "SELECT name FROM reagents WHERE name='旧试剂'")
                self.assertEqual(kept["name"], "旧试剂")
                self.assertFalse(server.migration_pending(upgraded))
        finally:
            for override in reversed(overrides):
                override.stop()
            for connection in connections:
                connection.close()
            temp.cleanup()


if __name__ == "__main__":
    unittest.main()
