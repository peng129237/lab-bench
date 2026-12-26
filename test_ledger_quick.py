"""试剂台账快捷操作。仅使用隔离的模拟台账。"""

import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import patch

import ledger_quick
import options_store
import server


class LedgerQuickTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="labbench-quick-")
        self.addCleanup(temp.cleanup)
        path = Path(temp.name)
        self.original_connect = server.connect
        opened = []

        def connect():
            db = self.original_connect()
            opened.append(db)
            return db

        self.addCleanup(lambda: [db.close() for db in opened])
        for override in (patch.object(server, "DATA", path), patch.object(server, "DB_PATH", path / "check.sqlite"),
                         patch.object(options_store, "OPTIONS_PATH", path / "options.json")):
            override.start()
            self.addCleanup(override.stop)
        server.init_db()
        # Re-close older route connections before Windows removes this test folder.
        override = patch.object(server, "connect", connect)
        override.start()
        self.addCleanup(override.stop)
        self.today = date.today().isoformat()
        self.sequence = 0
        self.reagent()

    def reagent(self, **changes):
        payload = {"name": "测试试剂", "category": "一般试剂", "storage": "常温", "lot": "原批",
                   "stock_qty": 5, "stock_unit": "mL", "min_qty": 3, "open_shelf_days": 15, **changes}
        self.rid = server.dispatch("POST", "/api/reagents", payload)["id"]
        self.path = "/api/reagents/" + str(self.rid)

    def stock(self, rid=None):
        with closing(server.connect()) as db:
            return next(item for item in ledger_quick.visible_reagents(db) if item["id"] == (rid or self.rid))

    def get(self, suffix="quick-use"):
        return server.dispatch("GET", self.path + "/" + suffix, {})

    def payload(self, **changes):
        self.sequence += 1
        return {"revision": self.get()["revision"], "operation_id": f"ledger_test_{self.sequence}",
                "amount": 1000, "unit": "μL", "date": self.today, **changes}

    def post(self, body, action="quick-use"):
        return server.dispatch("POST", self.path + "/" + action, body)

    def test_favorite_and_bottle_labels_survive_reopening(self):
        self.assertFalse(self.stock()["favorite"])
        server.dispatch("PUT", self.path + "/favorite", {"favorite": True})
        bottle = self.post({"qty": 6, "unit": "mL", "location": "东架", "lot": "A"}, "bottles")
        server.init_db()
        self.assertTrue(self.stock()["favorite"])
        self.assertEqual(self.stock()["bottle_refs"], [{"id": bottle["id"], "location": "东架", "lot": "A"}])
        with self.assertRaises(ValueError):
            server.dispatch("PUT", self.path + "/favorite", {"favorite": "false"})
        server.dispatch("PUT", self.path + "/favorite", {"favorite": False})
        self.assertFalse(self.stock()["favorite"])

    def test_use_and_undo_are_idempotent_and_audited(self):
        before = self.stock()
        body = self.payload(note="单独领用")
        first = self.post(body)
        self.assertEqual(self.post(body), first)
        self.assertEqual(self.stock()["stock_qty"], 4)
        self.assertIn("单独领用", self.get("usage")[0]["experiment"])
        self.assertTrue(self.get()["recent"]["can_undo"])
        with self.assertRaisesRegex(ValueError, "其他内容"):
            self.post({**body, "amount": 2})
        with self.assertRaisesRegex(ValueError, "已变化"):
            self.post({**body, "operation_id": "concurrent_retry"})
        with self.assertRaisesRegex(ValueError, "库存已变化"):
            server.dispatch("PUT", self.path, {**before, "expected_stock": [5, "mL", "未开封", "", ""]})
        undo = self.payload(usage_id=first["usage_id"])
        result = self.post(undo, "quick-undo")
        self.assertEqual(self.post(undo, "quick-undo"), result)
        self.assertEqual(self.stock(), before)
        self.assertEqual(self.get("usage"), [])
        self.assertIsNone(self.get()["recent"])
        with closing(server.connect()) as db:
            self.assertEqual(db.execute("SELECT applied FROM reagent_usage").fetchone()[0], 0)
            self.assertEqual([r[0] for r in db.execute("SELECT action FROM audit_log WHERE entity='reagent' ORDER BY id")],
                             ["create", "领用", "撤销领用"])

    def test_undo_rejects_changes_and_older_debits(self):
        first = self.post(self.payload())
        second = self.post(self.payload(amount=2, unit="mL"))
        self.assertEqual(self.stock()["stock_qty"], 2)
        with self.assertRaises(ValueError):
            self.post(self.payload(usage_id=first["usage_id"]), "quick-undo")
        server.dispatch("PUT", self.path, {**self.stock(), "stock_qty": 9})
        self.assertFalse(self.get()["recent"]["can_undo"])
        with self.assertRaises(ValueError):
            self.post(self.payload(usage_id=second["usage_id"]), "quick-undo")
        self.assertEqual(self.stock()["stock_qty"], 9)

    def test_bottle_selection_expiry_and_exact_undo(self):
        yesterday = (date.today() - timedelta(days=1)).isoformat()
        bad = self.post({"lot": "已过期", "unit": "μL", "qty": 20, "expiry_date": yesterday}, "bottles")
        new = self.post({"lot": "可领用", "unit": "μL", "qty": 700, "expiry_date": self.today}, "bottles")
        before = self.get("bottles")
        self.assertEqual(self.get()["targets"][0]["id"], new["id"])
        for bid in (None, bad["id"], -1, True):
            with self.assertRaises(ValueError):
                self.post(self.payload(bottle_id=bid, amount=1))
        saved = self.post(self.payload(bottle_id=new["id"], amount=0.7, unit="mL"))
        self.assertAlmostEqual(self.stock()["stock_qty"], 0.02)
        self.post(self.payload(usage_id=saved["usage_id"]), "quick-undo")
        self.assertEqual(self.get("bottles"), before)
        self.assertAlmostEqual(self.stock()["stock_qty"], 0.72)
        server.dispatch("PUT", self.path, {**self.stock(), "stock_qty": 99, "stock_unit": "g"})
        self.assertAlmostEqual(self.stock()["stock_qty"], 0.72)
        self.assertEqual(self.stock()["stock_unit"], "mL")

    def test_invalid_uses_never_write(self):
        cases = [{"amount": x} for x in (None, "", -1, 0, True, "NaN", "inf", 5001, 1e-24)]
        cases.extend([{"unit": "g"}, {"unit": ""}, {"operation_id": ""}, {"revision": ""},
                      {"date": "2000-01-01"}, {"note": "长" * 201}])
        for changes in cases:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.post(self.payload(**changes))
        self.assertEqual(self.stock()["stock_qty"], 5)
        for fields in ({"stock_qty": None}, {"stock_unit": ""}, {"status": "借出"}, {"status": "报废"},
                       {"expiry_date": "2001-01-01"}, {"open_date": "2001-01-01"}):
            self.reagent(**fields)
            with self.assertRaises(ValueError):
                self.post(self.payload())
        with closing(server.connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM reagent_usage").fetchone()[0], 0)

    def test_open_today_and_new_arrival_keep_existing_lot(self):
        previous = self.stock()
        opening = self.payload()
        self.post(opening, "quick-open")
        self.post(opening, "quick-open")
        self.assertEqual(self.stock()["open_date"], self.today)
        self.assertEqual(self.stock()["status"], "使用中")
        with self.assertRaisesRegex(ValueError, "库存已变化"):
            server.dispatch("PUT", self.path, {**previous, "expected_stock": [5, "mL", "未开封", "", ""]})
        with self.assertRaises(ValueError):
            self.post(self.payload(), "quick-open")
        self.assertEqual(self.get()["arrival"]["mode"], "split")
        arrival = self.payload(qty=400, mode="split", lot="新批", location="西架")
        saved = self.post(arrival, "quick-arrival")
        self.assertEqual(self.post(arrival, "quick-arrival"), saved)
        self.assertAlmostEqual(self.stock()["stock_qty"], 5.4)
        original, incoming = self.get("bottles")
        self.assertEqual(original["lot"], "原批")
        self.assertEqual(original["open_date"], self.today)
        self.assertEqual(incoming["location"], "西架")
        self.assertEqual(incoming["arrival_date"], self.today)
        self.assertEqual(self.get()["arrival"]["mode"], "bottle")
        self.post(self.payload(bottle_id=incoming["id"]), "quick-open")
        self.assertEqual(self.get("bottles")[1]["open_date"], self.today)
        self.post(self.payload(mode="bottle", lot="第三批", qty=100), "quick-arrival")
        self.assertAlmostEqual(self.stock()["stock_qty"], 5.5)

    def test_failed_split_rolls_back_and_first_arrival_can_set_unit(self):
        for bad in ({"qty": 0}, {"unit": "g"}, {"expiry_date": "2020-01-01"}, {"mode": "first"}):
            with self.assertRaises(ValueError):
                self.post(self.payload(**{"qty": 2, "mode": "split", **bad}), "quick-arrival")
        self.assertEqual(self.get("bottles"), [])
        self.assertEqual(self.stock()["stock_qty"], 5)
        self.reagent(stock_qty=None, stock_unit="")
        self.post(self.payload(mode="first", qty=100), "quick-arrival")
        self.assertEqual(self.stock()["stock_qty"], 100)
        self.assertEqual(self.stock()["stock_unit"], "μL")

    def test_open_when_untracked_and_reject_expired_or_mixed_units(self):
        self.reagent(stock_qty=None, stock_unit="")
        self.assertTrue(self.get()["targets"][0]["can_open"])
        self.post(self.payload(), "quick-open")
        self.assertEqual(self.stock()["open_date"], self.today)
        self.reagent(expiry_date="2000-04-05")
        with self.assertRaises(ValueError):
            self.post(self.payload(), "quick-open")
        with self.assertRaisesRegex(ValueError, "单位"):
            self.post({"qty": 9, "unit": "g"}, "bottles")
        self.assertEqual(self.get("bottles"), [])

    def test_record_linked_usage_is_never_undone_or_redirected(self):
        project = server.dispatch("POST", "/api/projects", {"title": "模拟项目", "project_type": "人群"})
        saved = server.dispatch("POST", f"/api/projects/{project['id']}/records", {
            "kind": "generic", "title": "已登记用量", "record_date": self.today, "status": "已完成", "inputs": [],
            "reagents": [{"reagent_id": self.rid, "amount": 1, "unit": "mL"}]})
        self.assertIsNone(self.get()["recent"])
        with self.assertRaises(ValueError):
            self.post(self.payload(usage_id=self.get("usage")[0]["id"]), "quick-undo")
        self.assertEqual(self.get()["arrival"]["mode"], "separate")
        with self.assertRaises(ValueError):
            self.post(self.payload(qty=250, mode="split"), "quick-arrival")
        new = self.post(self.payload(qty=250, mode="separate", lot="新批"), "quick-arrival")
        self.assertNotEqual(self.rid, new["reagent_id"])
        self.assertEqual(self.stock()["stock_qty"], 4)
        self.assertEqual(self.get("bottles"), [])
        server.dispatch("DELETE", f"/api/records/{saved['id']}", {})
        self.assertEqual(self.stock()["stock_qty"], 5)
        self.assertEqual(self.stock(new["reagent_id"])["stock_qty"], 250)
        self.assertEqual(self.stock(new["reagent_id"])["min_qty"], 3000)

    def test_separate_arrival_invalidates_other_open_forms_without_blocking_new_bottles(self):
        self.reagent(status="已过期", expiry_date="2000-04-05")
        self.assertEqual(self.get()["arrival"]["mode"], "separate")
        body = self.payload(qty=400, mode="separate", lot="批次B")
        stale = self.payload(qty=400, mode="separate", lot="批次B")
        arrival = self.post(body, "quick-arrival")
        self.assertEqual(self.post(body, "quick-arrival"), arrival)
        with self.assertRaisesRegex(ValueError, "刷新"):
            self.post(stale, "quick-arrival")
        self.assertEqual(self.stock(arrival["reagent_id"])["stock_qty"], 400)
        self.assertEqual(self.stock()["stock_qty"], 5)
        self.assertNotEqual(self.get()["revision"], body["revision"])
        next_bottle = self.post(self.payload(qty=400, mode="separate", lot="批次B"), "quick-arrival")
        self.assertNotEqual(next_bottle["reagent_id"], arrival["reagent_id"])

    def test_parallel_submits_apply_only_once(self):
        body = self.payload()
        # Avoid re-closing connections created and already closed by worker threads.
        with patch.object(server, "connect", self.original_connect):
            with ThreadPoolExecutor(max_workers=3) as pool:
                saved = list(pool.map(self.post, [body] * 3))
        self.assertEqual(len({entry["usage_id"] for entry in saved}), 1)
        self.assertEqual(self.stock()["stock_qty"], 4)


if __name__ == "__main__":
    unittest.main()
