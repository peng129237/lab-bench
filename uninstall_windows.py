"""Manifest-scoped Windows uninstaller for the LabBench portable package."""

from __future__ import annotations

import base64
from contextlib import ExitStack, contextmanager
import ctypes
from ctypes import wintypes
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys

TITLE = "卸载 LabBench"
MANIFEST = "LabBench.package.json"
ROOT_FILES = {"LabBench.exe", "Uninstall.exe", "说明.txt"}
ROOT_TREES = {"_internal", "第三方许可"}
REQUIRED = {"LabBench.exe", "Uninstall.exe", "_internal/base_library.zip", "_internal/static/app.js"}
PERSONAL_FILES = (
    "lab.sqlite", "lab.sqlite-wal", "lab.sqlite-shm", "lab.sqlite-journal", "options.json",
    "export-settings.json", "update-settings.json", "storage-migration.json", "window.log",
)
HEX = re.compile(r"[0-9a-f]{64}\Z")
DEVICE = re.compile(r"(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)", re.I)


class UninstallError(RuntimeError):
    pass


@dataclass(frozen=True)
class Plan:
    root: Path
    uninstall_exe: Path
    manifest: Path
    files: tuple[tuple[Path, str], ...]
    directories: tuple[Path, ...]
    uninstall_hash: str


def safe_stat(path: Path, *, directory: bool, missing: bool = False):
    """Do not follow links/junctions in the path, including its ancestors."""
    if not path.is_absolute() or path.resolve(strict=False) != path:
        raise UninstallError(f"不安全的文件路径：{path}")
    for element in (*reversed(path.parents), path):
        try:
            info = element.lstat()
        except FileNotFoundError:
            if missing:
                return None
            raise
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise UninstallError(f"不处理链接或重解析点：{element}")
        check_dir = element != path or directory
        if not (stat.S_ISDIR(info.st_mode) if check_dir else stat.S_ISREG(info.st_mode)):
            raise UninstallError(f"文件类型与预期不符：{element}")
    return info


def rel_name(raw: str) -> PurePosixPath:
    if not isinstance(raw, str):
        raise UninstallError("卸载清单含非法文件名。")
    path = PurePosixPath(raw)
    if (
        not path.parts or path.is_absolute() or path.as_posix() != raw
        or any(
            part in (".", "..") or part.endswith((" ", ".")) or DEVICE.match(part)
            or any(ord(c) < 32 or c in '<>:"\\|?*' for c in part)
            for part in path.parts
        )
        or (len(path.parts) == 1 and path.name not in ROOT_FILES)
        or (len(path.parts) > 1 and path.parts[0] not in ROOT_TREES)
    ):
        raise UninstallError(f"卸载清单含不允许的路径：{raw}")
    return path


def sha(path: Path) -> str:
    with path.open("rb") as contents:
        return hashlib.file_digest(contents, "sha256").hexdigest()


def make_manifest(root: Path) -> None:
    safe_stat(root, directory=True)
    files = {}
    for name in sorted(ROOT_FILES):
        path = root / name
        if safe_stat(path, directory=False, missing=True):
            files[name] = sha(path)
    for name in sorted(ROOT_TREES):
        folder = root / name
        if not safe_stat(folder, directory=True, missing=True):
            continue
        def walk(directory):
            for path in sorted(directory.iterdir()):
                info = path.lstat()
                if getattr(info, "st_file_attributes", 0) & 0x400 or stat.S_ISLNK(info.st_mode):
                    raise UninstallError(f"发布包不能包含链接：{path}")
                if stat.S_ISDIR(info.st_mode):
                    yield from walk(path)
                else:
                    safe_stat(path, directory=False)
                    yield path
        for file in walk(folder):
            raw = file.relative_to(root).as_posix()
            rel_name(raw)
            files[raw] = sha(file)
    if not REQUIRED.issubset(files):
        raise UninstallError("构建产物不完整，无法生成卸载清单。")
    (root / MANIFEST).write_text(json.dumps({"format": 1, "files": files}, ensure_ascii=False, indent=2) + "\n",
                                 encoding="utf-8")


def load_plan(exe: Path) -> Plan:
    if exe.name.casefold() != "uninstall.exe":
        raise UninstallError("请双击安装目录中的 Uninstall.exe。")
    safe_stat(exe, directory=False)
    root = exe.parent
    manifest = root / MANIFEST
    if safe_stat(manifest, directory=False).st_size > 2_000_000:
        raise UninstallError("卸载清单超出允许大小。")
    raw = json.loads(manifest.read_text(encoding="utf-8-sig"))
    if not isinstance(raw, dict) or raw.get("format") != 1 or not isinstance(raw.get("files"), dict):
        raise UninstallError("卸载清单格式不正确。")
    index = raw["files"]
    if not REQUIRED.issubset(index):
        raise UninstallError("卸载清单缺少 LabBench 的程序文件。")
    seen = set()
    files = []
    directories = set()
    for name, digest in index.items():
        rel = rel_name(name)
        if name.casefold() in seen or not isinstance(digest, str) or not HEX.fullmatch(digest):
            raise UninstallError("卸载清单含重复路径或校验值不正确。")
        seen.add(name.casefold())
        path = root.joinpath(*rel.parts)
        safe_stat(path, directory=False, missing=True)
        if name in {"Uninstall.exe", "LabBench.exe"}:
            if path.exists() and sha(path) == digest:
                if name == "Uninstall.exe":
                    continue
            else:
                raise UninstallError(f"无法核对程序文件，未进行卸载：{name}")
        files.append((path, digest))
        directories.update(p for p in path.parents if p != root and root in p.parents)
    files.sort(key=lambda item: item[0].name == "LabBench.exe")
    return Plan(root, exe, manifest, tuple(files), tuple(sorted(directories, key=lambda p: -len(p.parts))),
                index["Uninstall.exe"])


def remove_program_files(plan: Plan) -> int:
    """Delete only intact package files. Modified or unknown content is retained."""
    preserve = 0
    for path, digest in plan.files:
        if not safe_stat(path, directory=False, missing=True):
            continue
        if sha(path) != digest:
            if path == plan.root / "LabBench.exe":
                raise UninstallError("程序文件已改变，无法继续卸载。")
            preserve += 1
        else:
            path.unlink()
    for folder in plan.directories:
        try:
            if safe_stat(folder, directory=True, missing=True):
                folder.rmdir()  # Leaves user-created files and nonempty directories alone.
        except OSError:
            pass
    return preserve


def message(text: str, flags: int) -> int:
    return ctypes.windll.user32.MessageBoxW(None, text, TITLE, flags | 0x40000)


def confirm(text: str) -> bool:
    return message(text, 0x04 | 0x30 | 0x100) == 6  # Yes/No; No is default


@contextmanager
def hold_labbench_lock(directory: Path, namespace: str):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
    kernel.CreateMutexW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    key = hashlib.sha256(str(directory.resolve()).casefold().encode("utf-8")).hexdigest()[:24]
    ctypes.set_last_error(0)
    handle = kernel.CreateMutexW(None, False, namespace + "\\LabBench-" + key)
    error = ctypes.get_last_error()
    if not handle:
        raise ctypes.WinError(error)
    try:
        if error == 183:  # Same mutex as the existing native desktop app.
            raise UninstallError("LabBench 正在使用，请先退出所有 LabBench 窗口再卸载。")
        yield
    finally:
        kernel.CloseHandle(handle)


def labbench_process_open() -> bool:
    class Entry(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD),
            ("th32ProcessID", wintypes.DWORD), ("th32DefaultHeapID", ctypes.c_size_t),
            ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD),
            ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", wintypes.LONG),
            ("dwFlags", wintypes.DWORD), ("szExeFile", wintypes.WCHAR * 260),
        ]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    kernel.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    for func in (kernel.Process32FirstW, kernel.Process32NextW):
        func.argtypes = [wintypes.HANDLE, ctypes.POINTER(Entry)]
        func.restype = wintypes.BOOL
    snap = kernel.CreateToolhelp32Snapshot(2, 0)
    if snap == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        entry = Entry()
        entry.dwSize = ctypes.sizeof(entry)
        if not kernel.Process32FirstW(snap, ctypes.byref(entry)):
            raise ctypes.WinError(ctypes.get_last_error())
        while True:
            if entry.szExeFile.casefold() == "labbench.exe":
                return True
            if not kernel.Process32NextW(snap, ctypes.byref(entry)):
                error = ctypes.get_last_error()
                if error != 18:  # ERROR_NO_MORE_FILES
                    raise ctypes.WinError(error)
                return False
    finally:
        kernel.CloseHandle(snap)


def get_data_path() -> Path:
    local_app = Path(os.environ.get("LOCALAPPDATA", ""))
    if not local_app.is_absolute():
        raise UninstallError("无法确认当前用户的本地应用数据路径。")
    safe_stat(local_app, directory=True)
    path = local_app / "LabBench" / "data"
    safe_stat(path, directory=True, missing=True)
    return path


def personal_paths(directory: Path) -> list[Path]:
    return [path for name in PERSONAL_FILES if safe_stat(path := directory / name, directory=False, missing=True)]


def recycle_files(paths: list[Path]) -> None:
    """Ask Windows Shell to recycle the precise list captured by the UI."""
    if not paths:
        return
    class FileOperation(ctypes.Structure):
        _fields_ = [
            ("hwnd", wintypes.HWND), ("wFunc", wintypes.UINT),
            ("pFrom", wintypes.LPCWSTR), ("pTo", wintypes.LPCWSTR),
            ("fFlags", wintypes.WORD), ("fAnyOperationsAborted", wintypes.BOOL),
            ("hNameMappings", wintypes.LPVOID), ("lpszProgressTitle", wintypes.LPCWSTR),
        ]
    shell = ctypes.WinDLL("shell32", use_last_error=True)
    shell.SHFileOperationW.argtypes = [ctypes.POINTER(FileOperation)]
    shell.SHFileOperationW.restype = ctypes.c_int
    for path in paths:
        safe_stat(path, directory=False)
    source = ctypes.create_unicode_buffer("\0".join(map(str, paths)) + "\0\0")
    op = FileOperation(None, 3, ctypes.cast(source, wintypes.LPCWSTR), None, 0x0040 | 0x4000, False, None, None)
    # FOF_ALLOWUNDO | FOF_WANTNUKEWARNING. Do not suppress Windows' permanent-delete warning.
    result = shell.SHFileOperationW(ctypes.byref(op))
    if result or op.fAnyOperationsAborted or any(path.exists() for path in paths):
        raise UninstallError("Windows 未清理全部台账文件；未清理的文件仍保留。")


def delayed_cleanup(plan: Plan) -> None:
    """Self-removal runs after both one-file bootloader processes have exited."""
    # Only base64 data are embedded; no install path is interpolated as PowerShell syntax.
    config = base64.b64encode(json.dumps({
        "exe": str(plan.uninstall_exe),
        "manifest": str(plan.manifest),
        "sha": plan.uninstall_hash,
        "manifest_sha": sha(plan.manifest),
        "pids": [os.getpid(), os.getppid()],
    }, ensure_ascii=False).encode()).decode("ascii")
    script = "$cfg = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + config + "')) | ConvertFrom-Json\n" + r'''
$ErrorActionPreference = 'Stop'
function Protect-Path($p) {
    $expected = [IO.Path]::GetFullPath($p)
    if ($expected -cne $p) { throw 'Unexpected path' }
    while ($p) {
        if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected reparse point' }
        $p = [IO.Path]::GetDirectoryName($p)
    }
}
function Get-Sha256($file) {
    $algo = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($file)
    try { [BitConverter]::ToString($algo.ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose(); $algo.Dispose() }
}
try {
    foreach ($id in $cfg.pids) {
        try {
            $proc = [Diagnostics.Process]::GetProcessById($id)
            if ($proc.MainModule.FileName -ne $cfg.exe) { continue }
        } catch { continue }
        if (!$proc.WaitForExit(20000)) { throw 'Uninstaller did not exit' }
    }
    Protect-Path $cfg.exe
    Protect-Path $cfg.manifest
    if ((Get-Sha256 $cfg.exe) -ne $cfg.sha -or
        (Get-Sha256 $cfg.manifest) -ne $cfg.manifest_sha) {
        throw 'Cleanup file changed'
    }
    [IO.File]::Delete($cfg.exe)
    [IO.File]::Delete($cfg.manifest)
    $parent = [IO.Path]::GetDirectoryName($cfg.exe)
    if ($parent -and [IO.Path]::GetFileName($parent) -eq 'LabBench' -and $parent -ne [IO.Path]::GetPathRoot($parent)) {
        try { [IO.Directory]::Delete($parent, $false) } catch { }
    }
} catch {
    try {
        $null = [Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms')
        $null = [System.Windows.Forms.MessageBox]::Show('LabBench 程序已卸载，但 Windows 未能自动清理卸载器文件。请退出后重试。','卸载 LabBench')
    } catch { }
}
'''
    directory = ctypes.create_unicode_buffer(32768)
    length = ctypes.windll.kernel32.GetSystemDirectoryW(directory, len(directory))
    if not 0 < length < len(directory):
        raise OSError("无法定位 Windows 系统目录")
    exe = Path(directory.value) / "WindowsPowerShell" / "v1.0" / "powershell.exe"
    command = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
    # PyInstaller prepends its temporary bundle to the DLL search path; do not
    # let the system helper load those DLLs and hold the bootloader open.
    if not ctypes.windll.kernel32.SetDllDirectoryW(None):
        raise ctypes.WinError()
    subprocess.Popen(
        [str(exe), "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", command],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        cwd=exe.parent, creationflags=subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP,
    )


def run(exe: Path) -> int:
    plan = load_plan(exe)
    data = get_data_path()
    available = personal_paths(data)
    if not confirm(f"卸载此目录的 LabBench 程序？\n\n{plan.root}\n\n默认保留台账和个人设置，也不会删除导出、备份或 WebView2。"):
        return 0
    purge = False
    if available and confirm(f"也清理当前 Windows 用户的台账与个人设置吗？\n\n{data}\n\n这会影响此用户的所有新版 LabBench 副本。选“否”只卸载程序。"):
        if not confirm("再次确认：移除当前用户的实验台账和个人设置？\n\n清理使用 Windows 回收站。回收站不可用时，请取消 Windows 的永久删除提示，除非你确实要永久删除。导出文件和历史备份不会删除。"):
            return 0
        purge = True
    issue = None
    with ExitStack() as stack:
        stack.enter_context(hold_labbench_lock(data, "Global"))
        stack.enter_context(hold_labbench_lock(plan.root / "data", "Local"))
        if labbench_process_open():
            raise UninstallError("LabBench 正在使用，请先退出所有 LabBench 窗口再卸载。")
        preserve = remove_program_files(plan)
        if purge:
            try:
                recycle_files(personal_paths(data))
                data.rmdir()  # Empty only; never remove neighboring exports or unknown files.
            except UninstallError as exc:
                issue = str(exc)
            except OSError:
                if any(path.exists() for path in available):
                    issue = "未能清理全部台账文件；未清理的文件仍保留。"
    body = "LabBench 程序已卸载。"
    if purge and not issue:
        body += "\n已清理当前用户的台账和个人设置。"
    elif issue:
        body += "\n" + issue
    else:
        body += "\n台账和个人设置已保留。"
    body += "\n导出、备份和 WebView2 未删除。"
    if preserve:
        body += f"\n另外保留了 {preserve} 个与发布包不一致的文件。"
    # Schedule only after the modal closes so the process can exit immediately.
    message(body, 0x40)
    try:
        delayed_cleanup(plan)
    except (OSError, ValueError):
        message("程序已卸载；Windows 未能自动清理 Uninstall.exe 和卸载清单。", 0x30)
        return 1
    return 1 if issue else 0


def main() -> int:
    if not getattr(sys, "frozen", False) and len(sys.argv) == 3 and sys.argv[1] == "--make-manifest":
        make_manifest(Path(os.path.abspath(sys.argv[2])))
        return 0
    if not getattr(sys, "frozen", False) or os.name != "nt":
        return 2
    try:
        return run(Path(os.path.abspath(sys.executable)))
    except (UninstallError, ValueError, OSError) as exc:
        message(f"无法完成卸载：\n{exc}\n\n未识别的文件不会删除。", 0x10)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
