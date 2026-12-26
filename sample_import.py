"""Read and validate sample manifests, then apply the exact preview atomically."""

from __future__ import annotations

import base64
import binascii
import csv
import hashlib
import io
import math
import re
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict

import calc
import options_store
import storage_service as storage
import workspace_service

MAX_ROWS = 5000
MAX_COLS = 64
MAX_CELLS = 20000
FIELDS = dict(storage.SAMPLE_COLUMNS)
REQUIRED = ("code", "group", "material", "amount")
PROFILE = ("subject_id", "sex", "birth_or_age", "weight", "timepoint")


def _normal(value):
    return unicodedata.normalize("NFKC", str(value or "")).strip().casefold()


def _header(value):
    return re.sub(r"[\s_-]", "", _normal(value))


ALIASES = {_header(name): field for name, field in storage.SAMPLE_KEYS.items()}
ALIASES.update({
    "样本编号": "code", "样品编号": "code", "样本号": "code", "样本id": "code",
    "sampleid": "code", "samplecode": "code", "组别": "group", "分组短码": "group",
    "分组名称": "group", "groupcode": "group", "材料": "material", "材料名称": "material",
    "材料种类": "material", "materialcode": "material", "数量": "amount", "体积": "amount",
    "volume": "amount", "数量单位": "unit", "年龄或出生日期": "birth_or_age", "age": "birth_or_age",
})


def _plain_text(text):
    if not isinstance(text, str) or len(text) > 2_000_000:
        raise ValueError("表格内容过长，请分批导入")
    text = text.lstrip("\ufeff")
    first = next((line for line in text.splitlines() if line.strip()), "")
    delim = "\t" if "\t" in first else (";" if ";" in first and "," not in first else ",")
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delim, strict=True)
    rows = []
    try:
        for row in reader:
            if len(row) > MAX_COLS:
                raise ValueError(f"第 {reader.line_num} 行超过 {MAX_COLS} 列，请只保留需要的列")
            if len(rows) > MAX_ROWS:
                raise ValueError(f"超过 {MAX_ROWS} 行，请拆分清单")
            rows.append(row)
    except csv.Error as exc:
        raise ValueError(f"第 {reader.line_num} 行的分隔符或引号有误") from exc
    return rows


def _workbook(blob, selected):
    calc.check_xlsx(blob)
    try:
        sheets = calc._xlsx_rows(blob, MAX_ROWS + 1, MAX_COLS, strict_bounds=True, reject_formulas=True)
    except (zipfile.BadZipFile, ET.ParseError, OSError, KeyError, RuntimeError) as exc:
        raise ValueError("无法读取工作簿，请另存为 .xlsx 或 CSV") from exc
    sheets = [sheet for sheet in sheets if sheet.get("error") or any(any(row) for row in sheet["rows"])]
    names = [sheet["sheet"] for sheet in sheets]
    if not names:
        raise ValueError("工作簿中没有可用数据")
    if len(names) != len(set(names)):
        raise ValueError("工作表同名，请先为每张表设置不同名称")
    if not selected and len(sheets) > 1:
        return None, names, ""
    match = next((s for s in sheets if s["sheet"] == (selected or names[0])), None)
    if not match:
        raise ValueError("所选工作表不存在，请重新选择")
    if match.get("error"):
        raise ValueError(f"{match['sheet']} · {match['error']}")
    return match["rows"], names, match["sheet"]


def read(body):
    keys = [key for key in ("csv", "csv_base64", "xlsx_base64", "table") if key in body]
    if len(keys) != 1:
        raise ValueError("请粘贴一张清单，或选择一个文件")
    key, sheets, sheet = keys[0], [], ""
    if key.endswith("_base64"):
        encoded = body[key]
        if not isinstance(encoded, str) or len(encoded) > 14_000_000:
            raise ValueError("单个文件请控制在 10 MB 以内")
        try:
            blob = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error) as exc:
            raise ValueError("文件内容损坏，请重新选择") from exc
        if key == "xlsx_base64":
            data, sheets, sheet = _workbook(blob, body.get("sheet"))
            if data is None:
                return {"table": None, "sheets": sheets, "sheet": ""}
        else:
            data = _plain_text(calc._decode_text(blob))
    elif key == "csv":
        data = _plain_text(body[key])
    else:
        data = body[key]

    if not isinstance(data, list) or len(data) > MAX_ROWS + 1:
        raise ValueError(f"每次最多导入 {MAX_ROWS} 行，请拆分清单")
    table = []
    for index, row in enumerate(data, 1):
        if not isinstance(row, list) or len(row) > MAX_COLS or not all(isinstance(value, str) for value in row):
            raise ValueError(f"第 {index} 行格式有误，最多支持 {MAX_COLS} 列文本")
        if any(any(ch in cell for ch in ("\r", "\n", "\t", "\x00", "\ufffd")) for cell in row):
            raise ValueError(f"第 {index} 行有换行、制表符或乱码，请检查单元格或另存为 UTF-8 CSV")
        if any(len(value) > 4096 for value in row):
            raise ValueError(f"第 {index} 行存在过长的单元格")
        values = [value.strip() for value in row]
        while values and not values[-1]:
            values.pop()
        table.append(values)
    while table and not table[-1]:
        table.pop()
    if not table:
        raise ValueError("没有可导入的数据")
    width = max(map(len, table))
    if len(table) * width > MAX_CELLS + width or sum(len(value) for row in table for value in row) > 2_000_000:
        raise ValueError("清单过大，请拆分为不超过 20,000 个单元格的小表")
    return {"table": [row + [""] * (width - len(row)) for row in table], "sheets": sheets, "sheet": sheet}


def _columns(table, body, defaults):
    first = next(i for i, row in enumerate(table) if any(row))
    recognized = [ALIASES.get(_header(name), "") for name in table[first]]
    mode = body.get("header", "auto")
    if mode not in ("auto", "header", "data"):
        raise ValueError("请选择首行类型")
    header = mode == "header" or (mode == "auto" and (
        sum(bool(key) for key in recognized) >= 2 or recognized == ["code"]))
    start = first + int(header)
    fields = ["code", "amount"] if len(recognized) == 2 else list(FIELDS)
    labels = table[first] if header else [f"第 {i+1} 列" for i in range(len(recognized))]
    columns = body.get("columns", recognized if header else (fields + [""] * len(labels))[:len(labels)])
    if (not isinstance(columns, list) or len(columns) != len(labels)
            or any(not isinstance(key, str) or key not in (*FIELDS, "", "-") for key in columns)):
        raise ValueError("列数或对应关系已变化，请重新识别列名")
    errors = []
    for index, key in enumerate(columns, 1):
        if not key:
            errors.append(f"第 {index} 列未识别，请指定对应字段或选择忽略")
        elif key != "-" and key in columns[:index-1]:
            errors.append(f"第 {index} 列重复对应「{FIELDS[key]}」")
    missing = [FIELDS[field] for field in REQUIRED if field not in columns and not defaults.get(field)]
    if missing:
        errors.append("缺少必填列 " + "、".join(missing))
    if start >= len(table):
        errors.append("列名之后没有数据")
    if len(table) - start > MAX_ROWS:
        errors.append(f"每次最多导入 {MAX_ROWS} 行，请拆分清单")
    examples = [next((row[index] for row in table[start:] if row[index]), "") for index in range(len(labels))]
    need_defaults = any(field not in columns and not defaults.get(field) for field in REQUIRED[1:])
    return start, {"columns": columns, "labels": labels, "header": header, "examples": examples, "need_defaults": need_defaults,
                   "fields": FIELDS, "errors": errors, "rows": [], "count": 0, "valid": False, "placement": None}


def _lookup(items):
    lookup = defaultdict(dict)
    for item in items:
        for token in (item["code"], item["name"]):
            if _normal(token):
                lookup[_normal(token)][item["id"]] = item
    return lookup


def _resolve(lookup, value, label, errors):
    matches = lookup.get(_normal(value), {})
    if len(matches) == 1:
        return next(iter(matches.values()))
    errors.append(label + ("匹配到多项，请改用唯一的名称或短码" if matches else "未匹配到本项目，请核对名称或短码"))
    return {}


def _placement(connection, body, rows):
    import server
    selected = body.get("box_id")
    start = str(body.get("box_start") or "").strip().upper()
    if selected in (None, ""):
        if start:
            raise ValueError("请先选择冻存盒再填写起始孔位")
        return None
    if not re.fullmatch(r"[1-9]\d{0,17}", str(selected)):
        raise ValueError("冻存盒编号无效")
    box_id = int(selected)
    start = re.sub(r"^([A-Z])0+([1-9]\d*)$", r"\1\2", start)
    location = server.one(connection, "SELECT * FROM storage_boxes WHERE id=?", (box_id,))
    if not location:
        raise ValueError("冻存盒已不存在，请重新选择")
    plan = storage.preview_placement(connection, box_id, len(rows), start)
    if start and plan["positions"][0] != start:
        raise ValueError("指定的起始孔位已占用，请改选或留空从第一处空位开始")
    for row, pos in zip(rows, plan["positions"]):
        row["box_pos"] = pos
    label = " / ".join(location[key] for key in ("temp", "freezer", "shelf", "rack", "name") if location.get(key))
    return {**plan, "id": box_id, "location": label, "start": start}


def _plan(connection, project, body):
    import server
    table = read(body)["table"]
    if table is None:
        raise ValueError("请选择要导入的工作表")
    defaults = body.get("defaults", {})
    if not isinstance(defaults, dict) or any(
        key not in ("group", "material", "amount", "unit") or not isinstance(value, str) or len(value) > 512
        for key, value in defaults.items()
    ):
        raise ValueError("统一补齐的字段有误，请重新检查")
    start, result = _columns(table, body, defaults)
    if result["errors"]:
        return result
    project_id = project["id"]
    groups = _lookup(server.rows(connection, "SELECT id,code,name FROM groups WHERE project_id=?", (project_id,)))
    materials = _lookup(server.rows(connection, "SELECT id,code,name FROM material_types WHERE project_id=?", (project_id,)))
    units = options_store.labels(options_store.load_options(), "quantity_units")
    samples = defaultdict(list)
    for sample in server.rows(connection, "SELECT * FROM samples WHERE project_id=?", (project_id,)):
        samples[_normal(sample["code"])].append(sample)
    stocks = defaultdict(int)
    lots = server.rows(connection, "SELECT sample_id, material_type_id, level, lot_code FROM lots WHERE project_id=?",
                       (project_id,))
    for lot in lots:
        if lot["level"] == "stock":
            stocks[lot["sample_id"], lot["material_type_id"]] += 1
    codes = {lot["lot_code"] for lot in lots}
    seen, pairs, profiles = {}, {}, {}
    rows = result["rows"]
    existing_count = 0
    for index, cells in enumerate(table[start:], start + 1):
        if not any(cells):
            continue
        values = dict(zip(result["columns"], cells))
        for field, value in defaults.items():
            if not values.get(field):
                values[field] = value.strip()
        if any(not values.get(field) for field in REQUIRED[1:]):
            result["need_defaults"] = True
        code = values["code"]
        key = _normal(code)
        errors = []
        if not key or re.search(r"[\s/\\]", key):
            errors.append("样本编号不能为空或带空格、斜杠")
        group = _resolve(groups, values["group"], "分组", errors)
        material = _resolve(materials, values["material"], "材料", errors)
        unit = server.canonical_unit((values.get("unit") or "μL").replace("µ", "μ"))
        if unit not in units:
            errors.append("单位不在数量单位选项中")
        try:
            amount = float(values["amount"])
            if amount <= 0 or not math.isfinite(amount * server.VOLUME_TO_UL.get(unit, 1)):
                raise ValueError()
        except (ValueError, OverflowError):
            errors.append("量须为大于 0 的有限数字")
        existing = samples.get(key, [])
        sample = existing[0] if len(existing) == 1 else {}
        if len(existing) > 1 or (sample and sample["code"] != code):
            errors.append("项目中有同名或仅大小写、全半角不同的编号，请核对")
        if sample and group and sample["group_id"] != group["id"]:
            errors.append("与该编号原有分组不一致")
        if key in seen and (seen[key]["code"] != code or seen[key]["group_id"] != group.get("id")):
            errors.append(f"与第 {seen[key]['line']} 行的编号写法或分组不一致")
        profile = profiles.setdefault(key, {})
        for field in PROFILE:
            value = values.get(field)
            if not value:
                continue
            if sample and (sample.get(field) or "") != value:
                errors.append(f"{FIELDS[field]}与已有样本不同，请先在样本详情核对")
            elif profile.get(field) and profile[field] != value:
                errors.append(f"同一编号的{FIELDS[field]}不一致")
            else:
                profile[field] = value
        pair = key, material.get("id")
        if key and material and pair in pairs:
            earlier = pairs[pair]
            errors.append(f"编号与材料重复，见第 {earlier['line']} 行")
            if not earlier.get("repeated"):
                earlier["errors"].append(f"编号与材料重复，见第 {index} 行")
                earlier["repeated"] = True
        count = stocks[sample.get("id"), material.get("id")] if sample and material else 0
        if count:
            existing_count += 1
            if body.get("allow_existing") is not True:
                errors.append(f"已有同材料库存记录 {count} 批，请核对是否追加")
        lot_code = server.unique_code(codes, code + material["code"]) if code and material else ""
        if lot_code:
            codes.add(lot_code)
        row = {"line": index, "code": code, "group": group.get("name") or values["group"],
               "group_code": group.get("code"), "group_id": group.get("id"),
               "material": material.get("name") or values["material"], "material_id": material.get("id"),
               "material_code": material.get("code"), "amount": values["amount"], "unit": unit,
               "default_unit": not values.get("unit"), "sample_id": sample.get("id"),
               "profile": profile, "stock_count": count, "lot_code": lot_code, "errors": errors}
        rows.append(row)
        pairs.setdefault(pair, row)
        seen.setdefault(key, row)
    result.update(count=len(rows), new_samples=sum(not row["sample_id"] for row in seen.values()),
                  existing_count=existing_count)
    if not rows:
        result["errors"].append("没有可入库的记录")
    elif not any(row["errors"] for row in rows):
        try:
            result["placement"] = _placement(connection, body, rows)
        except ValueError as exc:
            result["errors"].append(str(exc))
        else:
            result["valid"] = True
            snapshot = [project, table, defaults, result, body.get("allow_existing") is True]
            result["plan_token"] = hashlib.sha256(workspace_service.encode(snapshot).encode("utf-8")).hexdigest()
    return result


def _commit(connection, project, body, legacy):
    import server
    plan = _plan(connection, project, body)
    if not plan["valid"]:
        messages = plan["errors"] or [f"第 {row['line']} 行 " + "、".join(row["errors"])
                                      for row in plan["rows"] if row["errors"]]
        raise ValueError("；".join(messages[:4]))
    if not legacy and body.get("plan_token") != plan["plan_token"]:
        raise ValueError("清单、项目或冻存盒孔位已变化，请重新预览")
    project_id = project["id"]
    codes = server.codes_in(connection, project_id)
    ids = []
    for row in plan["rows"]:
        entry = {"sample_code": row["code"], "group_id": row["group_id"], **row["profile"],
                 "materials": [{"material_type_id": row["material_id"], "volume": row["amount"], "unit": row["unit"]}]}
        created = server.stock_in(connection, project_id, entry, known_codes=codes)
        ids.extend(created["lot_ids"])
    placed = []
    destination = plan["placement"]
    if destination:
        placed = storage.place_lots(connection, destination["id"], ids, destination["start"])["placed"]
        if [item["box_pos"] for item in placed] != destination["positions"]:
            raise ValueError("实际孔位与预览不一致，请重新预览")
    server.audit(connection, "project", project_id, "清单入库", None,
                 {"count": len(ids), "lot_ids": ids, "box_id": destination["id"] if destination else None})
    return {"count": len(ids), "lot_ids": ids, "placed": placed}


def handle(connection, project_id, body):
    import server
    if not isinstance(body, dict) or not isinstance(body.get("preview", False), bool):
        raise ValueError("清单请求格式无效")
    reading = body.get("read") is True
    preview = body.get("preview") is True
    if not reading and not preview and not connection.in_transaction:
        connection.execute("BEGIN IMMEDIATE")
    project = server.one(connection, "SELECT id,title FROM projects WHERE id=? AND COALESCE(deleted_at,'')=''",
                         (project_id,))
    if not project:
        raise ValueError("找不到当前实验项目，请重新选择")
    if reading:
        return read(body)
    if preview:
        return _plan(connection, project, body)
    # Earlier unboxed CSV clients had no separate review step. Still reject duplicates and invalid rows.
    legacy = (set(body) <= {"csv", "box_id", "box_start", "preview"} and "csv" in body
              and body.get("box_id") in (None, "") and not body.get("box_start"))
    if not legacy and (not body.get("operation_id") or not body.get("plan_token")):
        raise ValueError("请先预览清单及计划孔位，再确认入库")
    return workspace_service.once(connection, f"sample-import:{project_id}", body,
                                  lambda: _commit(connection, project, body, legacy))
