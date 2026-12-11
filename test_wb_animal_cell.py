"""Western、OGTT 曲线和细胞收获。只用临时库或临时图片。"""

import base64
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import calc_assays
import options_store
import server
import xlsx_assays


class WbAnimalTests(unittest.TestCase):
    def test_normalization_auc_and_workbooks(self):
        result = calc_assays.normalize_bands([
            {"lane": "1", "group": "C", "target": 100, "reference": 50},
            {"lane": "2", "group": "C", "target": 120, "reference": 60},
            {"lane": "3", "group": "T", "target": 200, "reference": 50},
        ], "C")
        folds = [row["fold"] for row in result["rows"]]
        self.assertAlmostEqual(folds[0], 1, places=6)
        self.assertAlmostEqual(folds[1], 1, places=6)
        self.assertAlmostEqual(folds[2], 2, places=6)
        self.assertAlmostEqual(calc_assays.auc_trapezoid([0, 30, 60, 120], [5, 9, 7, 5]), (5 + 9) / 2 * 30 + (9 + 7) / 2 * 30 + (7 + 5) / 2 * 60)
        animal = server.dispatch("POST", "/api/assays/animal", {"rows": [
            {"subject": "M1", "group": "C", "time": 0, "value": 5},
            {"subject": "M1", "group": "C", "time": 60, "value": 7},
            {"subject": "M2", "group": "T", "time": 0, "value": 5},
            {"subject": "M2", "group": "T", "time": 60, "value": 11},
        ], "control": "C"})
        self.assertAlmostEqual(next(row["auc"] for row in animal["auc"] if row["subject"] == "M1"), 360)
        self.assertTrue(animal["xlsx_base64"])
        blob = xlsx_assays.wb_workbook(result)
        self.assertTrue(blob.startswith(b"PK"))

    def test_cell_harvest_and_image_guard(self):
        temp = tempfile.TemporaryDirectory(prefix="lab-bench-cell-")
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
            project = server.dispatch("POST", "/api/projects", {"title": "细胞", "project_type": "细胞"})
            group = server.dispatch("POST", f"/api/projects/{project['id']}/groups", {"name": "对照", "code": "C"})
            study = server.dispatch("POST", f"/api/projects/{project['id']}/workflows", {"kind": "cell_culture", "name": "铺板"})
            self.assertEqual(study["entity"], "workflow")
            harvested = server.dispatch("POST", f"/api/projects/{project['id']}/harvest", {
                "samples": [{"code": "C1", "group_id": group["id"], "amount": 1, "unit": "份"}],
            })
            detail = server.dispatch("GET", f"/api/projects/{project['id']}", {})
            self.assertTrue(any(item["lot_code"].startswith("C1") for item in detail["lots"]))
            self.assertEqual(harvested["created"][0]["lot_ids"][0], detail["lots"][-1]["id"])
            image = path / "band.png"
            image.write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="))
            preview = server.dispatch("POST", "/api/preview-image", {"path": str(image)})
            self.assertEqual(preview["mime"], "image/png")
            self.assertTrue(preview["data"])
            with self.assertRaises(ValueError):
                server.dispatch("POST", "/api/preview-image", {"path": str(path / "notes.txt")})
        finally:
            for override in reversed(overrides):
                override.stop()
            for connection in connections:
                connection.close()
            temp.cleanup()


if __name__ == "__main__":
    unittest.main()
