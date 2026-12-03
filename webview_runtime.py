"""Offline provisioning for the Microsoft Edge WebView2 Evergreen Runtime."""

import ctypes
from ctypes import wintypes
from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import time

INSTALLER_NAME = "MicrosoftEdgeWebView2RuntimeInstallerX64.exe"
# Keep this in sync with the verified Microsoft download in get-webview2-runtime.ps1.
# A compiled-in digest lets the runtime verify the payload without network access.
INSTALLER_SHA256 = "45769d66809a9652050f8a91ab5329881b65cc4123fe7c733841deefbef91bf6"
CLIENT_KEY = r"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
_VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+")


class WebViewRuntimeError(RuntimeError):
    """The desktop UI cannot start because its shared rendering runtime is missing."""


def installed_version():
    """Return the registered Evergreen Runtime version; the Edge browser does not count."""
    import winreg

    # Microsoft registers the machine-wide client in the 32-bit view, even for x64.
    for hive, access in (
        (winreg.HKEY_CURRENT_USER, winreg.KEY_READ),
        (winreg.HKEY_LOCAL_MACHINE, winreg.KEY_READ | winreg.KEY_WOW64_32KEY),
    ):
        try:
            with winreg.OpenKey(hive, CLIENT_KEY, 0, access) as key:
                value, kind = winreg.QueryValueEx(key, "pv")
        except OSError:
            continue
        if kind == winreg.REG_SZ and isinstance(value, str):
            value = value.strip()
            if _VERSION.fullmatch(value) and any(int(part) for part in value.split(".")):
                return value
    return None


@contextmanager
def _locked_payload(path):
    """Open the bundled executable for reading, denying writes and deletion while in use."""
    import msvcrt

    kernel32 = ctypes.WinDLL("kernel32.dll", use_last_error=True)
    open_file = kernel32.CreateFileW
    open_file.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
        wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE,
    ]
    open_file.restype = wintypes.HANDLE
    close_handle = kernel32.CloseHandle
    close_handle.argtypes = [wintypes.HANDLE]
    close_handle.restype = wintypes.BOOL
    handle = open_file(
        str(path), 0x80000000, 0x00000001, None, 3, 0x00200000, None
    )  # GENERIC_READ, FILE_SHARE_READ, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except Exception:
        close_handle(handle)
        raise
    with os.fdopen(fd, "rb") as payload:  # The file descriptor owns the Win32 handle.
        yield payload


def _run_installer(path):
    # PyInstaller prepends its bundled DLL directory to Windows' search order.
    # Use the system default when starting Microsoft's external executable.
    # https://pyinstaller.org/en/stable/common-issues-and-pitfalls.html
    frozen_dir = getattr(sys, "_MEIPASS", None)
    kernel32 = ctypes.WinDLL("kernel32.dll", use_last_error=True)
    set_dll_directory = kernel32.SetDllDirectoryW
    set_dll_directory.argtypes = [wintypes.LPCWSTR]
    set_dll_directory.restype = wintypes.BOOL
    if frozen_dir and not set_dll_directory(None):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return subprocess.run(
            [str(path), "/silent", "/install"],
            cwd=path.parent,
            creationflags=subprocess.CREATE_NO_WINDOW,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=300,
            check=False,
        ).returncode
    finally:
        if frozen_dir:
            set_dll_directory(str(frozen_dir))


def _check_payload(payload):
    if hashlib.file_digest(payload, "sha256").hexdigest() != INSTALLER_SHA256:
        raise WebViewRuntimeError(
            "内置 WebView2 安装程序校验失败。请重新下载并完整解压 LabBench。"
        )


def verify_payload(path):
    """Build-time validation against the inspected Microsoft installer bytes."""
    with Path(path).open("rb") as payload:
        _check_payload(payload)


def ensure_runtime(resources_dir):
    """Skip if installed; otherwise verify and silently install the bundled x64 runtime."""
    if installed_version():
        return
    installer = Path(resources_dir).absolute() / INSTALLER_NAME
    try:
        with _locked_payload(installer) as payload:
            _check_payload(payload)
            code = _run_installer(installer)
    except FileNotFoundError as exc:
        raise WebViewRuntimeError(
            "缺少内置 WebView2 安装程序。请重新下载并完整解压 LabBench，不要单独复制 EXE。"
        ) from exc
    except subprocess.TimeoutExpired as exc:
        if installed_version():
            return
        raise WebViewRuntimeError(
            "WebView2 自动安装超时。请稍后重新打开 LabBench；如果仍失败，请联系电脑管理员。"
        ) from exc
    except OSError as exc:
        raise WebViewRuntimeError(
            f"无法运行内置 WebView2 安装程序（{exc}）。请完整解压 LabBench；如果仍失败，请联系电脑管理员。"
        ) from exc

    # An updater or a different application may be provisioning it at the same time.
    # Confirm its registration, instead of assuming a successful exit installed it.
    for attempt in range(6):
        if installed_version():
            return
        if attempt < 5:
            time.sleep(1)
    if code in (1641, 3010):
        raise WebViewRuntimeError("WebView2 已安装，需要重启 Windows 后再打开 LabBench。")
    raise WebViewRuntimeError(
        f"WebView2 自动安装后仍不可用（安装程序返回 0x{code & 0xFFFFFFFF:08X}）。"
        "可能受这台电脑的安装策略限制，请联系电脑管理员。"
    )
