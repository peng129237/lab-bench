"""Round trips run with a throw-away notebook. No LAN or shared paths required."""
import base64
import io
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import options_store
import server
from PIL import Image


class FieldTransferTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        folder = Path(temp.name)
        connect = server.connect

        def isolated_connect():
            connection = connect()
            self.addCleanup(connection.close)
            return connection

        for obj, key, value in [(server, "DB_PATH", folder / "lab.sqlite"), (server, "DATA", folder),
                                (server, "connect", isolated_connect),
                                (options_store, "OPTIONS_PATH", folder / "options.json")]:
            mock = patch.object(obj, key, value)
            mock.start()
            self.addCleanup(mock.stop)
        server.init_db()
        self.pid = server.dispatch("POST", "/api/demo", {})["project_id"]
        self.other = server.dispatch("POST", "/api/projects", {"title": "独立项目", "project_type": "动物"})["id"]
        self.target = self.post("catalog", project_id=self.pid)
        self.data = server.dispatch("GET", f"/api/projects/{self.pid}", {})
        self.event = {"id": "a"*32, "date": "2026-12-10", "time": "08:35", "text": "查看标记处",
                      "ref": self.target["project"]["ref"], "context": "A1"}
        self.body = {"kind": "notes", "schema": 1, "project_id": self.pid,
                     "project_ref": self.event["ref"], "events": [self.event]}

    def post(self, action, **body):
        return server.dispatch("POST", "/api/field/" + action, body)

    def snapshot(self):
        with closing(server.connect()) as connection:
            return list(connection.iterdump())

    def test_daily_tasks_limited_to_selected_project_and_no_handoff_text(self):
        today = server.dispatch("GET", "/api/daily/count", {})["today"]
        def add(project):
            return server.dispatch("POST", "/api/daily/plan", dict(title="复核", date=today, start="09:15",
                project_id=project, handoff="private-note"))["items"][0]["id"]
        chosen, other, common = add(self.pid), add(self.other), add(None)
        before = self.snapshot()
        self.assertEqual({i["id"] for i in self.post("catalog", project_id=self.pid)["tasks"]}, {chosen, common})
        pack = self.post("pack", project_id=self.pid, tasks=[chosen])
        self.assertEqual(pack["tasks"][0]["id"], chosen)
        self.assertNotIn("private-note", str(pack))
        for ids in ([other], [chosen, chosen], [0], ["bad"]):
            with self.assertRaises(ValueError):
                self.post("pack", project_id=self.pid, tasks=ids)
        self.assertEqual(before, self.snapshot())

    def test_minimal_pack_and_position_lookup_no_hidden_data(self):
        plate = self.target["plates"][0]
        lot = self.data["lots"][0]
        b = server.dispatch("POST", "/api/boxes", {"name": "柜台", "rows": 9, "cols": 9})
        server.dispatch("POST", f"/api/boxes/{b['id']}/place", {"lot_ids": [lot["id"]], "start": "B4"})
        sop = server.dispatch("POST", "/api/sops", {"title": "核对表", "kind": "generic", "steps": ["核对 2 分钟"]})
        with closing(server.connect()) as connection, connection:
            connection.execute("UPDATE samples SET subject_id='private-field'")
            connection.execute("UPDATE reagents SET purchaser='private-field'")
            connection.execute("UPDATE runs SET note='private-field'")
            rid = connection.execute("SELECT id FROM reagents LIMIT 1").fetchone()[0]
        before = self.snapshot()
        out = self.post("pack", project_id=self.pid, boxes=[b["id"]], lots=[lot["id"]], plates=[plate["id"]],
                        reagents=[rid], sops=[sop["id"]])
        self.assertEqual(len(out["lots"]), 1)
        self.assertEqual(out["lots"][0]["pos"], "B4")
        self.assertEqual(len(out["plates"][0]["wells"]), 32)
        self.assertEqual(out["sops"][0]["steps"], ["核对 2 分钟"])
        self.assertNotIn("private-field", str(out))
        self.assertNotIn("subject_id", str(out))
        self.assertNotIn("purchaser", str(out))
        found = self.post("lookup", codes=[lot["lot_code"], "X404", lot["lot_code"]])
        self.assertEqual(found["missing"], ["X404"])
        self.assertIn("B4", found["lots"][0]["location"])
        for key in ("lots", "boxes", "plates"):
            with self.assertRaises(ValueError):
                self.post("pack", **{"project_id": self.other, key: [dict(
                    lots=lot["id"], boxes=b["id"], plates=plate["id"])[key]]})
        self.assertEqual(before, self.snapshot())

    def test_review_read_only_note_appends_once_never_applies_usage(self):
        before = self.snapshot()
        self.event.update({"attachments": ["anything"], "reagents": [{"reagent_id": 7}],
                           "inputs": [{"lot_id": 9}], "title": "ignore"})
        self.assertEqual(self.post("review", **self.body)["items"][0]["state"], "new")
        self.assertEqual(before, self.snapshot())
        saved = self.post("accept", **self.body)["items"][0]
        self.assertEqual(saved["state"], "saved")
        snapshot = self.snapshot()
        self.assertEqual(self.post("accept", **self.body)["items"][0]["state"], "duplicate")
        self.event["text"] = "内容已改"
        self.assertEqual(self.post("review", **self.body)["items"][0]["state"], "conflict")
        with self.assertRaises(ValueError):
            self.post("accept", **self.body)
        self.assertEqual(snapshot, self.snapshot())
        detail = server.dispatch("GET", f"/api/projects/{self.pid}", {})
        record = next(i for i in detail["records"] if i["id"] == saved["record_id"])
        self.assertIn("查看标记处", record["results"])
        self.assertEqual([record[k] for k in ("inputs", "attachments", "reagents")], [[], [], []])
        self.assertEqual(self.data["lots"], detail["lots"])

    def test_project_check_and_reassign(self):
        self.event["ref"] = "other"
        self.assertTrue(self.post("review", **self.body)["items"][0]["mismatch"])
        with self.assertRaises(ValueError):
            self.post("accept", **self.body)
        self.assertEqual(self.post("accept", **self.body, reassign=True)["items"][0]["state"], "saved")
        with closing(server.connect()) as connection, connection:
            connection.execute("UPDATE projects SET deleted_at='gone' WHERE id=?", (self.pid,))
        with self.assertRaises(ValueError):
            self.post("review", **self.body)
        self.assertFalse(self.post("lookup", codes=["T1"])["lots"])

    def test_photos_saved_only_with_confirmed_notes(self):
        stream = io.BytesIO()
        Image.new("RGB", (11, 8), "blue").save(stream, format="JPEG")
        self.event["photo"] = base64.b64encode(stream.getvalue()).decode()
        second = dict(self.event, id="b"*32, photo="/9j/invalid")
        before = self.snapshot()
        with self.assertRaises(ValueError):
            self.post("accept", **{**self.body, "events": [self.event, second]})
        self.assertEqual(before, self.snapshot())
        rid = self.post("accept", **self.body)["items"][0]["record_id"]
        photo = self.post("photo", id=rid)
        self.assertTrue(photo["jpeg"].startswith("/9j/"))
        detail = server.dispatch("GET", f"/api/projects/{self.pid}", {})
        self.assertTrue(next(r for r in detail["records"] if r["id"] == rid)["field_photo"])
        server.dispatch("DELETE", f"/api/records/{rid}", {})
        with self.assertRaises(ValueError):
            self.post("photo", id=rid)
        with closing(server.connect()) as connection, connection:
            self.assertIsNotNone(connection.execute("SELECT photo FROM field_receipts").fetchone()[0])
            connection.execute("UPDATE records SET deleted_at='2000-01-01' WHERE id=?", (rid,))
            server.purge_expired(connection)
            self.assertEqual(tuple(connection.execute("SELECT record_id,photo FROM field_receipts").fetchone()), (None, None))
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])
        self.assertEqual(self.post("review", **self.body)["items"][0]["state"], "duplicate")

    def test_wrong_format_or_repeat_in_one_package_rejected(self):
        for change in [{"schema": 2}, {"events": [self.event]*2}, {"kind": "pack"},
                       {"events": [dict(self.event, date="2026-11-31")]},
                       {"events": [dict(self.event, time="25:05")]}, {"project_ref": "old"}]:
            with self.assertRaises(ValueError):
                self.post("accept", **{**self.body, **change})
        with self.assertRaises(ValueError):
            self.post("pack", lots=["1"])
