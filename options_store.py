"""可随时修改的分类选项。界面和 data/options.json 用的是同一份。"""

from __future__ import annotations

import hashlib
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
        {"id": "consumable", "label": "耗材"},
        {"id": "cell_line", "label": "细胞系/菌株"},
        {"id": "enzyme", "label": "酶/蛋白"},
        {"id": "plasmid", "label": "质粒/载体"},
        {"id": "chemical", "label": "化学品/危化品"},
        {"id": "standard", "label": "标准品/对照品"},
        {"id": "medium", "label": "培养基/血清"},
        {"id": "diet", "label": "动物饲料"},
        {"id": "exposure", "label": "受试物/暴露物"},
        {"id": "small_molecule", "label": "小分子药物/抑制剂/激动剂"},
        {"id": "buffer", "label": "缓冲液/裂解液/工作液"},
        {"id": "virus", "label": "病毒/慢病毒/AAV/腺病毒"},
        {"id": "oligo", "label": "siRNA/ASO/gRNA/探针"},
        {"id": "stain_reagent", "label": "染色/组织学试剂"},
        {"id": "anesthetic", "label": "麻醉/镇痛/动物用药"},
    ],
    "storage_conditions": ["常温", "4℃", "-20℃", "-80℃", "液氮", "干燥", "危化品柜"],
    "kit_uses": [
        {"id": "rna_extract", "label": "RNA提取"},
        {"id": "rt", "label": "逆转录"},
        {"id": "qpcr", "label": "qPCR"},
        {"id": "other", "label": "其他"},
        {"id": "wb", "label": "WB"},
        {"id": "elisa", "label": "ELISA"},
        {"id": "ihc_if", "label": "IHC/IF"},
        {"id": "cell_culture", "label": "细胞培养"},
        {"id": "biochem", "label": "生化检测"},
        {"id": "dna_extract", "label": "DNA提取"},
        {"id": "pcr", "label": "PCR"},
        {"id": "flow", "label": "流式"},
        {"id": "stain", "label": "染色"},
        {"id": "protein_extract", "label": "蛋白提取"},
        {"id": "bca", "label": "BCA定量"},
        {"id": "virus_transduction", "label": "病毒感染/转染"},
        {"id": "animal_dosing", "label": "动物造模/给药"},
        {"id": "coip", "label": "Co-IP/免疫沉淀"},
        {"id": "metabolism", "label": "代谢检测/OGTT"},
        {"id": "microbe", "label": "微生物培养"},
    ],
    "project_types": [
        {"id": "human", "label": "人群"},
        {"id": "animal", "label": "动物"},
        {"id": "cell", "label": "细胞"},
    ],
    "material_templates": [
        {"name": "全血", "code": "b"},
        {"name": "血清", "code": "s"},
        {"name": "血浆", "code": "p"},
        {"name": "尿", "code": "u"},
        {"name": "粪便", "code": "f"},
        {"name": "肝组织", "code": "l"},
        {"name": "脂肪", "code": "a"},
        {"name": "肠段", "code": "i"},
        {"name": "细胞沉淀", "code": "c"},
        {"name": "上清", "code": "n"},
        {"name": "肾组织", "code": "k"},
        {"name": "脾组织", "code": "sp"},
        {"name": "肺组织", "code": "lu"},
        {"name": "脑组织", "code": "br"},
        {"name": "PBMC", "code": "pb"},
        {"name": "盲肠内容物", "code": "ce"},
        {"name": "附睾脂肪", "code": "ew"},
        {"name": "皮下脂肪", "code": "iw"},
        {"name": "棕色脂肪", "code": "ba"},
        {"name": "十二指肠", "code": "du"},
        {"name": "空肠", "code": "je"},
        {"name": "回肠", "code": "il"},
        {"name": "结肠", "code": "co"},
        {"name": "心脏", "code": "he"},
        {"name": "骨骼肌", "code": "mu"},
        {"name": "胰腺", "code": "pa"},
        {"name": "肿瘤", "code": "tu"},
        {"name": "石蜡块", "code": "ff"},
        {"name": "冰冻切片", "code": "cr"},
        {"name": "蛋白裂解液", "code": "pr"},
        {"name": "外泌体", "code": "ex"},
        {"name": "总DNA", "code": "dn"},
        {"name": "总RNA", "code": "rn"},
    ],
    "workflow_types": [
        {"id": "qpcr", "label": "qPCR"},
        {"id": "generic", "label": "通用记录"},
        {"id": "elisa", "label": "ELISA"},
        {"id": "bca", "label": "蛋白提取/BCA"},
        {"id": "wb", "label": "WB"},
        {"id": "biochem", "label": "生化检测"},
        {"id": "cell_culture", "label": "细胞培养"},
        {"id": "animal_study", "label": "动物实验"},
        {"id": "histology", "label": "组织学染色"},
        {"id": "dna_pcr", "label": "DNA提取/PCR"},
        {"id": "flow", "label": "流式"},
    ],
    "quantity_units": ["μL", "mL", "g", "份"],
}

PROTECTED_UNITS = {"μL", "mL", "g", "份"}
IMPLEMENTED_WORKFLOWS = {"qpcr", "elisa", "bca", "wb", "animal_study", "cell_culture"}
STRING_LISTS = {
    "storage_conditions": ("reagents", "storage"),
    "quantity_units": ("lots", "unit"),
}
KNOWN_USE_IDS = {
    "RNA提取": "rna_extract",
    "逆转录": "rt",
    "qPCR": "qpcr",
    "其他": "other",
    "WB": "wb",
    "ELISA": "elisa",
    "IHC/IF": "ihc_if",
    "细胞培养": "cell_culture",
    "生化检测": "biochem",
    "DNA提取": "dna_extract",
    "PCR": "pcr",
    "流式": "flow",
    "染色": "stain",
    "蛋白提取": "protein_extract",
    "BCA定量": "bca",
    "病毒感染/转染": "virus_transduction",
    "动物造模/给药": "animal_dosing",
    "Co-IP/免疫沉淀": "coip",
    "代谢检测/OGTT": "metabolism",
    "微生物培养": "microbe",
}
KNOWN_PROJECT_IDS = {"人群": "human", "动物": "animal", "细胞": "cell"}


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
    merged["kit_uses"] = normalize_uses(merged.get("kit_uses"))
    merged["project_types"] = normalize_pairs(merged.get("project_types"), KNOWN_PROJECT_IDS)
    return merged


def stable_custom_id(label):
    digest = hashlib.sha1(str(label).encode("utf-8")).hexdigest()[:10]
    return f"custom-{digest}"


def normalize_pairs(items, known):
    """把旧的纯字符串换成稳定 id。未知名称得到可重复的 custom-* id。"""
    cleaned = []
    seen_ids = set()
    seen_labels = set()
    for item in items or []:
        if isinstance(item, dict):
            label = str(item.get("label") or "").strip()
            item_id = str(item.get("id") or "").strip()
        else:
            label = str(item or "").strip()
            item_id = ""
        if not label:
            continue
        if not item_id:
            item_id = known.get(label) or stable_custom_id(label)
        if item_id in seen_ids or label in seen_labels:
            continue
        seen_ids.add(item_id)
        seen_labels.add(label)
        cleaned.append({"id": item_id, "label": label})
    return cleaned


def normalize_uses(items):
    return normalize_pairs(items, KNOWN_USE_IDS)


def parse_uses_value(value):
    if isinstance(value, list):
        return [str(item).strip() for item in value if str(item).strip()]
    if value in (None, ""):
        return []
    try:
        parsed = json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return []
    if isinstance(parsed, list):
        return [str(item).strip() for item in parsed if str(item).strip()]
    return []


def category_id(options, label):
    for item in options.get("reagent_categories") or []:
        if isinstance(item, dict) and item.get("label") == label:
            return item.get("id") or ""
    return ""


def uses_of(reagent, options):
    found = parse_uses_value(reagent.get("uses"))
    if found:
        return found
    label = str(reagent.get("kit_for") or "").strip()
    if not label:
        return []
    for item in options.get("kit_uses") or []:
        if isinstance(item, dict) and item.get("label") == label:
            return [item["id"]]
        if item == label:
            return [KNOWN_USE_IDS.get(label) or stable_custom_id(label)]
    return [KNOWN_USE_IDS.get(label) or stable_custom_id(label)]


def reagents_for(reagents, options, category, use_ids=None):
    """与前端 categoryId / usesOf / reagentsFor 同一套规则。"""
    matched = []
    wanted = set(use_ids or [])
    for item in reagents:
        if category_id(options, item.get("category")) != category:
            continue
        if use_ids is not None and not wanted.intersection(uses_of(item, options)):
            continue
        matched.append(item)
    return matched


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


def _reagents_using(connection, use_id, label):
    columns = {row["name"] for row in connection.execute("PRAGMA table_info(reagents)")}
    has_uses = "uses" in columns
    sql = "SELECT kit_for, uses FROM reagents" if has_uses else "SELECT kit_for, '' AS uses FROM reagents"
    count = 0
    for row in connection.execute(sql):
        if use_id in parse_uses_value(row["uses"]) or (label and row["kit_for"] == label):
            count += 1
    return count


def _sync_use_labels(connection, old_uses, new_uses):
    old_map = {item["id"]: item["label"] for item in old_uses or []}
    new_map = {item["id"]: item["label"] for item in new_uses or []}
    for item_id, label in new_map.items():
        previous = old_map.get(item_id)
        if previous and previous != label:
            connection.execute("UPDATE reagents SET kit_for=? WHERE kit_for=?", (label, previous))
    for item_id, label in old_map.items():
        if item_id in new_map:
            continue
        used = _reagents_using(connection, item_id, label)
        if used:
            raise ValueError(f"还有 {used} 条试剂使用「{label}」，不能删除")


def _append_missing_pairs(current, defaults):
    rows = [dict(item) for item in current]
    known_ids = {item["id"] for item in rows}
    known_labels = {item["label"] for item in rows}
    for item in defaults:
        if item["id"] in known_ids or item["label"] in known_labels:
            continue
        rows.append({"id": item["id"], "label": item["label"]})
        known_ids.add(item["id"])
        known_labels.add(item["label"])
    return rows


def _clean_templates(items):
    if items is None:
        return [dict(item) for item in DEFAULTS["material_templates"]]
    cleaned = []
    seen = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        code = str(item.get("code") or "").strip()
        if not name or not code:
            continue
        if not code.isascii() or not code.isalnum() or not 1 <= len(code) <= 6:
            raise ValueError(f"材料短码「{code}」要用 1 到 6 位字母或数字")
        if code.lower() in seen:
            continue
        seen.add(code.lower())
        cleaned.append({"name": name, "code": code})
    return cleaned


def _sync_project_types(connection, old_items, new_items):
    old_map = {item["id"]: item["label"] for item in old_items or []}
    new_map = {item["id"]: item["label"] for item in new_items or []}
    for item_id, label in new_map.items():
        previous = old_map.get(item_id)
        if previous and previous != label:
            connection.execute("UPDATE projects SET project_type=? WHERE project_type=?", (label, previous))
    for item_id, label in old_map.items():
        if item_id in new_map:
            continue
        used = connection.execute("SELECT COUNT(*) AS n FROM projects WHERE project_type=?", (label,)).fetchone()["n"]
        if used:
            raise ValueError(f"还有 {used} 个项目属于「{label}」，不能删除这个项目类型")


def fill_defaults():
    """只追加缺失的默认项，不改用户已经写过的名称。"""
    current = load_options()
    current["reagent_categories"] = _append_missing_pairs(
        current["reagent_categories"], DEFAULTS["reagent_categories"]
    )
    storage = list(current["storage_conditions"])
    for label in DEFAULTS["storage_conditions"]:
        if label not in storage:
            storage.append(label)
    current["storage_conditions"] = storage
    current["kit_uses"] = _append_missing_pairs(current["kit_uses"], DEFAULTS["kit_uses"])
    current["project_types"] = _append_missing_pairs(current["project_types"], DEFAULTS["project_types"])
    current["workflow_types"] = _append_missing_pairs(current["workflow_types"], DEFAULTS["workflow_types"])
    templates = [dict(item) for item in current.get("material_templates") or []]
    codes = {item["code"].lower() for item in templates}
    for item in DEFAULTS["material_templates"]:
        if item["code"].lower() in codes:
            continue
        templates.append(dict(item))
        codes.add(item["code"].lower())
    current["material_templates"] = templates
    OPTIONS_PATH.write_text(json.dumps(current, ensure_ascii=False, indent=2), encoding="utf-8")
    return current


def apply_options(connection, payload):
    old = load_options()
    new = {
        "reagent_categories": _clean_pairs(payload.get("reagent_categories"), "试剂分类"),
        "storage_conditions": _clean_strings(payload.get("storage_conditions"), "保存条件"),
        "kit_uses": _clean_pairs(normalize_uses(payload.get("kit_uses")), "实验用途"),
        "project_types": _clean_pairs(normalize_pairs(payload.get("project_types"), KNOWN_PROJECT_IDS), "项目类型"),
        "workflow_types": _clean_pairs(payload.get("workflow_types"), "实验流程类型"),
        "quantity_units": _clean_strings(payload.get("quantity_units"), "数量单位"),
        "material_templates": _clean_templates(payload.get("material_templates")),
    }
    if "qpcr" not in {item["id"] for item in new["workflow_types"]}:
        raise ValueError("qPCR 这项流程类型需要保留")
    old_flows = {item["id"] for item in old["workflow_types"]}
    new_flows = {item["id"] for item in new["workflow_types"]}
    record_table = connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='records'"
    ).fetchone()
    for item_id in old_flows - new_flows:
        used = connection.execute("SELECT COUNT(*) AS n FROM workflows WHERE kind=?", (item_id,)).fetchone()["n"]
        used_records = 0
        if record_table:
            used_records = connection.execute(
                "SELECT COUNT(*) AS n FROM records WHERE kind=? AND COALESCE(deleted_at, '')=''",
                (item_id,),
            ).fetchone()["n"]
        if used or used_records:
            label = next(item["label"] for item in old["workflow_types"] if item["id"] == item_id)
            detail = []
            if used:
                detail.append(f"{used} 个流程")
            if used_records:
                detail.append(f"{used_records} 条通用记录")
            raise ValueError(f"还有{'、'.join(detail)}使用「{label}」，不能删除这个流程类型")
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

    _sync_use_labels(connection, old["kit_uses"], new["kit_uses"])
    _sync_project_types(connection, old["project_types"], new["project_types"])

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
