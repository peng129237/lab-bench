"""SOP 方案库和项目时间线。"""

from __future__ import annotations

import json


def ensure(connection):
    import server
    connection.executescript(
        """
        CREATE TABLE IF NOT EXISTS sops (
            id INTEGER PRIMARY KEY,
            title TEXT NOT NULL,
            kind TEXT DEFAULT '',
            version TEXT DEFAULT '1',
            objective TEXT DEFAULT '',
            protocol TEXT DEFAULT '',
            steps_json TEXT DEFAULT '[]',
            default_reagents_json TEXT DEFAULT '[]',
            params_note TEXT DEFAULT '',
            tags TEXT DEFAULT '',
            updated_at TEXT DEFAULT '',
            deleted_at TEXT DEFAULT ''
        );
        """
    )
    server.ensure_column(connection, "records", "sop_ref", "TEXT DEFAULT ''")
    server.ensure_column(connection, "records", "sop_snapshot_json", "TEXT DEFAULT '{}'")
    server.ensure_column(connection, "sops", "source_id", "INTEGER")
    server.ensure_column(connection, "sops", "status", "TEXT DEFAULT '在用'")
    server.ensure_column(connection, "sops", "change_note", "TEXT DEFAULT ''")


def pending(connection):
    import server
    names = server.table_names(connection)
    if "projects" not in names:
        return False
    if "sops" not in names:
        return True
    if "records" not in names:
        return False
    have = {row["name"] for row in server.rows(connection, "PRAGMA table_info(records)")}
    sop_columns = {row["name"] for row in server.rows(connection, "PRAGMA table_info(sops)")}
    return not {"sop_ref", "sop_snapshot_json"} <= have or not {"source_id", "status", "change_note"} <= sop_columns


def _public(item):
    import server
    row = dict(item)
    row["steps"] = server.clean_steps(server.load_json_value(row.get("steps_json"), []))
    try:
        reagents = json.loads(row.get("default_reagents_json") or "[]")
    except json.JSONDecodeError:
        reagents = []
    row["default_reagents"] = reagents if isinstance(reagents, list) else []
    return row


def snapshot(connection, sop_id):
    import server
    row = server.one(connection, "SELECT * FROM sops WHERE id=? AND COALESCE(deleted_at,'')=''", (sop_id,))
    if not row:
        raise ValueError("找不到这个方案版本")
    item = _public(row)
    return {key: item.get(key) for key in (
        "id", "title", "kind", "version", "objective", "protocol", "steps", "default_reagents",
        "params_note", "tags", "source_id", "status", "change_note",
    )}


def list_sops(connection, kind=""):
    import server
    if "sops" not in server.table_names(connection):
        return []
    items = server.rows(connection, "SELECT * FROM sops WHERE COALESCE(deleted_at, '')='' ORDER BY updated_at DESC, id DESC")
    if kind:
        items = [item for item in items if item.get("kind") == kind]
    return [_public(item) for item in items]


def save_sop(connection, body, sop_id=None):
    import server
    title = server.text(body.get("title"))
    if not title:
        raise ValueError("填写方案标题")
    steps = json.dumps(server.clean_steps(body.get("steps") or []), ensure_ascii=False)
    reagents = body.get("default_reagents") if isinstance(body.get("default_reagents"), list) else []
    status = server.text(body.get("status")) or "在用"
    if status not in {"草稿", "在用", "归档"}:
        raise ValueError("不支持的方案状态")
    fields = (
        title, server.text(body.get("kind")), server.text(body.get("version")) or "1",
        server.text(body.get("objective")), server.text(body.get("protocol")), steps,
        json.dumps(reagents, ensure_ascii=False), server.text(body.get("params_note")),
        server.text(body.get("tags")), server.now(), status, server.text(body.get("change_note")),
    )
    if sop_id:
        current = server.one(connection, "SELECT id FROM sops WHERE id=? AND COALESCE(deleted_at, '')=''", (sop_id,))
        if not current:
            raise ValueError("找不到这个方案")
        connection.execute(
            """UPDATE sops SET title=?, kind=?, version=?, objective=?, protocol=?, steps_json=?,
               default_reagents_json=?, params_note=?, tags=?, updated_at=?, status=?, change_note=? WHERE id=?""",
            (*fields, sop_id),
        )
    else:
        cursor = connection.execute(
            """INSERT INTO sops
               (title, kind, version, objective, protocol, steps_json, default_reagents_json, params_note, tags, updated_at, status, change_note, source_id)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (*fields, body.get("source_id")),
        )
        sop_id = cursor.lastrowid
    return _public(server.one(connection, "SELECT * FROM sops WHERE id=?", (sop_id,)))


def copy_sop(connection, sop_id):
    import server
    current = server.one(connection, "SELECT * FROM sops WHERE id=? AND COALESCE(deleted_at, '')=''", (sop_id,))
    if not current:
        raise ValueError("找不到这个方案")
    version = str(current.get("version") or "1")
    new_version = str(int(version) + 1) if version.isdigit() else version + "-2"
    root_id = current.get("source_id") or current["id"]
    while server.one(connection, "SELECT id FROM sops WHERE (id=? OR source_id=?) AND version=?", (root_id, root_id, new_version)):
        new_version = str(int(new_version) + 1) if new_version.isdigit() else new_version + "-2"
    return save_sop(connection, {
        "title": current.get("title"),
        "kind": current.get("kind"),
        "version": new_version,
        "objective": current.get("objective"),
        "protocol": current.get("protocol"),
        "steps": server.clean_steps(server.load_json_value(current.get("steps_json"), [])),
        "default_reagents": json.loads(current.get("default_reagents_json") or "[]"),
        "params_note": current.get("params_note"),
        "tags": current.get("tags"),
        "source_id": root_id,
        "status": "草稿",
        "change_note": f"复制自 v{version}",
    })


def delete_sop(connection, sop_id):
    import server
    current = server.one(connection, "SELECT * FROM sops WHERE id=? AND COALESCE(deleted_at, '')=''", (sop_id,))
    if not current:
        raise ValueError("找不到这个方案")
    server.trash_put(connection, "sop", sop_id, {"title": current.get("title"), "version": current.get("version")})
    connection.execute("UPDATE sops SET deleted_at=?, updated_at=? WHERE id=?", (server.now(), server.now(), sop_id))
    return {"ok": True}


def timeline(connection, project_id):
    import server
    project = server.one(connection, "SELECT * FROM projects WHERE id=? AND COALESCE(deleted_at, '')=''", (project_id,))
    if not project:
        raise ValueError("找不到这个实验项目")
    events = []
    for lot in server.rows(
        connection,
        """SELECT lots.id, lots.lot_code, lots.received_date, samples.code AS sample_code
           FROM lots LEFT JOIN samples ON samples.id = lots.sample_id
           WHERE lots.project_id=? AND lots.level='stock'""",
        (project_id,),
    ):
        events.append({
            "type": "入库", "date": lot.get("received_date") or "", "title": lot.get("sample_code") or lot.get("lot_code"),
            "detail": lot.get("lot_code") or "", "lot_id": lot["id"], "sort": lot["id"],
        })
    if "workflows" in server.table_names(connection):
        for run in server.rows(
            connection,
            """SELECT runs.id, runs.step, runs.title, runs.run_date, runs.status, workflows.id AS workflow_id,
                      workflows.kind, workflows.name
               FROM runs JOIN workflows ON workflows.id = runs.workflow_id
               WHERE workflows.project_id=?""",
            (project_id,),
        ):
            events.append({
                "type": run.get("kind") or run.get("step") or "实验",
                "date": run.get("run_date") or "",
                "title": run.get("title") or run.get("name") or run.get("step"),
                "detail": run.get("step") or "",
                "status": run.get("status") or "已完成",
                "workflow_id": run["workflow_id"],
                "run_id": run["id"],
                "sort": run["id"],
            })
    records = server.project_records(connection, project_id) if "records" in server.table_names(connection) else []
    for record in records:
        events.append({
            "type": record.get("kind") or "记录",
            "date": record.get("record_date") or "",
            "title": record.get("title") or "记录",
            "detail": record.get("sop_ref") or "",
            "status": record.get("status") or "",
            "record_id": record["id"],
            "sort": record["id"],
        })
    events.sort(key=lambda item: (item.get("date") or "", item.get("sort") or 0), reverse=True)
    for item in events:
        item.pop("sort", None)
    group_count = server.one(connection, "SELECT COUNT(*) AS n FROM groups WHERE project_id=?", (project_id,))["n"]
    lot_count = server.one(connection, "SELECT COUNT(*) AS n FROM lots WHERE project_id=?", (project_id,))["n"]
    study_count = len(records)
    if "workflows" in server.table_names(connection):
        study_count += server.one(connection, "SELECT COUNT(*) AS n FROM workflows WHERE project_id=?", (project_id,))["n"]
    finished = sum(1 for item in events if item.get("status") in {"已完成", ""} and item["type"] != "入库")
    tracked = [item for item in events if item["type"] != "入库"]
    rate = round(100 * finished / len(tracked), 1) if tracked else 0
    return {
        "stats": {"groups": group_count, "lots": lot_count, "studies": study_count, "done_rate": rate},
        "events": events,
    }
