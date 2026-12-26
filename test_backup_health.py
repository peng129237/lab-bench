"""Run only against a disposable notebook and export tree."""
from contextlib import ExitStack, closing
from datetime import datetime
import json
from pathlib import Path
import sqlite3
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile

import backup_health as health
import export_settings
import options_store
import server


class BackupHealthTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="lab-health-test-"))).resolve()
        data = self.root / "data"
        data.mkdir()
        self.folder = self.root / "导出" / "备份"
        self.options = data / "options.json"
        for module, key, value in [
            (server, "DATA", data), (server, "DB_PATH", data / "lab.sqlite"),
            (export_settings, "APP", self.root), (export_settings, "DATA", data),
            (options_store, "OPTIONS_PATH", self.options),
        ]:
            stack.enter_context(patch.object(module, key, value))
        server.init_db()
        options_store.load_options()
        self.db = stack.enter_context(closing(server.connect()))
        with self.db:
            self.db.execute("INSERT INTO projects(title, project_type) VALUES ('示例项目', 'cell')")
            self.db.execute("""INSERT INTO records(project_id,kind,attachments)
                               VALUES (1,'实验','["external-secret.png"]')""")

    def call(self, action="status", body=None, method=None):
        method = method or ("GET" if action == "status" else "POST")
        with self.db:
            return health.route(self.db, method, action, body)

    def check(self, path):
        return self.call("check", {"name": path.name})["report"]

    def package(self, name, files):
        self.folder.mkdir(exist_ok=True, parents=True)
        with zipfile.ZipFile(self.folder / name, "x") as archive:
            for entry, content in files.items():
                archive.writestr(entry, content)
        return self.folder / name

    def test_default_empty_is_read_only_and_daily_disabled(self):
        self.options.unlink()
        before = server.DB_PATH.read_bytes()
        status = self.call()
        self.assertFalse(status["daily"])
        self.assertIsNone(status["report"])
        self.assertIsNone(status["latest"])
        self.assertIn("缺少", status["current_warning"])
        self.assertFalse(self.call("daily")["created"])
        self.assertFalse(self.folder.parent.exists())
        self.assertFalse(self.options.exists())
        self.assertFalse((server.DATA / "backup-health.json").exists())
        self.assertEqual(before, server.DB_PATH.read_bytes())

    def test_existing_backup_and_current_changes_without_restoring(self):
        original = server.backup_into(self.db, self.folder)
        package = Path(original["zip"])
        saved = package.read_bytes()
        with self.db:
            self.db.execute("INSERT INTO projects(title, project_type) VALUES ('第二个', 'cell')")
        changed = json.loads(self.options.read_text(encoding="utf-8"))
        changed["storage_conditions"].append("新增条件")
        self.options.write_text(json.dumps(changed), encoding="utf-8")
        before = server.DB_PATH.read_bytes()
        result = self.call()
        r = result["report"]
        self.assertEqual(result["latest"]["name"], package.name)
        self.assertEqual(r["state"], "passed")
        self.assertEqual(r["rows"][0], {"label": "项目", "backup": 1, "current": 2})
        self.assertEqual(r["attachments"], 1)
        self.assertFalse(r["options_equal"])
        self.assertNotIn("external-secret", json.dumps(result))
        self.assertNotIn("示例项目", json.dumps(result, ensure_ascii=False))
        self.assertEqual(self.check(Path(original["sqlite"]))["state"], "partial")
        self.assertEqual(server.DB_PATH.read_bytes(), before)
        self.assertEqual(package.read_bytes(), saved)
        self.assertEqual({p.name for p in self.folder.iterdir()}, {package.name, Path(original["sqlite"]).name})

    def test_create_is_standard_non_overwriting_and_current(self):
        self.folder.mkdir(parents=True)
        fixed = datetime(2026, 1, 2, 3, 4, 5)
        old = self.folder / "lab-20260102-030405.zip"
        old.write_bytes(b"keep old zip")
        orphan = self.folder / "lab-20260102-030405-2.sqlite"
        orphan.write_bytes(b"keep orphan")
        with patch.object(health, "datetime", wraps=datetime) as clock:
            clock.now.return_value = fixed
            first = self.call("create")
            second = self.call("create")
        self.assertTrue(first["created"])
        self.assertEqual(first["report"]["name"], "lab-20260102-030405-3.zip")
        self.assertEqual(second["report"]["name"], "lab-20260102-030405-4.zip")
        self.assertEqual(old.read_bytes(), b"keep old zip")
        self.assertEqual(orphan.read_bytes(), b"keep orphan")
        self.assertTrue(first["report"]["options_equal"])
        new = self.folder / first["report"]["name"]
        standalone = new.with_suffix(".sqlite")
        with zipfile.ZipFile(new) as archive:
            self.assertEqual(archive.namelist(), [standalone.name, "options.json"])
            self.assertEqual(archive.read("options.json"), self.options.read_bytes())
            self.assertEqual(archive.read(standalone.name), standalone.read_bytes())
            self.assertIsNone(archive.testzip())

    def test_damaged_newest_does_not_hide_last_verified(self):
        good = self.folder / self.call("create")["report"]["name"]
        broken = good.with_name(good.stem + "-2.zip")
        broken.write_bytes(b"broken")
        result = self.call()
        self.assertEqual(result["report"]["state"], "failed")
        self.assertEqual(result["latest"]["name"], good.name)
        self.assertEqual(broken.read_bytes(), b"broken")

    def test_unreadable_corrupt_foreign_and_ambiguous_archives(self):
        other = self.root / "foreign.sqlite"
        with closing(sqlite3.connect(other)) as db:
            db.execute("CREATE TABLE notes(id INTEGER)")
        for i, contents in enumerate((
            {"options.json": b"{}"}, {"x.sqlite": b""}, {"x.sqlite": b"X" * 4096},
            {"x.sqlite": other.read_bytes()}, {"../bad.sqlite": server.DB_PATH.read_bytes()},
            {"a.sqlite": b"db", "b.sqlite": b"db"},
            {"x.sqlite": server.DB_PATH.read_bytes(), "../bad": b"bad"},
        )):
            with self.subTest(i=i):
                path = self.package(f"lab-20260101-10000{i}.zip", contents)
                self.assertEqual(self.check(path)["state"], "failed")
        self.assertIsNone(self.call()["latest"])
        self.assertFalse((self.root / "bad").exists())

    def test_bad_options_and_version_gaps_never_pass(self):
        for i, raw in enumerate((None, b"{", b"[]", b'{"workflow_types": 7}', b'{"quantity_units":["g"]}')):
            contents = {"lab.sqlite": server.DB_PATH.read_bytes()}
            if raw is not None:
                contents["options.json"] = raw
            report = self.check(self.package(f"lab-20260102-10000{i}.zip", contents))
            self.assertEqual(report["state"], "partial")
            self.assertTrue(report["rows"])
        old = self.root / "old.sqlite"
        with closing(sqlite3.connect(old)) as db:
            self.db.backup(db)
            db.execute("DROP TABLE records")
        report = self.check(self.package("lab-20260102-110000.zip",
                                         {"lab.sqlite": old.read_bytes(), "options.json": self.options.read_bytes()}))
        self.assertEqual(report["state"], "partial")
        self.assertIn("实验记录", report["issues"][0])
        self.assertIsNone(self.call()["latest"])

    def test_oversize_member_is_rejected_before_unpack(self):
        path = self.package("lab-20260103-100000.zip", {"lab.sqlite": b"A" * 300})
        with patch.object(health, "_DB_LIMIT", 100):
            self.assertIn("上限", self.check(path)["issues"][0])

    def test_zip_crc_and_sqlite_foreign_keys_are_checked(self):
        options = self.options.read_bytes()
        path = self.package("lab-20260103-101000.zip",
                            {"lab.sqlite": server.DB_PATH.read_bytes(), "options.json": options})
        original = path.read_bytes()
        altered = original.replace(options, b" " + options[1:], 1)
        self.assertNotEqual(original, altered)
        path.write_bytes(altered)
        self.assertEqual(self.check(path)["state"], "failed")
        invalid = self.folder / "lab-20260103-101100.sqlite"
        with closing(sqlite3.connect(invalid)) as db:
            self.db.backup(db)
            db.execute("PRAGMA foreign_keys=OFF")
            db.execute("CREATE TABLE invalid_reference(id INTEGER REFERENCES projects(id))")
            db.execute("INSERT INTO invalid_reference VALUES(999)")
            db.commit()
        self.assertIn("失效的数据关联", self.check(invalid)["issues"][0])

    def test_custom_folder_only_and_invalid_setting_no_fallback(self):
        custom = self.root / "另一目录"
        custom.mkdir()
        export_settings.save(str(custom))
        result = self.call("create")
        self.assertEqual(result["folder"], str(custom / "备份"))
        self.assertFalse(self.folder.exists())
        for raw in ("{", json.dumps({"export_directory": str(server.DATA)}),
                    json.dumps({"export_directory": str(self.root / "not-there")})):
            (server.DATA / "export-settings.json").write_text(raw, encoding="utf-8")
            with self.assertRaises(ValueError):
                self.call("create")
        self.assertFalse(self.folder.exists())
        self.assertFalse((server.DATA / "备份").exists())

    def test_no_user_paths_no_recursive_lookup_no_linked_files(self):
        self.folder.mkdir(parents=True)
        other = self.folder / "nested" / "lab-20260101-000000.zip"
        other.parent.mkdir()
        other.write_bytes(b"private")
        (self.folder / "unknown.zip").write_bytes(b"private")
        (self.folder / "lab-20261532-888888.zip").write_bytes(b"impossible")
        # The test runner may disallow creating Windows links, even in its own temp tree.
        for count, attrs in ((2, 0), (1, stat.FILE_ATTRIBUTE_REPARSE_POINT)):
            info = SimpleNamespace(st_mode=stat.S_IFREG, st_nlink=count, st_file_attributes=attrs)
            self.assertFalse(health._plain_file(info))
        self.assertEqual(self.call()["files"], [])
        for name in [str(other), "../lab.sqlite", other.name, "unknown.zip", "lab-20260102-000000.zip", None]:
            with self.assertRaises(ValueError):
                self.call("check", {"name": name})
        for action, body, method in (("create", {"path": str(other)}, "POST"), ("restore", {}, "POST"),
                                     ("daily", {"enabled": 1}, "PUT"), ("create", {}, "GET")):
            with self.assertRaises(ValueError):
                self.call(action, body, method)
        self.assertEqual(other.read_bytes(), b"private")

    def test_daily_opt_in_once_only_and_can_disable_even_if_folder_breaks(self):
        original = server.DB_PATH.read_bytes()
        self.assertTrue(self.call("daily", {"enabled": True}, "PUT")["daily"])
        self.assertFalse(self.folder.exists())
        self.assertTrue(self.call("daily")["created"])
        self.assertFalse(self.call("daily")["created"])
        self.assertEqual(len(list(self.folder.glob("*.zip"))), 1)
        self.assertEqual(server.DB_PATH.read_bytes(), original)
        (server.DATA / "export-settings.json").write_text("{", encoding="utf-8")
        self.assertTrue(self.call("daily", {}, "GET")["daily"])
        self.assertFalse(self.call("daily", {"enabled": False}, "PUT")["daily"])
        self.assertFalse(self.call("daily")["created"])

    def test_shared_export_folder_requires_current_notebook_and_matching_package(self):
        self.call("daily", {"enabled": True}, "PUT")
        first = self.call("create")
        self.assertTrue(first["report"]["current_origin"])
        package = self.folder / first["report"]["name"]
        original = package.read_bytes()
        with closing(sqlite3.connect(self.root / "another.sqlite")) as other:
            self.db.backup(other)
            with other:
                other.execute("UPDATE projects SET title='同样行数的另一台账' WHERE id=1")
            status = health.route(other, "GET", "status", {})
            self.assertEqual(status["report"]["state"], "passed")
            self.assertFalse(status["report"]["current_origin"])
            result = health.route(other, "POST", "daily", {})
            self.assertTrue(result["created"])
            self.assertTrue(result["report"]["current_origin"])
            self.assertEqual(package.read_bytes(), original)
            with other:
                other.execute("UPDATE projects SET title='当天正常编辑' WHERE id=1")
            self.assertFalse(health.route(other, "POST", "daily", {})["created"])
            # A different but healthy ZIP under the recorded name is not sufficient.
            (self.folder / result["report"]["name"]).write_bytes(original)
            self.assertTrue(health.route(other, "POST", "daily", {})["created"])

    def test_old_packages_stay_readable_without_trusting_filename_or_writing_on_check(self):
        old = Path(server.backup_into(self.db, self.folder)["zip"])
        marker = self.options.parent / "backup-health-receipt.json"
        original = old.read_bytes()
        self.assertEqual(self.check(old)["state"], "passed")
        self.assertFalse(self.check(old)["current_origin"])
        self.assertFalse(marker.exists())
        self.assertFalse(self.call("daily")["created"])
        self.assertFalse(marker.exists())
        self.call("daily", {"enabled": True}, "PUT")
        self.assertTrue(self.call("daily")["created"])
        self.assertEqual(old.read_bytes(), original)
        self.assertNotIn("示例项目", marker.read_text(encoding="utf-8"))
        self.assertNotIn(str(self.root), marker.read_text(encoding="utf-8"))
        before = marker.stat().st_mtime_ns
        self.assertFalse(self.call("daily")["created"])
        self.call()
        self.assertEqual(marker.stat().st_mtime_ns, before)

    def test_invalid_receipt_does_not_hide_the_need_to_back_up(self):
        self.call("daily", {"enabled": True}, "PUT")
        self.call("create")
        marker = self.options.parent / "backup-health-receipt.json"
        marker.write_text("invalid", encoding="utf-8")
        self.assertTrue(self.call("daily")["created"])
        with patch.object(health, "_remember", return_value=False):
            result = self.call("create")
        self.assertEqual(result["report"]["state"], "passed")
        self.assertTrue(result["report"]["issues"])
        self.assertFalse(result["report"]["current_origin"])

    def test_daily_does_not_trust_corrupt_file_or_numeric_setting(self):
        (server.DATA / "backup-health.json").write_text('{"daily":1}', encoding="utf-8")
        self.assertFalse(self.call("daily")["created"])
        self.call("daily", {"enabled": True}, "PUT")
        self.folder.mkdir(parents=True)
        bad = self.folder / datetime.now().strftime("lab-%Y%m%d-%H%M%S.zip")
        bad.write_bytes(b"broken")
        self.assertTrue(self.call("daily")["created"])
        self.assertEqual(bad.read_bytes(), b"broken")
        self.assertFalse(self.call("daily")["created"])

    def test_daily_skips_manual_backup_then_runs_once_the_next_day(self):
        self.call("daily", {"enabled": True}, "PUT")
        with patch.object(health, "datetime", wraps=datetime) as clock:
            clock.now.return_value = datetime(2026, 1, 3, 23, 59, 59)
            self.call("create")
            self.assertFalse(self.call("daily")["created"])
            clock.now.return_value = datetime(2026, 1, 4, 0, 0, 1)
            self.assertTrue(self.call("daily")["created"])
            self.assertFalse(self.call("daily")["created"])
        self.assertEqual(len(list(self.folder.glob("*.zip"))), 2)


if __name__ == "__main__":
    unittest.main()
