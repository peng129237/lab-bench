"""Named, notebook-local layouts. Never save sample, file or measurement fields."""

import json
import math
import re
import sys
import unicodedata
import uuid
from datetime import datetime

from workspace_service import encode


_TYPES = {
    "elisa": {"plate96", "strip8"},
    "bca": {"plate96", "strip8"},
    "wb": {"lanes"},
    "cell_culture": {"plate6", "plate12", "plate24", "plate96"},
}
_SHAPES = {"plate96": (8, 12), "plate6": (2, 3), "plate12": (3, 4),
           "plate24": (4, 6), "lanes": (1, 12)}


def _prefix(kind):
    if kind not in _TYPES:
        raise ValueError("该实验类型不支持排布模板")
    return f"assay-layout:{kind}:"


def clean_layout(kind, source):
    if not isinstance(source, dict):
        raise ValueError("排布格式无效")
    layout_type = source.get("type")
    if not isinstance(layout_type, str) or layout_type not in _TYPES.get(kind, ()):
        raise ValueError("模板规格不适用于当前实验")
    strips = source.get("strips", 2) if layout_type == "strip8" else 2
    if type(strips) is not int or not 1 <= strips <= 12:
        raise ValueError("八联排条数必须是 1 至 12 的整数")
    rows, columns = _SHAPES.get(layout_type, (8, strips))
    valid = {f"{chr(65 + row)}{col + 1}" for row in range(rows) for col in range(columns)}
    wells = source.get("wells", {})
    if not isinstance(wells, dict) or not wells.keys() <= valid:
        raise ValueError("模板含有超出当前规格的孔位")
    fixed = {}
    for position, well in wells.items():
        role = well.get("role") if isinstance(well, dict) else None
        if role == "sample":
            continue
        if role not in ("standard", "blank", "qc", "marker"):
            raise ValueError(f"{position} 的孔位用途不支持")
        fixed[position] = {"role": role}
        if role == "standard":
            value = well.get("concentration")
            if type(value) not in (int, float) or not 0 <= value <= sys.float_info.max or not math.isfinite(value):
                raise ValueError(f"{position} 的标准浓度无效")
            fixed[position]["concentration"] = value
    return {"type": layout_type, "strips": strips, "transpose": source.get("transpose") is True,
            "shape": "square" if source.get("shape") == "square" else "round",
            "labels": "name" if source.get("labels") == "name" else "address", "wells": fixed}


def list_templates(connection, kind):
    prefix = _prefix(kind)
    rows = connection.execute(
        "SELECT value FROM workspace_preferences WHERE substr(key, 1, ?)=? ORDER BY rowid DESC",
        (len(prefix), prefix),
    )
    return [json.loads(row["value"]) for row in rows]


def create(connection, kind, body):
    prefix = _prefix(kind)
    name = body.get("name") if isinstance(body, dict) else None
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 60 or any(ord(ch) < 32 for ch in name):
        raise ValueError("请填写 1 至 60 字的模板名称")
    name = name.strip()

    def normalized(text):
        return unicodedata.normalize("NFKC", text).casefold()

    if any(normalized(item["name"]) == normalized(name) for item in list_templates(connection, kind)):
        raise ValueError("该名称已使用，请换一个模板名称")
    item = {"id": uuid.uuid4().hex, "name": name, "layout": clean_layout(kind, body.get("layout")),
            "updated_at": datetime.now().strftime("%Y-%m-%d %H:%M")}
    connection.execute(
        "INSERT INTO workspace_preferences(key,value) VALUES (?,?)", (prefix + item["id"], encode(item))
    )
    return item


def remove(connection, kind, template_id):
    prefix = _prefix(kind)
    if not re.fullmatch("[0-9a-f]{32}", template_id) or not connection.execute(
        "DELETE FROM workspace_preferences WHERE key=?", (prefix + template_id,)
    ).rowcount:
        raise ValueError("模板已不存在，请重新打开模板库")
    return {"ok": True}
