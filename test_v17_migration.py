"""v1.7 试剂列迁移与分类字段。只用临时库。"""

from contextlib import closing, contextmanager
from datetime import date
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import options_store
import server


OLD_OPTIONS = {
    "reagent_categories": [
        {"id": "kit", "label": "试剂盒"},
        {"id": "primer", "label": "引物"},
        {"id": "general", "label": "一般试剂"},
        {"id": "antibody", "label": "抗体"},
    ],
    "storage_conditions": ["常温", "4℃", "-20℃", "-80℃"],
    "kit_uses": ["RNA提取", "逆转录", "qPCR", "其他"],
    "project_types": ["人群", "动物", "细胞"],
    "workflow_types": [{"id": "qpcr", "label": "qPCR"}],
    "quantity_units": ["μL", "mL", "g", "份"],
}

OLD_REAGENTS = """
CREATE TABLE reagents (
    id INTEGER PRIMARY KEY,
    category TEXT NOT NULL,
    name TEXT NOT NULL,
    brand TEXT DEFAULT '',
    catalog_no TEXT DEFAULT '',
    lot TEXT DEFAULT '',
    storage TEXT DEFAULT '常温',
    arrival_date TEXT DEFAULT '',
    open_date TEXT DEFAULT '',
    location TEXT DEFAULT '',
    status TEXT DEFAULT '未开封',
    quantity_note TEXT DEFAULT '',
    effect TEXT DEFAULT '尚未使用',
    effect_note TEXT DEFAULT '',
    kit_for TEXT DEFAULT '',
    gene TEXT DEFAULT '',
    seq_f TEXT DEFAULT '',
    seq_r TEXT DEFAULT '',
    product_bp TEXT DEFAULT '',
    primer_source TEXT DEFAULT '',
    purification TEXT DEFAULT '',
    conc_note TEXT DEFAULT '',
    target TEXT DEFAULT '',
    clone_id TEXT DEFAULT '',
    host TEXT DEFAULT '',
    spec_note TEXT DEFAULT '',
    extra_info TEXT DEFAULT '',
    is_demo INTEGER DEFAULT 0,
    created_at TEXT DEFAULT ''
);
"""


@contextmanager
def isolated_app():
    temp = tempfile.TemporaryDirectory(prefix="lab-bench-v17-")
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


def column_names():
    with closing(sqlite3.connect(server.DB_PATH)) as connection:
        return {row[1] for row in connection.execute("PRAGMA table_info(reagents)")}


class MigrationTests(unittest.TestCase):
    def test_old_database_gains_columns_and_new_fields_round_trip(self):
        with isolated_app():
            options_store.OPTIONS_PATH.write_text(json.dumps(OLD_OPTIONS, ensure_ascii=False), encoding="utf-8")
            with closing(sqlite3.connect(server.DB_PATH)) as connection:
                connection.execute(
                    "CREATE TABLE projects (id INTEGER PRIMARY KEY, title TEXT NOT NULL, project_type TEXT NOT NULL)"
                )
                connection.executescript(OLD_REAGENTS)
                connection.execute(
                    "INSERT INTO reagents (category, name, storage, kit_for) VALUES ('试剂盒', '旧反转录', '-20℃', '逆转录')"
                )
                connection.commit()
            server.init_db()
            present = column_names()
            for name in (
                "uses", "extra_json", "expiry_date", "open_shelf_days", "supplier", "price",
                "purchaser", "owner", "stock_qty", "stock_unit", "min_qty", "cas_no", "hazard",
                "attachments", "light_protect", "deleted_at",
            ):
                self.assertIn(name, present)
            with closing(sqlite3.connect(server.DB_PATH)) as connection:
                connection.row_factory = sqlite3.Row
                legacy = connection.execute("SELECT uses, kit_for FROM reagents").fetchone()
            self.assertEqual(json.loads(legacy["uses"]), ["rt"])
            self.assertEqual(legacy["kit_for"], "逆转录")

            options = options_store.load_options()
            for item in options["reagent_categories"]:
                if item["id"] == "kit":
                    item["label"] = "Kit"
            with server.connect() as connection:
                options_store.apply_options(connection, options)
                connection.commit()
            filled = options_store.fill_defaults()
            labels = {item["id"]: item["label"] for item in filled["reagent_categories"]}
            self.assertEqual(labels["kit"], "Kit")
            self.assertIn("exposure", labels)
            self.assertIn("液氮", filled["storage_conditions"])
            self.assertIn("干燥", filled["storage_conditions"])
            self.assertIn("危化品柜", filled["storage_conditions"])
            self.assertIn("wb", {item["id"] for item in filled["kit_uses"]})
            self.assertEqual(options_store.load_options()["reagent_categories"][0]["label"], "Kit")

            created = server.dispatch("POST", "/api/reagents", {
                "category": "受试物/暴露物",
                "name": "TiO2 测试",
                "storage": "干燥",
                "status": "未开封",
                "uses": ["elisa", "stain"],
                "particle_size": "25 nm",
                "crystal": "锐钛矿",
                "disperse_medium": "水",
                "disperse_method": "超声",
                "surface": "无",
                "expiry_date": "2000-01-01",
                "open_shelf_days": 30,
                "stock_qty": 10,
                "stock_unit": "g",
                "min_qty": 1,
                "cas_no": "13463-67-7",
                "light_protect": 1,
                "supplier": "测试供应商",
                "attachments": ["D:\\lab\\coa.pdf"],
            })
            self.assertEqual(created["status"], "未开封")
            self.assertTrue(server.reagent_is_expired(created))
            self.assertEqual(created["extra"]["particle_size"], "25 nm")
            self.assertEqual(created["extra"]["crystal"], "锐钛矿")
            self.assertEqual(created["uses"], ["elisa", "stain"])
            self.assertEqual(created["kit_for"], "ELISA")
            self.assertEqual(created["light_protect"], 1)
            self.assertEqual(created["attachments"], ["D:\\lab\\coa.pdf"])
            again = server.dispatch("GET", "/api/bootstrap", {})
            saved = next(item for item in again["reagents"] if item["id"] == created["id"])
            self.assertEqual(saved["extra"]["disperse_method"], "超声")
            self.assertEqual(saved["status"], "未开封")
            self.assertEqual(saved["stock_qty"], 10)
            self.assertEqual(saved["open_shelf_days"], 30)
            self.assertIn("exposure", again["reagent_schema"])
            self.assertIn("快用完", again["reagent_status"])

            samples = {
                "耗材": ("spec", "96 孔"),
                "细胞系/菌株": ("organism", "人"),
                "酶/蛋白": ("activity", "10 U"),
                "质粒/载体": ("backbone", "pUC"),
                "化学品/危化品": ("formula", "NaCl"),
                "标准品/对照品": ("solvent", "水"),
                "培养基/血清": ("serum", "FBS"),
                "动物饲料": ("formula_code", "D12492"),
            }
            for category, (key, value) in samples.items():
                row = server.dispatch("POST", "/api/reagents", {
                    "category": category, "name": category + " 样品", "storage": "常温", key: value,
                })
                self.assertEqual(row["extra"][key], value)
            primer = server.dispatch("POST", "/api/reagents", {
                "category": "引物", "name": "引物样品", "storage": "-20℃", "gene": "gapdh", "seq_f": "atcg",
            })
            self.assertEqual(primer["gene"], "gapdh")
            self.assertEqual(primer["seq_f"], "ATCG")
            self.assertEqual(primer["extra"], {})
            general = server.dispatch("POST", "/api/reagents", {
                "category": "一般试剂", "name": "一般样品", "storage": "常温", "spec_note": "500 mL", "uses": ["wb"],
            })
            self.assertEqual(general["spec_note"], "500 mL")
            self.assertEqual(general["uses"], ["wb"])
            self.assertEqual(general["kit_for"], "WB")

    def test_alert_flags_and_search(self):
        day = date(2026, 6, 15)
        self.assertEqual(server.reagent_alerts({"expiry_date": "2026-06-01"}, day), ["expired"])
        self.assertEqual(server.reagent_alerts({"expiry_date": "2026-07-01"}, day), ["expiring"])
        self.assertEqual(server.reagent_alerts({"expiry_date": "2026-08-01"}, day), [])
        self.assertIn("low", server.reagent_alerts({"stock_qty": 1, "min_qty": 2}, day))
        self.assertNotIn("low", server.reagent_alerts({"stock_qty": 2, "min_qty": 2}, day))
        self.assertNotIn("low", server.reagent_alerts({"stock_qty": 0}, day))
        self.assertIn("opened", server.reagent_alerts({"open_date": "2026-05-01", "open_shelf_days": 30}, day))
        self.assertNotIn("opened", server.reagent_alerts({"open_date": "2026-06-01", "open_shelf_days": 30}, day))
        combined = set(server.reagent_alerts({
            "expiry_date": "2026-06-01", "stock_qty": 0, "min_qty": 1,
            "open_date": "2026-01-01", "open_shelf_days": 10,
        }, day))
        self.assertEqual(combined, {"expired", "low", "opened"})
        item = {"name": "SYBR", "catalog_no": "A1", "lot": "B2", "gene": "GAPDH", "target": "", "cas_no": "50-00-0", "location": "冰箱"}
        self.assertTrue(server.reagent_matches_query(item, "gap"))
        self.assertTrue(server.reagent_matches_query(item, "50-00"))
        self.assertFalse(server.reagent_matches_query(item, "不存在"))


if __name__ == "__main__":
    unittest.main()
