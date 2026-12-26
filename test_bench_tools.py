"""Desktop qPCR setup drafts. Every operation uses a newly created demo notebook."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import server


class PlateDraftTests(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for target, key, value in ((server, "DATA", folder), (server, "DB_PATH", folder / "lab.sqlite"),
                                   (server.options_store, "OPTIONS_PATH", folder / "options.json")):
            self.enterContext(patch.object(target, key, value))
        handles = []
        connect = server.connect

        def tracked():
            con = connect()
            handles.append(con)
            return con

        self.enterContext(patch.object(server, "connect", tracked))
        self.addCleanup(lambda: [h.close() for h in handles])
        server.init_db()
        self.project = server.dispatch("POST", "/api/demo", {})["project_id"]
        self.connection = server.connect()
        self.flow = self.detail()["workflows"][0]
        self.wid = self.flow["id"]
        self.url = f"/api/workflows/{self.wid}/plate"
        self.plate = next(r for r in self.flow["runs"] if r["step"] == "qpcr")
        first = self.plate["wells"][0]
        self.lid = first["lot_id"]
        self.well = dict(first, row=first["row_letter"], col=first["col_num"])
        self.d = {
            "title": "暂存示例", "date": "2026-12-01", "note": "私有备注不要进入工作台摘要",
            "orientation": "sample_row", "replicates": 2, "extra": 0, "geneText": first["gene"],
            "genes": [{"gene": first["gene"], "primer_id": first["primer_id"]}],
            "wells": [self.well], "dilutions": ["10倍"], "sybr": str(self.plate["sybr_reagent_id"]),
            "lines": [{"lot_id": self.lid, "sample_id": first["sample_id"], "label": first["label"], "use": ""}],
        }

    def detail(self):
        return server.dispatch("GET", f"/api/projects/{self.project}", {})

    def post(self, **kwargs):
        return server.dispatch("POST", "/api/bench/plate-draft", {"workflow_id": self.wid, **kwargs})

    def stock(self):
        return [(item["id"], item["remaining_ul"], item["status"]) for item in self.detail()["lots"]]

    def submit(self, token=None, **kwargs):
        return server.dispatch("POST", self.url, {
            "title": "正式排板", "run_date": "2026-12-01", "wells": [self.well], "plate_draft_token": token,
            **kwargs,
        })

    def test_optional_dashboard_actions_persist_and_ignore_invalid_lists(self):
        read = lambda: server.dispatch("GET", "/api/bootstrap", {})["toolbar"]
        write = lambda keys: server.dispatch("PUT", "/api/bench/toolbar", {"keys": keys})
        self.assertIsNone(read())
        chosen = ["math", "daily", "progress", "mobile", "pick"]
        self.assertEqual(write(chosen)["keys"], chosen)
        for invalid in (["pick", "pick"], chosen + ["use"], ["restore"], ["<b>"], [1], {}, None):
            with self.assertRaises(ValueError):
                write(invalid)
            self.assertEqual(read(), chosen)
        write([])
        self.assertEqual(read(), [])

    def test_summary_omits_private_fields_and_preview_leaves_inventory_unchanged(self):
        before = self.detail()
        self.assertIsNone(self.post()["token"])
        token = self.post(draft=self.d)["token"]
        self.assertNotIn("draft", self.post())
        self.assertEqual(self.post(load=True)["draft"], self.d)
        summary = server.dispatch("GET", "/api/bench/summary", {})
        self.assertEqual([(d["id"], d["step"]) for d in summary["drafts"]], [(self.wid, "qpcr")])
        self.assertEqual(summary["workflows"][0]["plates"], 1)
        for field in (self.d["note"], token, "wells", "geneText"):
            self.assertNotIn(field, json.dumps(summary, ensure_ascii=False))
        self.post(token=token, draft=None)
        self.assertEqual(self.detail(), before)
        self.assertFalse(server.dispatch("GET", "/api/bench/summary", {})["drafts"])

    def test_stale_token_cannot_replace_delete_or_submit_another_snapshot(self):
        old = self.post(draft=self.d)["token"]
        latest = self.post(token=old, draft={**self.d, "title": "新窗口"})["token"]
        for patch_data in ({"draft": self.d}, {"draft": None}):
            with self.assertRaisesRegex(ValueError, "暂存内容已变化"):
                self.post(token=old, **patch_data)
        with self.assertRaisesRegex(ValueError, "暂存内容已变化"):
            self.submit(old)
        self.assertEqual(self.post()["token"], latest)
        self.assertEqual(self.post(load=True)["draft"]["title"], "新窗口")

    def test_unrelated_new_plate_does_not_consume_the_existing_draft(self):
        token = self.post(draft=self.d)["token"]
        self.submit()
        self.assertEqual(self.post()["token"], token)

    def test_invalid_sample_or_lot_and_duplicate_wells_are_rejected(self):
        changes = [
            {"lines": self.d["lines"] * 2}, {"wells": [self.well, self.well]},
            {"lines": []}, {"wells": [dict(self.well, lot_id=None)]},
            {"wells": [dict(self.well, sample_id=self.well["sample_id"] + 500)]},
            {"wells": [dict(self.well, label="其他样本")]},
            {"wells": [dict(self.well, col=1.5)]}, {"wells": [dict(self.well, row="I")]},
            {"wells": [dict(self.well, gene="其他靶标")]}, {"dilutions": [{}]},
            {"replicates": 0}, {"extra": -1}, {"orientation": "unknown"},
            {"lines": [dict(self.d["lines"][0], use=3)]},
        ]
        before = self.stock()
        for change in changes:
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.post(draft={**self.d, **change})
        self.assertIsNone(self.post()["token"])
        self.assertEqual(self.stock(), before)

    def test_other_workflow_and_wrong_kind_cannot_borrow_cdna(self):
        with self.connection:
            other = self.connection.execute("INSERT INTO workflows (project_id,kind,name) VALUES (?,'qpcr','另一项')",
                                            (self.project,)).lastrowid
            elisa = self.connection.execute("INSERT INTO workflows (project_id,kind,name) VALUES (?,'elisa','其他类型')",
                                            (self.project,)).lastrowid
        for wid in (other, elisa, True, -1, str(self.wid)):
            with self.subTest(wid=wid), self.assertRaises(ValueError):
                self.post(workflow_id=wid, draft=self.d)

    def test_pooled_irc_does_not_need_a_cdna_lot(self):
        pool = dict(self.well, role="irc", label="IRC · pool", sample_id=None, lot_id=None)
        draft = {**self.d, "lines": [], "wells": [pool], "ircLotId": "pooled"}
        token = self.post(draft=draft)["token"]
        self.assertEqual(self.post(load=True)["draft"]["wells"][0]["role"], "irc")
        before = self.stock()
        self.submit(token, wells=[pool])
        self.assertEqual(self.stock(), before)

    def test_inactive_material_or_changed_primer_prevents_stale_recovery(self):
        token = self.post(draft=self.d)["token"]
        with self.connection:
            self.connection.execute("UPDATE lots SET status='丢失' WHERE id=?", (self.lid,))
        with self.assertRaisesRegex(ValueError, "不可用"):
            self.post(load=True)
        with self.connection:
            self.connection.execute("UPDATE lots SET status='在库' WHERE id=?", (self.lid,))
            self.connection.execute("UPDATE reagents SET name='已改名' WHERE id=?", (self.well["primer_id"],))
        with self.assertRaisesRegex(ValueError, "已改变"):
            self.submit(token)
        self.assertEqual(self.post()["token"], token)
        self.post(token=token, draft=None)

    def test_failure_rolls_back_consumption_and_does_not_post_hidden_or_duplicate_usage(self):
        token = self.post(draft=self.d)["token"]
        original = self.detail()
        use = {"lot_id": self.lid, "volume_used_ul": 1}
        for fields in ({"uses": [dict(use, volume_used_ul=100000)]}, {"uses": [use, use]},
                       {"uses": [dict(use, lot_id=self.lid + 500)]}, {"uses": [dict(use, volume_used_ul=-1)]},
                       {"wells": [dict(self.well, sample_id=self.well["sample_id"] + 100)]}):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                self.submit(token, **fields)
            self.assertEqual(self.post()["token"], token)
            self.assertEqual(self.detail(), original)

    def test_changed_primer_identity_with_unchanged_display_name_prevents_reuse(self):
        token = self.post(draft=self.d)["token"]
        with self.connection:
            self.connection.execute("UPDATE reagents SET seq_f='' WHERE id=?", (self.well["primer_id"],))
        with self.assertRaisesRegex(ValueError, "已改变"):
            self.post(load=True)
        with self.assertRaisesRegex(ValueError, "已改变"):
            self.submit(token)
        self.assertEqual(self.post()["token"], token)

    def test_restored_plate_can_be_adjusted_and_consumed_exactly_once(self):
        token = self.post(draft=self.d)["token"]
        adjusted = dict(self.well, row="H", col=12)
        before = dict((i, volume) for i, volume, _ in self.stock())
        use = [{"lot_id": self.lid, "volume_used_ul": 1}]
        saved = self.submit(token, wells=[adjusted], uses=use)
        self.assertIsNone(self.post()["token"])
        with self.assertRaisesRegex(ValueError, "暂存内容已变化"):
            self.submit(token, wells=[adjusted], uses=use)
        after = dict((i, volume) for i, volume, _ in self.stock())
        before[self.lid] -= 1
        self.assertEqual(before, after)
        record = next(r for r in self.detail()["workflows"][0]["runs"] if r["id"] == saved["id"])
        self.assertEqual([(w["row_letter"], w["col_num"]) for w in record["wells"]], [("H", 12)])

    def test_deleted_project_clears_layout_snapshot_and_dashboard_reference(self):
        self.post(draft=self.d)
        server.dispatch("DELETE", f"/api/projects/{self.project}", {})
        with self.assertRaises(ValueError):
            self.post(load=True)
        self.assertFalse(self.connection.execute("SELECT 1 FROM workspace_preferences WHERE key=?",
                                                 (f"qpcr-plate:{self.wid}",)).fetchone())
        self.assertEqual(server.dispatch("GET", "/api/bench/summary", {}), {"workflows": [], "drafts": []})


if __name__ == "__main__":
    unittest.main()
