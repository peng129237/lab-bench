"""Local workbench preferences, resumable assay drafts and safe mutation retries."""

from __future__ import annotations

import hashlib
import json
import re


SCHEMA = {
    "workspace_preferences": "key TEXT PRIMARY KEY, value TEXT NOT NULL",
    "assay_drafts": "workflow_id INTEGER PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE, payload TEXT NOT NULL, updated_at TEXT NOT NULL",
    "workspace_operations": "scope TEXT NOT NULL, token TEXT NOT NULL, payload_hash TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(scope, token)",
}
THEMES = ("graphite", "graphite-dark")
TOKEN = re.compile(r"[a-zA-Z0-9_-]{8,80}")


def ensure(connection):
    for table, fields in SCHEMA.items():
        connection.execute(f"CREATE TABLE IF NOT EXISTS {table} ({fields})")


def pending(connection):
    import server
    return not SCHEMA.keys() <= server.table_names(connection)


def encode(value):
    try:
        return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":"))
    except (TypeError, ValueError) as exc:
        raise ValueError("数据包含不支持的值") from exc


def get_preferences(connection):
    row = connection.execute("SELECT value FROM workspace_preferences WHERE key='appearance'").fetchone()
    if not row:
        return {}
    # Respect the brightness of old profiles. A read never rewrites an existing notebook.
    try:
        stored = json.loads(row["value"])
    except (ValueError, TypeError):
        return {}
    previous = stored.get("theme") if isinstance(stored, dict) else None
    return {"theme": "graphite-dark" if previous in ("graphite-dark", "ion", "night") else "graphite"}


def save_preferences(connection, body):
    if not isinstance(body, dict):
        raise ValueError("外观设置格式无效")
    theme = body.get("theme", "graphite")
    if theme not in THEMES:
        raise ValueError("外观仅支持浅色和深色")
    result = {"theme": theme}
    connection.execute(
        "INSERT INTO workspace_preferences(key,value) VALUES ('appearance',?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (encode(result),),
    )
    return result


def dashboard_options(connection, body=None):
    """Remember the view and recent event count, never a specific record or search."""
    defaults = {"mode": "auto", "limit": 8}
    if body is None:
        row = connection.execute("SELECT value FROM workspace_preferences WHERE key='dashboard'").fetchone()
        if not row:
            return defaults
        try:
            data = json.loads(row["value"])
        except (ValueError, TypeError):
            return defaults
    else:
        data = body
    if (not isinstance(data, dict) or data.get("mode") not in ("auto","plate","calendar","box")
            or type(data.get("limit")) is not int or data["limit"] not in (8,24,48)):
        if body is None:
            return defaults
        raise ValueError("请检查工作台视图与最近记录范围")
    result = {"mode": data["mode"], "limit": data["limit"]}
    if body is not None:
        connection.execute(
            "INSERT INTO workspace_preferences(key,value) VALUES ('dashboard',?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (encode(result),))
    return result


def _workflow(connection, workflow_id):
    import server
    workflow = server.one(
        connection,
        """SELECT workflows.kind FROM workflows JOIN projects ON projects.id=workflows.project_id
           WHERE workflows.id=? AND COALESCE(projects.deleted_at,'')=''""",
        (workflow_id,),
    )
    if not workflow or workflow["kind"] == "qpcr":
        raise ValueError("找不到可保存该草稿的实验")
    return server.WORKFLOW_MODULES[workflow["kind"]]["steps"]


def get_draft(connection, workflow_id):
    _workflow(connection, workflow_id)
    row = connection.execute(
        "SELECT payload, updated_at FROM assay_drafts WHERE workflow_id=?", (workflow_id,)
    ).fetchone()
    return {"draft": json.loads(row["payload"]), "updated_at": row["updated_at"]} if row else {"draft": None}


def save_draft(connection, workflow_id, body):
    import server
    steps = _workflow(connection, workflow_id)
    draft = body.get("draft")
    if not isinstance(draft, dict) or draft.get("step") not in steps:
        raise ValueError("草稿步骤与实验类型不符")
    payload = encode(draft)
    if len(payload.encode("utf-8")) > 8_000_000:
        raise ValueError("草稿超过 8 MB，请移除不需要的原始文件")
    updated = server.now()
    connection.execute(
        """INSERT INTO assay_drafts(workflow_id,payload,updated_at) VALUES (?,?,?)
           ON CONFLICT(workflow_id) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at""",
        (workflow_id, payload, updated),
    )
    return {"updated_at": updated}


def once(connection, scope, body, action):
    """Record a result in the same transaction as the operation's inventory changes."""
    token = body.get("operation_id")
    if token is None:
        return action()
    if not isinstance(token, str) or not TOKEN.fullmatch(token):
        raise ValueError("无效的提交编号")
    fingerprint = hashlib.sha256(encode(body).encode("utf-8")).hexdigest()
    found = connection.execute(
        "SELECT payload_hash,result FROM workspace_operations WHERE scope=? AND token=?",
        (scope, token),
    ).fetchone()
    if found:
        if found["payload_hash"] != fingerprint:
            raise ValueError("该提交编号已用于其他内容，请重新确认")
        return json.loads(found["result"])
    result = action()
    connection.execute(
        "INSERT INTO workspace_operations(scope,token,payload_hash,result) VALUES (?,?,?,?)",
        (scope, token, fingerprint, encode(result)),
    )
    return result


def timers(connection, body=None):
    if body is None:
        row = connection.execute("SELECT value FROM workspace_preferences WHERE key='timers'").fetchone()
        return {"items": json.loads(row["value"]) if row else []}
    items = body.get("items") if isinstance(body, dict) else None
    if not isinstance(items, list) or len(items) > 8:
        raise ValueError("同时最多保留 8 个计时器")
    clean = []
    for item in items:
        if not isinstance(item, dict):
            raise ValueError("计时器格式错误")
        label = item.get("label")
        length, end, left = (item.get(k) for k in ("length", "end", "left"))
        if not isinstance(label, str) or not 1 <= len(label.strip()) <= 64:
            raise ValueError("请输入 1 至 64 个字符的计时名称")
        if type(length) is not int or not 1000 <= length <= 86400000:
            raise ValueError("计时范围为 1 秒至 24 小时")
        running = type(end) is int and 0 < end < 10**14 and left is None
        paused = type(left) is int and 0 < left <= length and end is None
        if not (running or paused):
            raise ValueError("计时状态无效")
        clean.append({"label": label.strip(), "length": length, "end": end, "left": left})
    connection.execute(
        "INSERT INTO workspace_preferences(key,value) VALUES ('timers',?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (encode(clean),),
    )
    return {"items": clean}
