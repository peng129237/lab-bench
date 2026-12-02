"""可随时修改的分类选项。界面和 data/options.json 用的是同一份。"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OPTIONS_PATH = ROOT / "data" / "options.json"

DEFAULTS = {
    "reagent_categories": [
        {"id": "kit", "label": "试剂盒"},
        {"id": "primer", "label": "引物"},
        {"id": "general", "label": "一般试剂"},
        {"id": "antibody", "label": "抗体"},
    ],
    "storage_conditions": ["常温", "4℃", "-20℃", "-80℃"],
    "kit_uses": ["RNA提取", "逆转录", "qPCR", "其他"],
    "project_types": ["人群", "动物", "细胞"],
    "workflow_types": [{"id": "qpcr", "label": "qPCR"}],
    "quantity_units": ["μL", "mL", "g", "份"],
}

PROTECTED_UNITS = {"μL", "mL", "g", "份"}
IMPLEMENTED_WORKFLOWS = {"qpcr"}
STRING_LISTS = {
    "storage_conditions": ("reagents", "storage"),
    "kit_uses": ("reagents", "kit_for"),
    "project_types": ("projects", "project_type"),
    "quantity_units": ("lots", "unit"),
}


def load_options():
    OPTIONS_PATH.parent.mkdir(parents=True, exist_ok=True)
    if not OPTIONS_PATH.exists():
        OPTIONS_PATH.write_text(json.dumps(DEFAULTS, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        stored = json.loads(OPTIONS_PATH.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        stored = {}
    merged = json.loads(json.dumps(DEFAULTS))
    for key, value in stored.items():
        if key in merged and value:
            merged[key] = value
    return merged


def labels(options, key):
    items = options.get(key) or []
    if items and isinstance(items[0], dict):
        return [item.get("label") or "" for item in items]
    return [str(item) for item in items]


def _clean_strings(items, title):
    cleaned = []
    for item in items or []:
        value = str(item or "").strip()
        if not value:
            continue
        if value not in cleaned:
            cleaned.append(value)
    if not cleaned:
        raise ValueError(f"{title}至少留一项")
    return cleaned


def _clean_pairs(items, title):
    cleaned = []
    seen = set()
    for item in items or []:
        if isinstance(item, str):
            item = {"id": item, "label": item}
        label = str(item.get("label") or "").strip()
        item_id = str(item.get("id") or "").strip()
        if not label:
            continue
        if not item_id:
            item_id = "custom-" + str(abs(hash(label)) % 100000)
        if item_id in seen or any(row["label"] == label for row in cleaned):
            continue
        seen.add(item_id)
        cleaned.append({"id": item_id, "label": label})
    if not cleaned:
        raise ValueError(f"{title}至少留一项")
    return cleaned


def apply_options(connection, payload):
    old = load_options()
    new = {
        "reagent_categories": _clean_pairs(payload.get("reagent_categories"), "试剂分类"),
        "storage_conditions": _clean_strings(payload.get("storage_conditions"), "保存条件"),
        "kit_uses": _clean_strings(payload.get("kit_uses"), "试剂盒用途"),
        "project_types": _clean_strings(payload.get("project_types"), "项目类型"),
        "workflow_types": _clean_pairs(payload.get("workflow_types"), "实验流程类型"),
        "quantity_units": _clean_strings(payload.get("quantity_units"), "数量单位"),
    }
    if "qpcr" not in {item["id"] for item in new["workflow_types"]}:
        raise ValueError("qPCR 这项流程类型需要保留")
    old_flows = {item["id"] for item in old["workflow_types"]}
    new_flows = {item["id"] for item in new["workflow_types"]}
    for item_id in old_flows - new_flows:
        used = connection.execute("SELECT COUNT(*) AS n FROM workflows WHERE kind=?", (item_id,)).fetchone()["n"]
        if used:
            label = next(item["label"] for item in old["workflow_types"] if item["id"] == item_id)
            raise ValueError(f"还有 {used} 个实验使用「{label}」，不能删除这个流程类型")
    missing_units = PROTECTED_UNITS - set(new["quantity_units"])
    if missing_units:
        raise ValueError("μL、mL、g、份 这几个单位需要保留")

    old_categories = {item["id"]: item["label"] for item in old["reagent_categories"]}
    renamed_from = set()
    for item in new["reagent_categories"]:
        previous = old_categories.get(item["id"])
        if previous and previous != item["label"]:
            connection.execute("UPDATE reagents SET category=? WHERE category=?", (item["label"], previous))
            renamed_from.add(previous)
    for label in set(old_categories.values()) - {item["label"] for item in new["reagent_categories"]} - renamed_from:
        used = connection.execute("SELECT COUNT(*) AS n FROM reagents WHERE category=?", (label,)).fetchone()["n"]
        if used:
            raise ValueError(f"还有 {used} 条试剂属于「{label}」，不能删除这个分类")

    for key, (table, column) in STRING_LISTS.items():
        previous_values = old[key] if key != "quantity_units" else old[key]
        incoming = payload.get(key) or []
        renames = {}
        if incoming and isinstance(incoming[0], dict) and "previous" in incoming[0]:
            for item in incoming:
                previous = str(item.get("previous") or "").strip()
                value = str(item.get("value") or item.get("label") or "").strip()
                if previous and value and previous != value:
                    renames[previous] = value
        else:
            renames = payload.get("renames", {}).get(key, {})
        for previous, value in renames.items():
            if key == "quantity_units" and previous in PROTECTED_UNITS and previous != value:
                raise ValueError(f"单位「{previous}」参与数量换算，不能改名")
            connection.execute(f"UPDATE {table} SET {column}=? WHERE {column}=?", (value, previous))
        gone = set(previous_values) - set(new[key]) - set(renames)
        for value in gone:
            if key == "quantity_units" and value in PROTECTED_UNITS:
                raise ValueError(f"单位「{value}」需要保留")
            used = connection.execute(f"SELECT COUNT(*) AS n FROM {table} WHERE {column}=?", (value,)).fetchone()["n"]
            if used:
                raise ValueError(f"还有 {used} 条记录使用「{value}」，不能删除")

    OPTIONS_PATH.write_text(json.dumps(new, ensure_ascii=False, indent=2), encoding="utf-8")
    return new
