from contextlib import ExitStack
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import uninstall_windows as un


def package(root):
    contents = {
        "LabBench.exe": b"mock launcher",
        "Uninstall.exe": b"mock uninstaller",
        "_internal/base_library.zip": b"mock library",
        "_internal/static/app.js": b"mock web app",
        "_internal/dependencies/evergreen.exe": b"mock dependency",
        "第三方许可/Python.txt": b"mock notices",
        "说明.txt": b"mock readme",
    }
    for name, data in contents.items():
        file = root.joinpath(*name.split("/"))
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(data)
    un.make_manifest(root)
    return contents


class UninstallPlanTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.root = self.base / "中文 ! [LabBench]"
        self.root.mkdir()
        self.exe = self.root / "Uninstall.exe"
        self.imported = package(self.root)

    def test_package_hash_manifest_does_not_include_user_content(self):
        (self.root / "historical.csv").write_bytes(b"user")
        (self.root / "data").mkdir()
        (self.root / "data" / "lab.sqlite").write_bytes(b"old database")
        un.make_manifest(self.root)
        payload = json.loads((self.root / un.MANIFEST).read_text(encoding="utf8"))
        self.assertEqual(set(payload["files"]), set(self.imported))

    def test_only_matching_packaged_files_are_removed(self):
        (self.root / "说明.txt").write_bytes(b"changed instructions by owner")
        (self.root / "user.pdf").write_bytes(b"personal notes")
        (self.root / "_internal" / "user-data.csv").write_bytes(b"custom")
        (self.root / "导出").mkdir()
        (self.root / "导出" / "output.png").write_bytes(b"export")
        self.assertEqual(un.remove_program_files(un.load_plan(self.exe)), 1)
        self.assertFalse((self.root / "LabBench.exe").exists())
        self.assertFalse((self.root / "_internal" / "base_library.zip").exists())
        self.assertFalse((self.root / "_internal" / "static").exists())
        self.assertFalse((self.root / "第三方许可").exists())
        self.assertEqual((self.root / "说明.txt").read_bytes(), b"changed instructions by owner")
        self.assertTrue((self.root / "user.pdf").is_file())
        self.assertTrue((self.root / "导出" / "output.png").is_file())
        self.assertTrue((self.root / "_internal" / "user-data.csv").is_file())
        self.assertTrue(self.exe.is_file())
        self.assertTrue((self.root / un.MANIFEST).is_file())

    def test_preserve_if_fake_or_replaced_launcher(self):
        (self.root / "LabBench.exe").write_bytes(b"unrelated executable")
        with self.assertRaises(un.UninstallError):
            un.load_plan(self.exe)
        self.assertTrue((self.root / "_internal" / "base_library.zip").exists())

    def test_malicious_manifest_paths_rejected(self):
        for bad in ["_internal/../untouchable", "_internal/other.txt:stream", "_internal/AUX.txt",
                    "_internal/folder./test.txt", "_internal\\escape.exe", "data/lab.sqlite",
                    "/x", "C:/x", "_internal//x"]:
            with self.subTest(bad=bad):
                with self.assertRaises(un.UninstallError):
                    un.rel_name(bad)

    def test_symlink_is_rejected(self):
        victim = self.base / "protected.txt"
        victim.write_bytes(b"important")
        path = self.root / "_internal" / "base_library.zip"
        path.unlink()
        try:
            path.symlink_to(victim)
        except OSError:
            self.skipTest("Windows symlink creation not permitted")
        self.addCleanup(path.unlink)
        with self.assertRaises(un.UninstallError):
            un.load_plan(self.exe)
        self.assertEqual(victim.read_bytes(), b"important")

    def test_only_known_personal_state_selected(self):
        directory = self.base / "profile" / "LabBench" / "data"
        directory.mkdir(parents=True)
        for name in ["lab.sqlite", "options.json", "own-file.pdf", "experiment-backup.sqlite"]:
            (directory / name).write_bytes(b"example")
        self.assertEqual({p.name for p in un.personal_paths(directory)}, {"lab.sqlite", "options.json"})

    def test_cancel_second_confirmation_does_not_remove_application(self):
        directory = self.base / "profile" / "LabBench" / "data"
        directory.mkdir(parents=True)
        (directory / "lab.sqlite").write_bytes(b"lab notebook")
        with patch.object(un, "confirm", side_effect=[True, True, False]), \
             patch.object(un, "get_data_path", return_value=directory):
            self.assertEqual(un.run(self.exe), 0)
        self.assertTrue(self.exe.is_file())
        self.assertTrue((directory / "lab.sqlite").is_file())

    def test_default_program_only_does_not_recycle_data(self):
        directory = self.base / "profile" / "LabBench" / "data"
        directory.mkdir(parents=True)
        (directory / "lab.sqlite").write_bytes(b"retained")
        with ExitStack() as stack:
            stack.enter_context(patch.object(un, "confirm", side_effect=[True, False]))
            stack.enter_context(patch.object(un, "get_data_path", return_value=directory))
            stack.enter_context(patch.object(un, "hold_labbench_lock"))
            stack.enter_context(patch.object(un, "labbench_process_open", return_value=False))
            stack.enter_context(patch.object(un, "message", return_value=1))
            stack.enter_context(patch.object(un, "delayed_cleanup"))
            recycle = stack.enter_context(patch.object(un, "recycle_files"))
            self.assertEqual(un.run(self.exe), 0)
            recycle.assert_not_called()
        self.assertFalse((self.root / "LabBench.exe").exists())
        self.assertEqual((directory / "lab.sqlite").read_bytes(), b"retained")


if __name__ == "__main__":
    unittest.main()
