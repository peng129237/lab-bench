"""Opt-in field packs and reviewed mobile notes for a local notebook."""


from __future__ import annotations

import base64
import hashlib
import io
import re
from datetime import date, datetime

import sop_service
from workspace_service import encode

SCHEMA = 1
MAX_BYTES = 9_000_000
EVENT = re.compile(r"[0-9a-f]{32}")
LOT_QUERY = """
    SELECT l.id, l.lot_code AS code, s.code AS sample, l.sample_id, l.project_id, p.title AS project,
           l.location, l.status, l.box_id, l.box_pos AS pos, b.name AS box,
           b.rows, b.cols, b.freezer, b.shelf, b.rack, b.temp, m.name AS material
      FROM lots l JOIN projects p ON l.project_id=p.id
      LEFT JOIN samples s ON l.sample_id=s.id
      LEFT JOIN storage_boxes b ON l.box_id=b.id
      LEFT JOIN material_types m ON l.material_type_id=m.id
     WHERE COALESCE(p.deleted_at,'')=''
"""
PLATES = """
    SELECT r.id, r.run_date AS day, r.title, w.id AS workflow_id, w.name AS workflow,
           r.orientation, w.project_id, p.title AS project,
           (SELECT COUNT(*) FROM plate_wells a WHERE a.run_id=r.id) AS count
      FROM runs r JOIN workflows w ON w.id=r.workflow_id JOIN projects p ON p.id=w.project_id
     WHERE COALESCE(p.deleted_at,'')='' AND w.kind='qpcr' AND r.step='qpcr'
       AND EXISTS (SELECT 1 FROM plate_wells a WHERE a.run_id=r.id)
"""


def _id(value):
    if type(value) is not int or not 0 < value < 2**53:
        raise ValueError("请选择有效的项目或条目")
    return value


def _ids(body, key, maximum=100):
    values = body.get(key, [])
    if not isinstance(values, list) or len(values) > maximum:
        raise ValueError(f"一次最多选择 {maximum} 项，请缩小范围")
    return list(dict.fromkeys(_id(i) for i in values))


def _project(connection, pid):
    import server
    row = server.one(connection, "SELECT id,title,created_at,project_type FROM projects "
                       "WHERE id=? AND COALESCE(deleted_at,'')=''", (_id(pid),))
    if not row:
        raise ValueError("项目不存在或已在回收站中，请重新选择")
    return {"id": row["id"], "title": row["title"],
            "ref": hashlib.sha256(encode(row).encode()).hexdigest()[:24]}


def _agenda(connection, pid):
    import daily_board
    board = daily_board.route(connection, "GET", "board", {})
    devices = {d["id"]: d for d in board["instruments"]}
    available = []
    for plan in board["items"]:
        if plan["state"] != "open" or plan["project_id"] not in (None, pid):
            continue
        device = devices.get(plan["instrument_id"], {})
        entry = {k: plan[k] for k in ("id", "title", "date", "start", "end", "rev")}
        available.append(dict(entry, machine=device.get("name", ""), status=device.get("status", "")))
    return available


def catalog(connection, body):
    import server
    pid = body.get("project_id")
    result = {"plates": [], "boxes": [], "sops": [], "project": None}
    if pid:
        result["project"] = _project(connection, pid)
        result["plates"] = server.rows(connection, PLATES + " AND w.project_id=? ORDER BY r.run_date DESC,r.id DESC", (pid,))
        result["boxes"] = server.rows(connection, """
            SELECT b.id,b.name,b.temp,b.freezer,b.shelf,b.rack,COUNT(*) AS count
              FROM storage_boxes b JOIN lots l ON b.id=l.box_id
             WHERE l.project_id=? AND COALESCE(l.box_pos,'')!=''
             GROUP BY b.id ORDER BY b.freezer,b.shelf,b.name,b.id""", (pid,))
    result["sops"] = server.rows(connection, "SELECT id,title,version,kind,status FROM sops "
                                 "WHERE COALESCE(deleted_at,'')='' ORDER BY updated_at DESC,id DESC")
    result["tasks"] = _agenda(connection, pid)
    return result


def _select(connection, sql, field, ids, params=()):
    import server
    if not ids:
        return []
    found = server.rows(connection, sql + " AND " + field + " IN (" + ",".join("?" for _ in ids) + ")",
                        (*params, *ids))
    by_id = {row["id"]: row for row in found}
    if any(i not in by_id for i in ids):
        raise ValueError("所选内容已变化或不属于此项目，请刷新后重新选择")
    return [by_id[i] for i in ids]


def make_pack(connection, body):
    """Exact allowlist only. Exclude profiles, notes, Cq, files and purchase details."""
    import server
    pid = body.get("project_id")
    project = _project(connection, pid) if pid else None
    plate_ids = _ids(body, "plates", 30)
    boxes = _ids(body, "boxes", 50)
    lot_ids = _ids(body, "lots", 500)
    if (plate_ids or boxes or lot_ids) and not project:
        raise ValueError("请先选择孔板或样本所在的项目")
    plates = _select(connection, PLATES + " AND w.project_id=?", "r.id", plate_ids, (pid,))
    for plate in plates:
        plate["wells"] = [list(row) for row in connection.execute("""
            SELECT row_letter||col_num, label, gene, dilution, role, rep
              FROM plate_wells WHERE run_id=? ORDER BY row_letter,col_num""", (plate["id"],))]
        for key in ("project", "project_id", "count", "workflow_id"):
            del plate[key]
    lot_sql = LOT_QUERY + " AND l.project_id=?"
    lots = _select(connection, lot_sql, "l.id", lot_ids, (pid,))
    all_lots = {row["id"]: row for row in lots}
    for box_id in boxes:
        found = server.rows(connection, lot_sql + " AND l.box_id=? AND COALESCE(l.box_pos,'')!='' "
                            "ORDER BY l.box_pos", (pid, box_id))
        if not found:
            raise ValueError("冻存盒内已没有此项目的材料，请重新选择")
        all_lots.update({item["id"]: item for item in found})
    if len(all_lots) > 2000:
        raise ValueError("随身包最多带 2,000 条批次，请分批选择")
    locations = [{key: item.get(key) for key in ("id", "code", "sample", "location", "status", "pos",
                  "box_id", "box", "rows", "cols", "material")} for item in all_lots.values()]
    sops = []
    for sid in _ids(body, "sops", 24):
        item = sop_service.snapshot(connection, sid)
        sops.append({"title": item["title"], "version": item["version"], "protocol": item["protocol"],
                     "status": item["status"], "steps": [s["text"] for s in item["steps"]]})
    reagents = _select(connection, """SELECT id,name,lot,location,storage,status,stock_qty,stock_unit,expiry_date
               FROM reagents WHERE COALESCE(deleted_at,'')=''""", "id", _ids(body, "reagents", 250))
    requested = body.get("tasks", [])
    if (not isinstance(requested, list) or len(requested) > 200 or
            any(not isinstance(item, str) or not EVENT.fullmatch(item) for item in requested)):
        raise ValueError("随身包最多选择 200 条有效安排")
    tasks = []
    if requested:
        tasks = [task for task in _agenda(connection, pid) if task["id"] in requested]
        if len(requested) != len(tasks):
            raise ValueError("所选安排已变化或移出当前项目，请重新选择")
    if not any((plates, locations, sops, reagents, tasks)):
        raise ValueError("请选择至少一项要带走的内容")
    data = {"schema": SCHEMA, "kind": "pack", "created": datetime.now().astimezone().isoformat(timespec="seconds"),
            "project": project, "plates": plates, "lots": locations, "sops": sops, "reagents": reagents,
            "tasks": tasks}
    if len(encode(data).encode()) > MAX_BYTES:
        raise ValueError("内容过多，请减少条目后重试")
    return data


def lookup(connection, body):
    """Resolve exact codes before walking to a freezer, including repeated codes across projects."""
    import server
    raw = body.get("codes")
    if not isinstance(raw, list) or not 1 <= len(raw) <= 400 or any(
            not isinstance(x, str) or not 0 < len(x.strip()) <= 160 for x in raw):
        raise ValueError("请粘贴 1 至 400 个样本或批次编号")
    codes = list(dict.fromkeys(c.strip() for c in raw))
    pid = body.get("project_id")
    q = ",".join("?" for _ in codes)
    sql = LOT_QUERY + f" AND (s.code IN ({q}) OR l.lot_code IN ({q}))"
    args = [*codes, *codes]
    if pid:
        sql += " AND l.project_id=?"
        args.append(_id(pid))
    lots = server.rows(connection, sql + " ORDER BY b.temp,b.freezer,b.shelf,b.rack,b.name,b.id,"
                       "substr(l.box_pos,1,1),CAST(substr(l.box_pos,2) AS INTEGER),l.id LIMIT 2001", args)
    if len(lots) > 2000:
        raise ValueError("匹配过多，请指定项目或减少编号")
    found = {item[key] for item in lots for key in ("code", "sample")}
    return {"lots": lots, "missing": [c for c in codes if c not in found]}


def _text(value, max_length, empty=False):
    if (not isinstance(value, str) or len(value) > max_length or "\0" in value
            or (not empty and not value.strip())):
        raise ValueError("速记内容缺失或过长，请检查回传包")
    return value.strip()


def _events(body):
    if type(body.get("schema")) is not int or body.get("schema") != SCHEMA or body.get("kind") != "notes":
        raise ValueError("仅支持 LabBench 手机速记回传包 v1")
    raw = body.get("events")
    if not isinstance(raw, list) or not 1 <= len(raw) <= 200:
        raise ValueError("请选择 1 至 200 条速记")
    seen, result = set(), []
    total = 0
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("速记内容格式不正确")
        eid = _text(item.get("id"), 32)
        if not EVENT.fullmatch(eid) or eid in seen:
            raise ValueError("速记编号无效或包内重复")
        seen.add(eid)
        day = _text(item.get("date"), 10)
        try:
            if date.fromisoformat(day).isoformat() != day:
                raise ValueError
        except ValueError:
            raise ValueError("速记日期无效") from None
        at = _text(item.get("time"), 5)
        if not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", at):
            raise ValueError("速记时间无效")
        photo = _text(item.get("photo", ""), 1_500_000, True)
        if photo and not photo.startswith("/9j/"):
            raise ValueError("仅支持手机版生成的 JPEG 照片")
        text = _text(item.get("text", ""), 12000, bool(photo))
        total += len(photo) + len(text.encode())
        if total > MAX_BYTES:
            raise ValueError("回传包太大，请分批勾选速记")
        result.append({"id": eid, "date": day, "time": at, "text": text, "photo": photo,
                       "context": _text(item.get("context", ""), 400, True),
                       "ref": _text(item.get("ref", ""), 24, True)})
    return result


def _jpeg(raw):
    # Re-encode the field thumbnail. Never interpret supplied paths, EXIF or file names.
    from PIL import Image
    try:
        with Image.open(io.BytesIO(base64.b64decode(raw, validate=True)), formats=["JPEG"]) as img:
            if max(img.size) > 1600:
                raise ValueError
            dest = io.BytesIO()
            img.convert("RGB").save(dest, "JPEG", quality=89)
            return dest.getvalue()
    except (ValueError, OSError, Image.DecompressionBombError, SyntaxError, OverflowError):
        raise ValueError("现场照片损坏或尺寸过大，未保存。请在手机重新导出") from None


def review(connection, body, commit=False):
    """Read-only review. At acceptance, the record, receipt and optional JPEG share one transaction."""
    import server
    events = _events(body)
    project = _project(connection, body.get("project_id"))
    result = []
    receipts = "field_receipts" in server.table_names(connection)
    for item in events:
        digest = hashlib.sha256(encode(item).encode()).hexdigest()
        old = server.one(connection, "SELECT record_id,digest FROM field_receipts WHERE event_id=?",
                         (item["id"],)) if receipts else None
        mismatch = bool(item["ref"] and item["ref"] != project["ref"])
        entry = {"id": item["id"], "mismatch": mismatch, "record_id": None,
                 "state": "new", "project_id": project["id"]}
        result.append(entry)
        if old:
            entry["state"] = "duplicate" if old["digest"] == digest else "conflict"
            entry["record_id"] = old["record_id"]
            if commit and entry["state"] == "conflict":
                raise ValueError("同编号速记已入账但内容不同，请核对原记录")
            continue
        if not commit:
            continue
        if body.get("project_ref") != project["ref"]:
            raise ValueError("目标项目已变化，请重新核对")
        if mismatch and body.get("reassign") is not True:
            raise ValueError("速记来自其他项目，请确认重新指派")
        photo = _jpeg(item["photo"]) if item["photo"] else None
        if not receipts:
            # Created on the first confirmed import only. Existing notebooks stay byte-identical on open.
            connection.execute("""CREATE TABLE IF NOT EXISTS field_receipts (
                event_id TEXT PRIMARY KEY, digest TEXT NOT NULL,
                record_id INTEGER UNIQUE REFERENCES records(id) ON DELETE SET NULL, photo BLOB)""")
            # Retain only the duplicate guard once the linked record is permanently purged.
            # Triggers work on older databases where SQLite FK enforcement was disabled.
            connection.execute("""CREATE TRIGGER IF NOT EXISTS purge_field_record BEFORE DELETE ON records
                BEGIN UPDATE field_receipts SET photo=NULL,record_id=NULL WHERE record_id=OLD.id; END""")
            connection.execute("""CREATE TRIGGER IF NOT EXISTS purge_field_project BEFORE DELETE ON projects
                BEGIN UPDATE field_receipts SET photo=NULL,record_id=NULL WHERE record_id IN
                    (SELECT id FROM records WHERE project_id=OLD.id); END""")
            receipts = True
        detail = (item["context"] + "\n" if item["context"] else "") + item["text"]
        title = item["text"].splitlines()[0][:42] if item["text"] else "现场照片"
        saved = server.save_record(connection, project["id"], {
            "kind": "generic", "status": "进行中", "record_date": item["date"],
            "title": f'现场 · {title}', "results": f'{item["date"]} {item["time"]}\n{detail}',
            "tags": "手机速记",
        })
        connection.execute("INSERT INTO field_receipts(event_id,digest,record_id,photo) VALUES(?,?,?,?)",
                           (item["id"], digest, saved["id"], photo))
        entry.update(state="saved", record_id=saved["id"])
    return {"project": project, "items": result}


def photo(connection, body):
    import server
    found = None
    if "field_receipts" in server.table_names(connection):
        found = server.one(connection, """SELECT f.photo FROM field_receipts f JOIN records r ON r.id=f.record_id
                  JOIN projects p ON r.project_id=p.id WHERE r.id=? AND COALESCE(r.deleted_at,'')=''
                  AND COALESCE(p.deleted_at,'')=''""", (_id(body.get("id")),))
    if not found or not found["photo"]:
        raise ValueError("没有找到该记录的现场照片")
    return {"jpeg": base64.b64encode(found["photo"]).decode("ascii")}


def route(connection, method, action, body):
    if method != "POST" or not isinstance(body, dict):
        raise ValueError("请从实验登记本内打开手机助手")
    handlers = {"catalog": catalog, "pack": make_pack, "lookup": lookup, "review": review, "photo": photo}
    if action == "accept":
        connection.execute("BEGIN IMMEDIATE")
        return review(connection, body, commit=True)
    if action not in handlers:
        raise ValueError("没有这个手机助手操作")
    return handlers[action](connection, body)
