"""多瓶库存、台账导入导出和新试剂字段。只用临时库。"""

import base64
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import options_store
import server


class BottleTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="lab-bench-bottle-")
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

    def stock(self, reagent_id):
        data = server.dispatch("GET", "/api/bootstrap", {})
        return next(item for item in data["reagents"] if item["id"] == reagent_id)

    def test_fefo_sum_refund_and_new_category_fields(self):
        drug = server.dispatch("POST", "/api/reagents", {
            "category": "小分子药物/抑制剂/激动剂",
            "name": "示例抑制剂",
            "storage": "-20℃",
            "uses": ["animal_dosing"],
            "stock_unit": "μL",
            "target_pathway": "DPP4",
            "solvent": "DMSO",
        })
        self.assertEqual(drug["extra"]["target_pathway"], "DPP4")
        self.assertEqual(drug["extra"]["solvent"], "DMSO")
        first = server.dispatch("POST", f"/api/reagents/{drug['id']}/bottles", {
            "lot": "早", "qty": 10, "unit": "μL", "expiry_date": "2026-01-01",
        })
        server.dispatch("POST", f"/api/reagents/{drug['id']}/bottles", {
            "lot": "晚", "qty": 10, "unit": "μL", "expiry_date": "2027-01-01",
        })
        self.assertAlmostEqual(self.stock(drug["id"])["stock_qty"], 20)
        project = server.dispatch("POST", "/api/projects", {"title": "瓶测试", "project_type": "人群"})
        saved = server.dispatch("POST", f"/api/projects/{project['id']}/records", {
            "kind": "generic", "title": "扣瓶", "record_date": "2026-12-01", "status": "已完成",
            "inputs": [], "reagents": [{"reagent_id": drug["id"], "amount": 4, "unit": "μL"}],
        })
        bottles = server.dispatch("GET", f"/api/reagents/{drug['id']}/bottles", {})
        early = next(item for item in bottles if item["lot"] == "早")
        late = next(item for item in bottles if item["lot"] == "晚")
        self.assertAlmostEqual(early["qty"], 6)
        self.assertAlmostEqual(late["qty"], 10)
        self.assertEqual(early["id"], first["id"])
        self.assertAlmostEqual(self.stock(drug["id"])["stock_qty"], 16)
        server.dispatch("DELETE", f"/api/records/{saved['id']}", {})
        bottles = server.dispatch("GET", f"/api/reagents/{drug['id']}/bottles", {})
        early = next(item for item in bottles if item["lot"] == "早")
        self.assertAlmostEqual(early["qty"], 10)
        self.assertAlmostEqual(self.stock(drug["id"])["stock_qty"], 20)
        server.dispatch("POST", f"/api/projects/{project['id']}/records", {
            "kind": "generic", "title": "指定晚瓶", "record_date": "2026-12-02", "status": "已完成",
            "inputs": [], "reagents": [{"reagent_id": drug["id"], "amount": 3, "unit": "μL", "bottle_id": late["id"]}],
        })
        bottles = server.dispatch("GET", f"/api/reagents/{drug['id']}/bottles", {})
        self.assertAlmostEqual(next(item["qty"] for item in bottles if item["lot"] == "早"), 10)
        self.assertAlmostEqual(next(item["qty"] for item in bottles if item["lot"] == "晚"), 7)

    def test_csv_preview_blocks_bad_rows_and_xlsx_round_trip(self):
        preview = server.dispatch("POST", "/api/reagents/import", {
            "csv": "分类,名称,保存条件\n不存在的分类,坏行,常温\n一般试剂,好试剂,常温\n",
            "commit": False,
        })
        self.assertFalse(preview["committed"])
        self.assertTrue(preview["rows"][0]["errors"])
        self.assertEqual(server.dispatch("GET", "/api/bootstrap", {})["reagents"], [])
        committed = server.dispatch("POST", "/api/reagents/import", {
            "csv": "分类,名称,保存条件,库存,库存单位,用途\n一般试剂,好试剂,常温,5,mL,蛋白提取\n",
            "commit": True,
        })
        self.assertTrue(committed["committed"])
        self.assertEqual(len(committed["created"]), 1)
        exported = server.dispatch("POST", "/api/reagents/export", {"format": "csv"})
        self.assertIn("好试剂", exported["csv"])
        workbook = server.dispatch("POST", "/api/reagents/export", {"format": "xlsx"})
        blob = base64.b64decode(workbook["xlsx_base64"])
        self.assertTrue(blob.startswith(b"PK"))
        again = server.dispatch("POST", "/api/reagents/import", {"xlsx_base64": workbook["xlsx_base64"], "commit": False})
        self.assertTrue(any(row["name"] == "好试剂" and not row["errors"] for row in again["rows"]))
        template = server.dispatch("GET", "/api/reagents/template", {})
        self.assertIn("分类", template["csv"])

    def test_missing_bottle_table_is_pending(self):
        with server.connect() as connection:
            connection.execute("DROP TABLE reagent_bottles")
            connection.commit()
            self.assertTrue(server.migration_pending(connection))
        server.init_db()
        with server.connect() as connection:
            self.assertIn("reagent_bottles", server.table_names(connection))
            self.assertFalse(server.migration_pending(connection))


if __name__ == "__main__":
    unittest.main()
