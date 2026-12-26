"""Exercise the isolated daily planner with disposable SQLite databases only."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime
from pathlib import Path
import sqlite3
import tempfile
from threading import Barrier
import unittest
from unittest.mock import patch

import daily_board
import workspace_service


TODAY = "2028-02-29"
YESTERDAY = "2028-02-28"
TOMORROW = "2028-03-01"


class DailyBoardTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="labbench-daily-")
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "sample.sqlite"
        clock = patch.object(daily_board, "datetime")
        clock.start().now.return_value = datetime(2028, 2, 29, 0, 5)
        self.addCleanup(clock.stop)
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("CREATE TABLE workspace_operations (" + workspace_service.SCHEMA["workspace_operations"] + ")")
            db.executescript("""
                CREATE TABLE workspace_preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE projects (id INTEGER PRIMARY KEY, title TEXT, deleted_at TEXT);
                CREATE TABLE records (id INTEGER PRIMARY KEY, project_id INTEGER, title TEXT,
                                      record_date TEXT, status TEXT, deleted_at TEXT);
                INSERT INTO workspace_preferences VALUES ('appearance','do not change');
            """)

    def call(self, action="board", method="GET", **data):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.row_factory = sqlite3.Row
            return daily_board.route(db, method, action, data)

    def plan(self, **values):
        return self.call("plan", "POST", **{"date": TODAY, "title": "复测", **values})["items"][0]

    def state(self, item, **new):
        return self.call("status", "POST", ref=item["ref"], rev=item["rev"], **new)

    def machine(self, name="离心机 01"):
        return self.call("instrument", "POST", name=name)

    def test_empty_board_count_midnight_and_independent_repeats(self):
        self.assertEqual(self.call(), {"items": [], "date": TODAY, "instruments": [], "today": TODAY,
                                       "records": [], "projects": [], "count": 0})
        first = self.plan(date=YESTERDAY, start="23:59", count=3)
        self.assertEqual(self.call("count"), {"today": TODAY, "count": 2})
        self.assertEqual([i["date"] for i in self.call()["items"]], [YESTERDAY, TODAY])
        tomorrow = self.call("board", "POST", date=TOMORROW)["items"]
        self.assertEqual(len(tomorrow), 1)
        self.assertNotEqual(tomorrow[0]["id"], first["id"])
        done = self.state(first, state="done")
        self.assertEqual(self.call()["count"], 1)
        self.assertNotIn(done, self.call()["items"])
        self.assertIn(done, self.call("board", "POST", date=YESTERDAY)["items"])
        self.state(done, state="open")
        self.assertEqual(self.call()["count"], 2)

    def test_invalid_inputs_cannot_write_preferences(self):
        for fields in ({"title": " "}, {"date": "2028-02-30"}, {"date": "2028-2-3"},
                       {"title": "a" * 121}, {"start": "24:00"}, {"start": "8:30"},
                       {"start": "00:00", "end": "00:00"}, {"start": "22:00", "end": "01:00"},
                       {"handoff": "a\x00b"}, {"handoff": "a" * 601}, {"end": "20:20"},
                       {"count": 31}, {"interval": -1}, {"count": True}, {"project_id": True},
                       {"date": "9998-12-31", "count": 2}, {"instrument_id": "missing"}):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                self.plan(**fields)
        with self.assertRaises(ValueError):
            self.call("status", "POST", ref="appearance", rev=1, state="done")
        with self.assertRaises(ValueError):
            self.call("plan", "GET", title="伪造")
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT * FROM workspace_preferences").fetchall(),
                             [("appearance", "do not change")])

    def test_overlaps_adjacent_slots_and_atomic_recurrence(self):
        slot = {"instrument_id": self.machine()["id"], "start": "11:15", "end": "12:00"}
        event = self.plan(**slot)
        for start, end in [("11:15", "12:00"), ("11:00", "11:16"), ("11:59", "12:15"),
                           ("11:00", "15:30"), ("11:30", "11:40")]:
            with self.assertRaisesRegex(ValueError, "已预约"):
                self.plan(**{**slot, "start": start, "end": end})
        with self.assertRaisesRegex(ValueError, TODAY):
            self.plan(**slot, date=YESTERDAY, count=3)
        self.assertEqual(self.call("board", "POST", date=YESTERDAY)["items"], [])
        self.assertEqual(self.call("board", "POST", date=TOMORROW)["items"], [])
        self.plan(**{**slot, "start": "10:30", "end": "11:15"})
        self.plan(**{**slot, "start": "12:00", "end": "13:00"})
        self.plan(**{**slot, "instrument_id": self.machine("离心机 02")["id"]})
        self.call("plan", "PUT", **{**event, "title": "改名"})
        self.assertEqual(self.call()["count"], 4)

    def test_cancel_completion_release_and_restore_conflict(self):
        fields = {"instrument_id": self.machine()["id"], "start": "09:00", "end": "11:00"}
        cancelled = self.state(self.plan(**fields), state="cancelled")
        other = self.plan(**fields)
        with self.assertRaisesRegex(ValueError, "已预约"):
            self.state(cancelled, state="open")
        completed = self.state(other, state="done")
        self.state(cancelled, state="open")
        with self.assertRaisesRegex(ValueError, "已预约"):
            self.state(completed, state="open")
        with self.assertRaises(ValueError):
            self.call("plan", "PUT", **completed)

    def test_status_and_rename_cannot_bypass_existing_slots(self):
        device = self.machine()
        with self.assertRaisesRegex(ValueError, "同名"):
            self.machine("离心机０１")
        fields = {"instrument_id": device["id"], "start": "09:00", "end": "10:00"}
        self.plan(**fields)
        disabled = self.call("instrument", "PUT", **{**device, "status": "维护中"})
        with self.assertRaisesRegex(ValueError, "已变化"):
            self.call("instrument", "PUT", **device)
        with self.assertRaisesRegex(ValueError, "维护中"):
            self.plan(**fields, date=TOMORROW)
        done = self.state(self.call()["items"][0], state="done")
        with self.assertRaisesRegex(ValueError, "维护中"):
            self.state(done, state="open")
        self.call("instrument", "PUT", **{**disabled, "status": "可用", "name": "新名称"})
        self.state(done, state="open")
        with self.assertRaisesRegex(ValueError, "已预约"):
            self.plan(**fields)

    def test_handoff_survives_completion_and_reopens_on_edit(self):
        item = self.plan(date=YESTERDAY, handoff="交给小林\n核对编号")
        done = self.state(item, state="done")
        self.assertEqual(self.call()["items"], [done])
        self.assertEqual(self.call()["count"], 0)
        sent = self.state(done, handed=True)
        self.assertEqual(self.call()["items"], [])
        reopened = self.state(sent, state="open")
        self.assertTrue(reopened["handed"])
        changed = self.call("plan", "PUT", **{**reopened, "date": TODAY, "title": "重新编号"})["items"][0]
        self.assertFalse(changed["handed"])
        self.assertEqual(self.call("board", "POST", date=YESTERDAY)["items"], [])
        with self.assertRaisesRegex(ValueError, "已变化"):
            self.state(reopened, state="cancelled")
        with self.assertRaises(ValueError):
            self.state(changed, state="done", handed=True)
        self.state(changed, handed=True)
        with self.assertRaisesRegex(ValueError, "已变化"):
            self.call("plan", "PUT", **changed)

    def test_active_projects_and_records_are_read_only(self):
        with closing(sqlite3.connect(self.path)) as db:
            db.executescript("""
              INSERT INTO projects VALUES (1,'项目 A',NULL),(2,'项目 B','removed');
              INSERT INTO records VALUES (11,1,'复测','2028-01-31','进行中',''),
                (12,1,'已完成','2028-01-31','已完成',''),(13,1,'移除','2028-01-31','进行中','x'),
                (14,2,'项目移除','2028-01-31','进行中',''),(15,1,'未来','2028-03-01','计划中','');
            """)
            original = db.execute("SELECT * FROM records").fetchall()
        item = self.plan(project_id=1)
        self.assertEqual([p["id"] for p in self.call()["projects"]], [1])
        self.assertEqual([r["id"] for r in self.call()["records"]], [11])
        for project in (2, 3, "1", 0):
            with self.assertRaises(ValueError):
                self.plan(project_id=project)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("UPDATE projects SET deleted_at='gone' WHERE id=1")
        done = self.state(item, state="done")
        self.assertEqual(self.call()["records"], [])
        with self.assertRaisesRegex(ValueError, "已移除"):
            self.state(done, state="open")
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT * FROM records").fetchall(), original)

    def test_two_sqlite_writers_can_only_book_once(self):
        device = self.machine()
        barrier = Barrier(2)

        def submit(title):
            barrier.wait(timeout=5)
            try:
                self.plan(title=title, instrument_id=device["id"], start="15:00", end="16:00")
                return True
            except ValueError as error:
                self.assertIn("已预约", str(error))
                return False

        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(sum(pool.map(submit, ["A", "B"])), 1)
        self.assertEqual(self.call("count")["count"], 1)

    def test_retry_creation_is_atomic_and_does_not_revive_cancelled_items(self):
        body = {"date": TODAY, "title": "取样", "operation_id": "first_submission"}
        first = self.call("plan", "POST", **body)
        self.assertEqual(self.call("plan", "POST", **body), first)
        self.assertEqual(self.call()["count"], 1)
        with self.assertRaisesRegex(ValueError, "其他内容"):
            self.plan(**{**body, "title": "修改后的标题"})
        cancelled = self.state(first["items"][0], state="cancelled")
        self.assertEqual(self.call("plan", "POST", **body), first)
        self.assertEqual(self.call()["items"], [cancelled])
        self.assertEqual(self.call()["count"], 0)
        self.plan(**{**body, "operation_id": "another_submission"})
        self.plan(**{**body, "operation_id": "intentional_duplicate"})
        self.assertEqual(self.call()["count"], 2)
        with self.assertRaisesRegex(ValueError, "提交编号"):
            self.plan(operation_id="x")

    def test_repeated_booking_has_one_receipt_even_when_the_response_is_lost(self):
        body = {"date": TODAY, "title": "重复预约", "operation_id": "booking_attempt",
                "instrument_id": self.machine()["id"], "start": "09:00", "end": "10:00", "count": 3}
        barrier = Barrier(2)

        def submit():
            barrier.wait(timeout=5)
            return self.call("plan", "POST", **body)

        with ThreadPoolExecutor(2) as pool:
            future = pool.submit(submit)
            result = submit()
            self.assertEqual(future.result(), result)
        self.assertEqual(len(result["items"]), 3)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM workspace_operations").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT count(*) FROM workspace_preferences WHERE key LIKE "
                                        "'daily.v1.open.%'").fetchone()[0], 3)


if __name__ == "__main__":
    unittest.main()
