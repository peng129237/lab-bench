"""Explicit, notebook-local drafts. Only the normal save route can post stock usage."""

from __future__ import annotations

import hashlib
import json
import uuid
from datetime import datetime

from workspace_service import encode


_PREFIX = "record-draft:"
_TEXT_FIELDS = ("title", "record_date", "status", "objective", "protocol", "results",
                "conclusion", "tags", "sop_ref")


def revision(record):
    """Include linked usage and inputs. Timestamps alone only resolve to a minute."""
    return hashlib.sha256(encode(record).encode("utf-8")).hexdigest()


def clear(connection, record_id):
    connection.execute("DELETE FROM workspace_preferences WHERE key=?", (_PREFIX + str(record_id),))


def clear_project(connection, project_id):
    connection.execute(
        "DELETE FROM workspace_preferences WHERE key IN "
        "(SELECT ? || id FROM records WHERE project_id=?)", (_PREFIX, project_id),
    )


def _record(connection, record_id):
    import server
    item = server.one(
        connection,
        """SELECT r.* FROM records r JOIN projects p ON r.project_id=p.id
           WHERE r.id=? AND COALESCE(r.deleted_at,'')='' AND COALESCE(p.deleted_at,'')=''""",
        (record_id,),
    )
    if not item:
        raise ValueError("找不到这条实验记录或所在项目已删除")
    return server.public_record(item, connection)


def _entry(connection, record_id):
    row = connection.execute(
        "SELECT value FROM workspace_preferences WHERE key=?", (_PREFIX + str(record_id),),
    ).fetchone()
    return json.loads(row["value"]) if row else {}


def _check(record, entry, body):
    if body.get("record_revision") != record["record_revision"]:
        raise ValueError("记录已在其他窗口更新，请重新打开后核对")
    if body.get("draft_token") != entry.get("draft_token"):
        raise ValueError("草稿已在其他窗口更新，请重新打开后核对")


def before_save(connection, record_id, body):
    """Reject stale form submissions before any linked quantity is changed."""
    entry = _entry(connection, record_id)
    # Older clients can save records only when no user draft would be lost.
    if entry or "record_revision" in body or "draft_token" in body:
        _check(_record(connection, record_id), entry, body)


def _positive(value):
    return type(value) is int and value > 0


def _strings(values):
    return isinstance(values, list) and all(isinstance(value, str) for value in values)


def _validate(connection, record, draft):
    if not isinstance(draft, dict):
        raise ValueError("草稿格式无效")
    other_fields = {"steps", "attachments", "results_table", "inputs", "reagents", "sop_id", "reapply_sop"}
    if set(draft).difference(_TEXT_FIELDS, other_fields):
        raise ValueError("草稿包含不支持的字段")
    if not all(isinstance(draft.get(key, ""), str) for key in _TEXT_FIELDS):
        raise ValueError("请检查草稿文本")
    if not _strings(draft.get("attachments", [])):
        raise ValueError("请检查草稿附件路径")
    if ("sop_id" in draft and not _positive(draft["sop_id"])) or not isinstance(draft.get("reapply_sop", False), bool):
        raise ValueError("请检查草稿的 SOP 引用")
    steps = draft.get("steps", [])
    if not isinstance(steps, list) or any(
        not isinstance(step, dict) or set(step) != {"text", "done"} or
        not isinstance(step["text"], str) or not isinstance(step["done"], bool) for step in steps
    ):
        raise ValueError("请检查草稿步骤")
    table = draft.get("results_table", {})
    if not isinstance(table, dict) or set(table).difference({"columns", "rows"}):
        raise ValueError("请检查草稿结果表")
    columns, rows = table.get("columns", []), table.get("rows", [])
    if not _strings(columns) or not isinstance(rows, list) or any(
        not _strings(row) or len(row) != len(columns) for row in rows
    ):
        raise ValueError("草稿结果表的列数不一致")
    for key, id_field in (("inputs", "lot_id"), ("reagents", "reagent_id")):
        entries = draft.get(key, [])
        if not isinstance(entries, list):
            raise ValueError("请检查草稿用量")
        for item in entries:
            if (not isinstance(item, dict) or not _positive(item.get(id_field)) or
                    set(item).difference({id_field, "amount", "unit", "bottle_id"}) or
                    not isinstance(item.get("amount", ""), str) or not isinstance(item.get("unit", ""), str)):
                raise ValueError("请检查草稿用量")
            if key == "inputs" and not connection.execute(
                "SELECT 1 FROM lots WHERE id=? AND project_id=?", (item[id_field], record["project_id"])
            ).fetchone():
                raise ValueError("草稿中的材料不属于当前项目")
            if item.get("bottle_id") is not None and (key == "inputs" or not _positive(item["bottle_id"])):
                raise ValueError("请检查草稿中的试剂瓶")


def access(connection, record_id, body=None):
    record = _record(connection, record_id)
    entry = _entry(connection, record_id)
    if body is None:
        result = {"draft": None, **entry, "record_revision": record["record_revision"]}
        if entry and entry["record_revision"] != record["record_revision"]:
            result["stale"] = True
        return result
    if not isinstance(body, dict) or "draft" not in body:
        raise ValueError("缺少草稿内容")
    _check(record, entry, body)
    if body["draft"] is None:
        clear(connection, record_id)
        return {"record_revision": record["record_revision"], "draft": None}
    _validate(connection, record, body["draft"])
    entry = {
        "record_revision": record["record_revision"], "draft_token": uuid.uuid4().hex,
        "updated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"), "draft": body["draft"],
    }
    payload = encode(entry)
    if len(payload.encode("utf-8")) > 8_000_000:
        raise ValueError("草稿超过 8 MB，请缩小结果表")
    connection.execute(
        "INSERT INTO workspace_preferences(key,value) VALUES (?,?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (_PREFIX + str(record_id), payload),
    )
    return {k: v for k, v in entry.items() if k != "draft"}
