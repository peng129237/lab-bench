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
THEMES = {"pine", "blue", "clay", "night", "mist", "sea", "slate", "paper"}
COLOR = re.compile(r"#[0-9a-fA-F]{6}")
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
    return json.loads(row["value"]) if row else {}


def save_preferences(connection, body):
    theme = body.get("theme", "pine")
    density = body.get("density", "normal")
    if theme not in THEMES or density not in {"normal", "compact"}:
        raise ValueError("不支持的主题或密度")
    accents = body.get("accents") or {}
    if not isinstance(accents, dict) or any(
        key not in THEMES or not isinstance(value, str) or not COLOR.fullmatch(value)
        for key, value in accents.items()
    ):
        raise ValueError("主按钮颜色必须为六位颜色值")
    result = {"theme": theme, "density": density, "accents": accents}
    connection.execute(
        "INSERT INTO workspace_preferences(key,value) VALUES ('appearance',?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (encode(result),),
    )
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
