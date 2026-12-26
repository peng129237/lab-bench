"""Records never post usage or advance status by saving a local draft."""
import copy
import json
import unittest

import server
import test_records


class DraftTests(unittest.TestCase):
    setUp = test_records.RecordTests.setUp
    tearDown = test_records.RecordTests.tearDown

    def prepare(self):
        record = server.dispatch("POST", f"/api/projects/{self.project_id}/records", {
            "kind": "histology", "title": "起始记录", "record_date": "2026-01-01",
        })
        self.id = record["id"]
        self.record_path = f"/api/records/{self.id}"
        self.path = self.record_path + "/draft"
        self.lot = self.detail()["lots"][0]
        self.draft = {"title": "修订草稿", "record_date": "2026-01-02", "objective": "待确认",
                      "steps": [{"text": "暂存 2 min", "done": False}],
                      "results_table": {"columns": ["编号", "结果"], "rows": [["001", "0"]]},
                      "attachments": ["示例.txt"], "inputs": [
                          {"lot_id": self.lot["id"], "amount": "1", "unit": self.lot["unit"]}],
                      "reagents": [], "tags": "", "sop_ref": ""}
        self.base = {"record_revision": record["record_revision"]}
        self.assertEqual(self.get(), {**self.base, "draft": None})

    def detail(self):
        return server.dispatch("GET", f"/api/projects/{self.project_id}", {})

    def get(self):
        return server.dispatch("GET", self.path, {})

    def put(self, draft, token=None):
        return server.dispatch("PUT", self.path, {**self.base, "draft_token": token, "draft": draft})

    def row(self):
        return next(r for r in self.detail()["records"] if r["id"] == self.id)

    def test_save_reopen_commit_and_clear(self):
        self.prepare()
        original = self.row()
        result = self.put(self.draft)
        self.assertNotIn("draft", result)
        self.assertEqual(self.get()["draft"], self.draft)
        self.assertEqual(self.row(), original)
        self.assertEqual(self.lot["remaining_ul"], self.detail()["lots"][0]["remaining_ul"])
        self.assertNotIn("修订草稿", json.dumps(self.detail(), ensure_ascii=False))
        payload = {**self.draft, **self.base, "draft_token": result["draft_token"]}
        # A failed final save cannot erase the draft or partially apply inventory.
        invalid = copy.deepcopy(payload)
        invalid["inputs"][0]["amount"] = "99999999"
        with self.assertRaises(ValueError):
            server.dispatch("PUT", self.record_path, invalid)
        self.assertEqual(self.get()["draft"], self.draft)
        self.assertEqual(self.row(), original)
        saved = server.dispatch("PUT", self.record_path, payload)
        self.assertNotEqual(saved["record_revision"], self.base["record_revision"])
        self.assertEqual(saved["title"], "修订草稿")
        self.assertEqual(saved["results_table"]["rows"], [["001", "0"]])
        self.assertIsNone(self.get()["draft"])
        self.assertLess(self.detail()["lots"][0]["remaining_ul"], self.lot["remaining_ul"])
        with self.assertRaisesRegex(ValueError, "记录已在其他窗口更新"):
            self.put(self.draft)
        with self.assertRaisesRegex(ValueError, "记录已在其他窗口更新"):
            server.dispatch("PUT", self.record_path, payload)

    def test_stale_clients_cannot_overwrite_or_discard(self):
        self.prepare()
        first = self.put(self.draft)
        second = self.put({**self.draft, "title": "新草稿"}, first["draft_token"])
        self.assertNotEqual(first["draft_token"], second["draft_token"])
        for attempt in (None, self.draft):
            with self.assertRaisesRegex(ValueError, "草稿已在其他窗口更新"):
                self.put(attempt, first["draft_token"])
        with self.assertRaises(ValueError):
            server.dispatch("PUT", self.record_path, {"title": "老客户端"})
        with self.assertRaisesRegex(ValueError, "草稿已在其他窗口更新"):
            server.dispatch("PUT", self.record_path, {**self.base, **self.draft, "draft_token": first["draft_token"]})
        self.assertEqual(self.get()["draft"]["title"], "新草稿")
        self.put(None, second["draft_token"])
        self.assertIsNone(self.get()["draft"])
        self.assertEqual(self.row()["title"], "起始记录")

    def test_bad_draft_keeps_previous_data(self):
        self.prepare()
        first = self.put(self.draft)
        for invalid in ({"id": self.id + 1}, {"steps": [123]},
                        {"results_table": {"columns": ["编号"], "rows": [["1", "2"]]}},
                        {"inputs": [{"lot_id": 999999}]}, {"reagents": [{"reagent_id": "1"}]},
                        {"sop_id": -1}, {"attachments": [None]}):
            with self.assertRaises(ValueError):
                self.put(invalid, first["draft_token"])
        self.assertEqual(self.get()["draft"], self.draft)

    def test_legacy_record_change_never_silently_reapplies_old_draft(self):
        self.prepare()
        marker = self.put(self.draft)
        with server.connect() as db:
            db.execute("UPDATE records SET title=? WHERE id=?", ("外部变化", self.id))
        stale = self.get()
        self.assertTrue(stale["stale"])
        self.assertEqual(stale["record_revision"], self.row()["record_revision"])
        self.assertEqual(stale["draft"], self.draft)
        with self.assertRaises(ValueError):
            self.put(self.draft, marker["draft_token"])
        self.base["record_revision"] = stale["record_revision"]
        self.put(None, marker["draft_token"])
        self.assertIsNone(self.get()["draft"])

    def test_recycling_record_and_project_removes_drafts(self):
        self.prepare()
        self.put(self.draft)
        server.dispatch("DELETE", self.record_path, {})
        with self.assertRaises(ValueError):
            self.get()
        with server.connect() as db:
            self.assertFalse(db.execute("SELECT 1 FROM workspace_preferences WHERE key LIKE 'record-draft:%'").fetchall())
            trash_id = db.execute("SELECT id FROM trash WHERE entity='record' AND entity_id=?", (self.id,)).fetchone()[0]
            server.restore_trash(db, trash_id)
        self.assertIsNone(self.get()["draft"])
        self.base = {"record_revision": self.row()["record_revision"]}
        self.put(self.draft)
        with server.connect() as db:
            server.soft_delete_project(db, self.project_id)
            self.assertFalse(db.execute("SELECT 1 FROM workspace_preferences WHERE key LIKE 'record-draft:%'").fetchall())
        with self.assertRaises(ValueError):
            self.get()
        with self.assertRaises(ValueError):
            self.put(self.draft)


if __name__ == "__main__":
    unittest.main()
