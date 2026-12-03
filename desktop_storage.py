"""Durable Windows notebook storage and non-destructive portable migration."""

from __future__ import annotations

from contextlib import ExitStack, closing, contextmanager, nullcontext
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
import time

DB_NAME = "lab.sqlite"
SETTINGS = ("options.json", "export-settings.json", "update-settings.json")
MARKER = "storage-migration.json"
BOOK_TABLES = {"reagents", "projects"}


class StorageIssue(RuntimeError):
    """Localized startup error that is safe to show to the user."""


@dataclass(frozen=True)
class Store:
    directory: Path
    created_from: Path | None = None
    conflicting_source: Path | None = None


def windows_data_folder():
    path = Path(os.environ.get("LOCALAPPDATA", ""))
    if not path.is_absolute():
        raise StorageIssue("无法确定这个 Windows 用户的本地应用数据目录（LOCALAPPDATA）。")
    return path.resolve() / "LabBench" / "data"


def test_choice(app_dir, target):
    """A noninteractive fixture choice, limited to disposable temp EXEs/stores."""
    requested = os.environ.get("LABBENCH_TEST_SETUP")
    if requested is None:
        return None
    temp = Path(tempfile.gettempdir()).resolve()
    if temp not in app_dir.resolve().parents or temp not in target.resolve().parents:
        raise StorageIssue("自动化测试初始化仅允许用于 Windows 临时目录。")
    if requested == "blank":
        return "blank"
    path = Path(requested)
    if not path.is_absolute() or temp not in path.resolve().parents:
        raise StorageIssue("测试数据目录必须位于 Windows 临时目录。")
    return path.resolve()


def _known_file(source, name):
    p = source / name
    if p.resolve().parent != source:
        raise StorageIssue(f"旧数据中的 {name} 指向其他位置；迁移已停止。")
    return p


def _verify_database(conn, *, full=True):
    checks = [row[0] for row in conn.execute("PRAGMA integrity_check" if full else "PRAGMA quick_check")]
    if checks != ["ok"]:
        raise StorageIssue("旧台账未通过 SQLite 完整性检查。原数据未动，请选择另一份备份。")
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if not BOOK_TABLES.issubset(tables):
        raise StorageIssue("这不是受支持的实验登记本数据库。请选原程序的 data 文件夹或已验证的备份。")


@contextmanager
def _read_exclusive(path):
    """Windows read-only handle: don't allow another process to write or replace it."""
    if os.name != "nt":
        with path.open("rb") as stream:
            yield stream
        return

    import ctypes
    from ctypes import wintypes
    import msvcrt

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
        wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE,
    ]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    path_name = str(path)
    if not path_name.startswith("\\\\?\\"):
        path_name = ("\\\\?\\UNC\\" + path_name[2:]) if path_name.startswith("\\\\") else ("\\\\?\\" + path_name)
    handle = kernel.CreateFileW(
        path_name, 0x80000000, 0x00000001, None, 3, 0x00000080, None,
    )  # GENERIC_READ, FILE_SHARE_READ, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL
    if handle == ctypes.c_void_p(-1).value:
        code = ctypes.get_last_error()
        if code in {32, 33}:
            raise StorageIssue("旧台账文件仍被程序占用。请完全退出旧版，再打开新版。")
        raise ctypes.WinError(code)
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except OSError:
        kernel.CloseHandle(handle)
        raise
    with os.fdopen(fd, "rb") as stream:
        yield stream


def _snapshot(source, dest):
    source_db = _known_file(source, DB_NAME)
    if not source_db.is_file():
        raise StorageIssue("所选文件夹没有 lab.sqlite。请选择旧版的 data 文件夹。")
    with tempfile.TemporaryDirectory(prefix=".sqlite-source-", dir=dest.parent) as mirror:
        mirror = Path(mirror)
        with ExitStack() as open_files:
            # Open the original database first. On Windows this denies any write or
            # replacement during snapshot; SQLite itself never opens the original.
            copies = {DB_NAME: open_files.enter_context(_read_exclusive(source_db))}
            for name in (DB_NAME + "-wal", DB_NAME + "-journal", *SETTINGS):
                file = _known_file(source, name)
                if file.is_file():
                    copies[name] = open_files.enter_context(_read_exclusive(file))
            for name, stream in copies.items():
                parent = dest if name in SETTINGS else mirror
                with (parent / name).open("xb") as output:
                    shutil.copyfileobj(stream, output, length=1024 * 1024)
        # SQLite can recover/checkpoint sidecars only in the disposable copy. Backup
        # writes one self-contained database to the staging folder, never the source.
        deadline = time.monotonic() + 30

        def checkpoint(status, remaining, total):
            if time.monotonic() > deadline:
                raise StorageIssue("复制旧数据库耗时过长。请检查本地磁盘与数据库文件，再重试。")

        with closing(sqlite3.connect(mirror / DB_NAME, timeout=3)) as original:
            with closing(sqlite3.connect(dest / DB_NAME)) as copy:
                original.backup(copy, pages=256, progress=checkpoint, sleep=0.08)
                _verify_database(copy)


def _write_marker(stage, source):
    value = {
        "kind": "legacy_copy" if source else "new_notebook",
        "source": str(source) if source else None,
        "created_utc": datetime.now(timezone.utc).isoformat(),
    }
    (stage / MARKER).write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _known_source(target):
    try:
        value = json.loads((target / MARKER).read_text(encoding="utf-8"))
        if isinstance(value, dict) and isinstance(value.get("source"), str):
            return Path(value["source"]).resolve()
    except (OSError, ValueError):
        pass
    return None


def _already_exists(target, legacy):
    db = target / DB_NAME
    if db.is_file():
        # Never replace a fixed database, even when a different legacy directory exists.
        # Detect damage before the older server initializer can reinterpret a broken/empty DB.
        try:
            if db.resolve().parent != target:
                raise StorageIssue("固定数据库指向其他位置，已停止启动以避免写错位置。")
            with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=3)) as conn:
                _verify_database(conn, full=False)
        except sqlite3.Error as exc:
            raise StorageIssue("无法打开固定台账，未使用旧台账覆盖它。请先检查或恢复固定目录的备份。") from exc
        conflict = legacy if legacy != target and (legacy / DB_NAME).is_file() and _known_source(target) != legacy else None
        return Store(target, conflicting_source=conflict)
    if target.exists() or target.is_symlink():
        raise StorageIssue("固定数据文件夹已存在，但其中没有可用的 lab.sqlite。没有覆盖任何文件。请先检查固定目录或恢复备份。")
    return None


def prepare_store(app_dir, target, select_first_run, initialize_blank, lock_source=nullcontext):
    """Prepare under the caller's target mutex, or return None for a cancelled first run.

    Legacy and current paths are distinct. All writes occur under the target parent;
    the legacy files are read with write-excluding handles and never modified.
    """
    # Do not redirect an existing known store through a symlink or Windows junction.
    for location in (target.parent, target):
        if location.is_symlink() or location.is_junction():
            raise StorageIssue("固定台账目录是链接或目录联接。请核对该目录，避免将数据写到其他位置。")
    target = target.resolve()
    legacy = (app_dir / "data").resolve()
    existing = _already_exists(target, legacy)
    if existing is not None:
        return existing
    if (legacy / DB_NAME).is_file():
        source = legacy
    else:
        choice = test_choice(app_dir, target)
        if choice is None:
            choice = select_first_run()
        if choice is None:
            return None
        source = None if choice == "blank" else Path(choice).resolve()
        if source and not (source / DB_NAME).is_file() and (source / "data" / DB_NAME).is_file():
            source = (source / "data").resolve()
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".migration-", dir=target.parent) as scratch:
            stage = Path(scratch) / "data"
            stage.mkdir()
            if source:
                with lock_source(source):
                    _snapshot(source, stage)
            else:
                initialize_blank(stage)
                with closing(sqlite3.connect((stage / DB_NAME).as_uri() + "?mode=ro", uri=True)) as conn:
                    _verify_database(conn)
            _write_marker(stage, source)
            prior = _already_exists(target, legacy)
            if prior is not None:
                return prior
            # Same-volume rename on Windows publishes only a completely prepared copy.
            # It fails if the destination exists; no existing destination is replaced.
            stage.rename(target)
    except sqlite3.Error as exc:
        raise StorageIssue("旧数据库无法读取或未通过检查，未覆盖任何记录。请关闭旧版，或选择其他备份。") from exc
    except FileExistsError as exc:
        raise StorageIssue("固定目录已经有数据，未覆盖任何文件。请重新打开程序。") from exc
    except OSError as exc:
        raise StorageIssue("无法创建或复制固定台账；源文件未动。请检查本地磁盘空间和文件夹权限。") from exc
    return Store(target, created_from=source)
