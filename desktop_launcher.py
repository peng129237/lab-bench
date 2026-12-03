"""Windows desktop entry point for the portable Lab Bench ZIP."""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import hashlib
from pathlib import Path
import sys
from threading import Thread
import traceback

import matplotlib
# Charts render from HTTP request threads; never initialize a second desktop GUI.
matplotlib.use("Agg")

import server
import webview

TITLE = "实验登记本"
FOLDER = Path(sys.executable if getattr(sys, "frozen", False) else __file__).resolve().parent
DATA = FOLDER / "data"


def message(text: str, style: int = 0x10) -> None:
    ctypes.windll.user32.MessageBoxW(None, text, TITLE, style)


def acquire_instance():
    """Prevent two windows from editing the same portable copy."""
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
    kernel.CreateMutexW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    key = hashlib.sha256(str(DATA.resolve()).casefold().encode("utf-8")).hexdigest()[:24]
    handle = kernel.CreateMutexW(None, False, "Local\\LabBench-" + key)
    error = ctypes.get_last_error()
    if not handle:
        raise ctypes.WinError(error)
    if error == 183:  # ERROR_ALREADY_EXISTS
        kernel.CloseHandle(handle)
        return None
    return kernel, handle


class DesktopDialogs:
    def __init__(self, url):
        self._url = url
        self._window = None

    def pick_export_directory(self):
        if self._window.get_current_url().rstrip("/") != self._url:
            return None
        initial = Path(server.export_settings.status()["directory"])
        chosen = self._window.create_file_dialog(
            webview.FileDialog.FOLDER, directory=str(initial if initial.is_dir() else FOLDER)
        )
        return str(chosen[0]) if chosen else None


def main() -> None:
    instance = acquire_instance()
    if instance is None:
        message("这个文件夹里的实验登记本已经打开。请切换到已有窗口。", 0x40)
        return
    kernel, handle = instance
    try:
        DATA.mkdir(exist_ok=True)
        # SQLite and settings live beside the EXE, never in PyInstaller's _internal folder.
        server.DATA = DATA
        server.DB_PATH = DATA / "lab.sqlite"
        server.options_store.OPTIONS_PATH = DATA / "options.json"
        server.export_settings.configure(FOLDER, DATA)
        with (DATA / "window.log").open("w", encoding="utf-8", buffering=1) as log:
            original_stdout, original_stderr = sys.stdout, sys.stderr
            sys.stdout = sys.stderr = log
            try:
                server.init_db()
                with server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler) as httpd:
                    url = f"http://127.0.0.1:{httpd.server_port}"
                    thread = Thread(target=httpd.serve_forever, name="lab-bench-http", daemon=True)
                    thread.start()
                    try:
                        print(f"Lab Bench listening at {url}", flush=True)
                        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("LabBench.ExperimentNotebook")
                        dialogs = DesktopDialogs(url)
                        dialogs._window = webview.create_window(TITLE, url, width=1280, height=860, js_api=dialogs)
                        webview.start(gui="edgechromium", icon=str(server.STATIC / "app.ico"))
                    finally:
                        httpd.shutdown()
                        thread.join()
            except Exception:
                traceback.print_exc()
                raise
            finally:
                sys.stdout, sys.stderr = original_stdout, original_stderr
    finally:
        kernel.CloseHandle(handle)


if __name__ == "__main__":
    try:
        main()
    except PermissionError:
        message("无法写入 data 文件夹。请把整个压缩包解压到你有写入权限的文件夹后再打开。")
    except Exception:
        message("实验登记本未能启动。请确认已完整解压，并已安装 Microsoft Edge WebView2 运行库。详细错误见 data\\window.log。")
