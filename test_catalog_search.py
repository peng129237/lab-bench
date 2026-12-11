"""工作台摘要和检索。只用临时库。"""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import options_store
import server


class CatalogSearchTests(unittest.TestCase):
    def test_dashboard_counts_and_search_hits_demo_names(self):
        temp = tempfile.TemporaryDirectory(prefix="lab-bench-search-")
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
            server.dispatch("POST", "/api/demo", {})
            feed = server.dispatch("GET", "/api/dashboard", {})
            self.assertGreater(feed["kpis"]["reagents"], 0)
            self.assertGreater(feed["kpis"]["projects"], 0)
            self.assertGreaterEqual(feed["kpis"]["active"], 1)
            self.assertTrue(feed["recent"])
            found = server.dispatch("POST", "/api/search", {"q": "GAPDH"})
            titles = [item["title"] for group in found["groups"] for item in group["items"]]
            self.assertTrue(any("GAPDH" in title for title in titles))
            self.assertEqual(server.dispatch("POST", "/api/search", {"q": ""})["groups"], [])
        finally:
            for override in reversed(overrides):
                override.stop()
            for connection in connections:
                connection.close()
            temp.cleanup()


if __name__ == "__main__":
    unittest.main()
