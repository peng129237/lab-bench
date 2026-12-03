"""Exercise release reminders using local fixtures only."""
import io
import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import release_update as update
import server


class ReleaseUpdateTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.data = Path(self.temp.name) / "data"
        version = patch.object(update, "VERSION", "1.2.0")
        version.start()
        self.addCleanup(version.stop)
        self.data_patch = patch.object(server, "DATA", self.data)
        self.data_patch.start()
        self.addCleanup(self.data_patch.stop)
        with update._lock:
            update._result.update(status="idle", latest=None)
            update._last_started = None

    def status(self):
        return server.dispatch("GET", "/api/update-check", {})

    def start(self, manual=False):
        return server.dispatch("POST", "/api/update-check", {"manual": manual})

    def done(self):
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            result = self.status()
            if result["status"] != "checking":
                return result
            time.sleep(.01)
        self.fail("worker did not finish")

    def test_version_order_and_reject_previews(self):
        self.assertGreater(update.version_tuple("v1.10.0"), update.version_tuple("v1.2.0"))
        self.assertEqual(update.version_tuple("1.2.0"), (1, 2, 0))
        for tag in ("v1.2.0-rc.1", "1.2.0\n", "<script>", "https://example.com", "v01.2.0", None):
            self.assertIsNone(update.version_tuple(tag))
        for raw, expected in [
            ({"tag_name": "v1.2.1"}, "update"), ({"tag_name": "v1.2.0"}, "current"),
            ({"tag_name": "v1.1.9"}, "current"), ({"tag_name": "v1.3.0", "prerelease": True}, "unavailable"),
            ({"tag_name": "v2.0.0", "draft": True}, "unavailable"),
        ]:
            update._last_started = None
            with patch.object(update, "_fetch", return_value=raw):
                self.start()
                self.assertEqual(self.done()["status"], expected)

    def test_optout_persists_and_does_not_call_network(self):
        self.assertTrue(self.status()["enabled"])
        settings = server.dispatch("PUT", "/api/update-settings", {"enabled": False})
        self.assertFalse(settings["enabled"])
        self.assertEqual(json.loads((self.data / "update-settings.json").read_text()), {"enabled": False})
        with patch.object(update, "_fetch", return_value={"tag_name": "v1.3.0"}) as mock:
            self.assertEqual(self.start()["status"], "idle")
            mock.assert_not_called()
            self.start(manual=True)
            self.assertEqual(self.done()["status"], "update")
        with self.assertRaises(ValueError):
            server.dispatch("PUT", "/api/update-settings", {"enabled": "false"})
        self.assertFalse(self.status()["enabled"])

    def test_background_only_one_worker_and_graceful_failure(self):
        begun = threading.Event()
        finish = threading.Event()
        def offline():
            begun.set()
            finish.wait(3)
            raise OSError("simulated offline")
        with patch.object(update, "_fetch", side_effect=offline) as mock:
            t = time.monotonic()
            self.assertEqual(self.start()["status"], "checking")
            self.assertLess(time.monotonic() - t, .5)
            self.assertTrue(begun.wait(1))
            self.assertEqual(self.start(True)["status"], "checking")
            finish.set()
            self.assertEqual(self.done()["status"], "unavailable")
            self.start(True)
            mock.assert_called_once()

    def test_request_only_public_url_without_credentials_and_size_limit(self):
        class Opener:
            def __init__(self, data):
                self.data = data
            def open(self, request, timeout):
                self.request = request
                self.timeout = timeout
                return io.BytesIO(self.data)
        opener = Opener(b'{"tag_name":"v1.3.0","html_url":"https://evil.invalid/"}')
        with patch.object(update, "build_opener", return_value=opener):
            self.assertEqual(update._fetch()["tag_name"], "v1.3.0")
            self.assertEqual(opener.request.full_url, update.ENDPOINT)
            self.assertIsNone(opener.request.data)
            self.assertEqual(set(opener.request.headers), {"Accept", "User-agent"})
            self.assertEqual(opener.timeout, 4)
        large = Opener(b"x" * (update._BODY_LIMIT + 1))
        with patch.object(update, "build_opener", return_value=large):
            with self.assertRaisesRegex(ValueError, "too large"):
                update._fetch()


if __name__ == "__main__":
    unittest.main()
