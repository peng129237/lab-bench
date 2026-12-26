"""Offline release packaging must never traverse or publish the desktop workspace."""
import base64
import hashlib
import json
from pathlib import Path
import re
from shutil import copyfile
import struct
from tempfile import TemporaryDirectory
import unittest
import zipfile

import build_mobile as mobile


class MobileBuildTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.static = self.base / "static"
        self.output = self.base / "release"
        for name in mobile.PUBLIC - {".nojekyll"}:
            rel = ("js/" if name in mobile.SHARED else "mobile/") + name
            target = self.static / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            copyfile(mobile.ROOT / "static" / rel, target)

    def build(self):
        return mobile.build(self.output, self.static)

    def test_allowlist_and_reproducibility(self):
        for name in ("index.html", "app.js", "mobile/lab.sqlite", "mobile/vendor/token.txt",
                     "js/other.js", "mobile/notes.labpack"):
            (self.static / name).write_text("private sentinel", encoding="utf-8")
        site, bundle = self.build()
        original = bundle.read_bytes()
        with zipfile.ZipFile(bundle) as archive:
            self.assertIsNone(archive.testzip())
            self.assertEqual(sorted(mobile.PUBLIC), archive.namelist())
            self.assertEqual(archive.read(".nojekyll"), b"")
            for name in mobile.PUBLIC:
                self.assertEqual(archive.read(name), (site / name).read_bytes())
                self.assertNotIn(b"private sentinel", archive.read(name))
            for name in ("index.html", "sw.js"):
                self.assertNotIn(b"../js/", archive.read(name))
            for name in ("vendor/jsQR-LICENSE.txt", "vendor/qrcode-LICENSE.txt"):
                self.assertGreater(len(archive.read(name)), 500)
        self.build()
        self.assertEqual(original, bundle.read_bytes())

    def test_install_assets_and_scope(self):
        site, _ = self.build()
        manifest = json.loads((site / "manifest.webmanifest").read_bytes())
        self.assertEqual("standalone", manifest["display"])
        for key in ("id", "scope", "start_url"):
            self.assertEqual("./", manifest[key])
        dimensions = {(i["purpose"], i["sizes"]) for i in manifest["icons"]}
        self.assertTrue({("any", "192x192"), ("any", "512x512"), ("maskable", "512x512")} <= dimensions)
        for item in manifest["icons"] + [{"src": "apple-touch-icon.png", "sizes": "180x180"}]:
            png = (site / item["src"]).read_bytes()
            self.assertTrue(png.startswith(b"\x89PNG\r\n\x1a\n"))
            w, h = struct.unpack(">II", png[16:24])
            self.assertEqual(f"{w}x{h}", item["sizes"])

    def test_every_file_verified_and_revision_changes(self):
        site, _ = self.build()
        worker = (site / "sw.js").read_text(encoding="utf-8")
        hashes = json.loads(re.search(r"const INTEGRITY = (\{.+\});", worker)[1])
        self.assertEqual({"./" + f for f in mobile.PUBLIC - {"sw.js", ".nojekyll"}}, set(hashes))
        for name, expected in hashes.items():
            digest = hashlib.sha256((site / name).read_bytes()).digest()
            self.assertEqual(expected, "sha256-" + base64.b64encode(digest).decode("ascii"))
        css = self.static / "mobile" / "mobile.css"
        css.write_bytes(css.read_bytes() + b"\n/* New version */\n")
        self.build()
        updated = (site / "sw.js").read_text(encoding="utf-8")
        revision = r'const REVISION = "([0-9a-f]{20})";'
        self.assertNotEqual(re.search(revision, worker)[1], re.search(revision, updated)[1])

    def test_missing_assets_or_undeclared_dependencies_fail_before_replace(self):
        site, archive = self.build()
        original = archive.read_bytes()
        index = self.static / "mobile" / "index.html"
        index.write_bytes(index.read_bytes() + b'<script src="../app.js"></script>')
        with self.assertRaisesRegex(ValueError, "allowlist"):
            self.build()
        self.assertNotIn(b"../app.js", (site / "index.html").read_bytes())
        (self.static / "js" / "icons.js").unlink()
        with self.assertRaises(FileNotFoundError):
            self.build()
        self.assertEqual(original, archive.read_bytes())

    def test_protect_unrelated_output(self):
        with self.assertRaises(ValueError):
            mobile.build(self.static / "mobile", self.static)
        site, archive = self.build()
        original = archive.read_bytes()
        stray = site / "vendor" / "private.txt"
        stray.write_bytes(b"keep this file")
        with self.assertRaises(ValueError):
            self.build()
        self.assertEqual(stray.read_bytes(), b"keep this file")
        self.assertEqual(original, archive.read_bytes())

    def test_protect_edited_release(self):
        site, _ = self.build()
        edited = site / "mobile.js"
        edited.write_bytes(b"// manual edit")
        with self.assertRaises(ValueError):
            self.build()
        self.assertEqual(edited.read_bytes(), b"// manual edit")


if __name__ == "__main__":
    unittest.main()
