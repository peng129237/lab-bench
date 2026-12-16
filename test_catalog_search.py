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
            project = server.dispatch("POST", "/api/demo", {})["project_id"]
            server.dispatch("POST", f"/api/projects/{project}/records", {
                "title":"记录", "record_date":"2026-11-05", "kind":"histology", "status":"进行中"
            })
            feed = server.dispatch("GET", "/api/dashboard", {})
            self.assertGreater(feed["kpis"]["reagents"], 0)
            self.assertGreater(feed["kpis"]["projects"], 0)
            self.assertGreaterEqual(feed["kpis"]["active"], 1)
            self.assertTrue(feed["recent"])
            self.assertTrue(any(row["record_id"] for row in feed["recent"]))
            plate = next(item for item in feed["recent"] if item["step"] == "qpcr")
            self.assertEqual(len(plate["wells"]), 32)
            self.assertEqual(set(plate["wells"][0]), {"position", "gene"})
            self.assertEqual({w["gene"] for w in plate["wells"]}, {"GAPDH", "YWHAZ", "DPP4", "GLP1R"})
            self.assertFalse(any("wells" in item for item in feed["recent"] if item is not plate))
            found = server.dispatch("POST", "/api/search", {"q": "GAPDH"})
            titles = [item["title"] for group in found["groups"] for item in group["items"]]
            self.assertTrue(any("GAPDH" in title for title in titles))
            self.assertEqual(server.dispatch("POST", "/api/search", {"q": ""})["groups"], [])
            box = server.dispatch("POST", "/api/boxes", {"name":"A-01", "rows":9, "cols":9})
            for i in range(50):
                server.dispatch("POST", f"/api/projects/{project}/records", {
                    "title": f"近期 {i}", "record_date":"2026-11-06", "kind":"histology", "status":"进行中"
                })
            for size in (8, 24, 48):
                choices = {"mode":"calendar", "limit":size}
                server.dispatch("PUT", "/api/dashboard", {**choices, "title":"should not persist"})
                page = server.dispatch("GET", "/api/dashboard", {})
                self.assertEqual(page["choices"], choices)
                self.assertEqual(page["boxes"], [{"id":box["id"], "name":"A-01"}])
                self.assertEqual(len(page["recent"]),size)
                self.assertEqual(page["recent"][0]["title"], "近期 49")
                self.assertEqual(page["recent"][-1]["title"], f"近期 {50-size}")
                self.assertFalse(any("wells" in row for row in page["recent"]))
            with self.assertRaises(ValueError):
                server.dispatch("PUT", "/api/dashboard", {"mode":"calendar","limit":50000})
            with self.assertRaises(ValueError):
                server.dispatch("PUT", "/api/dashboard", {"mode":"other","limit":24})
            self.assertEqual(server.dispatch("GET", "/api/dashboard", {})["choices"], choices)
        finally:
            for override in reversed(overrides):
                override.stop()
            for connection in connections:
                connection.close()
            temp.cleanup()


if __name__ == "__main__":
    unittest.main()
