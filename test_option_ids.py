"""改显示名之后，试剂筛选仍按稳定 id。只用临时库。"""

from contextlib import closing, contextmanager
import json
import sqlite3
import tempfile
import threading
import unittest
import urllib.request
from http.server import HTTPServer
from pathlib import Path
from unittest.mock import patch

import options_store
import server


@contextmanager
def isolated_app():
    temp = tempfile.TemporaryDirectory(prefix="lab-bench-option-ids-")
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
        yield path
    finally:
        for override in reversed(overrides):
            override.stop()
        for connection in connections:
            connection.close()
        temp.cleanup()


class OptionIdTests(unittest.TestCase):
    def test_string_uses_map_to_stable_ids_and_fill_reagents(self):
        with isolated_app():
            options_store.OPTIONS_PATH.write_text(json.dumps({
                "kit_uses": ["RNA提取", "逆转录", "qPCR", "其他", "自制"],
            }, ensure_ascii=False), encoding="utf-8")
            with closing(sqlite3.connect(server.DB_PATH)) as connection:
                connection.execute(
                    """CREATE TABLE projects (
                        id INTEGER PRIMARY KEY, title TEXT NOT NULL, project_type TEXT NOT NULL)"""
                )
                connection.execute(
                    """CREATE TABLE reagents (
                        id INTEGER PRIMARY KEY,
                        category TEXT NOT NULL,
                        name TEXT NOT NULL,
                        kit_for TEXT DEFAULT '')"""
                )
                connection.execute(
                    "INSERT INTO reagents (category, name, kit_for) VALUES ('试剂盒', '临时反转录', '逆转录')"
                )
                connection.execute(
                    "INSERT INTO reagents (category, name, kit_for) VALUES ('试剂盒', '临时染料', 'qPCR')"
                )
                connection.commit()
            server.init_db()
            loaded = options_store.load_options()
            ids = {item["label"]: item["id"] for item in loaded["kit_uses"]}
            self.assertEqual(ids["逆转录"], "rt")
            self.assertEqual(ids["qPCR"], "qpcr")
            self.assertTrue(ids["自制"].startswith("custom-"))
            self.assertEqual(ids["自制"], options_store.stable_custom_id("自制"))
            with closing(sqlite3.connect(server.DB_PATH)) as connection:
                connection.row_factory = sqlite3.Row
                stored = {
                    row["name"]: json.loads(row["uses"])
                    for row in connection.execute("SELECT name, uses FROM reagents")
                }
            self.assertEqual(stored["临时反转录"], ["rt"])
            self.assertEqual(stored["临时染料"], ["qpcr"])

    def test_renamed_labels_still_list_rt_qpcr_and_primers(self):
        with isolated_app():
            server.init_db()
            server.dispatch("POST", "/api/demo", {})
            options = options_store.load_options()
            for item in options["reagent_categories"]:
                if item["id"] == "kit":
                    item["label"] = "Kit"
                if item["id"] == "primer":
                    item["label"] = "Primer"
            for item in options["kit_uses"]:
                if item["id"] == "rt":
                    item["label"] = "RT"
                if item["id"] == "qpcr":
                    item["label"] = "qPCR mix"
            with server.connect() as connection:
                options_store.apply_options(connection, options)
                connection.commit()
            data = server.dispatch("GET", "/api/bootstrap", {})
            rt_kits = options_store.reagents_for(data["reagents"], data["options"], "kit", ["rt", "other"])
            qpcr_kits = options_store.reagents_for(data["reagents"], data["options"], "kit", ["qpcr"])
            primers = [
                item for item in options_store.reagents_for(data["reagents"], data["options"], "primer")
                if (item.get("gene") or "").lower() == "gapdh" and item.get("status") != "用完"
            ]
            self.assertTrue(rt_kits)
            self.assertTrue(qpcr_kits)
            self.assertTrue(primers)
            self.assertEqual(rt_kits[0]["category"], "Kit")
            self.assertEqual(rt_kits[0]["uses"], ["rt"])
            self.assertEqual(rt_kits[0]["kit_for"], "RT")
            self.assertEqual(qpcr_kits[0]["kit_for"], "qPCR mix")
            self.assertEqual(primers[0]["category"], "Primer")
            httpd = HTTPServer(("127.0.0.1", 0), server.Handler)
            port = httpd.server_address[1]
            holder = {}

            def fetch():
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/bootstrap") as response:
                    holder["payload"] = json.loads(response.read().decode("utf-8"))

            thread = threading.Thread(target=fetch)
            thread.start()
            httpd.handle_request()
            thread.join()
            httpd.server_close()
            payload = holder["payload"]
            self.assertTrue(options_store.reagents_for(payload["reagents"], payload["options"], "kit", ["rt", "other"]))
            self.assertTrue(options_store.reagents_for(payload["reagents"], payload["options"], "kit", ["qpcr"]))


if __name__ == "__main__":
    unittest.main()
