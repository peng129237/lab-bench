"""同货号多瓶，以及试剂台账的导入导出。没有瓶子时，库存仍走原来的单行。"""

from __future__ import annotations

import base64
import csv
import io

import analysis_xlsx

BOTTLE_STATUSES = ("未开封", "使用中", "快用完", "用完", "已过期", "报废", "借出")
CLOSED = {"用完", "报废"}
COLUMNS = [
    ("category", "分类"),
    ("name", "名称"),
    ("brand", "品牌"),
    ("catalog_no", "货号"),
    ("lot", "批号"),
    ("storage", "保存条件"),
    ("uses", "用途"),
    ("arrival_date", "到货日期"),
    ("expiry_date", "有效期"),
    ("location", "位置"),
    ("stock_qty", "库存"),
    ("stock_unit", "库存单位"),
    ("min_qty", "最低库存"),
    ("cas_no", "CAS"),
    ("status", "状态"),
]
HEADER_OF = {key: label for key, label in COLUMNS}
KEY_OF = {label: key for key, label in COLUMNS}
KEY_OF.update({key: key for key, _label in COLUMNS})


def ensure(connection):
    import server
    connection.executescript(
        """
        CREATE TABLE IF NOT EXISTS reagent_bottles (
            id INTEGER PRIMARY KEY,
            reagent_id INTEGER NOT NULL,
            lot TEXT DEFAULT '',
            arrival_date TEXT DEFAULT '',
            open_date TEXT DEFAULT '',
            expiry_date TEXT DEFAULT '',
            open_shelf_days INTEGER,
            qty REAL,
            unit TEXT DEFAULT '',
            location TEXT DEFAULT '',
            status TEXT DEFAULT '未开封',
            note TEXT DEFAULT '',
            created_at TEXT DEFAULT ''
        );
        """
    )
    server.ensure_column(connection, "reagent_usage", "bottle_id", "INTEGER")


def pending(connection):
    import server
    names = server.table_names(connection)
    if "projects" not in names:
        return False
    if "reagent_bottles" not in names:
        return True
    if "reagent_usage" not in names:
        return False
    have = {row["name"] for row in server.rows(connection, "PRAGMA table_info(reagent_usage)")}
    return "bottle_id" not in have


def has_bottles(connection, reagent_id):
    import server
    if "reagent_bottles" not in server.table_names(connection):
        return False
    found = server.one(connection, "SELECT id FROM reagent_bottles WHERE reagent_id=? LIMIT 1", (reagent_id,))
    return bool(found)


def list_bottles(connection, reagent_id):
    import server
    if "reagent_bottles" not in server.table_names(connection):
        return []
    return server.rows(
        connection,
        "SELECT * FROM reagent_bottles WHERE reagent_id=? ORDER BY expiry_date, id",
        (reagent_id,),
    )


def _clean(body, reagent):
    import server
    status = server.text(body.get("status")) or "未开封"
    if status not in BOTTLE_STATUSES:
        raise ValueError("瓶子状态无效")
    unit = server.text(body.get("unit")) or reagent.get("stock_unit") or ""
    options = __import__("options_store").load_options()
    if unit and unit not in __import__("options_store").labels(options, "quantity_units"):
        raise ValueError("选择瓶子的单位")
    return {
        "lot": server.text(body.get("lot")),
        "arrival_date": server.text(body.get("arrival_date")),
        "open_date": server.text(body.get("open_date")),
        "expiry_date": server.text(body.get("expiry_date")),
        "open_shelf_days": server.optional_number(body.get("open_shelf_days"), "开封后有效天数", integer=True),
        "qty": server.optional_number(body.get("qty"), "余量"),
        "unit": unit,
        "location": server.text(body.get("location")),
        "status": status,
        "note": server.text(body.get("note")),
    }


def sync_stock(connection, reagent_id):
    import server
    bottles = list_bottles(connection, reagent_id)
    reagent = server.one(connection, "SELECT * FROM reagents WHERE id=?", (reagent_id,))
    if not reagent:
        return
    if not bottles:
        return
    unit = reagent.get("stock_unit") or next((item.get("unit") for item in bottles if item.get("unit")), "")
    if not unit:
        return
    total = 0.0
    for bottle in bottles:
        if bottle.get("status") in CLOSED:
            continue
        if bottle.get("qty") in (None, ""):
            continue
        converted = server.convertible_stock_delta(bottle.get("qty") or 0, bottle.get("unit") or unit, unit)
        if converted is None:
            return
        total += converted
    expiries = [
        item["expiry_date"] for item in bottles
        if item.get("expiry_date") and item.get("status") not in CLOSED
    ]
    if expiries:
        connection.execute(
            "UPDATE reagents SET stock_qty=?, stock_unit=?, expiry_date=? WHERE id=?",
            (total, unit, min(expiries), reagent_id),
        )
    else:
        connection.execute(
            "UPDATE reagents SET stock_qty=?, stock_unit=? WHERE id=?",
            (total, unit, reagent_id),
        )


def add_bottle(connection, reagent_id, body):
    import server
    reagent = server.one(connection, "SELECT * FROM reagents WHERE id=? AND COALESCE(deleted_at, '')=''", (reagent_id,))
    if not reagent:
        raise ValueError("找不到这支试剂")
    fields = _clean(body, reagent)
    cursor = connection.execute(
        """INSERT INTO reagent_bottles
           (reagent_id, lot, arrival_date, open_date, expiry_date, open_shelf_days, qty, unit, location, status, note, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (reagent_id, fields["lot"], fields["arrival_date"], fields["open_date"], fields["expiry_date"],
         fields["open_shelf_days"], fields["qty"], fields["unit"], fields["location"], fields["status"],
         fields["note"], server.now()),
    )
    sync_stock(connection, reagent_id)
    return server.one(connection, "SELECT * FROM reagent_bottles WHERE id=?", (cursor.lastrowid,))


def update_bottle(connection, bottle_id, body):
    import server
    current = server.one(connection, "SELECT * FROM reagent_bottles WHERE id=?", (bottle_id,))
    if not current:
        raise ValueError("找不到这一瓶")
    reagent = server.one(connection, "SELECT * FROM reagents WHERE id=?", (current["reagent_id"],))
    fields = _clean({**current, **(body or {})}, reagent or {})
    connection.execute(
        """UPDATE reagent_bottles
           SET lot=?, arrival_date=?, open_date=?, expiry_date=?, open_shelf_days=?, qty=?, unit=?, location=?, status=?, note=?
           WHERE id=?""",
        (fields["lot"], fields["arrival_date"], fields["open_date"], fields["expiry_date"], fields["open_shelf_days"],
         fields["qty"], fields["unit"], fields["location"], fields["status"], fields["note"], bottle_id),
    )
    sync_stock(connection, current["reagent_id"])
    return server.one(connection, "SELECT * FROM reagent_bottles WHERE id=?", (bottle_id,))


def delete_bottle(connection, bottle_id):
    import server
    current = server.one(connection, "SELECT * FROM reagent_bottles WHERE id=?", (bottle_id,))
    if not current:
        raise ValueError("找不到这一瓶")
    connection.execute("DELETE FROM reagent_bottles WHERE id=?", (bottle_id,))
    if has_bottles(connection, current["reagent_id"]):
        sync_stock(connection, current["reagent_id"])
    else:
        connection.execute("UPDATE reagents SET stock_qty=0 WHERE id=?", (current["reagent_id"],))
    return {"ok": True}


def consume(connection, reagent, amount, unit, bottle_id=None):
    import server
    bottles = list_bottles(connection, reagent["id"])
    usable = [item for item in bottles if (item.get("qty") or 0) > 0 and item.get("status") not in CLOSED]
    if bottle_id:
        chosen = next((item for item in bottles if int(item["id"]) == int(bottle_id)), None)
        if not chosen:
            raise ValueError("找不到要扣的那一瓶")
    else:
        usable.sort(key=lambda item: (item.get("expiry_date") or "9999-99-99", item["id"]))
        if not usable:
            raise ValueError(f"{reagent['name']} 没有还有余量的瓶子")
        chosen = usable[0]
    bottle_unit = chosen.get("unit") or reagent.get("stock_unit") or unit
    need = server.convertible_stock_delta(amount, unit, bottle_unit)
    if need is None:
        raise ValueError("这一瓶的单位和用量不能换算")
    if (chosen.get("qty") or 0) - need < -1e-9:
        raise ValueError(f"{reagent['name']} 这一瓶只剩 {chosen.get('qty')} {bottle_unit}")
    new_qty = max(0.0, (chosen.get("qty") or 0) - need)
    if new_qty <= 1e-9:
        status = "用完"
    elif chosen.get("status") in ("未开封", "", None):
        status = "使用中"
    else:
        status = chosen.get("status") or "使用中"
    connection.execute("UPDATE reagent_bottles SET qty=?, status=? WHERE id=?", (new_qty, status, chosen["id"]))
    sync_stock(connection, reagent["id"])
    fresh = server.one(connection, "SELECT stock_unit FROM reagents WHERE id=?", (reagent["id"],))
    stock_unit = (fresh or {}).get("stock_unit") or bottle_unit
    delta = server.convertible_stock_delta(amount, unit, stock_unit)
    return chosen["id"], delta


def refund_usage(connection, usage):
    import server
    delta = usage.get("stock_delta")
    bottle_id = usage.get("bottle_id")
    if bottle_id and "reagent_bottles" in server.table_names(connection):
        bottle = server.one(connection, "SELECT * FROM reagent_bottles WHERE id=?", (bottle_id,))
        reagent = server.one(connection, "SELECT * FROM reagents WHERE id=?", (usage["reagent_id"],)) if usage.get("reagent_id") else None
        if bottle and delta not in (None, "", 0):
            stock_unit = (reagent or {}).get("stock_unit") or bottle.get("unit") or ""
            back = server.convertible_stock_delta(delta, stock_unit, bottle.get("unit") or stock_unit)
            if back is None and (bottle.get("unit") or "") == stock_unit:
                back = float(delta)
            if back is not None:
                qty = (bottle.get("qty") or 0) + back
                status = "使用中" if bottle.get("status") == "用完" and qty > 0 else bottle.get("status")
                connection.execute("UPDATE reagent_bottles SET qty=?, status=? WHERE id=?", (qty, status, bottle_id))
        if usage.get("reagent_id"):
            sync_stock(connection, usage["reagent_id"])
        return
    if delta:
        connection.execute(
            "UPDATE reagents SET stock_qty = COALESCE(stock_qty, 0) + ? WHERE id=?",
            (delta, usage["reagent_id"]),
        )


def reapply_usage(connection, usage):
    import server
    if not usage.get("bottle_id"):
        return False
    reagent = server.one(connection, "SELECT * FROM reagents WHERE id=?", (usage["reagent_id"],))
    if not reagent:
        raise ValueError("找不到这支试剂，不能恢复用量")
    consume(connection, reagent, usage.get("amount") or 0, usage.get("unit") or reagent.get("stock_unit") or "", usage.get("bottle_id"))
    return True


def template_csv():
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow([label for _key, label in COLUMNS])
    writer.writerow(["一般试剂", "示例缓冲液", "", "B001", "L1", "4℃", "蛋白提取", "2026-01-01", "2027-01-01", "-20℃冰箱", "10", "mL", "1", "", "未开封"])
    return buffer.getvalue()


def _map_row(raw):
    mapped = {}
    for key, value in raw.items():
        name = KEY_OF.get(str(key or "").strip())
        if name:
            mapped[name] = str(value or "").strip()
    return mapped


def rows_from_csv(text):
    reader = csv.DictReader(io.StringIO(text or ""))
    return [_map_row(row) for row in reader]


def rows_from_xlsx(blob):
    import calc
    tables = calc._xlsx_rows(blob, max_row=500, max_col=len(COLUMNS) + 2)
    if not tables or tables[0].get("error"):
        raise ValueError("这个 Excel 读不出来")
    grid = tables[0].get("rows") or []
    if not grid:
        return []
    headers = [KEY_OF.get(str(cell or "").strip(), "") for cell in grid[0]]
    rows = []
    for line in grid[1:]:
        if not any(str(cell or "").strip() for cell in line):
            continue
        rows.append({headers[index]: str(line[index] or "").strip() for index in range(min(len(headers), len(line))) if headers[index]})
    return rows


def _uses(text):
    import options_store
    options = options_store.load_options()
    catalog = {item["id"]: item["id"] for item in options["kit_uses"]}
    labels = {item["label"]: item["id"] for item in options["kit_uses"]}
    found = []
    for token in str(text or "").replace("，", ",").replace("、", ",").split(","):
        token = token.strip()
        if not token:
            continue
        item_id = catalog.get(token) or labels.get(token)
        if not item_id:
            return None
        if item_id not in found:
            found.append(item_id)
    return found


def preview_rows(connection, rows):
    import options_store
    import server
    options = options_store.load_options()
    categories = set(options_store.labels(options, "reagent_categories"))
    storages = set(options_store.labels(options, "storage_conditions"))
    units = set(options_store.labels(options, "quantity_units"))
    prepared = []
    for index, row in enumerate(rows, 1):
        errors = []
        if row.get("category") not in categories:
            errors.append("分类不在选项里")
        if not row.get("name"):
            errors.append("没有名称")
        if row.get("storage") and row.get("storage") not in storages:
            errors.append("保存条件不在选项里")
        if row.get("stock_unit") and row.get("stock_unit") not in units:
            errors.append("库存单位不在选项里")
        if row.get("status") and row.get("status") not in server.REAGENT_STATUS:
            errors.append("状态无效")
        uses = _uses(row.get("uses"))
        if uses is None:
            errors.append("有无法识别的用途")
            uses = []
        prepared.append({"line": index, "row": row, "uses": uses, "errors": errors})
    return prepared


def import_table(connection, rows, commit):
    import server
    prepared = preview_rows(connection, rows)
    errors = [item for item in prepared if item["errors"]]
    if commit and errors:
        raise ValueError("还有校验没通过的行，没有入库")
    created = []
    if commit:
        for item in prepared:
            row = item["row"]
            body = {
                "category": row.get("category"),
                "name": row.get("name"),
                "brand": row.get("brand") or "",
                "catalog_no": row.get("catalog_no") or "",
                "lot": row.get("lot") or "",
                "storage": row.get("storage") or "常温",
                "uses": item["uses"],
                "arrival_date": row.get("arrival_date") or "",
                "expiry_date": row.get("expiry_date") or "",
                "location": row.get("location") or "",
                "stock_qty": row.get("stock_qty") or None,
                "stock_unit": row.get("stock_unit") or "",
                "min_qty": row.get("min_qty") or None,
                "cas_no": row.get("cas_no") or "",
                "status": row.get("status") or "未开封",
            }
            created.append(server.write_reagent(connection, server.reagent_fields(body)))
    return {
        "rows": [{"line": item["line"], "name": item["row"].get("name") or "", "errors": item["errors"]} for item in prepared],
        "committed": bool(commit and not errors),
        "created": created,
    }


def export_table(connection, kind):
    import server
    reagents = [
        server.public_reagent(item)
        for item in server.rows(connection, "SELECT * FROM reagents WHERE COALESCE(deleted_at, '')='' ORDER BY id")
    ]
    header = [label for _key, label in COLUMNS]
    table = [header]
    for item in reagents:
        uses = item.get("uses") or []
        labels = []
        options = __import__("options_store").load_options()
        names = {entry["id"]: entry["label"] for entry in options["kit_uses"]}
        for use_id in uses:
            labels.append(names.get(use_id, use_id))
        values = {
            "category": item.get("category") or "",
            "name": item.get("name") or "",
            "brand": item.get("brand") or "",
            "catalog_no": item.get("catalog_no") or "",
            "lot": item.get("lot") or "",
            "storage": item.get("storage") or "",
            "uses": ",".join(labels),
            "arrival_date": item.get("arrival_date") or "",
            "expiry_date": item.get("expiry_date") or "",
            "location": item.get("location") or "",
            "stock_qty": "" if item.get("stock_qty") in (None, "") else item.get("stock_qty"),
            "stock_unit": item.get("stock_unit") or "",
            "min_qty": "" if item.get("min_qty") in (None, "") else item.get("min_qty"),
            "cas_no": item.get("cas_no") or "",
            "status": item.get("status") or "",
        }
        table.append([values[key] for key, _label in COLUMNS])
    if kind == "xlsx":
        blob = analysis_xlsx.write_workbook([("试剂台账", table)])
        return {"filename": "试剂台账.xlsx", "xlsx_base64": base64.b64encode(blob).decode("ascii")}
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerows(table)
    return {"filename": "试剂台账.csv", "csv": buffer.getvalue()}
