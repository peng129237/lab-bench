import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, call, patch

import webview_runtime as runtime


class RegistryTests(unittest.TestCase):
    def test_per_user_and_per_machine_registry_views(self):
        fake = SimpleNamespace(
            HKEY_CURRENT_USER=1, HKEY_LOCAL_MACHINE=2,
            KEY_READ=4, KEY_WOW64_32KEY=8, REG_SZ=16,
            OpenKey=MagicMock(), QueryValueEx=MagicMock(
                side_effect=[("0.0.0.0", 16), ("153.0.4123.10", 16)]
            ),
        )
        with patch.dict(sys.modules, winreg=fake):
            self.assertEqual(runtime.installed_version(), "153.0.4123.10")
        self.assertEqual(fake.OpenKey.call_args_list, [
            call(1, runtime.CLIENT_KEY, 0, 4), call(2, runtime.CLIENT_KEY, 0, 12),
        ])

    def test_absent_and_malformed_registration(self):
        fake = SimpleNamespace(
            HKEY_CURRENT_USER=1, HKEY_LOCAL_MACHINE=2,
            KEY_READ=4, KEY_WOW64_32KEY=8, REG_SZ=16,
            OpenKey=MagicMock(), QueryValueEx=MagicMock(
                side_effect=[FileNotFoundError(), ("123.invalid", 16)]
            ),
        )
        with patch.dict(sys.modules, winreg=fake):
            self.assertIsNone(runtime.installed_version())


class ProvisionTests(unittest.TestCase):
    def setUp(self):
        self.work = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(self.work) / runtime.INSTALLER_NAME
        self.payload = b"synthetic signed-installer bytes"
        self.path.write_bytes(self.payload)
        self.locked = self.enterContext(patch.object(runtime, "_locked_payload", lambda path: path.open("rb")))
        self.enterContext(patch.object(runtime, "INSTALLER_SHA256", hashlib.sha256(self.payload).hexdigest()))
        self.run = self.enterContext(patch.object(runtime, "_run_installer", return_value=0))
        self.sleep = self.enterContext(patch.object(runtime.time, "sleep"))

    def test_build_verifier_accepts_exact_bytes_and_rejects_changes(self):
        runtime.verify_payload(self.path)
        self.path.write_bytes(b"changed file")
        with self.assertRaises(runtime.WebViewRuntimeError):
            runtime.verify_payload(self.path)

    def test_present_skips_payload_and_install(self):
        self.path.unlink()
        with patch.object(runtime, "installed_version", return_value="153.0.4123.10"):
            runtime.ensure_runtime(self.work)
        self.run.assert_not_called()

    def test_absent_installs_and_polls_until_available(self):
        with patch.object(runtime, "installed_version", side_effect=[None, None, "153.0.4123.10"]):
            runtime.ensure_runtime(self.work)
        self.run.assert_called_once_with(self.path)
        self.sleep.assert_called_once_with(1)

    def test_tampered_payload_never_runs(self):
        self.path.write_bytes(b"changed file")
        with patch.object(runtime, "installed_version", return_value=None):
            with self.assertRaisesRegex(runtime.WebViewRuntimeError, "校验失败"):
                runtime.ensure_runtime(self.work)
        self.run.assert_not_called()

    def test_missing_payload_reports_incomplete_distribution(self):
        self.path.unlink()
        with patch.object(runtime, "installed_version", return_value=None):
            with self.assertRaisesRegex(runtime.WebViewRuntimeError, "缺少"):
                runtime.ensure_runtime(self.work)
        self.run.assert_not_called()

    def test_exit_code_zero_without_runtime_is_failure(self):
        with patch.object(runtime, "installed_version", return_value=None):
            with self.assertRaisesRegex(runtime.WebViewRuntimeError, "0x00000000"):
                runtime.ensure_runtime(self.work)

    def test_reboot_code_without_runtime(self):
        self.run.return_value = 3010
        with patch.object(runtime, "installed_version", return_value=None):
            with self.assertRaisesRegex(runtime.WebViewRuntimeError, "重启"):
                runtime.ensure_runtime(self.work)

    def test_install_failure_shows_hresult(self):
        self.run.return_value = -2147024891
        with patch.object(runtime, "installed_version", return_value=None):
            with self.assertRaisesRegex(runtime.WebViewRuntimeError, "0x80070005"):
                runtime.ensure_runtime(self.work)

    def test_installer_timeout_explained(self):
        self.run.side_effect = subprocess.TimeoutExpired("mock", 300)
        with patch.object(runtime, "installed_version", return_value=None):
            with self.assertRaisesRegex(runtime.WebViewRuntimeError, "超时"):
                runtime.ensure_runtime(self.work)


if __name__ == "__main__":
    unittest.main()
