"""Local planner using daily.v1.* preferences and the shared submission receipts."""

from datetime import date, datetime, timedelta
import json
import re
import unicodedata
from uuid import uuid4

import workspace_service


_PREFIX = "daily.v1."
_MACHINE = _PREFIX + "instrument."
_STATES = ("可用", "维护中", "停用")
_CHANGED = "这条安排或仪器信息已变化，请刷新后重新核对。"


def _text(value, label, limit, *, required=False, multiline=False):
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError(f"{label}应为不超过 {limit} 字的文本")
    value = value.strip().replace("\r\n", "\n")
    if not value and required:
        raise ValueError(f"请填写{label}")
    if any(unicodedata.category(c) in ("Cc", "Cs") and not (multiline and c == "\n") for c in value):
        raise ValueError(f"{label}中有无效字符")
    return value


def _number(value, label, high):
    if type(value) is not int or not 1 <= value <= high:
        raise ValueError(f"{label}应为 1 到 {high} 的整数")
    return value


def _day(value):
    if isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        try:
            day = date.fromisoformat(value)
            if 1900 <= day.year <= 9998:
                return day
        except ValueError:
            pass
    raise ValueError("请选择有效日期（1900 至 9998 年）")


def _clock(value):
    if not isinstance(value, str) or (value and not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", value)):
        raise ValueError("请使用 24 小时制填写时间")
    return value


def _read(db, start, end):
    for row in db.execute("SELECT value FROM workspace_preferences WHERE key>=? AND key<? ORDER BY key",
                          (start, end)):
        yield json.loads(row[0])


def _put(db, key, item):
    db.execute("INSERT INTO workspace_preferences(key,value) VALUES (?,?) "
               "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, json.dumps(item, ensure_ascii=False, separators=(",", ":"))))


def _machines(db):
    return sorted(_read(db, _MACHINE, _MACHINE + "~"), key=lambda m: m["name"].casefold())


def _rev(item, body):
    if not item or type(body.get("rev")) is not int or item["rev"] != body["rev"]:
        raise ValueError(_CHANGED)


def _instrument(db, body, edit):
    devices = _machines(db)
    current = next((m for m in devices if m["id"] == body.get("id")), None)
    if edit:
        _rev(current, body)
    elif "id" in body:
        raise ValueError("修改仪器请使用原条目")
    name = _text(body.get("name"), "仪器名称", 60, required=True)
    status = body.get("status", "可用")
    if status not in _STATES:
        raise ValueError("请选择有效仪器状态")

    def normalized(s):
        return "".join(unicodedata.normalize("NFKC", s).casefold().split())

    if any(m is not current and normalized(m["name"]) == normalized(name) for m in devices):
        raise ValueError("已有同名仪器，请使用现有仪器或加上设备编号")
    machine = {"id": current["id"] if edit else uuid4().hex, "name": name, "status": status,
               "rev": current["rev"] + 1 if edit else 1}
    _put(db, _MACHINE + machine["id"], machine)
    return machine


# Ordered keys allow counting and scanning only unfinished work and the requested day.
def _plans(db, group, day, earlier=False):
    prefix = _PREFIX + group + "."
    return _read(db, prefix if earlier else prefix + day + ".", prefix + day + ".~")


def _total(db, today):
    prefix = _PREFIX + "open."
    return db.execute("SELECT count(*) FROM workspace_preferences WHERE key>=? AND key<?",
                      (prefix, prefix + today + ".~")).fetchone()[0]


def _current(db, body):
    ref = body.get("ref")
    if not isinstance(ref, str) or not re.fullmatch(r"(open|handoff|archive)\.[0-9-]{10}\.[0-9a-f]{32}", ref):
        raise ValueError("请选择原安排")
    row = db.execute("SELECT value FROM workspace_preferences WHERE key=?", (_PREFIX + ref,)).fetchone()
    item = json.loads(row[0]) if row else None
    _rev(item, body)
    return item


def _save(db, item):
    old = item.get("ref")
    pending = item["handoff"] and not item["handed"] and item["state"] == "done"
    group = "open" if item["state"] == "open" else "handoff" if pending else "archive"
    item["ref"] = f'{group}.{item["date"]}.{item["id"]}'
    item["rev"] = item.get("rev", 0) + 1
    if old and old != item["ref"]:
        db.execute("DELETE FROM workspace_preferences WHERE key=?", (_PREFIX + old,))
    _put(db, _PREFIX + item["ref"], item)


def _check_project(db, project_id):
    if project_id is None:
        return
    _number(project_id, "项目编号", 2**53 - 1)
    if not db.execute("SELECT 1 FROM projects WHERE id=? AND COALESCE(deleted_at,'')=''",
                      (project_id,)).fetchone():
        raise ValueError("关联项目已移除，请先恢复项目或改选活动项目")


def _check_slot(db, item, machines):
    if item["instrument_id"] is None:
        return
    device = next((m for m in machines if m["id"] == item["instrument_id"]), None)
    if not device:
        raise ValueError("找不到这台仪器，请刷新后重新选择")
    if device["status"] != "可用":
        raise ValueError(f'{device["name"]} 当前{device["status"]}，请改选可用仪器')
    for other in _plans(db, "open", item["date"]):
        if (other["id"] != item["id"] and other["instrument_id"] == device["id"]
                and other["start"] < item["end"] and other["end"] > item["start"]):
            raise ValueError(f'{device["name"]} 在 {other["date"]} {other["start"]}–{other["end"]} 已预约，请调整时段')


def _plan(db, body, edit):
    original = _current(db, body) if edit else None
    if original and original["state"] != "open":
        raise ValueError("请先恢复这条安排再修改")
    if not edit and "ref" in body:
        raise ValueError("修改安排请使用原条目")
    title = _text(body.get("title"), "事项", 120, required=True)
    handoff = _text(body.get("handoff", ""), "交接内容", 600, multiline=True)
    first = _day(body.get("date"))
    start, end = _clock(body.get("start", "")), _clock(body.get("end", ""))
    machine_id = body.get("instrument_id")
    if machine_id is not None and not (start and end):
        raise ValueError("预约仪器需填写开始和结束时间")
    if end and (not start or start >= end):
        raise ValueError("结束时间须晚于开始时间，跨日请分开安排")
    project_id = body.get("project_id")
    _check_project(db, project_id)
    count = _number(body.get("count", 1), "总次数", 1 if edit else 30)
    interval = _number(body.get("interval", 1), "间隔天数", 365)
    machines = _machines(db) if machine_id is not None else []
    plans = []
    for offset in range(count):
        try:
            day = _day((first + timedelta(days=offset * interval)).isoformat())
        except OverflowError:
            raise ValueError("重复安排超出可选日期") from None
        item = {**(original or {"id": uuid4().hex}), "title": title, "date": day.isoformat(),
                "start": start, "end": end, "project_id": project_id, "instrument_id": machine_id,
                "state": "open", "handoff": handoff, "handed": False}
        if original and all(original[k] == v for k, v in item.items() if k != "handed"):
            item["handed"] = original["handed"]
        _check_slot(db, item, machines)
        plans.append(item)
    # Validate every occurrence before writing the first one.
    for item in plans:
        _save(db, item)
    return {"items": plans}


def _status(db, body):
    item = _current(db, body)
    if "handed" in body:
        handed = body["handed"]
        if ("state" in body or type(handed) is not bool or not item["handoff"]
                or item["state"] == "cancelled" or item["handed"] == handed):
            raise ValueError("请核对这条安排的交接状态")
        item["handed"] = handed
    else:
        state = body.get("state")
        if state == "open" and item["state"] in ("done", "cancelled"):
            _check_project(db, item["project_id"])
            _check_slot(db, item, _machines(db))
        elif item["state"] != "open" or state not in ("done", "cancelled"):
            raise ValueError("这条安排不能切换到目标状态")
        item["state"] = state
    _save(db, item)
    return item


def _board(db, day, today):
    items = [item for group in ("open", "handoff", "archive")
             for item in _plans(db, group, day, earlier=day == today and group != "archive")]
    items.sort(key=lambda item: (item["date"], item["start"] or "24:00", item["title"]))
    projects = [{"id": row[0], "title": row[1]} for row in db.execute(
        "SELECT id,title FROM projects WHERE COALESCE(deleted_at,'')='' ORDER BY id DESC")]
    records = [{"id": row[0], "project_id": row[1], "title": row[2], "date": row[3]}
               for row in db.execute(
                   """SELECT r.id,r.project_id,r.title,r.record_date FROM records r
                      JOIN projects p ON r.project_id=p.id WHERE r.status='进行中'
                      AND COALESCE(p.deleted_at,'')='' AND COALESCE(r.deleted_at,'')=''
                      ORDER BY r.record_date DESC, r.id DESC""")]
    return {"today": today, "date": day, "items": items, "instruments": _machines(db),
            "projects": projects, "records": records, "count": _total(db, today)}


def route(connection, method, action, body):
    """The caller owns commit/rollback. Use the computer's local calendar date."""
    today = datetime.now().date().isoformat()
    if method == "GET" and action == "count":
        return {"today": today, "count": _total(connection, today)}
    if body is None and method == "GET":
        body = {}
    if not isinstance(body, dict):
        raise ValueError("请提交有效的日程数据")
    if action == "board" and method in ("GET", "POST"):
        day = today if method == "GET" else _day(body.get("date", today)).isoformat()
        if not connection.in_transaction:
            connection.execute("BEGIN")
        return _board(connection, day, today)
    if action in ("plan", "instrument", "status") and method in ("POST", "PUT"):
        # Serialize read/check/write across independent local connections too.
        if not connection.in_transaction:
            connection.execute("BEGIN IMMEDIATE")
        if action == "plan":
            if method == "PUT":
                return _plan(connection, body, True)
            # Replay a lost response before checking reservations. This covers
            # all occurrences of a repeated booking in the same transaction.
            return workspace_service.once(connection, "daily:plan", body, lambda: _plan(connection, body, False))
        if action == "instrument":
            return _instrument(connection, body, method == "PUT")
        if method == "POST":
            return _status(connection, body)
    raise ValueError("没有这个日程操作")
