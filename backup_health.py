"""Inspect local LabBench backups without invoking restore or migrating a database."""

from __future__ import annotations

from contextlib import closing
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import struct
import tempfile
import time
import zipfile
import zlib

import export_settings
import options_store


_NAME = re.compile(r"lab-([0-9]{8}-[0-9]{6})(?:-([1-9][0-9]{0,7}))?\.(zip|sqlite)")
_DB_LIMIT = 512 * 1024 * 1024
_OPTIONS_LIMIT = 4 * 1024 * 1024
_RECENT = 3
_TABLES = {
    "projects": "项目", "records": "实验记录", "samples": "样本", "lots": "样本管",
    "reagents": "试剂", "reagent_bottles": "试剂瓶", "runs": "实验批次",
    "workflows": "实验流程", "plate_wells": "孔位", "storage_boxes": "冻存盒",
    "sops": "方案", "groups": "分组", "material_types": "材料类型",
    "run_inputs": "批次用样", "record_inputs": "记录用样", "reagent_usage": "试剂用量",
    "field_receipts": "现场速记", "assay_drafts": "草稿", "trash": "回收站",
    "audit_log": "修改日志", "workspace_preferences": "工作区偏好",
    "workspace_operations": "操作记录",
}


def _link(info):
    return stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT


def _plain_file(info):
    return stat.S_ISREG(info.st_mode) and not _link(info) and info.st_nlink == 1


def _folder(create=False):
    # status() does not validate old settings. Never fall back on a broken custom path.
    settings = export_settings.status()
    if settings.get("export_warning"):
        raise ValueError(settings["export_warning"])
    raw = settings["directory"] if settings["is_default"] else settings["custom_directory"]
    parent = export_settings._validate(raw)
    if parent != Path(raw):
        raise ValueError("导出目录指向其他位置，请重新选择本机文件夹。")
    if create and settings["is_default"]:
        parent.mkdir(exist_ok=True)
    if not parent.is_dir() and not (settings["is_default"] and not parent.exists()):
        raise ValueError("导出文件夹不可用，请在「导出与更新」中重新选择。")
    folder = parent / "备份"
    if create:
        folder.mkdir(exist_ok=True)
    try:
        info = folder.lstat()
    except FileNotFoundError:
        if not create:
            return folder
        raise
    if _link(info) or not stat.S_ISDIR(info.st_mode) or folder.resolve() != folder:
        raise ValueError("备份目录必须是导出目录中的普通文件夹，不能使用链接。")
    return folder


def _catalog(folder):
    files = []
    if not folder.exists():
        return files
    with os.scandir(folder) as entries:
        for entry in entries:
            match = _NAME.fullmatch(entry.name)
            if not match:
                continue
            try:
                date = datetime.strptime(match[1], "%Y%m%d-%H%M%S")
                info = entry.stat(follow_symlinks=False)
            except (FileNotFoundError, ValueError):
                continue
            # On Windows DirEntry.stat may not provide the file's link count.
            if _link(info) or not stat.S_ISREG(info.st_mode):
                continue
            if not _plain_file(Path(entry.path).lstat()):
                continue
            files.append({"name": entry.name, "kind": match[3], "size": info.st_size,
                          "time": date.isoformat(" "), "number": int(match[2] or 1)})
    return sorted(files, key=lambda f: (f["time"], f["number"], f["kind"] == "zip"), reverse=True)


def _read(path, limit):
    if not _plain_file(path.lstat()):
        raise ValueError("仅支持普通本机文件。")
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError("文件过大。")
    return data


def _options(raw):
    if raw is None:
        return None, "缺少 options.json"
    try:
        value = json.loads(raw.decode("utf-8"))
        if not isinstance(value, dict) or not value:
            return None, "选项内容为空或格式错误"
        for name, defaults in options_store.DEFAULTS.items():
            if name not in value:
                continue
            values = value[name]
            if not isinstance(values, list) or not values:
                return None, "选项列表格式错误"
            for item in values:
                if name in ("kit_uses", "project_types") and isinstance(item, str) and item.strip():
                    continue  # Older releases stored labels instead of id/label pairs.
                if isinstance(defaults[0], dict):
                    if not isinstance(item, dict) or not all(
                        isinstance(item.get(k), str) and item[k].strip() for k in defaults[0]
                    ):
                        return None, "选项条目格式错误"
                elif not isinstance(item, str) or not item.strip():
                    return None, "选项条目格式错误"
        if options_store.DEFAULTS.keys() - value.keys():
            return value, "选项缺少部分分类，可能来自旧版"
        return value, ""
    except (ValueError, RecursionError):
        return None, "无法解析 options.json"


def _current_options():
    try:
        return _read(options_store.OPTIONS_PATH, _OPTIONS_LIMIT)
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as exc:
        raise ValueError("无法安全读取当前选项，请检查文件权限和大小（上限 4 MiB）。") from exc


def _snapshot(db):
    # All SQL identifiers come from this module, never from a backup.
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    columns = {}
    counts = {}
    attachments = 0
    for key in _TABLES:
        if key not in tables:
            continue
        columns[key] = {r[1] for r in db.execute(f'PRAGMA table_info("{key}")')}
        counts[key] = db.execute(f'SELECT count(*) FROM "{key}"').fetchone()[0]
        if key in ("records", "reagents") and "attachments" in columns[key]:
            attachments += db.execute(
                f"""SELECT count(*) FROM "{key}" WHERE trim(attachments) NOT IN ('','[]','null')"""
            ).fetchone()[0]
    return {"counts": counts, "columns": columns, "attachments": attachments}


def _database(path):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        deadline = time.monotonic() + 12
        db.set_progress_handler(lambda: int(time.monotonic() > deadline), 10000)
        if db.execute("PRAGMA integrity_check(1)").fetchone() != ("ok",):
            raise ValueError("SQLite 完整性检查未通过。")
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND upper(sql) LIKE 'CREATE VIRTUAL%'").fetchone():
            raise ValueError("备份含不受支持的虚拟表。")
        result = _snapshot(db)
        for table, required in (("projects", {"id", "title", "project_type"}), ("reagents", {"id", "name", "category"})):
            if not required <= result["columns"].get(table, set()):
                raise ValueError("缺少项目或试剂核心字段，无法确认是 LabBench 台账。")
        if db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("存在失效的数据关联，请先核对其他备份。")
        return result


def _unpack(stream):
    # Read only the two standard members. No archive-controlled extraction paths.
    # Standard LabBench ZIPs have no archive comment or ZIP64 footer. Bound the
    # central directory before ZipFile builds a Python object for every member.
    if stream.seek(0, os.SEEK_END) < 22:
        raise zipfile.BadZipFile()
    stream.seek(-22, os.SEEK_END)
    signature, count, length, comment = struct.unpack("<4s6xHI4xH", stream.read(22))
    if signature != b"PK\x05\x06" or comment or count > 2 or length > 64 * 1024:
        raise ValueError("ZIP 目录损坏或格式不符合标准，请选择原始 LabBench 备份。")
    with zipfile.ZipFile(stream) as archive:
        members = archive.infolist()
        databases = [m for m in members if re.fullmatch(r"[^/\\:]+\.sqlite", m.filename)]
        if len(databases) != 1:
            raise ValueError("ZIP 应包含且只包含一个顶层 .sqlite 台账。")
        db = databases[0]
        if (len(members) > 2 or any(m is not db and m.filename != "options.json" for m in members)
                or any(m.orig_filename != m.filename or m.flag_bits & 1 or
                       m.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED) or
                       stat.S_ISLNK(m.external_attr >> 16) for m in members)):
            raise ValueError("ZIP 含重复、加密或非标准文件，无法安全核查。")
        if db.file_size > _DB_LIMIT or any(m.file_size > _OPTIONS_LIMIT for m in members if m is not db):
            raise ValueError("解压后超出核查上限（台账 512 MiB，选项 4 MiB）。")
        if db.file_size < 100:
            raise ValueError("ZIP 内的数据库为空或不完整。")
        with tempfile.TemporaryDirectory(prefix="lab-check-") as folder:
            path = Path(folder) / "snapshot.sqlite"
            with archive.open(db) as source, path.open("xb") as target:
                shutil.copyfileobj(source, target, 256 * 1024)
            if path.stat().st_size != db.file_size:
                raise ValueError("ZIP 中的台账长度与目录不符。")
            options = archive.read("options.json") if len(members) == 2 else None
            return _database(path), options


def _inspect(folder, item, current, options):
    result = {**item, "state": "failed", "issues": [], "rows": []}
    issues = result["issues"]
    path = folder / item["name"]
    try:
        info = path.lstat()
        if not _plain_file(info) or path.resolve().parent != folder or info.st_size != item["size"]:
            raise ValueError("文件已变化，请刷新后再核查。")
        if info.st_size > _DB_LIMIT + (_OPTIONS_LIMIT * 2 if item["kind"] == "zip" else 0):
            raise ValueError("文件超出核查上限，请保留原件并单独核验。")
        if item["kind"] == "zip":
            with path.open("rb") as stream:
                snapshot, raw = _unpack(stream)
        else:
            if info.st_size < 100:
                raise ValueError("数据库为空或不完整。")
            snapshot, raw = _database(path), None
        after = path.lstat()
        if not os.path.samestat(info, after) or info.st_mtime_ns != after.st_mtime_ns:
            raise ValueError("文件在核查期间已变化，请重新核查。")
    except (zipfile.BadZipFile, zlib.error, struct.error, EOFError, RuntimeError, UnicodeError):
        issues.append("ZIP 无法读取或校验失败，请保留原件并核查其他备份。")
    except sqlite3.Error:
        issues.append("台账无法读取或未通过完整性检查，请核查其他备份。")
    except OSError:
        issues.append("无法读取备份或创建临时副本，请检查文件权限和可用空间。")
    except ValueError as exc:
        issues.append(str(exc))
    if issues:
        return result

    saved, problem = _options(raw)
    if item["kind"] == "sqlite":
        problem = "单独的 SQLite 文件不含选项。如需连同选项一起保留，请使用配套 ZIP。"
    if problem:
        issues.append(problem)
    missing = []
    for key, label in _TABLES.items():
        before, now = snapshot["counts"].get(key), current["counts"].get(key)
        if before is None and now is None:
            continue
        if current["columns"].get(key, set()) - snapshot["columns"].get(key, set()):
            missing.append(label)
        result["rows"].append({"label": label, "backup": before, "current": now})
    if missing:
        issues.append("比当前台账少表或字段（" + "、".join(missing) + "），可能需要旧版升级。")
    result.update(state="partial" if issues else "passed", attachments=snapshot["attachments"],
                  options=problem or "已包含，格式正常",
                  options_equal=None if saved is None or options is None else saved == options)
    return result


def _publish(source, target):
    # Both files are staged on the destination volume. Never truncate an old file.
    if os.name == "nt":
        os.rename(source, target)  # Windows refuses existing destinations.
    else:
        os.link(source, target)


def _notebook(db):
    """Identify the local SQLite file without writing a marker into user data."""
    path = next((row[2] for row in db.execute("PRAGMA database_list") if row[1] == "main"), "")
    if not path:
        return None
    try:
        file = Path(path).resolve(strict=True)
        info = file.stat()
    except OSError:
        return None
    if not info.st_ino:
        return None
    birth = getattr(info, "st_birthtime_ns", info.st_ctime_ns if os.name == "nt" else 0)
    identity = [os.path.normcase(str(file)), info.st_dev, info.st_ino, birth]
    return hashlib.sha256(json.dumps(identity).encode("utf-8")).hexdigest()


def _digest(path):
    before = path.lstat()
    if not _plain_file(before) or before.st_size > _DB_LIMIT + _OPTIONS_LIMIT * 2:
        return None
    checksum = hashlib.sha256()
    with path.open("rb") as source:
        if not os.path.samestat(before, os.fstat(source.fileno())):
            return None
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            checksum.update(chunk)
    after = path.lstat()
    if not os.path.samestat(before, after) or before.st_mtime_ns != after.st_mtime_ns:
        return None
    return checksum.hexdigest()


def _receipt(origin):
    if not origin:
        return {}
    try:
        local = json.loads(_read(export_settings.DATA / "backup-health-receipt.json", 1024))
        if (isinstance(local, dict) and local.get("notebook") == origin
                and isinstance(local.get("name"), str) and isinstance(local.get("digest"), str)):
            return local
    except (OSError, ValueError, RecursionError):
        pass
    return {}


def _remember(origin, name, digest):
    if not origin or not digest:
        return False
    path = export_settings.DATA / "backup-health-receipt.json"
    try:
        if os.path.lexists(path) and not _plain_file(path.lstat()):
            return False
        with tempfile.TemporaryDirectory(dir=path.parent, prefix=".lab-receipt-") as folder:
            temp = Path(folder) / "receipt.json"
            temp.write_text(json.dumps({"notebook": origin, "name": name, "digest": digest}), encoding="utf-8")
            os.replace(temp, path)
        return True
    except OSError:
        # A failed receipt must never invalidate or delete a published backup.
        return False


def _create(db, folder, raw):
    if db.in_transaction:
        raise ValueError("台账正在写入，请保存后再备份。")
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    with tempfile.TemporaryDirectory(dir=folder, prefix=".lab-stage-") as work:
        database = Path(work) / "snapshot.sqlite"
        deadline = time.monotonic() + 10

        def progress(status, remaining, total):
            if status in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED) and time.monotonic() > deadline:
                raise ValueError("台账正在使用，请稍后重试备份。")

        with closing(sqlite3.connect(database)) as copy:
            db.backup(copy, pages=256, progress=progress)
        for number in range(1, 10001):
            stem = f"lab-{stamp}" + (f"-{number}" if number > 1 else "")
            standalone, package = folder / (stem + ".sqlite"), folder / (stem + ".zip")
            if os.path.lexists(standalone) or os.path.lexists(package):
                continue
            archive = Path(work) / package.name
            with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_DEFLATED) as out:
                out.write(database, standalone.name)
                if raw is not None:
                    out.writestr("options.json", raw)
            digest = _digest(archive)
            _publish(database, standalone)
            _publish(archive, package)
            return package.name, digest
    raise ValueError("同名备份过多，请稍后重试。")


def _preference(enabled=None):
    # Per installation, outside the restored notebook. Only explicit PUT persists it.
    path = export_settings.DATA / "backup-health.json"
    if enabled is None:
        try:
            value = json.loads(_read(path, 1024))
            return isinstance(value, dict) and value.get("daily") is True
        except (OSError, ValueError, RecursionError):
            return False
    if os.path.lexists(path) and not _plain_file(path.lstat()):
        raise ValueError("无法安全保存每日备份设置。")
    with tempfile.TemporaryDirectory(dir=path.parent, prefix=".lab-pref-") as work:
        temp = Path(work) / path.name
        temp.write_text(json.dumps({"daily": enabled}), encoding="utf-8")
        os.replace(temp, path)
    return enabled


def _report(db, action, name=None):
    daily = _preference()
    if action == "daily" and not daily:
        return {"daily": False, "created": False}
    folder = _folder(create=action in ("create", "daily"))
    files = _catalog(folder)
    if action == "check" and name not in {f["name"] for f in files}:
        raise ValueError("未找到该备份，请刷新列表后重试。")
    raw = _current_options()
    options, warning = _options(raw)
    current = _snapshot(db)
    checked = {}
    origin = _notebook(db)
    receipt = _receipt(origin)

    def inspect(item):
        if item["name"] not in checked:
            result = _inspect(folder, item, current, options)
            result["current_origin"] = False
            if result["state"] == "passed" and receipt.get("name") == item["name"]:
                try:
                    result["current_origin"] = _digest(folder / item["name"]) == receipt["digest"]
                except OSError:
                    pass
            checked[item["name"]] = result
        return checked[item["name"]]

    if action == "daily":
        if warning:
            raise ValueError("当前选项不完整，请先检查选项并手动备份。")
        now = datetime.now().isoformat(" ", timespec="seconds")
        for item in files:
            if (item["name"] == receipt.get("name") and item["kind"] == "zip"
                    and now[:10] <= item["time"] <= now and inspect(item)["current_origin"]):
                return {"daily": True, "created": False}
    created = action in ("create", "daily")
    if created:
        name, digest = _create(db, folder, raw)
        receipt = {"name": name, "digest": digest} if digest else {}
        files = _catalog(folder)
    selected = next((f for f in files if f["name"] == name), None) if name else next(iter(files), None)
    if name and not selected:
        raise ValueError("未能重新定位备份，请刷新后核查。")
    report = inspect(selected) if selected else None
    if created and report["state"] == "passed":
        if not report["current_origin"] or origin != _notebook(db) or not _remember(origin, name, digest):
            report["current_origin"] = False
            report["issues"].append("备份已生成，但未能确认本机来源。下次检查时可能再备份一次。")
    zips = [f for f in files if f["kind"] == "zip"]
    now = datetime.now().isoformat(" ", timespec="seconds")
    recent = [f for f in zips if f["time"] <= now][:_RECENT]
    if selected and selected["kind"] == "zip" and selected["time"] <= now and selected not in recent:
        recent.append(selected)
    latest = next((f for f in recent if inspect(f)["state"] == "passed"), None)
    return {"folder": str(folder), "files": files, "checked_at": now, "daily": daily,
            "created": created, "report": report, "latest": latest, "recent_limit": _RECENT,
            "current_warning": warning, "current_attachments": current["attachments"]}


def route(connection, method, action, body):
    """Called with the server's existing lock and connection. Never accepts a path."""
    if body is None:
        body = {}
    if not isinstance(body, dict):
        raise ValueError("备份请求格式错误。")
    try:
        if method == "GET" and action == "daily" and not body:
            return {"daily": _preference()}
        if method == "PUT" and action == "daily" and set(body) == {"enabled"} and type(body["enabled"]) is bool:
            return {"daily": _preference(body["enabled"])}
        if method == "POST" and action == "check" and set(body) == {"name"} and isinstance(body["name"], str):
            return _report(connection, action, body["name"])
        if not body and (method, action) in {("GET", "status"), ("POST", "create"), ("POST", "daily")}:
            return _report(connection, action)
    except (OSError, sqlite3.Error) as exc:
        raise ValueError("备份操作未完成，请检查文件夹权限、可用空间和台账状态。") from exc
    raise ValueError("不支持此备份操作或参数。")
