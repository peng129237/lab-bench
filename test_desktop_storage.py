"""Source regression checks (all notebook databases here are synthetic)."""

from contextlib import closing, contextmanager
from pathlib import Path
import json
import os
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from desktop_storage import DB_NAME, MARKER, StorageIssue, prepare_store, test_choice, windows_data_folder


def make_store(folder, label="empty", *, wal=False):
    folder.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(folder / DB_NAME)
    if wal:
        connection.execute("PRAGMA journal_mode=wal")
        connection.execute("PRAGMA wal_autocheckpoint=0")
    connection.executescript("CREATE TABLE reagents(id INTEGER PRIMARY KEY); CREATE TABLE projects(title TEXT NOT NULL);")
    connection.execute("INSERT INTO projects VALUES (?)", (label,))
    connection.commit()
    return connection


def read_label(db_folder):
    with closing(sqlite3.connect((db_folder / DB_NAME).as_uri() + "?mode=ro", uri=True)) as conn:
        return conn.execute("SELECT title FROM projects").fetchone()[0]


def no_choice():
    raise AssertionError("unexpected user prompt")


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory(prefix="lab-bench-storage-source-test-")
        self.addCleanup(self.scratch.cleanup)
        self.root = Path(self.scratch.name).resolve()
        self.app = self.root / "中文 程序"
        self.app.mkdir()
        self.local_app = self.root / "local fake"
        self.data = self.local_app / "LabBench" / "data"
        self.env = patch.dict(os.environ, {"LOCALAPPDATA": str(self.local_app)})
        self.env.start()
        self.addCleanup(self.env.stop)

    def blank(self, stage):
        make_store(stage).close()

    def test_fixed_directory(self):
        self.assertEqual(windows_data_folder(), self.data)

    def test_copy_adjacent_sqlite_wal_and_exact_settings(self):
        source = self.app / "data"
        source.mkdir()
        working = self.root / "wal-fixture"
        # Snapshot a committed, not-yet-checkpointed fixture to simulate a closed
        # legacy database alongside an intact WAL with no SHM file.
        with closing(make_store(working, "原记录", wal=True)):
            for suffix in ("", "-wal"):
                (source / (DB_NAME + suffix)).write_bytes((working / (DB_NAME + suffix)).read_bytes())
        options = '{"reagent_categories": ["不改"]}\n'.encode()
        export = b'{"export_directory": null}\n'
        update = b'{"automatic_check": false}\n'
        (source / "options.json").write_bytes(options)
        (source / "export-settings.json").write_bytes(export)
        (source / "update-settings.json").write_bytes(update)
        (source / "window.log").write_text("not migrated", encoding="utf-8")
        before = {p.name: p.read_bytes() for p in source.iterdir()}
        locks = []

        @contextmanager
        def lock_source(found):
            locks.append(found)
            yield

        copied = prepare_store(self.app, self.data, no_choice, self.blank, lock_source)
        self.assertEqual(locks, [source])
        self.assertEqual(copied.created_from, source)
        self.assertEqual(read_label(self.data), "原记录")
        self.assertEqual((self.data / "options.json").read_bytes(), options)
        self.assertEqual((self.data / "export-settings.json").read_bytes(), export)
        self.assertEqual((self.data / "update-settings.json").read_bytes(), update)
        self.assertEqual({p.name: p.read_bytes() for p in source.iterdir()}, before)
        self.assertFalse((self.data / "window.log").exists())
        self.assertIsNone(prepare_store(self.app, self.data, no_choice, self.blank).conflicting_source)

    def test_live_writable_source_is_not_touched_on_windows(self):
        if os.name != "nt":
            self.skipTest("Windows file-sharing semantics")
        source = self.app / "data"
        with closing(make_store(source, "live", wal=True)):
            before = {p.name: p.read_bytes() for p in source.iterdir()}
            with self.assertRaises(StorageIssue):
                prepare_store(self.app, self.data, no_choice, self.blank)
            self.assertFalse(self.data.exists())
            self.assertEqual({p.name: p.read_bytes() for p in source.iterdir()}, before)

    def test_existing_store_wins_other_app_copy(self):
        a = self.root / "First" / "data"
        b = self.app / "data"
        make_store(a, "使用固定").close()
        make_store(b, "保持旧版").close()
        make_store(self.data, "继续固定").close()
        came = prepare_store(self.app, self.data, no_choice, self.blank)
        self.assertEqual(came.conflicting_source, b)
        self.assertEqual(read_label(self.data), "继续固定")
        self.assertEqual(read_label(b), "保持旧版")
        no_legacy_folder = self.root / "second unpack"
        no_legacy_folder.mkdir()
        again = prepare_store(no_legacy_folder, self.data, no_choice, self.blank)
        self.assertEqual(again.directory, self.data)
        self.assertIsNone(again.conflicting_source)

    def test_choose_parent_or_cancel_no_folder_side_effect(self):
        self.assertIsNone(prepare_store(self.app, self.data, lambda: None, self.blank))
        self.assertFalse(self.data.parent.exists())
        explicit = self.root / "旧数据原位置"
        make_store(explicit / "data", "选择来的").close()
        result = prepare_store(self.app, self.data, lambda: explicit, self.blank)
        self.assertEqual(result.created_from, explicit / "data")
        self.assertEqual(read_label(self.data), "选择来的")

    def test_blank_and_fixture_are_limited_to_temp(self):
        with patch.dict(os.environ, {"LABBENCH_TEST_SETUP": "blank"}):
            self.assertEqual(test_choice(self.app, self.data), "blank")
            fresh = prepare_store(self.app, self.data, no_choice, self.blank)
        self.assertEqual(read_label(fresh.directory), "empty")
        self.assertEqual(json.loads((self.data / MARKER).read_text(encoding="utf-8"))["kind"], "new_notebook")
        with patch.dict(os.environ, {"LABBENCH_TEST_SETUP": str(self.app)}):
            self.assertEqual(test_choice(self.app, self.data), self.app)
            fake_home = Path.home().resolve()
            if self.root not in fake_home.parents:
                with self.assertRaises(StorageIssue):
                    test_choice(fake_home, self.data)

    def test_corrupt_or_incomplete_never_overwritten(self):
        legacy = self.app / "data"
        legacy.mkdir()
        invalid = legacy / DB_NAME
        invalid.write_bytes(b"broken sqlite fake")
        with self.assertRaises(StorageIssue):
            prepare_store(self.app, self.data, no_choice, self.blank)
        self.assertFalse(self.data.exists())
        self.assertEqual(invalid.read_bytes(), b"broken sqlite fake")
        self.data.mkdir()
        (self.data / "options.json").write_bytes(b"cannot replace")
        with self.assertRaises(StorageIssue):
            prepare_store(self.app, self.data, no_choice, self.blank)
        self.assertEqual((self.data / "options.json").read_bytes(), b"cannot replace")
        (self.data / DB_NAME).write_bytes(b"existing malformed")
        with self.assertRaises(StorageIssue):
            prepare_store(self.app, self.data, no_choice, self.blank)
        self.assertEqual((self.data / DB_NAME).read_bytes(), b"existing malformed")

    def test_blank_initialization_failure_never_publishes(self):
        def bad(stage):
            make_store(stage).close()
            raise OSError("synthetic failure")
        with self.assertRaises(StorageIssue):
            prepare_store(self.app, self.data, lambda: "blank", bad)
        self.assertFalse(self.data.exists())
        self.assertEqual(list(self.data.parent.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
