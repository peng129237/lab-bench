"""Per-install export destination, separate from notebook and shared options."""

from __future__ import annotations

import ctypes
import json
import os
import re
import tempfile
from pathlib import Path

APP = Path(__file__).resolve().parent
DATA = APP / "data"
_PROTECTED = ("data", "_internal", "static", ".git")


def configure(app: Path, data: Path):
    global APP, DATA
    APP, DATA = app.resolve(), data.resolve()


def _settings_file():
    return DATA / "export-settings.json"


def _default():
    return DATA.parent / "导出"


def _validate(raw):
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError("请输入完整的本机文件夹路径，或选择「恢复默认」。")
    raw = raw.strip()
    try:
        path = Path(raw)
        if not path.is_absolute():
            raise ValueError("请输入完整的本机文件夹路径，例如 D:\\LabBench\\导出。")
        if os.name == "nt" and (
            not re.fullmatch(r"[A-Za-z]:", path.drive)
            or any(os.path.isreserved(part) for part in path.parts[1:])
            or ctypes.windll.kernel32.GetDriveTypeW(path.anchor) not in {2, 3, 6}
        ):
            raise ValueError("仅支持可写的本机文件夹，不支持网络共享或设备路径。")
        path = path.resolve()
        if path == Path(path.anchor) or (os.name == "nt" and not re.fullmatch(r"[A-Za-z]:", path.drive)):
            raise ValueError("请在本机磁盘中选择一个文件夹，不要直接选择盘符根目录。")
        protected = (DATA.resolve(), *((APP / part).resolve() for part in _PROTECTED))
        if any(path == item or item in path.parents for item in protected):
            raise ValueError("请选择其他文件夹，不要使用软件内部或实验数据目录。")
    except (OSError, RuntimeError) as exc:
        raise ValueError("无法访问此文件夹，请重新选择。") from exc
    return path


def _stored():
    try:
        parsed = json.loads(_settings_file().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as exc:
        raise ValueError("无法读取导出设置，请在「选项与数据 → 导出与更新」中重新保存。") from exc
    if not isinstance(parsed, dict) or (
        parsed.get("export_directory") is not None and not isinstance(parsed.get("export_directory"), str)
    ):
        raise ValueError("导出设置格式有误，请在「选项与数据 → 导出与更新」中重新保存。")
    return parsed.get("export_directory")


def status():
    try:
        custom = _stored()
        return {"custom_directory": custom, "directory": custom or str(_default()), "is_default": custom is None}
    except ValueError as exc:
        return {"custom_directory": None, "directory": "", "is_default": False, "export_warning": str(exc)}


def save(raw):
    custom = None
    if raw is not None:
        folder = _validate(raw)
        try:
            if not folder.is_dir():
                raise ValueError("文件夹不存在。请先在资源管理器中创建它，再选择或输入路径。")
            with tempfile.TemporaryFile(dir=folder) as probe:
                probe.write(b"\0")
                probe.flush()
        except OSError as exc:
            raise ValueError("没有权限向此文件夹保存文件，请另选文件夹。") from exc
        custom = str(folder)
    temp_path = None
    try:
        DATA.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=DATA, delete=False) as temp:
            temp_path = Path(temp.name)
            json.dump({"export_directory": custom}, temp, ensure_ascii=False, indent=2)
            temp.write("\n")
        temp_path.replace(_settings_file())
    except OSError as exc:
        raise ValueError("无法保存个人设置，请检查 data 文件夹的写入权限。") from exc
    finally:
        if temp_path is not None:
            try:
                temp_path.unlink(missing_ok=True)
            except OSError:
                pass
    return status()


def destination():
    custom = _stored()
    folder = _validate(custom if custom is not None else str(_default()))
    try:
        if custom is None:
            folder.mkdir(exist_ok=True)
        if not folder.is_dir():
            raise ValueError("导出文件夹已不存在，请在「选项与数据 → 导出与更新」中重新选择。")
    except OSError as exc:
        raise ValueError("无法使用默认导出文件夹，请在「选项与数据 → 导出与更新」中选择可写文件夹。") from exc
    return folder


def write_files(folder: Path, stem, contents):
    """Claim names exclusively so pre-existing exports are never overwritten."""
    for number in range(1, 10_001):
        basename = stem if number == 1 else f"{stem}_{number}"
        pending = []
        try:
            for extension, data in contents.items():
                path = folder / f"{basename}.{extension}"
                with path.open("xb") as stream:
                    pending.append(path)
                    stream.write(data)
            return {path.suffix[1:]: path for path in pending}
        except OSError as exc:
            for path in pending:
                try:
                    path.unlink(missing_ok=True)
                except OSError:
                    pass
            if isinstance(exc, FileExistsError):
                continue
            raise ValueError("导出失败：无法写入指定文件夹。请在「选项与数据 → 导出与更新」中检查保存路径。") from exc
    raise ValueError("同名文件太多，请修改记录名称后重试。")
