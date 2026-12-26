"""工作台摘要和本机检索。只返回界面需要的短字段。"""

from __future__ import annotations


def _needle(query):
    token = str(query or "").strip()
    if not token or len(token) > 80:
        return ""
    cleaned = token.replace("%", "").replace("_", "").replace("\\", "")
    return f"%{cleaned}%" if cleaned else ""


def _table(connection, name):
    import server
    return name in server.table_names(connection)


def search(connection, query, limit=8):
    import server
    like = _needle(query)
    groups = []
    if not like:
        return {"groups": groups}
    limit = max(1, min(int(limit or 8), 20))
    reagents = server.rows(
        connection,
        """SELECT id, name, category, catalog_no, lot FROM reagents
           WHERE COALESCE(deleted_at, '')='' AND (
             name LIKE ? OR catalog_no LIKE ? OR lot LIKE ? OR cas_no LIKE ? OR gene LIKE ? OR target LIKE ? OR location LIKE ?
           ) ORDER BY id DESC LIMIT ?""",
        (like, like, like, like, like, like, like, limit),
    )
    groups.append({"label": "试剂", "items": [
        {"kind": "reagent", "id": item["id"], "title": item["name"], "meta": " · ".join(part for part in (item.get("category"), item.get("catalog_no"), item.get("lot")) if part)}
        for item in reagents
    ]})
    if _table(connection, "projects"):
        projects = server.rows(
            connection,
            "SELECT id, title, project_type FROM projects WHERE COALESCE(deleted_at, '')='' AND (title LIKE ? OR note LIKE ?) ORDER BY id DESC LIMIT ?",
            (like, like, limit),
        )
        groups.append({"label": "项目", "items": [
            {"kind": "project", "id": item["id"], "title": item["title"], "meta": item.get("project_type") or ""}
            for item in projects
        ]})
        samples = server.rows(
            connection,
            """SELECT samples.id, samples.code, samples.project_id, projects.title AS project_title
               FROM samples JOIN projects ON projects.id = samples.project_id
               WHERE COALESCE(projects.deleted_at, '')='' AND samples.code LIKE ?
               ORDER BY samples.id DESC LIMIT ?""",
            (like, limit),
        )
        groups.append({"label": "样本", "items": [
            {"kind": "sample", "id": item["id"], "project_id": item["project_id"], "title": item["code"], "meta": item.get("project_title") or ""}
            for item in samples
        ]})
        lots = server.rows(
            connection,
            """SELECT lots.id, lots.lot_code, lots.project_id, lots.location, lots.box_id, projects.title AS project_title
               FROM lots JOIN projects ON projects.id = lots.project_id
               LEFT JOIN samples ON samples.id=lots.sample_id
               WHERE COALESCE(projects.deleted_at, '')='' AND (lots.lot_code LIKE ? OR lots.location LIKE ? OR samples.code LIKE ?)
               ORDER BY lots.lot_code=? DESC, lots.box_id IS NOT NULL DESC, lots.id DESC LIMIT ?""",
            (like, like, like, str(query).strip(), limit),
        )
        groups.append({"label": "批次", "items": [
            {"kind": "lot", "id": item["id"], "box_id": item["box_id"], "project_id": item["project_id"], "title": item["lot_code"], "meta": " · ".join(part for part in (item.get("project_title"), item.get("location")) if part)}
            for item in lots
        ]})
    if _table(connection, "records"):
        records = server.rows(
            connection,
            """SELECT records.id, records.title, records.kind, records.project_id, projects.title AS project_title
               FROM records JOIN projects ON projects.id = records.project_id
               WHERE COALESCE(records.deleted_at, '')='' AND COALESCE(projects.deleted_at, '')=''
                 AND (records.title LIKE ? OR records.tags LIKE ?)
               ORDER BY records.id DESC LIMIT ?""",
            (like, like, limit),
        )
        groups.append({"label": "实验记录", "items": [
            {"kind": "record", "id": item["id"], "project_id": item["project_id"], "title": item["title"] or "未命名记录", "meta": " · ".join(part for part in (item.get("project_title"), item.get("kind")) if part)}
            for item in records
        ]})
    if _table(connection, "workflows"):
        workflows = server.rows(
            connection,
            """SELECT workflows.id, workflows.name, workflows.kind, workflows.project_id, projects.title AS project_title
               FROM workflows JOIN projects ON projects.id = workflows.project_id
               WHERE COALESCE(projects.deleted_at, '')='' AND workflows.name LIKE ?
               ORDER BY workflows.id DESC LIMIT ?""",
            (like, limit),
        )
        groups.append({"label": "实验流程", "items": [
            {"kind": "workflow", "id": item["id"], "project_id": item["project_id"], "flow_kind": item["kind"], "title": item["name"], "meta": " · ".join(part for part in (item.get("project_title"), item.get("kind")) if part)}
            for item in workflows
        ]})
        runs = server.rows(connection, """SELECT r.id AS run_id,r.title,r.run_date,r.step,w.id,w.name,w.kind,
                         p.title AS project_title,p.id AS project_id FROM runs r JOIN workflows w ON w.id=r.workflow_id
                         JOIN projects p ON p.id=w.project_id
                         WHERE COALESCE(p.deleted_at,'')='' AND (r.title LIKE ? OR r.run_date LIKE ?)
                         ORDER BY r.run_date DESC,r.id DESC LIMIT ?""", (like, like, limit))
        groups.append({"label": "实验步骤与孔板", "items": [
            {"kind": "run", "id": r["id"], "run_id": r["run_id"], "step": r["step"],
             "project_id": r["project_id"], "title": r["title"] or r["name"],
             "meta": " · ".join(p for p in (r["project_title"], r["name"], r["run_date"]) if p)}
            for r in runs
        ]})
    if _table(connection, "storage_boxes"):
        boxes = server.rows(
            connection,
            "SELECT id, name, freezer, temp FROM storage_boxes WHERE name LIKE ? OR freezer LIKE ? OR temp LIKE ? ORDER BY id DESC LIMIT ?",
            (like, like, like, limit),
        )
        groups.append({"label": "冻存盒", "items": [
            {"kind": "box", "id": item["id"], "title": item["name"], "meta": " · ".join(part for part in (item.get("freezer"), item.get("temp")) if part)}
            for item in boxes
        ]})
    if _table(connection, "sops"):
        sops = server.rows(
            connection,
            "SELECT id, title, kind, version FROM sops WHERE COALESCE(deleted_at, '')='' AND (title LIKE ? OR tags LIKE ? OR kind LIKE ?) ORDER BY id DESC LIMIT ?",
            (like, like, like, limit),
        )
        groups.append({"label": "SOP", "items": [
            {"kind": "sop", "id": item["id"], "title": item["title"], "meta": " · ".join(part for part in (item.get("kind"), item.get("version") and f"v{item['version']}") if part)}
            for item in sops
        ]})
    return {"groups": [group for group in groups if group["items"]]}


def feed(connection, limit=8):
    import server
    if limit not in (8, 24, 48):
        raise ValueError("请选择最近 8、24 或 48 条记录")
    reagents = [
        server.public_reagent(item)
        for item in server.rows(connection, "SELECT * FROM reagents WHERE COALESCE(deleted_at, '')='' ORDER BY id DESC")
    ]
    attention = []
    alert_total = 0
    for item in reagents:
        flags = server.reagent_alerts(item)
        if not flags:
            continue
        alert_total += 1
        if len(attention) < 8:
            attention.append({
                "id": item["id"],
                "name": item.get("name") or "",
                "category": item.get("category") or "",
                "expiry_date": item.get("expiry_date") or "",
                "alerts": flags,
            })
    project_count = server.one(connection, "SELECT COUNT(*) AS n FROM projects WHERE COALESCE(deleted_at, '')=''")["n"]
    active = 0
    if _table(connection, "workflows"):
        active += server.one(
            connection,
            """SELECT COUNT(*) AS n FROM workflows
               JOIN projects ON projects.id = workflows.project_id
               WHERE COALESCE(projects.deleted_at, '')=''""",
        )["n"]
    if _table(connection, "records"):
        active += server.one(
            connection,
            """SELECT COUNT(*) AS n FROM records
               JOIN projects ON projects.id = records.project_id
               WHERE COALESCE(records.deleted_at, '')='' AND COALESCE(projects.deleted_at, '')=''
                 AND records.status IN ('计划中', '进行中')""",
        )["n"]
    recent = []
    if _table(connection, "workflows"):
        for run in server.rows(
            connection,
            """SELECT runs.id, runs.step, runs.title, runs.run_date, workflows.id AS workflow_id,
                      workflows.kind, workflows.name, projects.id AS project_id, projects.title AS project_title
               FROM runs
               JOIN workflows ON workflows.id = runs.workflow_id
               JOIN projects ON projects.id = workflows.project_id
               WHERE COALESCE(projects.deleted_at, '')=''
               ORDER BY runs.run_date DESC, runs.id DESC LIMIT ?""", (limit,),
        ):
            recent.append({
                "kind": run.get("kind") or "",
                "step": run.get("step") or "",
                "title": run.get("title") or run.get("name") or "实验",
                "date": run.get("run_date") or "",
                "project_id": run["project_id"],
                "project_title": run.get("project_title") or "",
                "workflow_id": run["workflow_id"],
                "run_id": run["id"],
                "record_id": None,
                "sort": run["id"],
            })
    if _table(connection, "records"):
        for record in server.rows(
            connection,
            """SELECT records.id, records.title, records.kind, records.record_date, records.project_id, projects.title AS project_title
               FROM records JOIN projects ON projects.id = records.project_id
               WHERE COALESCE(records.deleted_at, '')='' AND COALESCE(projects.deleted_at, '')=''
               ORDER BY records.record_date DESC, records.id DESC LIMIT ?""", (limit,),
        ):
            recent.append({
                "kind": record.get("kind") or "",
                "step": "",
                "title": record.get("title") or "记录",
                "date": record.get("record_date") or "",
                "project_id": record["project_id"],
                "project_title": record.get("project_title") or "",
                "workflow_id": None,
                "record_id": record["id"],
                "sort": record["id"],
            })
    recent.sort(key=lambda item: (item.get("date") or "", item.get("sort") or 0), reverse=True)
    for item in recent:
        item.pop("sort", None)
    # Show only saved layouts belonging to the visible feed. Exclude patient,
    # sample, file and result fields from the dashboard projection.
    recent = recent[:limit]
    plates = [item["run_id"] for item in recent if item["kind"] == "qpcr" and item["step"] == "qpcr"]
    if plates and _table(connection, "plate_wells"):
        layouts = {key: [] for key in plates}
        for well in server.rows(connection, f"""
            SELECT run_id, row_letter || col_num AS position, gene
            FROM plate_wells WHERE run_id IN ({','.join('?' for _ in plates)})
            ORDER BY row_letter, col_num""", tuple(plates)):
            layouts[well.pop("run_id")].append(well)
        for item in recent:
            if item.get("run_id") in layouts:
                item["wells"] = layouts[item["run_id"]]
    # Only box names are needed until the user requests a storage view.
    boxes = server.rows(connection, "SELECT id, name FROM storage_boxes ORDER BY temp, freezer, id") if _table(connection, "storage_boxes") else []
    return {
        "boxes": boxes,
        "kpis": {"reagents": len(reagents), "alerts": alert_total, "projects": project_count, "active": active},
        "attention": attention,
        "recent": recent,
    }
