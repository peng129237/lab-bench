"""Read-only release reminders for the public LabBench GitHub repository."""
from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

VERSION = "2.1.0"
ENDPOINT = "https://api.github.com/repos/peng129237/lab-bench/releases/latest"
_BODY_LIMIT = 256 * 1024
_MIN_INTERVAL = 15.0
_AUTO_INTERVAL = 4 * 60 * 60
_tag = re.compile(r"v?((?:0|[1-9]\d{0,5}))\.((?:0|[1-9]\d{0,5}))\.((?:0|[1-9]\d{0,5}))", re.ASCII)
_lock = threading.Lock()
_result = {"status": "idle", "latest": None}
_last_started: float | None = None


def version_tuple(value: object) -> tuple[int, int, int] | None:
    match = _tag.fullmatch(value) if isinstance(value, str) else None
    return tuple(map(int, match.groups())) if match else None


def _prefs(data: Path) -> Path:
    return data / "update-settings.json"


def enabled(data: Path) -> bool:
    try:
        value = json.loads(_prefs(data).read_text(encoding="utf-8"))
        return isinstance(value, dict) and value.get("enabled") is True
    except FileNotFoundError:
        return True
    except (OSError, ValueError):
        return False


def save(data: Path, value: object) -> dict:
    if type(value) is not bool:
        raise ValueError("请选择开启或关闭自动检查更新。")
    temp = None
    try:
        data.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=data, delete=False) as fp:
            temp = Path(fp.name)
            json.dump({"enabled": value}, fp)
            fp.write("\n")
        os.replace(temp, _prefs(data))
    except OSError as exc:
        raise ValueError("无法保存更新设置，请检查数据目录的写入权限。") from exc
    finally:
        if temp is not None:
            try:
                temp.unlink(missing_ok=True)
            except OSError:
                pass
    return status(data)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _fetch() -> dict:
    opener = build_opener(ProxyHandler({}), NoRedirect())
    req = Request(ENDPOINT, headers={
        "Accept": "application/vnd.github+json",
        "User-Agent": "LabBench-release-check",
    })
    deadline = time.monotonic() + 7
    parts = []
    size = 0
    with opener.open(req, timeout=4) as resp:
        while time.monotonic() < deadline:
            part = resp.read1(min(16_384, _BODY_LIMIT + 1 - size))
            if not part:
                payload = json.loads(b"".join(parts))
                if not isinstance(payload, dict):
                    raise ValueError("Unexpected release metadata")
                return payload
            parts.append(part)
            size += len(part)
            if size > _BODY_LIMIT:
                raise ValueError("Release metadata too large")
    raise TimeoutError("Release request exceeded time budget")


def _run() -> None:
    result = {"status": "unavailable", "latest": None}
    try:
        release = _fetch()
        latest = version_tuple(release.get("tag_name"))
        current = version_tuple(VERSION)
        if latest is not None and not release.get("draft") and not release.get("prerelease"):
            result = {
                "status": "update" if latest > current else "current",
                "latest": "v" + ".".join(map(str, latest)),
            }
    except (HTTPError, URLError, OSError, ValueError):
        pass
    finally:
        with _lock:
            _result.update(result)


def status(data: Path) -> dict:
    opt_in = enabled(data)
    with _lock:
        return {"enabled": opt_in, "version": "v" + VERSION, **_result}


def start(data: Path, manual: object) -> dict:
    global _last_started
    if type(manual) is not bool:
        raise ValueError("检查更新请求格式有误。")
    opt_in = enabled(data)
    with _lock:
        now = time.monotonic()
        if ((manual or opt_in) and _result["status"] != "checking"
                and (_last_started is None or now - _last_started >= (_MIN_INTERVAL if manual else _AUTO_INTERVAL))):
            _last_started = now
            _result.update(status="checking", latest=None)
            worker = threading.Thread(target=_run, name="labbench-release-check", daemon=True)
            try:
                worker.start()
            except RuntimeError:
                _result.update(status="unavailable", latest=None)
        return {"enabled": opt_in, "version": "v" + VERSION, **_result}
