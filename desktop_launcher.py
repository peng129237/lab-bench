"""Windows desktop entry point for the portable Lab Bench ZIP."""

from __future__ import annotations

from contextlib import contextmanager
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

import desktop_storage
import server
import webview
from webview.window import FixPoint
from webview_runtime import ensure_runtime, WebViewRuntimeError

TITLE = "实验登记本"
FOLDER = Path(sys.executable if getattr(sys, "frozen", False) else __file__).resolve().parent
RESOURCES = Path(getattr(sys, "_MEIPASS", FOLDER))
MIN_SIZE = (680, 460)


def message(text: str, style: int = 0x10) -> int:
    return ctypes.windll.user32.MessageBoxW(None, text, TITLE, style | 0x00040000)


def acquire_instance(data_dir, namespace="Global"):
    """Hold a per-directory mutex until the desktop process and server exit."""
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
    kernel.CreateMutexW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    key = hashlib.sha256(str(data_dir.resolve()).casefold().encode("utf-8")).hexdigest()[:24]
    handle = kernel.CreateMutexW(None, False, namespace + "\\LabBench-" + key)
    error = ctypes.get_last_error()
    if not handle:
        raise ctypes.WinError(error)
    if error == 183:  # ERROR_ALREADY_EXISTS
        kernel.CloseHandle(handle)
        return None
    return kernel, handle


@contextmanager
def lock_legacy(data_dir):
    # v1.0 / v1.1 desktop builds used this local, per-copy mutex name.
    instance = acquire_instance(data_dir, "Local")
    if instance is None:
        raise desktop_storage.StorageIssue("旧版实验登记本仍在使用这份数据。完全退出旧版后，再打开新版迁移。")
    kernel, handle = instance
    try:
        yield
    finally:
        kernel.CloseHandle(handle)


def pick_legacy_directory():
    """Windows shell folder picker before the WebView or notebook server starts."""
    class BrowseInfo(ctypes.Structure):
        _fields_ = [
            ("owner", wintypes.HWND), ("root", ctypes.c_void_p), ("display", wintypes.LPWSTR),
            ("title", wintypes.LPCWSTR), ("flags", wintypes.UINT),
            ("callback", ctypes.c_void_p), ("param", wintypes.LPARAM), ("image", ctypes.c_int),
        ]

    ole = ctypes.windll.ole32
    shell = ctypes.WinDLL("shell32", use_last_error=True)
    ole.OleInitialize.argtypes = [ctypes.c_void_p]
    ole.OleInitialize.restype = ctypes.c_long
    ole.OleUninitialize.argtypes = []
    ole.CoTaskMemFree.argtypes = [ctypes.c_void_p]
    shell.SHBrowseForFolderW.argtypes = [ctypes.POINTER(BrowseInfo)]
    shell.SHBrowseForFolderW.restype = ctypes.c_void_p
    shell.SHGetPathFromIDListEx.argtypes = [ctypes.c_void_p, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD]
    shell.SHGetPathFromIDListEx.restype = wintypes.BOOL
    initialized = ole.OleInitialize(None) in {0, 1}
    try:
        display = ctypes.create_unicode_buffer(260)
        info = BrowseInfo(None, None, ctypes.cast(display, wintypes.LPWSTR), "选择旧版 data 文件夹，或选择旧版程序文件夹（其中有 data）",
                          0x01 | (0x40 if initialized else 0), None, 0, 0)
        item = shell.SHBrowseForFolderW(ctypes.byref(info))
        if not item:
            return None
        try:
            result = ctypes.create_unicode_buffer(32768)
            if not shell.SHGetPathFromIDListEx(item, result, len(result), 0):
                raise desktop_storage.StorageIssue("所选位置不是普通文件夹。请选择存有旧数据的磁盘文件夹。")
            return Path(result.value)
        finally:
            ole.CoTaskMemFree(item)
    finally:
        if initialized:
            ole.OleUninitialize()


def choose_first_run():
    # Normal launch needs no setup: prepare_store already prefers existing fixed
    # data and imports adjacent legacy data before asking us to initialize.
    return pick_legacy_directory() if "--import-legacy" in sys.argv[1:] else "blank"


class DesktopDialogs:
    def __init__(self, url):
        self._url = url
        self._window = None

    def _same_window(self):
        return bool(self._window) and self._window.get_current_url().rstrip("/") == self._url

    def window_control(self, action):
        """Only the notebook in this window can request its native controls."""
        if not self._same_window():
            return None
        window = self._window
        if action == "close":
            window.destroy()
            return None
        if action == "minimize":
            window.minimize()
            return None
        if action == "maximize":
            if str(window.native.WindowState) == "Maximized":
                window.restore()
            else:
                # A borderless Form otherwise covers the taskbar. Determine the
                # current screen at the point of use, including secondary displays.
                from System import Action
                from System.Drawing import Rectangle
                from System.Windows.Forms import Screen

                def fit():
                    screen = Screen.FromControl(window.native)
                    area = screen.WorkingArea
                    window.native.MaximizedBounds = Rectangle(
                        area.X - screen.Bounds.X, area.Y - screen.Bounds.Y, area.Width, area.Height
                    )

                window.native.Invoke(Action(fit))
                window.maximize()
        elif action != "state":
            return None
        return str(window.native.WindowState) == "Maximized"

    def resize_edge(self, edge, width, height):
        if not self._same_window() or edge not in ("n","s","e","w","ne","nw","se","sw"):
            return
        if type(width) is not int or type(height) is not int or str(self._window.native.WindowState) != "Normal":
            return
        fixed = (FixPoint.EAST if "w" in edge else FixPoint.WEST) | (FixPoint.SOUTH if "n" in edge else FixPoint.NORTH)
        self._window.resize(max(MIN_SIZE[0], min(width, 16384)), max(MIN_SIZE[1], min(height, 16384)), fixed)

    def pick_export_directory(self):
        if not self._same_window():
            return None
        initial = Path(server.export_settings.status()["directory"])
        chosen = self._window.create_file_dialog(
            webview.FileDialog.FOLDER, directory=str(initial if initial.is_dir() else FOLDER)
        )
        return str(chosen[0]) if chosen else None

    def pick_backup_file(self):
        if not self._same_window():
            return None
        chosen = self._window.create_file_dialog(
            webview.FileDialog.OPEN,
            allow_multiple=False,
            file_types=("备份文件 (*.sqlite;*.zip)",),
        )
        return str(chosen[0]) if chosen else None

    def pick_attachment_files(self):
        if not self._same_window():
            return None
        chosen = self._window.create_file_dialog(
            webview.FileDialog.OPEN,
            allow_multiple=True,
            file_types=("所有文件 (*.*)",),
        )
        return [str(path) for path in chosen] if chosen else []


def create_desktop_window(url, title=TITLE, *, hidden=False, width=1280, height=860):
    webview.settings["DRAG_REGION_DIRECT_TARGET_ONLY"] = True
    # Local Blob downloads (templates, handoff packs and CSV) need the WebView save dialog.
    webview.settings["ALLOW_DOWNLOADS"] = True
    dialogs = DesktopDialogs(url)
    dialogs._window = webview.create_window(
        title, url, width=width, height=height, min_size=MIN_SIZE, js_api=dialogs, hidden=hidden,
        frameless=True, easy_drag=False, background_color="#111216" if server.initial_theme()=="graphite-dark" else "#ECECEE",
    )
    return dialogs._window


def configure_data(data_dir):
    server.DATA = data_dir
    server.DB_PATH = data_dir / desktop_storage.DB_NAME
    server.options_store.OPTIONS_PATH = data_dir / "options.json"
    server.export_settings.configure(FOLDER, data_dir)


def initialize_blank(data_dir):
    configure_data(data_dir)
    server.init_db()


def main() -> None:
    ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("LabBench.ExperimentNotebook")
    destination = desktop_storage.windows_data_folder()
    instance = acquire_instance(destination)
    if instance is None:
        message("实验登记本已经打开。换文件夹启动也会使用同一本台账，请切换到已有窗口。", 0x40)
        return
    kernel, handle = instance
    try:
        if "--import-legacy" in sys.argv[1:] and (destination / desktop_storage.DB_NAME).is_file():
            message("当前已有台账。为防止覆盖，本次未导入；没有改动任何台账。", 0x30)
            return
        ensure_runtime(RESOURCES)
        store = desktop_storage.prepare_store(
            FOLDER, destination, choose_first_run, initialize_blank, lock_source=lock_legacy,
        )
        if store is None:
            return
        if store.conflicting_source:
            message(
                "发现程序旁还有一份旧台账。为避免覆盖，这次只使用已有的固定台账。\n\n"
                f"当前：{store.directory}\n"
                f"未改动的旧副本：{store.conflicting_source}\n\n"
                "如需改用旧副本，请先备份这两份数据后再处理，不要直接覆盖。",
                0x30,
            )
        configure_data(store.directory)
        with (store.directory / "window.log").open("w", encoding="utf-8", buffering=1) as log:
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
                        create_desktop_window(url)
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
    except (desktop_storage.StorageIssue, WebViewRuntimeError) as error:
        message(str(error))
    except PermissionError:
        message("无法写入 Windows 本地应用数据。请检查 %LOCALAPPDATA%\\LabBench\\data 的权限。")
    except Exception:
        message("实验登记本未能启动。请确认已完整解压。详细错误见 %LOCALAPPDATA%\\LabBench\\data\\window.log。")
