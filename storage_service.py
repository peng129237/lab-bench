"""冻存盒、分组因子、样本清单导入和冻存管标签。"""

from __future__ import annotations

import csv
import io
import json
import re

POS = re.compile(r"^([A-Z])(\d{1,2})$")
SAMPLE_COLUMNS = [
    ("code", "编号"),
    ("group", "分组"),
    ("material", "材料短码"),
    ("amount", "量"),
    ("unit", "单位"),
    ("subject_id", "个体编号"),
    ("sex", "性别"),
    ("birth_or_age", "年龄"),
    ("weight", "体重"),
    ("timepoint", "时间点"),
]
SAMPLE_KEYS = {label: key for key, label in SAMPLE_COLUMNS}
SAMPLE_KEYS.update({key: key for key, _label in SAMPLE_COLUMNS})


def ensure(connection):
    import server
    connection.executescript(
        """
        CREATE TABLE IF NOT EXISTS storage_boxes (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            freezer TEXT DEFAULT '',
            shelf TEXT DEFAULT '',
            rack TEXT DEFAULT '',
            rows INTEGER DEFAULT 9,
            cols INTEGER DEFAULT 9,
            temp TEXT DEFAULT '',
            note TEXT DEFAULT '',
            created_at TEXT DEFAULT ''
        );
        """
    )
    server.ensure_column(connection, "groups", "factors_json", "TEXT DEFAULT '{}'")
    server.ensure_column(connection, "lots", "box_id", "INTEGER")
    server.ensure_column(connection, "lots", "box_pos", "TEXT DEFAULT ''")


def pending(connection):
    import server
    names = server.table_names(connection)
    if "projects" not in names:
        return False
    if "storage_boxes" not in names:
        return True
    for table, column in (("groups", "factors_json"), ("lots", "box_id"), ("lots", "box_pos")):
        if table not in names:
            return True
        have = {row["name"] for row in server.rows(connection, f"PRAGMA table_info({table})")}
        if column not in have:
            return True
    return False


def clean_factors(value):
    import server
    if not isinstance(value, dict):
        return {}
    cleaned = {}
    for key, item in value.items():
        name = server.text(key)
        content = server.text(item)
        if name and content:
            cleaned[name] = content
        if len(cleaned) >= 3:
            break
    return cleaned


def attach_factors(group):
    try:
        parsed = json.loads(group.get("factors_json") or "{}")
    except (TypeError, json.JSONDecodeError):
        parsed = {}
    group["factors"] = parsed if isinstance(parsed, dict) else {}
    return group


def positions(rows, cols):
    slots = []
    for row in range(max(1, int(rows or 9))):
        for col in range(1, max(1, int(cols or 9)) + 1):
            slots.append(f"{chr(65 + row)}{col}")
    return slots


def location_text(box, pos):
    parts = [part for part in (
        " ".join(piece for piece in (box.get("temp") or "", box.get("freezer") or "") if piece).strip(),
        box.get("shelf") or "",
        box.get("rack") or "",
        box.get("name") or "",
    ) if part]
    text = " / ".join(parts)
    return f"{text} [{pos}]" if text else pos


def list_boxes(connection):
    import server
    if "storage_boxes" not in server.table_names(connection):
        return []
    boxes = server.rows(connection, "SELECT * FROM storage_boxes ORDER BY temp, freezer, id")
    for box in boxes:
        box["capacity"] = int(box.get("rows") or 9) * int(box.get("cols") or 9)
        box["occupied"] = server.one(
            connection,
            "SELECT COUNT(*) AS n FROM lots WHERE box_id=? AND COALESCE(box_pos, '')!=''",
            (box["id"],),
        )["n"]
    return boxes


def box_detail(connection, box_id):
    import server
    box = server.one(connection, "SELECT * FROM storage_boxes WHERE id=?", (box_id,))
    if not box:
        raise ValueError("找不到这个冻存盒")
    box["capacity"] = int(box.get("rows") or 9) * int(box.get("cols") or 9)
    lots = server.rows(
        connection,
        """SELECT lots.id, lots.lot_code, lots.box_pos, lots.box_id, lots.project_id, lots.sample_id, lots.status,
                  lots.concentration, lots.location, lots.received_date, lots.remaining_ul, lots.unit,
                  samples.code AS sample_code, groups.code AS group_code, groups.name AS group_name,
                  material_types.name AS material_name, projects.title AS project_title,
                  COALESCE(projects.deleted_at, '') != '' AS project_in_trash
           FROM lots
           LEFT JOIN samples ON samples.id = lots.sample_id
           LEFT JOIN groups ON groups.id = samples.group_id
           LEFT JOIN material_types ON material_types.id = lots.material_type_id
           LEFT JOIN projects ON projects.id = lots.project_id
           WHERE lots.box_id=? AND COALESCE(lots.box_pos, '')!=''
           ORDER BY lots.box_pos""",
        (box_id,),
    )
    box["lots"] = lots
    box["occupied"] = len(lots)
    return box


def create_box(connection, body):
    import server
    name = server.text(body.get("name"))
    if not name:
        raise ValueError("填写冻存盒名称")
    rows = int(body.get("rows") or 9)
    cols = int(body.get("cols") or 9)
    if rows < 1 or cols < 1 or rows > 16 or cols > 16:
        raise ValueError("冻存盒行列要在 1 到 16 之间")
    cursor = connection.execute(
        """INSERT INTO storage_boxes (name, freezer, shelf, rack, rows, cols, temp, note, created_at)
           VALUES (?,?,?,?,?,?,?,?,?)""",
        (name, server.text(body.get("freezer")), server.text(body.get("shelf")), server.text(body.get("rack")),
         rows, cols, server.text(body.get("temp")), server.text(body.get("note")), server.now()),
    )
    return box_detail(connection, cursor.lastrowid)


def search_lots(connection, query):
    import server
    needle = server.text(query)
    if not needle:
        return []
    like = f"%{needle}%"
    return server.rows(connection, """
        SELECT lots.id, lots.box_id, lots.lot_code, lots.location, samples.code AS sample_code
        FROM lots JOIN projects ON projects.id=lots.project_id
        LEFT JOIN samples ON samples.id=lots.sample_id LEFT JOIN groups ON groups.id=samples.group_id
        LEFT JOIN material_types ON material_types.id=lots.material_type_id
        WHERE lots.box_id IS NOT NULL AND COALESCE(projects.deleted_at,'')=''
          AND (lots.lot_code LIKE ? OR lots.location LIKE ? OR samples.code LIKE ? OR projects.title LIKE ?
               OR groups.name LIKE ? OR material_types.name LIKE ?)
        ORDER BY lots.id DESC LIMIT 100
    """, (like,)*6)


def unboxed_lots(connection):
    import server
    return server.rows(
        connection,
        """SELECT lots.id, lots.project_id, lots.sample_id, lots.lot_code, lots.status, lots.level,
                  lots.remaining_ul, lots.unit, lots.location, samples.code AS sample_code,
                  groups.id AS group_id, groups.code AS group_code, groups.name AS group_name,
                  material_types.name AS material_name, projects.title AS project_title
           FROM lots
           JOIN projects ON projects.id=lots.project_id
           LEFT JOIN samples ON samples.id=lots.sample_id
           LEFT JOIN groups ON groups.id=samples.group_id AND groups.project_id=lots.project_id
           LEFT JOIN material_types ON material_types.id=lots.material_type_id
           WHERE COALESCE(lots.box_pos, '')='' AND lots.box_id IS NULL
             AND COALESCE(NULLIF(lots.status,''), '在库')='在库'
             AND COALESCE(projects.deleted_at, '')=''
           ORDER BY projects.id DESC, groups.sort_order, groups.id, lots.id""",
    )


def preview_placement(connection,box_id,count,start=""):
    box=box_detail(connection,box_id)
    requested=int(count)
    if requested < 1 or requested > box["capacity"]:
        raise ValueError("计划入库数量超过盒位容量")
    all_positions=positions(box["rows"],box["cols"])
    token=str(start or "").strip().upper()
    if token and token not in all_positions:
        raise ValueError("起始孔位不在这个盒子里")
    after=all_positions[all_positions.index(token):] if token else all_positions
    occupied={row["box_pos"] for row in box["lots"]}
    free=[pos for pos in after if pos not in occupied]
    if len(free)<requested:
        raise ValueError(f"可用孔位 {len(free)}，需要 {requested}")
    return {"name":box["name"],"positions":free[:requested]}


def assign_unboxed(connection, box_id, lot_ids, start, expected):
    """Check the exact preview again in the same transaction as the placement."""
    if (not isinstance(lot_ids, list) or not lot_ids or any(type(i) is not int or i < 1 for i in lot_ids)
            or len(set(lot_ids)) != len(lot_ids)):
        raise ValueError("请选择不重复的批次")
    if connection.in_transaction is False:
        connection.execute("BEGIN IMMEDIATE")
    plan = preview_placement(connection, box_id, len(lot_ids), start)
    if not start or plan["positions"] != expected or plan["positions"][0] != start:
        raise ValueError("可用孔位有变化，请重新预览")
    for lot_id in lot_ids:
        current = connection.execute(
            """SELECT 1 FROM lots JOIN projects ON projects.id=lots.project_id
               WHERE lots.id=? AND COALESCE(projects.deleted_at,'')='' AND lots.box_id IS NULL
               AND COALESCE(lots.box_pos,'')='' AND COALESCE(NULLIF(lots.status,''),'在库')='在库'""",
            (lot_id,),
        ).fetchone()
        if not current:
            raise ValueError("批次已定位或不再可用，请重新选择")
    return place_lots(connection, box_id, lot_ids, start=start)


def place_lots(connection, box_id, lot_ids, start="", at=""):
    import server
    box = server.one(connection, "SELECT * FROM storage_boxes WHERE id=?", (box_id,))
    if not box:
        raise ValueError("找不到这个冻存盒")
    slots = positions(box.get("rows"), box.get("cols"))
    used = {
        row["box_pos"]
        for row in server.rows(connection, "SELECT box_pos FROM lots WHERE box_id=? AND COALESCE(box_pos, '')!=''", (box_id,))
    }
    wanted = []
    for lot_id in lot_ids or []:
        if lot_id and lot_id not in wanted:
            wanted.append(int(lot_id))
    exact = str(at or "").strip().upper()
    def place(lot_id, pos):
        previous = server.one(connection, "SELECT id,box_id,box_pos,location,status FROM lots WHERE id=?", (lot_id,))
        if not previous:
            raise ValueError("找不到要放入的批次")
        if (previous["status"] or "在库") != "在库":
            raise ValueError("只能为在库批次分配孔位")
        location = location_text(box, pos)
        connection.execute("UPDATE lots SET box_id=?,box_pos=?,location=? WHERE id=?", (box_id,pos,location,lot_id))
        server.audit(connection, "lot", lot_id, "move", previous, {"box_id":box_id,"box_pos":pos,"location":location})
        return {"lot_id":lot_id,"box_pos":pos}

    if exact:
        if len(wanted) != 1:
            raise ValueError("指定孔位时一次只能放一个批次")
        if exact not in slots:
            raise ValueError("这个孔位不在冻存盒里")
        if exact in used:
            raise ValueError("这个孔位已经有样本")
        return {"placed": [place(wanted[0],exact)]}
    begin = 0
    token = str(start or "").strip().upper()
    if token:
        if token not in slots:
            raise ValueError("起始孔位不在这个盒子里")
        begin = slots.index(token)
    free = [pos for pos in slots[begin:] if pos not in used]
    if len(free) < len(wanted):
        raise ValueError("冻存盒空位不够")
    return {"placed": [place(lot_id,pos) for lot_id,pos in zip(wanted,free)]}


def clear_lot(connection, lot_id):
    import server
    lot = server.one(connection, "SELECT id,box_id,box_pos,location FROM lots WHERE id=?", (lot_id,))
    if not lot:
        raise ValueError("找不到这条材料")
    if lot["box_id"]:
        connection.execute("UPDATE lots SET box_id=NULL, box_pos='', location='' WHERE id=?", (lot_id,))
        server.audit(connection, "lot", lot_id, "unbox", lot, {"box_id":None,"box_pos":"","location":""})
    return {"ok": True}


def undo_move(connection, lot_id):
    import server
    import json
    current=server.one(connection,"SELECT id,box_id,box_pos,location FROM lots WHERE id=?",(lot_id,))
    if not current:
        raise ValueError("找不到要撤销的批次")
    event=server.one(connection, """
        SELECT * FROM audit_log WHERE entity='lot' AND entity_id=?
        AND action IN ('move','unbox','undo_move') ORDER BY id DESC LIMIT 1
    """,(lot_id,))
    if not event or event["action"]=="undo_move":
        raise ValueError("没有可撤销的孔位变更")
    values=json.loads(event["diff_json"])
    before=values["before"]
    after=values["after"]
    if any(current[key] != after.get(key) for key in ("box_id","box_pos","location")):
        raise ValueError("当前孔位已变化，请先核对实物")
    if before.get("box_id"):
        box=box_detail(connection,before["box_id"])
        if before["box_pos"] not in positions(box["rows"],box["cols"]):
            raise ValueError("原孔位不可用")
        if any(row["box_pos"]==before["box_pos"] for row in box["lots"]):
            raise ValueError("原孔位已占用")
    connection.execute("UPDATE lots SET box_id=?,box_pos=?,location=? WHERE id=?",
        (before.get("box_id"),before.get("box_pos") or "",before.get("location") or "",lot_id))
    server.audit(connection,"lot",lot_id,"undo_move",current,before)
    return {key:before.get(key) for key in ("box_id","box_pos","location")}


def sample_template():
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow([label for _key, label in SAMPLE_COLUMNS])
    writer.writerow(["T1", "T", "s", "200", "μL", "S001", "女", "32", "60", "0w"])
    return buffer.getvalue()


def _sample_rows(text):
    reader = csv.DictReader(io.StringIO(text or ""))
    rows = []
    for raw in reader:
        mapped = {}
        for key, value in raw.items():
            name = SAMPLE_KEYS.get(str(key or "").strip())
            if name:
                mapped[name] = str(value or "").strip()
        if any(mapped.values()):
            rows.append(mapped)
    return rows


def import_samples(connection, project_id, text, box_id=None, box_start="", preview=False):
    import server
    project = server.one(connection, "SELECT id FROM projects WHERE id=?", (project_id,))
    if not project:
        raise ValueError("找不到这个实验项目")
    groups = server.rows(connection, "SELECT * FROM groups WHERE project_id=?", (project_id,))
    materials = server.rows(connection, "SELECT * FROM material_types WHERE project_id=?", (project_id,))
    parsed = []
    errors = []
    for index, row in enumerate(_sample_rows(text), 1):
        group = next((item for item in groups if item.get("code") == row.get("group") or item.get("name") == row.get("group")), None)
        material = next((item for item in materials if str(item.get("code") or "").lower() == str(row.get("material") or "").lower()), None)
        row_errors = []
        if not row.get("code"):
            row_errors.append("没有编号")
        if not group:
            row_errors.append("分组不存在")
        if not material:
            row_errors.append("材料短码不存在")
        if row_errors:
            errors.append({"line": index, "errors": row_errors})
        else:
            parsed.append((row, group, material))
    if errors:
        raise ValueError("；".join(f"第 {item['line']} 行{'、'.join(item['errors'])}" for item in errors))
    if preview:
        placement=preview_placement(connection,int(box_id),len(parsed),box_start) if box_id and parsed else None
        return {"count":len(parsed),"placement":placement}
    lot_ids = []
    for row, group, material in parsed:
        created = server.stock_in(connection, project_id, {
            "sample_code": row.get("code"),
            "group_id": group["id"],
            "received_date": "",
            "subject_id": row.get("subject_id") or "",
            "sex": row.get("sex") or "",
            "birth_or_age": row.get("birth_or_age") or "",
            "weight": row.get("weight") or "",
            "timepoint": row.get("timepoint") or "",
            "materials": [{
                "material_type_id": material["id"],
                "volume": row.get("amount") or 0,
                "unit": row.get("unit") or "μL",
            }],
        })
        lot_ids.extend(created["lot_ids"])
    placed = []
    if box_id and lot_ids:
        placed = place_lots(connection, int(box_id), lot_ids, box_start)["placed"]
    return {"count": len(lot_ids), "lot_ids": lot_ids, "placed": placed}


def label_html(connection, lot_ids):
    import server
    cards = []
    for lot_id in lot_ids or []:
        lot = server.one(
            connection,
            """SELECT lots.*, samples.code AS sample_code, groups.name AS group_name, groups.code AS group_code,
                      material_types.name AS material_name
               FROM lots
               LEFT JOIN samples ON samples.id = lots.sample_id
               LEFT JOIN groups ON groups.id = samples.group_id
               LEFT JOIN material_types ON material_types.id = lots.material_type_id
               WHERE lots.id=?""",
            (int(lot_id),),
        )
        if not lot:
            continue
        cards.append(
            "<article class='label-card'>"
            f"<strong>{server.html_text(lot.get('sample_code') or lot.get('lot_code'))}</strong>"
            f"<div>{server.html_text(lot.get('lot_code'))}</div>"
            f"<div>{server.html_text(lot.get('material_name') or '')} · {server.html_text((lot.get('group_code') or '') + ' ' + (lot.get('group_name') or ''))}</div>"
            f"<div>{server.html_text(lot.get('received_date') or '')}</div>"
            "</article>"
        )
    if not cards:
        raise ValueError("没有可打印的批次")
    return (
        "<style>.label-sheet{display:flex;flex-wrap:wrap;gap:4mm}.label-card{width:42mm;border:1px solid #222;padding:2mm;font-family:sans-serif}"
        ".label-card strong{font-size:12pt}</style><div class='label-sheet'>"
        + "".join(cards) + "</div>"
    )
