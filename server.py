"""实验登记本的本地预览服务。只监听本机，不调用 R，不打开 Excel。"""

from __future__ import annotations

import base64
import csv
import io
import json
import math
import zipfile
import mimetypes
import os
import re
import sqlite3
from contextlib import closing
import threading
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer as _ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

import analysis_xlsx
import assay_service
import assay_templates
import bottle_ledger
import ledger_quick
import calc
import sop_service
import storage_service
import workspace_service
import field_service
import bench_tools
import record_drafts
import catalog_search
import export_settings
import options_store
import pdf_export
import qpcr_import
import reagent_schema
import release_update

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
DATA = ROOT / "data"
DB_PATH = DATA / "lab.sqlite"
LOCK = threading.Lock()

EFFECTS = ("尚未使用", "能用", "不好用", "不能用")
REAGENT_STATUS = ("未开封", "使用中", "快用完", "用完", "已过期", "报废", "借出")
LOT_STATUSES = ("在库", "已用完", "外送检测", "销毁", "丢失")
SOURCE_LEVELS = ("stock", "aliquot", "derived")
RECORD_STATUSES = ("计划中", "进行中", "已完成", "失败需重做")
WORKFLOW_MODULES = {
    "qpcr": {"steps": ["rna", "rt", "qpcr", "analysis"]},
    "elisa": {"steps": ["elisa_plate", "elisa_analysis"]},
    "bca": {"steps": ["bca_extract", "bca_quant"]},
    "wb": {"steps": ["wb_gel", "wb_blot", "wb_quant"]},
    "animal_study": {"steps": ["animal_plan", "animal_series"]},
    "cell_culture": {"steps": ["cell_log"]},
}
CODE_RE = re.compile(r"^[A-Za-z0-9]{1,6}$")


class ThreadingHTTPServer(_ThreadingHTTPServer):
    # A cold WebView loads all the local CSS and JavaScript concurrently.
    request_queue_size = 64


def initial_theme():
    """Use the notebook preference before the first paint, even on a new loopback port."""
    if DB_PATH.is_file():
        try:
            with LOCK, closing(connect()) as connection:
                return workspace_service.get_preferences(connection).get("theme", "graphite")
        except sqlite3.Error:
            pass
    return "graphite"


def now():
    return datetime.now().strftime("%Y-%m-%d %H:%M")


def connect():
    DATA.mkdir(exist_ok=True)
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def rows(connection, sql, args=()):
    return [dict(row) for row in connection.execute(sql, args).fetchall()]


def one(connection, sql, args=()):
    row = connection.execute(sql, args).fetchone()
    return dict(row) if row else None


def table_names(connection):
    return {row["name"] for row in rows(connection, "SELECT name FROM sqlite_master WHERE type='table'")}


def map_storage(text):
    token = str(text or "").replace(" ", "").replace("°", "").replace("º", "").upper()
    if "-80" in token:
        return "-80℃"
    if "-20" in token:
        return "-20℃"
    if token.startswith("4") or "4C" in token or "4℃" in str(text or ""):
        return "4℃"
    return "常温"


def schema(connection):
    connection.executescript(
        """
        CREATE TABLE IF NOT EXISTS reagents (
            id INTEGER PRIMARY KEY,
            category TEXT NOT NULL,
            name TEXT NOT NULL,
            brand TEXT DEFAULT '',
            catalog_no TEXT DEFAULT '',
            lot TEXT DEFAULT '',
            storage TEXT DEFAULT '常温',
            arrival_date TEXT DEFAULT '',
            open_date TEXT DEFAULT '',
            location TEXT DEFAULT '',
            status TEXT DEFAULT '未开封',
            quantity_note TEXT DEFAULT '',
            effect TEXT DEFAULT '尚未使用',
            effect_note TEXT DEFAULT '',
            kit_for TEXT DEFAULT '',
            uses TEXT DEFAULT '',
            extra_json TEXT DEFAULT '{}',
            expiry_date TEXT DEFAULT '',
            open_shelf_days INTEGER,
            supplier TEXT DEFAULT '',
            price TEXT DEFAULT '',
            purchaser TEXT DEFAULT '',
            owner TEXT DEFAULT '',
            stock_qty REAL,
            stock_unit TEXT DEFAULT '',
            min_qty REAL,
            cas_no TEXT DEFAULT '',
            hazard TEXT DEFAULT '',
            attachments TEXT DEFAULT '[]',
            light_protect INTEGER DEFAULT 0,
            deleted_at TEXT DEFAULT '',
            gene TEXT DEFAULT '',
            seq_f TEXT DEFAULT '',
            seq_r TEXT DEFAULT '',
            product_bp TEXT DEFAULT '',
            primer_source TEXT DEFAULT '',
            purification TEXT DEFAULT '',
            conc_note TEXT DEFAULT '',
            target TEXT DEFAULT '',
            clone_id TEXT DEFAULT '',
            host TEXT DEFAULT '',
            spec_note TEXT DEFAULT '',
            extra_info TEXT DEFAULT '',
            is_demo INTEGER DEFAULT 0,
            created_at TEXT DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS projects (
            id INTEGER PRIMARY KEY,
            title TEXT NOT NULL,
            project_type TEXT NOT NULL,
            note TEXT DEFAULT '',
            is_demo INTEGER DEFAULT 0,
            created_at TEXT DEFAULT '',
            deleted_at TEXT DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS groups (
            id INTEGER PRIMARY KEY,
            project_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            code TEXT DEFAULT '',
            sort_order INTEGER DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS material_types (
            id INTEGER PRIMARY KEY,
            project_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            code TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS samples (
            id INTEGER PRIMARY KEY,
            project_id INTEGER NOT NULL,
            group_id INTEGER,
            code TEXT NOT NULL,
            received_date TEXT DEFAULT '',
            note TEXT DEFAULT '',
            subject_id TEXT DEFAULT '',
            sex TEXT DEFAULT '',
            birth_or_age TEXT DEFAULT '',
            weight TEXT DEFAULT '',
            timepoint TEXT DEFAULT '',
            batch TEXT DEFAULT '',
            status TEXT DEFAULT '在库',
            status_date TEXT DEFAULT '',
            status_note TEXT DEFAULT '',
            attrs_json TEXT DEFAULT '{}'
        );
        CREATE TABLE IF NOT EXISTS lots (
            id INTEGER PRIMARY KEY,
            project_id INTEGER NOT NULL,
            workflow_id INTEGER,
            sample_id INTEGER NOT NULL,
            material_type_id INTEGER,
            parent_lot_id INTEGER,
            level TEXT NOT NULL,
            lot_code TEXT NOT NULL,
            volume_ul REAL DEFAULT 0,
            remaining_ul REAL DEFAULT 0,
            unit TEXT DEFAULT 'μL',
            concentration REAL,
            location TEXT DEFAULT '',
            status TEXT DEFAULT '在库',
            status_note TEXT DEFAULT '',
            received_date TEXT DEFAULT '',
            source_run_id INTEGER,
            note TEXT DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS workflows (
            id INTEGER PRIMARY KEY,
            project_id INTEGER NOT NULL,
            kind TEXT NOT NULL,
            name TEXT NOT NULL,
            created_at TEXT DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS runs (
            id INTEGER PRIMARY KEY,
            workflow_id INTEGER NOT NULL,
            step TEXT NOT NULL,
            run_date TEXT DEFAULT '',
            title TEXT DEFAULT '',
            note TEXT DEFAULT '',
            status TEXT DEFAULT '已完成',
            reagent_id INTEGER,
            volume_ul REAL,
            mass_ug REAL,
            extra_reactions INTEGER,
            orientation TEXT,
            replicates INTEGER,
            extra_wells INTEGER,
            sybr_reagent_id INTEGER,
            block_order TEXT DEFAULT 'dilution',
            calc_json TEXT DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS run_inputs (
            id INTEGER PRIMARY KEY,
            run_id INTEGER NOT NULL,
            lot_id INTEGER NOT NULL,
            volume_used_ul REAL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS plate_wells (
            id INTEGER PRIMARY KEY,
            run_id INTEGER NOT NULL,
            row_letter TEXT NOT NULL,
            col_num INTEGER NOT NULL,
            lot_id INTEGER,
            sample_id INTEGER,
            label TEXT DEFAULT '',
            gene TEXT DEFAULT '',
            primer_id INTEGER,
            dilution TEXT DEFAULT '',
            rep INTEGER,
            role TEXT DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS reagent_usage (
            id INTEGER PRIMARY KEY,
            reagent_id INTEGER NOT NULL,
            run_id INTEGER,
            record_id INTEGER,
            amount REAL,
            unit TEXT DEFAULT '',
            used_at TEXT DEFAULT '',
            note TEXT DEFAULT '',
            stock_delta REAL,
            applied INTEGER DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS records (
            id INTEGER PRIMARY KEY,
            project_id INTEGER NOT NULL,
            kind TEXT NOT NULL,
            title TEXT DEFAULT '',
            record_date TEXT DEFAULT '',
            status TEXT DEFAULT '计划中',
            objective TEXT DEFAULT '',
            protocol TEXT DEFAULT '',
            steps_json TEXT DEFAULT '[]',
            results TEXT DEFAULT '',
            results_table_json TEXT DEFAULT '{}',
            conclusion TEXT DEFAULT '',
            attachments TEXT DEFAULT '[]',
            tags TEXT DEFAULT '',
            created_at TEXT DEFAULT '',
            updated_at TEXT DEFAULT '',
            deleted_at TEXT DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS record_inputs (
            id INTEGER PRIMARY KEY,
            record_id INTEGER NOT NULL,
            lot_id INTEGER NOT NULL,
            amount REAL DEFAULT 0,
            unit TEXT DEFAULT '',
            applied INTEGER DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS trash (
            id INTEGER PRIMARY KEY,
            entity TEXT NOT NULL,
            entity_id INTEGER,
            payload_json TEXT NOT NULL,
            deleted_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS audit_log (
            id INTEGER PRIMARY KEY,
            at TEXT NOT NULL,
            actor TEXT DEFAULT '',
            entity TEXT NOT NULL,
            entity_id INTEGER,
            action TEXT NOT NULL,
            diff_json TEXT DEFAULT ''
        );
        """
    )


def init_db():
    with LOCK, closing(connect()) as connection, connection:
        if migration_pending(connection) and backup_allowed():
            backup_into(connection, backup_folder())
        names = table_names(connection)
        if "projects" not in names:
            kept = []
            if "reagents" in names:
                columns = {row["name"] for row in rows(connection, "PRAGMA table_info(reagents)")}
                if "kit_for" not in columns:
                    kept = rows(connection, "SELECT * FROM reagents WHERE COALESCE(is_demo, 0)=0")
            for name in (
                "plate_results", "plate_wells", "run_inputs", "runs", "workflows", "lots",
                "samples", "material_types", "groups", "projects", "rt_tubes", "rt_runs",
                "rna_tubes", "extractions", "series", "reagents",
            ):
                connection.execute(f"DROP TABLE IF EXISTS {name}")
            schema(connection)
            for item in kept:
                category, kit_for = migrate_category(item.get("category") or "")
                write_reagent(connection, {
                    "category": category,
                    "name": item.get("name") or "未命名试剂",
                    "brand": item.get("brand") or "",
                    "catalog_no": item.get("catalog_no") or "",
                    "lot": item.get("lot") or "",
                    "storage": map_storage(item.get("storage")),
                    "arrival_date": item.get("arrival_date") or "",
                    "open_date": item.get("open_date") or "",
                    "location": item.get("location") or "",
                    "status": item.get("status") if item.get("status") in REAGENT_STATUS else "未开封",
                    "quantity_note": item.get("quantity_note") or "",
                    "effect": item.get("effect") if item.get("effect") in EFFECTS else "尚未使用",
                    "effect_note": item.get("effect_note") or "",
                    "kit_for": kit_for,
                    "gene": item.get("gene") or "",
                    "seq_f": item.get("seq_f") or "",
                    "seq_r": item.get("seq_r") or "",
                    "product_bp": item.get("product_bp") or "",
                    "primer_source": item.get("primer_source") or "",
                    "purification": "",
                    "conc_note": "",
                    "target": "",
                    "clone_id": "",
                    "host": "",
                    "spec_note": "",
                    "extra_info": item.get("extra_info") or "",
                })
            ensure_reagent_columns(connection)
            ensure_sample_columns(connection)
            ensure_lot_columns(connection)
            ensure_usage_columns(connection)
            ensure_project_columns(connection)
            migrate_reagent_uses(connection)
            bottle_ledger.ensure(connection)
            storage_service.ensure(connection)
            sop_service.ensure(connection)
            workspace_service.ensure(connection)
            purge_expired(connection)
        else:
            schema(connection)
            ensure_lot_unit(connection)
            ensure_block_order(connection)
            ensure_well_role(connection)
            ensure_reagent_columns(connection)
            ensure_sample_columns(connection)
            ensure_lot_columns(connection)
            ensure_usage_columns(connection)
            ensure_project_columns(connection)
            migrate_reagent_uses(connection)
            bottle_ledger.ensure(connection)
            storage_service.ensure(connection)
            sop_service.ensure(connection)
            workspace_service.ensure(connection)
            purge_expired(connection)
        connection.commit()


def migrate_category(old):
    if old == "引物":
        return "引物", ""
    if old in {"逆转录", "qPCR", "RNA提取"}:
        return "试剂盒", old
    return "一般试剂", ""


def text(value):
    return str(value or "").strip()


def ensure_column(connection, table, column, definition):
    if table not in table_names(connection):
        return False
    columns = {row["name"] for row in rows(connection, f"PRAGMA table_info({table})")}
    if column in columns:
        return False
    connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
    return True


REAGENT_EXTRA_COLUMNS = (
    ("uses", "TEXT DEFAULT ''"),
    ("extra_json", "TEXT DEFAULT '{}'"),
    ("expiry_date", "TEXT DEFAULT ''"),
    ("open_shelf_days", "INTEGER"),
    ("supplier", "TEXT DEFAULT ''"),
    ("price", "TEXT DEFAULT ''"),
    ("purchaser", "TEXT DEFAULT ''"),
    ("owner", "TEXT DEFAULT ''"),
    ("stock_qty", "REAL"),
    ("stock_unit", "TEXT DEFAULT ''"),
    ("min_qty", "REAL"),
    ("cas_no", "TEXT DEFAULT ''"),
    ("hazard", "TEXT DEFAULT ''"),
    ("attachments", "TEXT DEFAULT '[]'"),
    ("light_protect", "INTEGER DEFAULT 0"),
    ("deleted_at", "TEXT DEFAULT ''"),
)


SAMPLE_EXTRA_COLUMNS = (
    ("subject_id", "TEXT DEFAULT ''"),
    ("sex", "TEXT DEFAULT ''"),
    ("birth_or_age", "TEXT DEFAULT ''"),
    ("weight", "TEXT DEFAULT ''"),
    ("timepoint", "TEXT DEFAULT ''"),
    ("batch", "TEXT DEFAULT ''"),
    ("status", "TEXT DEFAULT '在库'"),
    ("status_date", "TEXT DEFAULT ''"),
    ("status_note", "TEXT DEFAULT ''"),
    ("attrs_json", "TEXT DEFAULT '{}'"),
)


def ensure_sample_columns(connection):
    for column, definition in SAMPLE_EXTRA_COLUMNS:
        ensure_column(connection, "samples", column, definition)


def ensure_lot_columns(connection):
    ensure_column(connection, "lots", "status_note", "TEXT DEFAULT ''")


def ensure_usage_columns(connection):
    ensure_column(connection, "reagent_usage", "applied", "INTEGER DEFAULT 1")


def ensure_project_columns(connection):
    ensure_column(connection, "projects", "deleted_at", "TEXT DEFAULT ''")


def ensure_reagent_columns(connection):
    for column, definition in REAGENT_EXTRA_COLUMNS:
        ensure_column(connection, "reagents", column, definition)


def migrate_reagent_uses(connection):
    ensure_column(connection, "reagents", "uses", "TEXT DEFAULT ''")
    options = options_store.load_options()
    label_to_id = {item["label"]: item["id"] for item in options.get("kit_uses") or []}
    pending = rows(connection, "SELECT id, kit_for, uses FROM reagents WHERE uses IS NULL OR uses=''")
    for item in pending:
        kit_for = item.get("kit_for") or ""
        if not kit_for:
            payload = "[]"
        else:
            use_id = label_to_id.get(kit_for) or options_store.stable_custom_id(kit_for)
            payload = json.dumps([use_id], ensure_ascii=False)
        connection.execute("UPDATE reagents SET uses=? WHERE id=?", (payload, item["id"]))


def _json_object(value):
    if isinstance(value, dict):
        return value
    if not value:
        return {}
    try:
        parsed = json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def public_reagent(item):
    row = dict(item)
    row["uses"] = options_store.parse_uses_value(row.get("uses"))
    row["extra"] = _json_object(row.get("extra_json"))
    row["attachments"] = options_store.parse_uses_value(row.get("attachments"))
    row["sop_snapshot"] = load_json_value(row.get("sop_snapshot_json"), {})
    row["light_protect"] = 1 if row.get("light_protect") else 0
    return row


def reagent_is_expired(item, on_date=None):
    expiry = str(item.get("expiry_date") or "")[:10]
    if len(expiry) < 10:
        return False
    day = on_date.strftime("%Y-%m-%d") if hasattr(on_date, "strftime") else (on_date or datetime.now().strftime("%Y-%m-%d"))
    return expiry < str(day)[:10]


def _as_date(value):
    token = str(value or "")[:10]
    if len(token) < 10:
        return None
    try:
        return datetime.strptime(token, "%Y-%m-%d").date()
    except ValueError:
        return None


def reagent_alerts(item, on_date=None):
    """与前端 reagentAlerts 同一套规则。返回 expiring/expired/low/opened。"""
    day = on_date if hasattr(on_date, "year") else datetime.now().date()
    flags = []
    expiry = _as_date(item.get("expiry_date"))
    if expiry is not None:
        if expiry < day:
            flags.append("expired")
        elif expiry <= day.fromordinal(day.toordinal() + 30):
            flags.append("expiring")
    stock = item.get("stock_qty")
    minimum = item.get("min_qty")
    if stock not in (None, "") and minimum not in (None, ""):
        try:
            if float(stock) < float(minimum):
                flags.append("low")
        except (TypeError, ValueError):
            pass
    opened = _as_date(item.get("open_date"))
    shelf = item.get("open_shelf_days")
    if opened is not None and shelf not in (None, ""):
        try:
            if opened.toordinal() + int(shelf) < day.toordinal():
                flags.append("opened")
        except (TypeError, ValueError):
            pass
    return flags


def reagent_matches_query(item, query):
    needle = str(query or "").strip().lower()
    if not needle:
        return True
    haystack = " ".join(str(item.get(key) or "") for key in (
        "name", "catalog_no", "lot", "gene", "target", "cas_no", "location",
    )).lower()
    return needle in haystack


def optional_number(value, label, integer=False):
    if value in (None, ""):
        return None
    try:
        number = int(value) if integer else float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label}要是数字") from exc
    if isinstance(number, float) and not math.isfinite(number):
        raise ValueError(f"{label}要是数字")
    if number < 0:
        raise ValueError(f"{label}不能为负")
    return number


def _use_ids_from_body(body, options):
    catalog = {item["id"]: item["label"] for item in options.get("kit_uses") or []}
    label_to_id = {item["label"]: item["id"] for item in options.get("kit_uses") or []}
    raw = body.get("uses")
    tokens = []
    if isinstance(raw, list):
        tokens = [text(item) for item in raw if text(item)]
    elif isinstance(raw, str) and raw.strip():
        parsed = options_store.parse_uses_value(raw)
        tokens = parsed or [raw.strip()]
    if not tokens and text(body.get("kit_for")):
        tokens = [text(body.get("kit_for"))]
    cleaned = []
    for token in tokens:
        if token in catalog:
            item_id = token
        elif token in label_to_id:
            item_id = label_to_id[token]
        else:
            raise ValueError("选择实验用途")
        if item_id not in cleaned:
            cleaned.append(item_id)
    return cleaned, catalog


def reagent_fields(body):
    options = options_store.load_options()
    category = text(body.get("category"))
    if category not in options_store.labels(options, "reagent_categories"):
        raise ValueError("选择试剂分类")
    storage = text(body.get("storage"))
    if storage not in options_store.labels(options, "storage_conditions"):
        raise ValueError("选择保存条件")
    name = text(body.get("name"))
    if not name:
        raise ValueError("填写名称")
    status = body.get("status") or "未开封"
    effect = body.get("effect") or "尚未使用"
    if status not in REAGENT_STATUS or effect not in EFFECTS:
        raise ValueError("状态或使用效果无效")
    kind = options_store.category_id(options, category)
    use_ids, catalog = _use_ids_from_body(body, options)
    kit_for = catalog[use_ids[0]] if use_ids else ""
    stock_unit = text(body.get("stock_unit"))
    if stock_unit and stock_unit not in options_store.labels(options, "quantity_units"):
        raise ValueError("选择库存单位")
    specific = {column: "" for column in reagent_schema.SPECIFIC_COLUMNS}
    extra = {}
    for field in reagent_schema.fields_for(kind):
        value = text(body.get(field["name"]))
        if field["name"] in {"seq_f", "seq_r"}:
            value = value.upper()
        if field.get("store") == "extra":
            extra[field["name"]] = value
        else:
            specific[field["name"]] = value
    attachments = body.get("attachments") if isinstance(body.get("attachments"), list) else []
    attachment_paths = []
    for item in attachments:
        path = text(item)
        if path and path not in attachment_paths:
            attachment_paths.append(path)
        if len(attachment_paths) > 40:
            raise ValueError("附件路径太多")
    return {
        "category": category,
        "name": name,
        "brand": text(body.get("brand")),
        "catalog_no": text(body.get("catalog_no")),
        "lot": text(body.get("lot")),
        "storage": storage,
        "arrival_date": text(body.get("arrival_date")),
        "open_date": text(body.get("open_date")),
        "expiry_date": text(body.get("expiry_date")),
        "open_shelf_days": optional_number(body.get("open_shelf_days"), "开封后有效天数", integer=True),
        "location": text(body.get("location")),
        "supplier": text(body.get("supplier")),
        "price": text(body.get("price")),
        "purchaser": text(body.get("purchaser")),
        "owner": text(body.get("owner")),
        "stock_qty": optional_number(body.get("stock_qty"), "库存"),
        "stock_unit": stock_unit,
        "min_qty": optional_number(body.get("min_qty"), "最低库存"),
        "cas_no": text(body.get("cas_no")),
        "hazard": text(body.get("hazard")),
        "attachments": json.dumps(attachment_paths, ensure_ascii=False),
        "light_protect": 1 if body.get("light_protect") in (1, True, "1", "true", "on") else 0,
        "status": status,
        "quantity_note": text(body.get("quantity_note")),
        "effect": effect,
        "effect_note": text(body.get("effect_note")),
        "kit_for": kit_for,
        "uses": json.dumps(use_ids, ensure_ascii=False),
        "extra_json": json.dumps(extra, ensure_ascii=False),
        **specific,
        "extra_info": text(body.get("extra_info")),
    }


def audit(connection, entity, entity_id, action, before=None, after=None):
    if "audit_log" not in table_names(connection):
        return
    connection.execute(
        "INSERT INTO audit_log (at, actor, entity, entity_id, action, diff_json) VALUES (?,?,?,?,?,?)",
        (now(), "", entity, entity_id, action, json.dumps({"before": before, "after": after}, ensure_ascii=False, default=str)),
    )


def trash_put(connection, entity, entity_id, payload):
    if "trash" not in table_names(connection):
        return None
    cursor = connection.execute(
        "INSERT INTO trash (entity, entity_id, payload_json, deleted_at) VALUES (?,?,?,?)",
        (entity, entity_id, json.dumps(payload, ensure_ascii=False, default=str), now()),
    )
    return cursor.lastrowid


def migration_pending(connection):
    names = table_names(connection)
    if "projects" not in names:
        return False
    if any(table not in names for table in ("records", "record_inputs", "reagent_usage", "trash", "audit_log")):
        return True
    expected = {
        "reagents": ("uses", "extra_json", "expiry_date", "deleted_at", "stock_qty"),
        "samples": ("subject_id", "attrs_json", "status"),
        "lots": ("status_note", "unit"),
        "projects": ("deleted_at",),
        "reagent_usage": ("applied", "stock_delta"),
    }
    for table, columns in expected.items():
        if table not in names:
            return True
        have = {row["name"] for row in rows(connection, f"PRAGMA table_info({table})")}
        if any(column not in have for column in columns):
            return True
    if bottle_ledger.pending(connection) or storage_service.pending(connection) or sop_service.pending(connection) or workspace_service.pending(connection):
        return True
    return False


def backup_allowed():
    try:
        return DB_PATH.name == "lab.sqlite" and export_settings.DATA.resolve() == DATA.resolve()
    except OSError:
        return False


def backup_folder():
    directory = export_settings.status().get("directory") or str(DATA.parent / "导出")
    folder = Path(directory) / "备份"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def backup_into(connection, folder):
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    sqlite_path = folder / f"lab-{stamp}.sqlite"
    suffix = 2
    while sqlite_path.exists():
        sqlite_path = folder / f"lab-{stamp}-{suffix}.sqlite"
        suffix += 1
    target = sqlite3.connect(sqlite_path)
    try:
        connection.backup(target)
    finally:
        target.close()
    zip_path = sqlite_path.with_suffix(".zip")
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.write(sqlite_path, sqlite_path.name)
        if options_store.OPTIONS_PATH.is_file():
            archive.write(options_store.OPTIONS_PATH, "options.json")
    return {"sqlite": str(sqlite_path), "zip": str(zip_path), "folder": str(folder)}


def backup_now():
    with LOCK, closing(connect()) as connection:
        return backup_into(connection, backup_folder())


def restore_backup(raw):
    source = Path(text(raw))
    if not source.is_file():
        raise ValueError("找不到备份文件")
    backup_now()
    sqlite_path = source
    options_bytes = None
    extracted = None
    if source.suffix.lower() == ".zip":
        with zipfile.ZipFile(source) as archive:
            sqlite_name = next((name for name in archive.namelist() if name.endswith(".sqlite")), None)
            if not sqlite_name:
                raise ValueError("压缩包里没有数据库文件")
            extracted = DATA / "_restore_incoming.sqlite"
            extracted.write_bytes(archive.read(sqlite_name))
            sqlite_path = extracted
            if "options.json" in archive.namelist():
                options_bytes = archive.read("options.json")
    with LOCK:
        incoming = sqlite3.connect(sqlite_path)
        dest = connect()
        try:
            incoming.backup(dest)
            dest.commit()
        finally:
            dest.close()
            incoming.close()
        if options_bytes is not None:
            options_store.OPTIONS_PATH.write_bytes(options_bytes)
    if extracted and extracted.exists():
        extracted.unlink()
    init_db()
    return {"ok": True}


def purge_expired(connection):
    if "trash" not in table_names(connection):
        return
    cutoff = (datetime.now() - timedelta(days=30)).strftime("%Y-%m-%d %H:%M")
    connection.execute("DELETE FROM trash WHERE deleted_at < ?", (cutoff,))
    reagent_columns = {row["name"] for row in rows(connection, "PRAGMA table_info(reagents)")}
    if "deleted_at" in reagent_columns:
        connection.execute("DELETE FROM reagents WHERE COALESCE(deleted_at, '') != '' AND deleted_at < ?", (cutoff,))
    project_columns = {row["name"] for row in rows(connection, "PRAGMA table_info(projects)")} if "projects" in table_names(connection) else set()
    if "deleted_at" in project_columns:
        for project in rows(connection, "SELECT id FROM projects WHERE COALESCE(deleted_at, '') != '' AND deleted_at < ?", (cutoff,)):
            delete_project(connection, project["id"], keep_trash=False)
    if "records" in table_names(connection):
        for record in rows(connection, "SELECT id FROM records WHERE COALESCE(deleted_at, '') != '' AND deleted_at < ?", (cutoff,)):
            connection.execute("DELETE FROM record_inputs WHERE record_id=?", (record["id"],))
            connection.execute("DELETE FROM reagent_usage WHERE record_id=?", (record["id"],))
            connection.execute("DELETE FROM records WHERE id=?", (record["id"],))


def list_trash(connection):
    items = rows(connection, "SELECT * FROM trash ORDER BY id DESC LIMIT 200")
    for item in items:
        try:
            payload = json.loads(item.get("payload_json") or "{}")
        except json.JSONDecodeError:
            payload = {}
        if isinstance(payload, dict):
            summary = payload.get("name") or payload.get("title") or (payload.get("project") or {}).get("title") or (payload.get("run") or {}).get("title") or item["entity"]
        else:
            summary = item["entity"]
        item["summary"] = summary
        item["restorable"] = item["entity"] in {"reagent", "project", "record", "sop"}
        item.pop("payload_json", None)
    return items


def restore_trash(connection, trash_id):
    item = one(connection, "SELECT * FROM trash WHERE id=?", (trash_id,))
    if not item:
        raise ValueError("回收站里没有这一条")
    entity_id = item["entity_id"]
    if item["entity"] == "reagent":
        connection.execute("UPDATE reagents SET deleted_at='' WHERE id=?", (entity_id,))
    elif item["entity"] == "project":
        connection.execute("UPDATE projects SET deleted_at='' WHERE id=?", (entity_id,))
    elif item["entity"] == "record":
        connection.execute("UPDATE records SET deleted_at='', updated_at=? WHERE id=?", (now(), entity_id))
        restore_record_effects(connection, entity_id)
    elif item["entity"] == "sop":
        connection.execute("UPDATE sops SET deleted_at='' WHERE id=?", (entity_id,))
    else:
        raise ValueError("这种删除只能查看，不能恢复")
    connection.execute("DELETE FROM trash WHERE id=?", (trash_id,))
    audit(connection, item["entity"], entity_id, "restore", None, {"trash_id": trash_id})
    return {"ok": True}


def soft_delete_reagent(connection, reagent_id):
    item = one(connection, "SELECT * FROM reagents WHERE id=?", (reagent_id,))
    if not item or item.get("deleted_at"):
        raise ValueError("找不到这支试剂")
    public = public_reagent(item)
    trash_put(connection, "reagent", reagent_id, {"name": public.get("name"), "category": public.get("category")})
    connection.execute("UPDATE reagents SET deleted_at=? WHERE id=?", (now(), reagent_id))
    audit(connection, "reagent", reagent_id, "delete", public, None)


def soft_delete_project(connection, project_id):
    project = one(connection, "SELECT * FROM projects WHERE id=?", (project_id,))
    if not project or project.get("deleted_at"):
        raise ValueError("找不到这个实验项目")
    trash_put(connection, "project", project_id, {"title": project.get("title"), "project_type": project.get("project_type")})
    qpcr_import.clear_project(connection, project_id)
    bench_tools.clear_project(connection, project_id)
    record_drafts.clear_project(connection, project_id)
    connection.execute("UPDATE projects SET deleted_at=? WHERE id=?", (now(), project_id))
    audit(connection, "project", project_id, "delete", {"title": project.get("title")}, None)


def write_reagent(connection, fields, reagent_id=None, is_demo=0):
    before = one(connection, "SELECT * FROM reagents WHERE id=?", (reagent_id,)) if reagent_id else None
    if reagent_id is None:
        columns = list(fields) + ["is_demo", "created_at"]
        values = list(fields.values()) + [is_demo, now()]
        marks = ",".join("?" for _ in values)
        cursor = connection.execute(
            f"INSERT INTO reagents ({','.join(columns)}) VALUES ({marks})",
            values,
        )
        created = cursor.lastrowid
        audit(connection, "reagent", created, "create", None, fields)
        return created
    assignments = ",".join(f"{key}=?" for key in fields)
    connection.execute(
        f"UPDATE reagents SET {assignments} WHERE id=?",
        [*fields.values(), reagent_id],
    )
    audit(connection, "reagent", reagent_id, "update", dict(before) if before else None, fields)
    return reagent_id


def as_float(value, label):
    if value in (None, ""):
        raise ValueError(f"填写{label}")
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label}要是数字") from exc
    if number < 0:
        raise ValueError(f"{label}不能为负")
    return number


VOLUME_TO_UL = {"μL": 1.0, "uL": 1.0, "ul": 1.0, "mL": 1000.0, "ml": 1000.0}


def ensure_well_role(connection):
    if "plate_wells" not in table_names(connection):
        return
    columns = {row["name"] for row in rows(connection, "PRAGMA table_info(plate_wells)")}
    if "role" not in columns:
        connection.execute("ALTER TABLE plate_wells ADD COLUMN role TEXT DEFAULT ''")


def ensure_block_order(connection):
    if "runs" not in table_names(connection):
        return
    columns = {row["name"] for row in rows(connection, "PRAGMA table_info(runs)")}
    if "block_order" not in columns:
        connection.execute("ALTER TABLE runs ADD COLUMN block_order TEXT DEFAULT 'dilution'")


def ensure_lot_unit(connection):
    if "lots" not in table_names(connection):
        return
    columns = {row["name"] for row in rows(connection, "PRAGMA table_info(lots)")}
    if "unit" not in columns:
        connection.execute("ALTER TABLE lots ADD COLUMN unit TEXT DEFAULT 'μL'")
    connection.execute("UPDATE lots SET unit='μL' WHERE unit IS NULL OR unit=''")


def canonical_unit(unit):
    token = text(unit)
    if token in {"μL", "uL", "ul"}:
        return "μL"
    if token in {"mL", "ml"}:
        return "mL"
    if token in {"g", "克"}:
        return "g"
    if token == "份":
        return "份"
    if token:
        return token
    raise ValueError("选择数量单位")


def store_quantity(value, unit):
    number = as_float(value, "数量")
    if number <= 0:
        raise ValueError("数量要大于 0")
    given = canonical_unit(unit)
    if given not in options_store.labels(options_store.load_options(), "quantity_units"):
        raise ValueError("选择数量单位")
    if given in {"μL", "mL"}:
        return number * VOLUME_TO_UL[given], "μL"
    return number, given


def amount_in_lot_unit(value, unit, lot):
    number = as_float(value, "数量")
    if number <= 0:
        raise ValueError("数量要大于 0")
    given = canonical_unit(unit or lot.get("unit") or "μL")
    stored = lot.get("unit") or "μL"
    if given == stored:
        return number
    if given in VOLUME_TO_UL and stored in VOLUME_TO_UL:
        return number * VOLUME_TO_UL[given] / VOLUME_TO_UL[stored]
    raise ValueError(f"{lot['lot_code']} 的单位是 {stored}")


def to_ul(value, unit):
    amount, stored = store_quantity(value, unit or "μL")
    if stored != "μL":
        raise ValueError("这里的体积用 μL 或 mL")
    return amount


def unique_code(existing, base):
    if base not in existing:
        return base
    number = 2
    while f"{base}-{number}" in existing:
        number += 1
    return f"{base}-{number}"


def codes_in(connection, project_id):
    return {row["lot_code"] for row in rows(connection, "SELECT lot_code FROM lots WHERE project_id=?", (project_id,))}


def convertible_stock_delta(amount, unit, stock_unit):
    if amount in (None, "") or not stock_unit:
        return None
    try:
        given = canonical_unit(unit or stock_unit)
        stored = canonical_unit(stock_unit)
        number = float(amount)
    except (TypeError, ValueError):
        return None
    if number < 0:
        return None
    if given == stored:
        return number
    if given in VOLUME_TO_UL and stored in VOLUME_TO_UL:
        return number * VOLUME_TO_UL[given] / VOLUME_TO_UL[stored]
    return None


def clear_reagent_uses(connection, run_id=None, record_id=None):
    if "reagent_usage" not in table_names(connection):
        return
    if run_id is not None:
        usages = rows(connection, "SELECT * FROM reagent_usage WHERE run_id=?", (run_id,))
    elif record_id is not None:
        usages = rows(connection, "SELECT * FROM reagent_usage WHERE record_id=?", (record_id,))
    else:
        return
    for usage in usages:
        bottle_ledger.refund_usage(connection, usage)
        connection.execute("DELETE FROM reagent_usage WHERE id=?", (usage["id"],))


def reagent_use_entries(body, id_key, amount_key, unit_key):
    reagent_id = body.get(id_key) or None
    amount = body.get(amount_key)
    if not reagent_id or amount in (None, ""):
        return []
    try:
        reagent_id = int(reagent_id)
    except (TypeError, ValueError) as exc:
        raise ValueError("试剂无效") from exc
    return [{"reagent_id": reagent_id, "amount": amount, "unit": body.get(unit_key) or "μL"}]


def record_reagent_uses(connection, entries, used_at, note, run_id=None, record_id=None):
    clear_reagent_uses(connection, run_id=run_id, record_id=record_id)
    for entry in entries or []:
        reagent_id = entry.get("reagent_id")
        amount = entry.get("amount")
        if not reagent_id or amount in (None, ""):
            continue
        try:
            number = float(amount)
        except (TypeError, ValueError) as exc:
            raise ValueError("用量要是数字") from exc
        if number < 0:
            raise ValueError("用量不能为负")
        if number == 0:
            continue
        reagent = one(connection, "SELECT * FROM reagents WHERE id=?", (reagent_id,))
        if not reagent:
            raise ValueError("找不到这支试剂")
        unit = text(entry.get("unit")) or reagent.get("stock_unit") or "μL"
        delta = None
        bottle_id = None
        if bottle_ledger.has_bottles(connection, reagent_id):
            bottle_id, delta = bottle_ledger.consume(connection, reagent, number, unit, entry.get("bottle_id") or None)
        elif reagent.get("stock_qty") is not None:
            delta = convertible_stock_delta(number, unit, reagent.get("stock_unit"))
            if delta is not None:
                if (reagent["stock_qty"] or 0) - delta < -1e-9:
                    raise ValueError(f"{reagent['name']} 库存只剩 {reagent['stock_qty']} {reagent.get('stock_unit') or ''}，不够扣")
                connection.execute(
                    "UPDATE reagents SET stock_qty=? WHERE id=?",
                    (max(0, (reagent["stock_qty"] or 0) - delta), reagent_id),
                )
        connection.execute(
            """INSERT INTO reagent_usage
               (reagent_id, run_id, record_id, amount, unit, used_at, note, stock_delta, bottle_id)
               VALUES (?,?,?,?,?,?,?,?,?)""",
            (int(reagent_id), run_id, record_id, number, unit, text(used_at), text(note), delta, bottle_id),
        )


def reagent_usage_rows(connection, reagent_id):
    if "reagent_usage" not in table_names(connection):
        return []
    usages = rows(
        connection,
        "SELECT * FROM reagent_usage WHERE reagent_id=? AND COALESCE(applied, 1)=1 ORDER BY used_at DESC, id DESC",
        (reagent_id,),
    )
    titles = {"rna": "RNA提取", "rt": "反转录", "qpcr": "qPCR", "analysis": "分析"}
    has_records = "records" in table_names(connection)
    for usage in usages:
        usage["experiment"] = usage.get("note") or ""
        usage["deducted"] = usage.get("stock_delta") not in (None, 0)
        if usage.get("run_id"):
            run = one(
                connection,
                """SELECT runs.step, runs.title, runs.run_date, workflows.name AS workflow_name
                   FROM runs LEFT JOIN workflows ON workflows.id = runs.workflow_id
                   WHERE runs.id=?""",
                (usage["run_id"],),
            )
            if run:
                label = run["title"] or titles.get(run["step"], run["step"])
                usage["experiment"] = f"{run['workflow_name']} · {label}" if run.get("workflow_name") else label
                usage["used_at"] = usage.get("used_at") or run.get("run_date") or ""
        elif usage.get("record_id") and has_records:
            record = one(connection, "SELECT title, kind, record_date FROM records WHERE id=?", (usage["record_id"],))
            if record:
                usage["experiment"] = record["title"] or record["kind"] or usage["experiment"]
                usage["used_at"] = usage.get("used_at") or record.get("record_date") or ""
    return usages


def adjust_remaining(connection, lot_id, delta):
    lot = one(connection, "SELECT * FROM lots WHERE id=?", (lot_id,))
    if not lot:
        raise ValueError("找不到这条材料")
    remaining = (lot["remaining_ul"] or 0) + delta
    if remaining < -1e-6:
        raise ValueError(f"{lot['lot_code']} 剩余 {lot['remaining_ul']} {lot.get('unit') or 'μL'}，不够扣减")
    remaining = max(0, remaining)
    current = lot.get("status") or "在库"
    if remaining <= 1e-6:
        status = "已用完"
    elif current in {"在库", "已用完", ""}:
        status = "在库"
    else:
        status = current
    connection.execute("UPDATE lots SET remaining_ul=?, status=? WHERE id=?", (remaining, status, lot_id))


def project_payload(connection, project_id):
    project = one(connection, "SELECT * FROM projects WHERE id=?", (project_id,))
    if not project or project.get("deleted_at"):
        raise ValueError("找不到这个实验项目")
    groups = [storage_service.attach_factors(item) for item in rows(connection, "SELECT * FROM groups WHERE project_id=? ORDER BY sort_order, id", (project_id,))]
    material_types = rows(connection, "SELECT * FROM material_types WHERE project_id=? ORDER BY id", (project_id,))
    samples = [
        public_sample(item) for item in rows(
            connection,
            """SELECT samples.*, groups.name AS group_name, groups.code AS group_code
               FROM samples LEFT JOIN groups ON groups.id = samples.group_id
               WHERE samples.project_id=? ORDER BY samples.id""",
            (project_id,),
        )
    ]
    lots = rows(connection, "SELECT * FROM lots WHERE project_id=? ORDER BY id", (project_id,))
    workflows = rows(connection, "SELECT * FROM workflows WHERE project_id=? ORDER BY id", (project_id,))
    for workflow in workflows:
        workflow["runs"] = rows(connection, "SELECT * FROM runs WHERE workflow_id=? ORDER BY id DESC", (workflow["id"],))
        for run in workflow["runs"]:
            run["inputs"] = rows(
                connection,
                """SELECT run_inputs.*, lots.lot_code, lots.level, lots.sample_id, lots.unit
                   FROM run_inputs JOIN lots ON lots.id = run_inputs.lot_id
                   WHERE run_id=? ORDER BY run_inputs.id""",
                (run["id"],),
            )
            run["outputs"] = rows(connection, "SELECT * FROM lots WHERE source_run_id=? ORDER BY id", (run["id"],))
            run["wells"] = rows(
                connection,
                "SELECT * FROM plate_wells WHERE run_id=? ORDER BY row_letter, col_num",
                (run["id"],),
            )
            if workflow["kind"] == "qpcr" and run["step"] in {"qpcr", "analysis"}:
                run["qpcr_revision"] = qpcr_import.revision(run, run["wells"])
            if run["step"] == "qpcr" and run["wells"]:
                run["solutions"] = calc.working_solutions([
                    {
                        "gene": well["gene"],
                        "primer_id": well["primer_id"],
                        "sample_id": well["sample_id"],
                        "label": well["label"],
                        "dilution": well["dilution"],
                        "empty": False,
                    }
                    for well in run["wells"]
                ], run["extra_wells"] or 0)
            if run["calc_json"]:
                run["calc"] = json.loads(run["calc_json"])
            run["reagent_uses"] = rows(connection, "SELECT * FROM reagent_usage WHERE run_id=? ORDER BY id", (run["id"],))
    return {
        "project": project,
        "groups": groups,
        "material_types": material_types,
        "samples": samples,
        "lots": lots,
        "workflows": workflows,
        "records": project_records(connection, project_id),
    }


def project_list(connection):
    items = rows(connection, "SELECT * FROM projects WHERE COALESCE(deleted_at, '')='' ORDER BY id DESC")
    for item in items:
        item["counts"] = {
            "groups": one(connection, "SELECT COUNT(*) AS n FROM groups WHERE project_id=?", (item["id"],))["n"],
            "samples": one(connection, "SELECT COUNT(*) AS n FROM samples WHERE project_id=?", (item["id"],))["n"],
            "workflows": one(connection, "SELECT COUNT(*) AS n FROM workflows WHERE project_id=?", (item["id"],))["n"],
            "records": one(
                connection,
                "SELECT COUNT(*) AS n FROM records WHERE project_id=? AND COALESCE(deleted_at, '')=''",
                (item["id"],),
            )["n"] if "records" in table_names(connection) else 0,
        }
    return items


def output_blocked(connection, lot_id):
    used = one(connection, "SELECT COUNT(*) AS n FROM run_inputs WHERE lot_id=?", (lot_id,))["n"]
    plated = one(connection, "SELECT COUNT(*) AS n FROM plate_wells WHERE lot_id=?", (lot_id,))["n"]
    return used or plated


def clear_run_effects(connection, run_id):
    run = one(connection, "SELECT * FROM runs WHERE id=?", (run_id,))
    if not run:
        raise ValueError("找不到这次实验")
    outputs = rows(connection, "SELECT * FROM lots WHERE source_run_id=?", (run_id,))
    for output in outputs:
        if output_blocked(connection, output["id"]):
            raise ValueError(f"{output['lot_code']} 已经用于后续实验，先改后面的记录")
    for item in rows(connection, "SELECT * FROM run_inputs WHERE run_id=?", (run_id,)):
        adjust_remaining(connection, item["lot_id"], item["volume_used_ul"] or 0)
    for output in outputs:
        connection.execute("DELETE FROM lots WHERE id=?", (output["id"],))
    connection.execute("DELETE FROM plate_wells WHERE run_id=?", (run_id,))
    connection.execute("DELETE FROM run_inputs WHERE run_id=?", (run_id,))
    return run


def delete_run(connection, run_id, keep_trash=True):
    run = one(connection, "SELECT * FROM runs WHERE id=?", (run_id,))
    if keep_trash and run:
        trash_put(connection, "run", run_id, {
            "run": dict(run),
            "inputs": rows(connection, "SELECT * FROM run_inputs WHERE run_id=?", (run_id,)),
            "wells": rows(connection, "SELECT * FROM plate_wells WHERE run_id=?", (run_id,)),
        })
    clear_reagent_uses(connection, run_id=run_id)
    clear_run_effects(connection, run_id)
    connection.execute("DELETE FROM runs WHERE id=?", (run_id,))


def delete_workflow(connection, workflow_id, keep_trash=True):
    workflow = one(connection, "SELECT * FROM workflows WHERE id=?", (workflow_id,))
    qpcr_import.clear(connection, workflow_id)
    bench_tools.clear_plate(connection, workflow_id)
    if keep_trash and workflow:
        trash_put(connection, "workflow", workflow_id, {"name": workflow.get("name"), "kind": workflow.get("kind")})
    run_ids = [row["id"] for row in rows(connection, "SELECT id FROM runs WHERE workflow_id=? ORDER BY id DESC", (workflow_id,))]
    for run_id in run_ids:
        delete_run(connection, run_id, keep_trash=keep_trash)
    connection.execute("DELETE FROM workflows WHERE id=?", (workflow_id,))


def delete_project(connection, project_id, keep_trash=True):
    record_drafts.clear_project(connection, project_id)
    for workflow in rows(connection, "SELECT id FROM workflows WHERE project_id=?", (project_id,)):
        delete_workflow(connection, workflow["id"], keep_trash=keep_trash)
    connection.execute("DELETE FROM lots WHERE project_id=?", (project_id,))
    connection.execute("DELETE FROM samples WHERE project_id=?", (project_id,))
    connection.execute("DELETE FROM material_types WHERE project_id=?", (project_id,))
    connection.execute("DELETE FROM groups WHERE project_id=?", (project_id,))
    connection.execute("DELETE FROM projects WHERE id=?", (project_id,))


def public_sample(item):
    row = dict(item)
    try:
        attrs = json.loads(row.get("attrs_json") or "{}")
    except (TypeError, json.JSONDecodeError):
        attrs = {}
    row["attrs"] = attrs if isinstance(attrs, dict) else {}
    return row


def sample_profile(body):
    attrs = body.get("attrs") if isinstance(body.get("attrs"), dict) else {}
    cleaned = {}
    for key, value in attrs.items():
        name = text(key)
        content = text(value)
        if name and content:
            cleaned[name] = content
    status = text(body.get("status")) or "在库"
    if status not in LOT_STATUSES:
        raise ValueError("样本状态无效")
    return {
        "subject_id": text(body.get("subject_id")),
        "sex": text(body.get("sex")),
        "birth_or_age": text(body.get("birth_or_age")),
        "weight": text(body.get("weight")),
        "timepoint": text(body.get("timepoint")),
        "batch": text(body.get("batch")),
        "status": status,
        "status_date": text(body.get("status_date")),
        "status_note": text(body.get("status_note")),
        "attrs_json": json.dumps(cleaned, ensure_ascii=False),
    }


def write_sample_profile(connection, sample_id, body):
    fields = sample_profile(body)
    assignments = ",".join(f"{key}=?" for key in fields)
    connection.execute(f"UPDATE samples SET {assignments} WHERE id=?", [*fields.values(), sample_id])


def stock_in(connection, project_id, body, *, known_codes=None):
    if not one(connection, "SELECT id FROM projects WHERE id=?", (project_id,)):
        raise ValueError("找不到这个实验项目")
    code = text(body.get("sample_code"))
    if not code or any(char in code for char in " /\\"):
        raise ValueError("样本编号不能空，也不要带空格")
    materials = body.get("materials") or []
    if not materials:
        raise ValueError("至少入库一种材料")
    sample = one(connection, "SELECT * FROM samples WHERE project_id=? AND code=?", (project_id, code))
    if sample is None:
        group_id = body.get("group_id") or None
        if group_id and not one(connection, "SELECT id FROM groups WHERE id=? AND project_id=?", (group_id, project_id)):
            raise ValueError("分组不在这个项目里")
        if not group_id:
            raise ValueError("新样本先选择分组")
        cursor = connection.execute(
            "INSERT INTO samples (project_id, group_id, code, received_date, note) VALUES (?,?,?,?,?)",
            (project_id, group_id, code, text(body.get("received_date")), text(body.get("note"))),
        )
        sample_id = cursor.lastrowid
        write_sample_profile(connection, sample_id, body)
    else:
        sample_id = sample["id"]
        if body.get("apply_profile"):
            write_sample_profile(connection, sample_id, body)
    existing = codes_in(connection, project_id) if known_codes is None else known_codes
    created = []
    for item in materials:
        kind = one(
            connection,
            "SELECT * FROM material_types WHERE id=? AND project_id=?",
            (item.get("material_type_id"), project_id),
        )
        if not kind:
            raise ValueError("材料种类不在这个项目里")
        volume, unit = store_quantity(item.get("volume"), item.get("unit") or "μL")
        lot_code = unique_code(existing, f"{code}{kind['code']}")
        existing.add(lot_code)
        cursor = connection.execute(
            """INSERT INTO lots
               (project_id, sample_id, material_type_id, level, lot_code, volume_ul, remaining_ul, unit, location, received_date, note)
               VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            (
                project_id, sample_id, kind["id"], "stock", lot_code, volume, volume, unit,
                text(item.get("location")), text(body.get("received_date")), text(item.get("note")),
            ),
        )
        created.append(cursor.lastrowid)
    return {"sample_id": sample_id, "lot_ids": created}


def update_sample(connection, sample_id, body):
    sample = one(connection, "SELECT * FROM samples WHERE id=?", (sample_id,))
    if not sample:
        raise ValueError("找不到这个样本")
    note = text(body.get("note")) if "note" in body else sample.get("note") or ""
    received = text(body.get("received_date")) if "received_date" in body else sample.get("received_date") or ""
    connection.execute("UPDATE samples SET note=?, received_date=? WHERE id=?", (note, received, sample_id))
    write_sample_profile(connection, sample_id, {**dict(sample), **body, "attrs": body.get("attrs", public_sample(sample)["attrs"])})
    saved = public_sample(one(connection, "SELECT * FROM samples WHERE id=?", (sample_id,)))
    audit(connection, "sample", sample_id, "update", {"code": sample.get("code")}, {"code": saved.get("code"), "status": saved.get("status")})
    return saved


def update_lot_status(connection, lot_id, body):
    lot = one(connection, "SELECT * FROM lots WHERE id=?", (lot_id,))
    if not lot:
        raise ValueError("找不到这条材料")
    status = text(body.get("status")) or lot.get("status") or "在库"
    if status not in LOT_STATUSES:
        raise ValueError("批次状态无效")
    note = text(body.get("status_note"))
    connection.execute("UPDATE lots SET status=?, status_note=? WHERE id=?", (status, note, lot_id))
    saved = one(connection, "SELECT * FROM lots WHERE id=?", (lot_id,))
    audit(connection, "lot", lot_id, "update", {"status": lot.get("status")}, {"status": status, "status_note": note})
    return saved


def _child_lot(connection, parent, level, lot_code, amount, unit, material_type_id, concentration=None):
    cursor = connection.execute(
        """INSERT INTO lots
           (project_id, sample_id, material_type_id, parent_lot_id, level, lot_code,
            volume_ul, remaining_ul, unit, concentration, location, status, received_date)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            parent["project_id"], parent["sample_id"], material_type_id, parent["id"], level, lot_code,
            amount, amount, unit, concentration, text(parent.get("location")), "在库", text(parent.get("received_date")),
        ),
    )
    return cursor.lastrowid


def aliquot_lot(connection, lot_id, body):
    parent = one(connection, "SELECT * FROM lots WHERE id=?", (lot_id,))
    if not parent or parent["level"] not in SOURCE_LEVELS:
        raise ValueError("只能分装入库、分装或派生的材料")
    try:
        count = int(body.get("count") or 0)
    except (TypeError, ValueError) as exc:
        raise ValueError("份数要是整数") from exc
    if not 1 <= count <= 200:
        raise ValueError("份数要在 1 到 200")
    each = amount_in_lot_unit(body.get("amount"), body.get("unit") or parent.get("unit") or "μL", parent)
    total = each * count
    if total > (parent["remaining_ul"] or 0) + 1e-6:
        raise ValueError(f"{parent['lot_code']} 剩余 {parent['remaining_ul']} {parent.get('unit') or 'μL'}，不够分装")
    adjust_remaining(connection, parent["id"], -total)
    existing = codes_in(connection, parent["project_id"])
    created = []
    for index in range(1, count + 1):
        lot_code = unique_code(existing, f"{parent['lot_code']}-a{index}")
        existing.add(lot_code)
        created.append(_child_lot(
            connection, parent, "aliquot", lot_code, each, parent.get("unit") or "μL", parent.get("material_type_id"),
        ))
    audit(connection, "lot", parent["id"], "aliquot", {"lot_code": parent.get("lot_code")}, {"count": count, "lot_ids": created})
    return {"lot_ids": created}


def derive_lot(connection, lot_id, body):
    parent = one(connection, "SELECT * FROM lots WHERE id=?", (lot_id,))
    if not parent or parent["level"] not in SOURCE_LEVELS:
        raise ValueError("只能从入库、分装或派生的材料做派生")
    kind = one(
        connection,
        "SELECT * FROM material_types WHERE id=? AND project_id=?",
        (body.get("material_type_id"), parent["project_id"]),
    )
    if not kind:
        raise ValueError("选择派生后的材料种类")
    used = amount_in_lot_unit(body.get("used"), body.get("used_unit") or parent.get("unit") or "μL", parent)
    out_amount, out_unit = store_quantity(body.get("out_volume"), body.get("out_unit") or "μL")
    concentration = None
    if body.get("concentration") not in (None, ""):
        concentration = as_float(body.get("concentration"), "浓度")
    adjust_remaining(connection, parent["id"], -used)
    existing = codes_in(connection, parent["project_id"])
    lot_code = unique_code(existing, f"{parent['lot_code']}{kind['code']}")
    created = _child_lot(connection, parent, "derived", lot_code, out_amount, out_unit, kind["id"], concentration)
    audit(connection, "lot", parent["id"], "derive", {"lot_code": parent.get("lot_code")}, {"lot_id": created, "lot_code": lot_code, "material": kind.get("name")})
    return {"lot_id": created, "lot_code": lot_code}


def rna_amounts(body, item, lot):
    used_value = item.get("used")
    if used_value in (None, ""):
        used_value = body.get("used")
    used_unit = item.get("unit") or body.get("used_unit") or lot.get("unit") or "μL"
    out_value = item.get("out_volume")
    if out_value in (None, ""):
        out_value = body.get("out_volume")
    out_unit = item.get("out_unit") or "μL"
    used = amount_in_lot_unit(used_value, used_unit, lot)
    out = to_ul(out_value, out_unit)
    if out <= 0:
        raise ValueError("RNA 体积要大于 0")
    return used, out


def write_rna_items(connection, workflow, run_id, body):
    items = body.get("items") or []
    if not items:
        raise ValueError("选择至少一种入库材料")
    existing = codes_in(connection, workflow["project_id"])
    for item in items:
        marks = ",".join("?" for _ in SOURCE_LEVELS)
        lot = one(
            connection,
            f"SELECT * FROM lots WHERE id=? AND project_id=? AND level IN ({marks})",
            (item.get("lot_id"), workflow["project_id"], *SOURCE_LEVELS),
        )
        if not lot:
            raise ValueError("只能从入库、分装或派生材料提取")
        used, out = rna_amounts(body, item, lot)
        concentration = as_float(item.get("concentration"), "RNA 浓度")
        adjust_remaining(connection, lot["id"], -used)
        connection.execute(
            "INSERT INTO run_inputs (run_id, lot_id, volume_used_ul) VALUES (?,?,?)",
            (run_id, lot["id"], used),
        )
        lot_code = unique_code(existing, f"{lot['lot_code']}-RNA")
        existing.add(lot_code)
        connection.execute(
            """INSERT INTO lots
               (project_id, workflow_id, sample_id, material_type_id, parent_lot_id, level, lot_code,
                volume_ul, remaining_ul, unit, concentration, location, received_date, source_run_id)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                workflow["project_id"], workflow["id"], lot["sample_id"], lot["material_type_id"], lot["id"],
                "rna", lot_code, out, out, "μL", concentration, text(item.get("location") or body.get("location")),
                text(body.get("run_date")), run_id,
            ),
        )


def save_rna(connection, workflow_id, body, run_id=None):
    workflow = one(connection, "SELECT * FROM workflows WHERE id=?", (workflow_id,))
    if not workflow:
        raise ValueError("找不到这个流程")
    if run_id:
        run = one(connection, "SELECT * FROM runs WHERE id=?", (run_id,))
        if not run or run["step"] != "rna" or run["workflow_id"] != workflow_id:
            raise ValueError("这次记录不是这条流程里的 RNA 提取")
        outputs = rows(connection, "SELECT * FROM lots WHERE source_run_id=?", (run_id,))
        blocked = [output for output in outputs if output_blocked(connection, output["id"])]
        if blocked:
            incoming = {int(item.get("lot_id")) for item in (body.get("items") or []) if item.get("lot_id")}
            current = {output["parent_lot_id"] for output in outputs}
            if incoming != current:
                raise ValueError(f"{blocked[0]['lot_code']} 已经用于后续实验，现在只能改浓度、日期和备注")
            connection.execute(
                "UPDATE runs SET run_date=?, note=?, reagent_id=? WHERE id=?",
                (text(body.get("run_date")), text(body.get("note")), body.get("reagent_id") or None, run_id),
            )
            for item in body.get("items") or []:
                concentration = as_float(item.get("concentration"), "RNA 浓度")
                connection.execute(
                    "UPDATE lots SET concentration=? WHERE source_run_id=? AND parent_lot_id=?",
                    (concentration, run_id, int(item.get("lot_id"))),
                )
            record_reagent_uses(
                connection, reagent_use_entries(body, "reagent_id", "reagent_amount", "reagent_unit"),
                body.get("run_date"), "RNA提取", run_id=run_id,
            )
            return run_id
        clear_run_effects(connection, run_id)
        connection.execute(
            "UPDATE runs SET run_date=?, title=?, note=?, reagent_id=? WHERE id=?",
            (text(body.get("run_date")), text(body.get("title")) or "RNA提取", text(body.get("note")), body.get("reagent_id") or None, run_id),
        )
    else:
        cursor = connection.execute(
            "INSERT INTO runs (workflow_id, step, run_date, title, note, reagent_id) VALUES (?,?,?,?,?,?)",
            (workflow_id, "rna", text(body.get("run_date")), text(body.get("title")) or "RNA提取", text(body.get("note")), body.get("reagent_id") or None),
        )
        run_id = cursor.lastrowid
    write_rna_items(connection, workflow, run_id, body)
    record_reagent_uses(
        connection, reagent_use_entries(body, "reagent_id", "reagent_amount", "reagent_unit"),
        body.get("run_date"), "RNA提取", run_id=run_id,
    )
    return run_id


def rt_source(connection, workflow, lot_ids):
    samples = []
    for lot_id in lot_ids:
        lot = one(
            connection,
            """SELECT lots.*, samples.code AS sample_code
               FROM lots JOIN samples ON samples.id = lots.sample_id
               WHERE lots.id=? AND lots.workflow_id=? AND lots.level='rna'""",
            (lot_id, workflow["id"]),
        )
        if not lot:
            raise ValueError("反转录只能选择本流程里提取出的 RNA")
        samples.append({
            "id": lot["id"],
            "sample_id": lot["sample_id"],
            "code": lot["lot_code"],
            "sample_code": lot["sample_code"],
            "concentration": lot["concentration"],
            "remaining_ul": lot["remaining_ul"],
        })
    if not samples:
        raise ValueError("选择至少一管 RNA")
    return samples


def plan_rt(connection, workflow_id, body):
    workflow = one(connection, "SELECT * FROM workflows WHERE id=?", (workflow_id,))
    if not workflow:
        raise ValueError("找不到这个流程")
    sources = rt_source(connection, workflow, body.get("lot_ids") or [])
    plan = calc.rt_plan(body.get("volume_ul"), body.get("mass_ug"), sources, int(body.get("extra_reactions") or 0))
    by_id = {item["id"]: item for item in sources}
    for tube in plan["tubes"]:
        source = by_id[tube["rna_tube_id"]]
        tube["lot_id"] = source["id"]
        tube["sample_id"] = source["sample_id"]
        tube["sample_code"] = source["sample_code"]
        tube["remaining_ul"] = source["remaining_ul"]
        if tube["ok"] and tube["rna_ul"] > (source["remaining_ul"] or 0) + 1e-6:
            tube["ok"] = 0
            tube["note"] = f"RNA 只剩 {source['remaining_ul']} μL"
    plan["ok_count"] = sum(1 for tube in plan["tubes"] if tube["ok"])
    pool_n = plan["ok_count"] + plan["extra_reactions"]
    per = plan["per_tube"]
    plan["pool_count"] = pool_n
    plan["pool"] = {key: per[key] * pool_n for key in ("buffer_ul", "dntp_ul", "primer_ul", "enzyme_ul", "mix_ul")}
    plan["workflow"] = workflow
    return plan


def save_rt(connection, workflow_id, body, run_id=None):
    if run_id:
        run = one(connection, "SELECT * FROM runs WHERE id=?", (run_id,))
        if not run or run["step"] != "rt" or run["workflow_id"] != workflow_id:
            raise ValueError("这次记录不是这条流程里的反转录")
        clear_run_effects(connection, run_id)
    plan = plan_rt(connection, workflow_id, body)
    if not plan["ok_count"]:
        raise ValueError("没有一管 RNA 能按这个模板量完成反转录")
    cdna_volume = to_ul(body.get("cdna_volume") or body.get("volume_ul"), body.get("cdna_unit") or "μL")
    workflow = plan.pop("workflow")
    if run_id:
        connection.execute(
            """UPDATE runs
               SET run_date=?, note=?, reagent_id=?, volume_ul=?, mass_ug=?, extra_reactions=?, calc_json=?
               WHERE id=?""",
            (
                text(body.get("run_date")), text(body.get("note")), body.get("reagent_id") or None,
                plan["volume_ul"], plan["mass_ug"], plan["extra_reactions"], json.dumps(plan, ensure_ascii=False), run_id,
            ),
        )
    else:
        cursor = connection.execute(
            """INSERT INTO runs
               (workflow_id, step, run_date, title, note, reagent_id, volume_ul, mass_ug, extra_reactions, calc_json)
               VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (
                workflow_id, "rt", text(body.get("run_date")), "反转录", text(body.get("note")),
                body.get("reagent_id") or None, plan["volume_ul"], plan["mass_ug"], plan["extra_reactions"],
                json.dumps(plan, ensure_ascii=False),
            ),
        )
        run_id = cursor.lastrowid
    existing = codes_in(connection, workflow["project_id"])
    for tube in plan["tubes"]:
        if not tube["ok"]:
            continue
        adjust_remaining(connection, tube["lot_id"], -tube["rna_ul"])
        connection.execute(
            "INSERT INTO run_inputs (run_id, lot_id, volume_used_ul) VALUES (?,?,?)",
            (run_id, tube["lot_id"], tube["rna_ul"]),
        )
        parent = one(connection, "SELECT * FROM lots WHERE id=?", (tube["lot_id"],))
        lot_code = unique_code(existing, f"{parent['lot_code'].removesuffix('-RNA')}-cDNA" if parent["lot_code"].endswith("-RNA") else f"{parent['lot_code']}-cDNA")
        # T1b-RNA -> T1b-cDNA; T1b-RNA-2 -> T1b-cDNA-2 is handled by unique if needed.
        if parent["lot_code"].endswith("-RNA"):
            base = parent["lot_code"][:-4] + "-cDNA"
        else:
            base = f"{parent['lot_code']}-cDNA"
        lot_code = unique_code(existing, base)
        existing.add(lot_code)
        connection.execute(
            """INSERT INTO lots
               (project_id, workflow_id, sample_id, material_type_id, parent_lot_id, level, lot_code,
                volume_ul, remaining_ul, unit, location, received_date, source_run_id)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                workflow["project_id"], workflow_id, parent["sample_id"], parent["material_type_id"], parent["id"],
                "cdna", lot_code, cdna_volume, cdna_volume, "μL", text(body.get("location")), text(body.get("run_date")), run_id,
            ),
        )
    plan.pop("workflow", None)
    record_reagent_uses(
        connection, reagent_use_entries(body, "reagent_id", "reagent_amount", "reagent_unit"),
        body.get("run_date"), "反转录", run_id=run_id,
    )
    return {"id": run_id, "plan": plan}


def clean_wells(wells):
    cleaned = []
    seen = set()
    for well in wells or []:
        if well.get("empty") or not well.get("gene"):
            continue
        row = text(well.get("row")).upper()
        col = int(well.get("col"))
        if row not in calc.ROWS or not 1 <= col <= 12:
            raise ValueError("孔位超出 8×12")
        if (row, col) in seen:
            raise ValueError(f"孔 {row}{col} 重复了")
        seen.add((row, col))
        lot_id = well.get("lot_id") or None
        sample_id = well.get("sample_id") or None
        role = "irc" if text(well.get("role")) == "irc" else ""
        label = text(well.get("label"))
        if role == "irc" and not lot_id and not sample_id:
            label = calc.pooled_irc_label(label)
        cleaned.append({
            "row": row,
            "col": col,
            "lot_id": lot_id,
            "sample_id": sample_id,
            "label": label,
            "gene": text(well.get("gene")),
            "primer_id": well.get("primer_id") or None,
            "dilution": text(well.get("dilution")),
            "rep": well.get("rep") or None,
            "role": role,
        })
    if not cleaned:
        raise ValueError("板上还没有孔")
    return cleaned


def save_plate(connection, workflow_id, body, run_id=None):
    workflow = one(connection, "SELECT * FROM workflows WHERE id=?", (workflow_id,))
    if not workflow:
        raise ValueError("找不到这个流程")
    if run_id:
        run = one(connection, "SELECT * FROM runs WHERE id=?", (run_id,))
        if not run or run["step"] != "qpcr" or run["workflow_id"] != workflow_id:
            raise ValueError("这次记录不是这条流程里的孔板")
        clear_run_effects(connection, run_id)
    wells = clean_wells(body.get("wells"))
    uses = {int(item["lot_id"]): as_float(item.get("volume_used_ul") or 0, "取用体积") for item in (body.get("uses") or []) if item.get("lot_id")}
    for lot_id, volume in uses.items():
        lot = one(connection, "SELECT * FROM lots WHERE id=? AND workflow_id=? AND level='cdna'", (lot_id, workflow_id))
        if not lot:
            raise ValueError("孔板样本要选自本流程的 cDNA")
        if volume > (lot["remaining_ul"] or 0) + 1e-6:
            raise ValueError(f"{lot['lot_code']} 剩余 {lot['remaining_ul']} {lot.get('unit') or 'μL'}，不够这次取用")
    extra = int(body.get("extra_wells") or 0)
    if extra < 0:
        raise ValueError("额外孔数不能为负")
    block_order = body.get("block_order") if body.get("block_order") in {"sample", "dilution"} else "dilution"
    fields = (
        text(body.get("run_date")), text(body.get("title")) or "孔板", text(body.get("note")),
        body.get("orientation") if body.get("orientation") in {"sample_row", "gene_row", "strip8"} else "sample_row",
        int(body.get("replicates") or 2), extra, body.get("sybr_reagent_id") or None, block_order,
    )
    if run_id:
        connection.execute(
            """UPDATE runs
               SET run_date=?, title=?, note=?, orientation=?, replicates=?, extra_wells=?, sybr_reagent_id=?, block_order=?
               WHERE id=?""",
            (*fields, run_id),
        )
    else:
        cursor = connection.execute(
            """INSERT INTO runs
               (workflow_id, step, run_date, title, note, orientation, replicates, extra_wells, sybr_reagent_id, block_order, status)
               VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            (workflow_id, "qpcr", *fields, "已完成"),
        )
        run_id = cursor.lastrowid
    for lot_id, volume in uses.items():
        if volume:
            adjust_remaining(connection, lot_id, -volume)
        connection.execute(
            "INSERT INTO run_inputs (run_id, lot_id, volume_used_ul) VALUES (?,?,?)",
            (run_id, lot_id, volume),
        )
    for well in wells:
        connection.execute(
            """INSERT INTO plate_wells
               (run_id, row_letter, col_num, lot_id, sample_id, label, gene, primer_id, dilution, rep, role)
               VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            (
                run_id, well["row"], well["col"], well["lot_id"], well["sample_id"], well["label"],
                well["gene"], well["primer_id"], well["dilution"], well["rep"], well["role"],
            ),
        )
    record_reagent_uses(
        connection, reagent_use_entries(body, "sybr_reagent_id", "sybr_amount", "sybr_unit"),
        body.get("run_date"), "qPCR", run_id=run_id,
    )
    return {"id": run_id, "solutions": calc.working_solutions(wells, extra)}


def _cq_points(item, title):
    raw = item.get("content_base64") or ""
    if raw:
        try:
            blob = base64.b64decode(raw)
        except Exception as exc:
            raise ValueError(f"{title} 的结果文件没有读全") from exc
        if len(blob) > 8_000_000:
            raise ValueError("结果文件太大")
        try:
            parsed = calc.parse_cq_file(item.get("filename") or "cq.csv", blob)
        except (ValueError, IndexError) as exc:
            detail = str(exc) if isinstance(exc, ValueError) else "表格格式异常，请从仪器软件重新导出或另存为 CSV"
            raise ValueError(f"「{title}」的 Cq 文件：{detail}") from exc
        return parsed["points"], item.get("filename") or "cq.csv"
    points = []
    for point in item.get("points") or []:
        parsed = calc.parse_well(f"{point.get('row', '')}{point.get('col', '')}")
        if not parsed:
            continue
        cq = point.get("cq")
        points.append({
            "row": parsed[0],
            "col": parsed[1],
            "cq": calc.parse_cq_value(cq),
            "raw_well": f"{parsed[0]}{parsed[1]:02d}",
            "cq_raw": str(point.get("cq_raw") if point.get("cq_raw") is not None else (cq if cq is not None else "")),
            "sample_hint": str(point.get("sample_hint") or ""),
            "target_hint": str(point.get("target_hint") or ""),
        })
    if not points:
        raise ValueError(f"先为「{title}」选择含 Well 和 Cq 的文件")
    return points, item.get("filename") or "已保存的 Cq"


def _well_exclusions(value, title, design):
    if isinstance(value, str):
        value = re.split(r"[\s,，、;；]+", value.strip()) if value.strip() else []
    if not isinstance(value, list):
        raise ValueError(f"「{title}」的排除孔位格式不正确")
    designed = {(item["row"], int(item["col"])) for item in design if item.get("gene")}
    excluded = set()
    for token in value:
        coord = calc.parse_well(token)
        if coord is None:
            raise ValueError(f"「{title}」的排除孔位「{token}」不正确，请输入 A1 至 H12")
        if coord not in designed:
            raise ValueError(f"「{title}」的 {coord[0]}{coord[1]:02d} 不在已登记的孔位里，文件里的额外孔会自动忽略")
        excluded.add(coord)
    return [f"{row}{col:02d}" for row, col in sorted(excluded)]


def prepare_analysis(connection, workflow_id, body):
    workflow = one(connection, "SELECT * FROM workflows WHERE id=?", (workflow_id,))
    if not workflow:
        raise ValueError("找不到这个流程")
    plates = []
    summaries = []
    stored_files = []
    excluded_wells = {}
    for item in body.get("plates") or []:
        run = one(connection, "SELECT * FROM runs WHERE id=?", (int(item.get("run_id")),))
        if not run or run["workflow_id"] != workflow_id or run["step"] != "qpcr":
            raise ValueError("结果文件要对上这条流程里的孔板")
        if run["id"] in excluded_wells:
            raise ValueError("一次分析中，同一块孔板只能加入一次")
        qpcr_import.verify_history(connection, workflow_id, item)
        title = run["title"] or "孔板"
        points, filename = _cq_points(item, title)
        design = []
        wells = rows(connection, "SELECT * FROM plate_wells WHERE run_id=?", (run["id"],))
        plate_revision = qpcr_import.revision(run, wells)
        if item.get("plate_revision") and plate_revision != item["plate_revision"]:
            raise ValueError(f"「{title}」孔板设计已更新，请重新打开流程并核对")
        for well in wells:
            sample = one(
                connection,
                """SELECT groups.code AS group_code
                   FROM samples LEFT JOIN groups ON groups.id = samples.group_id
                   WHERE samples.id=?""",
                (well["sample_id"],),
            ) if well["sample_id"] else None
            design.append({
                "row": well["row_letter"],
                "col": well["col_num"],
                "gene": well["gene"],
                "label": well["label"],
                "sample_id": well["sample_id"],
                "lot_id": well["lot_id"],
                "group_name": "IRC" if well.get("role") == "irc" else ((sample or {}).get("group_code") or ""),
                "dilution": well["dilution"],
                "rep": well["rep"],
                "role": well.get("role") or "",
                "empty": False,
            })
        excluded = _well_exclusions(item.get("excluded_wells") or [], title, design)
        excluded_wells[run["id"]] = excluded
        aligned = calc.align_results(design, points)
        extra = sorted((calc.parse_well(point["well"]), point) for point in aligned["unmatched"])
        plates.append({
            "plate_id": run["id"],
            "plate_name": title,
            "records": aligned["aligned"],
        })
        summaries.append({
            "run_id": run["id"],
            "title": title,
            "date": run["run_date"] or "",
            "matched": sum(1 for row in aligned["aligned"] if row.get("cq") is not None),
            "missing": sum(1 for row in aligned["aligned"] if row.get("cq") is None),
            "unmatched": len(extra),
            "unmatched_wells": [f"{row}{col:02d}" for (row, col), _ in extra],
            "unmatched_points": [{"well_id": f"{row}{col:02d}", "cq_raw": point.get("cq_raw"), "cq": point.get("cq")} for (row, col), point in extra],
            "excluded_wells": excluded,
            "conflicts": aligned["conflicts"][:8],
        })
        stored_files.append({
            "run_id": run["id"],
            "plate_revision": plate_revision,
            "filename": filename,
            "excluded_wells": excluded,
            "points": [
                {key: point.get(key) for key in ("row", "col", "cq", "cq_raw", "sample_hint", "target_hint")}
                for point in points
            ],
        })
    if not plates:
        raise ValueError("先选择这次分析使用的孔板")
    chosen = text(body.get("dilution"))
    dilutions = {
        calc.dilution_key(record.get("dilution"))
        for plate in plates for record in plate["records"]
        if record.get("gene") and record.get("role") != "irc"
        and record["well_id"] not in excluded_wells[plate["plate_id"]]
    }
    if not chosen and len(dilutions) > 1:
        raise ValueError("这几块板有多种稀释，先选择一种再计算")
    if chosen:
        wanted = calc.dilution_key(chosen)
        for plate in plates:
            plate["records"] = [record for record in plate["records"] if calc.dilution_key(record.get("dilution")) == wanted]
    references = [text(item) for item in (body.get("references") or []) if text(item)]
    control = text(body.get("control_group")) or "C"
    result = calc.analyze_plates(
        plates, references, control, body.get("max_cq") or 35,
        body.get("max_rep_delta") or 0.5, excluded_wells=excluded_wells,
    )
    labels = {
        group["code"]: group["name"] or group["code"]
        for group in rows(connection, "SELECT code, name FROM groups WHERE project_id=?", (workflow["project_id"],))
    }
    expression = [
        {
            "sample_id": row.get("sample_id"),
            "label": row.get("label") or "",
            "group_name": row.get("group_name") or "",
            "gene": row.get("gene") or "",
            "dilution": row.get("dilution") or "",
            "cq_cal": row.get("cq_cal"),
            "ref_cq": row.get("ref_cq"),
            "delta_cq": row.get("delta_cq"),
            "control_delta_cq": row.get("control_delta_cq"),
            "delta_delta_cq": row.get("delta_delta_cq"),
            "relative_expression": row.get("relative_expression"),
            "irc_calibrated": bool(row.get("irc_calibrated")),
        }
        for row in result["expression"]
    ]
    qc = [
        {"label": row["label"], "gene": row["gene"], "note": row["note"]}
        for row in result["technical"]
        if row.get("note")
    ] + result["normalization_qc"]
    targets = set()
    planned_groups = set()
    ref_keys = {gene.casefold() for gene in references}
    for plate in plates:
        for row in plate["records"]:
            if row.get("role") == "irc" or not row.get("sample_id"):
                continue
            planned_groups.add(row.get("group_name") or "")
            if row.get("gene") and row["gene"].casefold() not in ref_keys and row["well_id"] not in excluded_wells[plate["plate_id"]]:
                targets.add(row["gene"])
    payload = {
        "plate_ids": [item["run_id"] for item in stored_files],
        "references": references,
        "control_group": control,
        "dilution": chosen,
        "group_labels": labels,
        "files": stored_files,
        "plates": summaries,
        "irc_scope": result["irc_scope"],
        "missing_irc": result["missing_irc"][:12],
        "expression": expression,
        "qc": qc,
        "well_qc": result["well_qc"],
        "planned_genes": sorted(targets),
        "planned_groups": sorted(planned_groups),
    }
    chart = _analysis_chart(payload)
    payload["target_genes"] = chart["genes"]
    payload["statistics"] = chart["statistics"]
    payload["comparisons"] = chart["comparisons"]
    payload["sample_counts"] = [{
        "gene": gene,
        "groups": [{"label": group["label"], "n": chart["series"][gene][group["id"]]["n"]} for group in chart["groups"]],
    } for gene in chart["genes"]]
    return payload, chart


def _analysis_chart(payload):
    control = payload.get("control_group") or "C"
    labels = payload.get("group_labels") or {}
    return calc.chart_from_expression(
        payload.get("expression") or [], control, labels,
        planned_genes=payload.get("planned_genes"), planned_groups=payload.get("planned_groups"),
    )


def analysis_plot(chart):
    try:
        import plot_expr
    except ModuleNotFoundError as exc:
        raise ValueError("还没有绘图组件。在程序文件夹里双击「安装并启动.bat」，完成后再计算一次。") from exc
    return plot_expr.render_png(chart)


def analysis_csv(payload):
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["样本", "组", "基因", "稀释", "校正Cq", "ΔCq", "相对表达", "IRC校正"])
    for row in payload.get("expression") or []:
        writer.writerow([
            row.get("label") or "",
            row.get("group_name") or "",
            row.get("gene") or "",
            row.get("dilution") or "",
            "" if row.get("cq_cal") is None else row["cq_cal"],
            "" if row.get("delta_cq") is None else row["delta_cq"],
            "" if row.get("relative_expression") is None else row["relative_expression"],
            "是" if row.get("irc_calibrated") else "",
        ])
    return buffer.getvalue()


def analysis_qc_csv(payload):
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    titles = {plate["run_id"]: plate["title"] for plate in payload.get("plates") or []}
    writer.writerow(["孔板", "孔位", "样本／对照", "基因", "稀释", "原始 Cq", "处理", "原因"])
    for row in payload.get("well_qc") or []:
        writer.writerow([titles.get(row.get("plate_id"), ""), row.get("well_id"), row.get("label"),
                         row.get("gene"), row.get("dilution"), row.get("cq_raw") or row.get("cq"), row.get("status"), row.get("reason")])
    for plate in payload.get("plates") or []:
        for point in plate.get("unmatched_points") or []:
            writer.writerow([plate["title"], point["well_id"], "", "", "", point.get("cq_raw") or point.get("cq"), "extra_well", "未登记额外孔，自动忽略"])
    return buffer.getvalue()


def analysis_workbook(payload, chart, title="", note=""):
    labels = {group["id"]: group["label"] for group in chart["groups"]}
    origin = chart["control"]
    plot_rows = [["基因", "样本", "组代码", "组", "稀释", "目标校正 Cq", "内参校正 Cq", "ΔCq",
                  "对照组平均 ΔCq", "ΔΔCq", "相对表达（散点 Y）", "合并的旧记录条数", "IRC 校正"]]
    for row in chart["point_rows"]:
        gene, group = row.get("gene"), row.get("group_name")
        delta = row.get("delta_cq")
        target = row.get("cq_cal")
        reference = row.get("ref_cq")
        if reference is None and target is not None and delta is not None:
            reference = target - delta
        fold = row.get("relative_expression")
        source_rows = row.get("source_rows", 1)
        dd = row.get("delta_delta_cq")
        if dd is None and fold > 0:
            dd = -math.log2(fold)
        base = row.get("control_delta_cq")
        if base is None and dd is not None and delta is not None:
            base = delta - dd
        if source_rows > 1:
            # Historical repeat means do not imply an invertible ΔΔCq.
            base = dd = None
        plot_rows.append([gene, row.get("label"), group, labels.get(group, group), row.get("dilution"), target, reference,
                          delta, base, dd, fold, source_rows, bool(row.get("irc_calibrated"))])
    bars = [["基因", "组代码", "组", "生物学样本 n", "柱高（相对表达算术均值）", "标准差 SD"]]
    for gene in chart["genes"]:
        for group in chart["groups"]:
            stats = chart["series"][gene][group["id"]]
            bars.append([gene, group["id"], group["label"], stats["n"], stats["mean"], stats["sd"]])
    legacy = "statistics" not in payload
    tests = [["基因", "比较组", "对照组", "比较组可检验 n", "对照组可检验 n", "原始 p（ΔCq）",
              "BH 校正 p（ΔCq）", "图中星号", "状态"] + (["旧版原始 p（相对表达 Welch）"] if legacy else [])]
    state_text = {"ok":"可检验", "missing_delta_cq":"缺少 ΔCq", "insufficient_n":"有效样本不足", "zero_variance":"无法估计方差"}
    for row in chart["comparisons"]:
        gene, group = row["gene"], row["group"]
        cells = [gene, labels.get(group, group), labels.get(origin, origin), row["n_group"], row["n_control"],
                 row["p"], row["p_adjusted"], row["stars"], state_text.get(row["state"], row["state"])]
        if legacy:
            group_vals = chart["series"][gene][group]["values"]
            control_vals = chart["series"][gene].get(origin, {}).get("values", [])
            cells.append(calc.welch_p(group_vals, control_vals))
        tests.append(cells)
    stats_meta = chart["statistics"]
    help_rows = [
        ["项目", "说明"],
        ["分析", title],
        ["记录备注", note],
        ["内参", "、".join(payload.get("references") or [])],
        ["对照组", labels.get(origin, origin)],
        ["Ct 与 Cq", "这里 Ct 与 Cq 都指阈值对应的循环数。"],
        ["ΔCq", "目标校正 Cq − 同一样本所选内参的平均校正 Cq。"],
        ["ΔΔCq", "样本 ΔCq − 同一基因和稀释的对照组生物学样本平均 ΔCq。"],
        ["相对表达", "2^(−ΔΔCq)。对照组的相对表达几何均值为 1；各点的算术均值不一定为 1。"],
        ["适用前提", "内参表达稳定，目标与内参扩增效率相近且接近倍增。当前数据表不能验证扩增效率。"],
        ["统计检验", "以生物学样本的 ΔCq 对各组与对照组做双侧 Welch t 检验（独立组），不是检验倍数值。"],
        ["多重校正", f"本次分析所有可检验的基因×对照比较一起 BH 校正（{stats_meta['n_estimable']}/{stats_meta['n_planned']} 项可检验）。"],
        ["星号", "按 BH 校正 p：<0.05 为 *，<0.01 为 **，<0.001 为 ***；未达阈值或无法检验不标星。"],
        ["误差线与样本数", "柱高和标准差来自图中相对表达散点；n=0 不画柱；n<2 不画标准差。"],
        ["旧记录", "旧版原始 p 列仅用于回看旧图；新版图按 ΔCq 的 BH 校正 p。旧记录源数据未改写。重复记录若已经合并为一个点，不反推对应的 ΔΔCq。" if legacy else ""],
        ["方法原文", "Livak & Schmittgen (2001), https://doi.org/10.1006/meth.2001.1262"],
        ["检验参考", "Yuan et al. (2006), https://doi.org/10.1186/1471-2105-7-85"],
    ]
    qc_rows = list(csv.reader(io.StringIO(analysis_qc_csv(payload)))) if "well_qc" in payload else None
    sheets = [("说明", help_rows), ("绘图样本", plot_rows), ("柱高与误差", bars), ("显著性检验", tests)]
    if qc_rows:
        sheets.append(("孔位质控", qc_rows))
    return analysis_xlsx.write_workbook(sheets)


def save_analysis(connection, workflow_id, body, run_id=None):
    clear_draft = qpcr_import.before_save(connection, workflow_id, run_id, body)
    payload, chart = prepare_analysis(connection, workflow_id, body)
    if run_id:
        run = one(connection, "SELECT * FROM runs WHERE id=?", (run_id,))
        if not run or run["step"] != "analysis" or run["workflow_id"] != workflow_id:
            raise ValueError("这次记录不是这条流程里的分析")
        connection.execute(
            "UPDATE runs SET run_date=?, title=?, note=?, calc_json=? WHERE id=?",
            (text(body.get("run_date")), text(body.get("title")) or "分析", text(body.get("note")), json.dumps(payload, ensure_ascii=False), run_id),
        )
    else:
        cursor = connection.execute(
            """INSERT INTO runs (workflow_id, step, run_date, title, note, calc_json, status)
               VALUES (?,?,?,?,?,?,?)""",
            (workflow_id, "analysis", text(body.get("run_date")), text(body.get("title")) or "分析", text(body.get("note")), json.dumps(payload, ensure_ascii=False), "已完成"),
        )
        run_id = cursor.lastrowid
    view = dict(payload)
    view["id"] = run_id
    if clear_draft:
        qpcr_import.clear(connection, workflow_id)
    if chart["genes"]:
        view["plot_png"] = base64.b64encode(analysis_plot(chart)).decode("ascii")
    return view


def export_analysis_files(connection, run_id):
    run = one(connection, "SELECT * FROM runs WHERE id=?", (run_id,))
    if not run or run["step"] != "analysis" or not run.get("calc_json"):
        raise ValueError("这次分析还没有结果")
    payload = json.loads(run["calc_json"])
    chart = _analysis_chart(payload)
    if not chart["genes"]:
        raise ValueError("这次还没有可导出的柱状图")
    folder = export_settings.destination()
    stem = pdf_export.safe_name(f"分析_{run.get('run_date') or '未填日期'}_{run.get('title') or '分析'}")
    files = export_settings.write_files(folder, stem, {
        "png": analysis_plot(chart),
        "xlsx": analysis_workbook(payload, chart, run.get("title") or "", run.get("note") or ""),
        "csv": ("\ufeff" + analysis_csv(payload)).encode("utf-8"),
    })
    result = {"png": files["png"].name, "xlsx": files["xlsx"].name, "csv": files["csv"].name, "folder": str(folder)}
    if "well_qc" in payload:
        qc = export_settings.write_files(folder, stem + "_孔位质控", {
            "csv": ("\ufeff" + analysis_qc_csv(payload)).encode("utf-8"),
        })
        result["qc_csv"] = qc["csv"].name
    return result


def analyze_workflow(connection, workflow_id, body):
    payload, chart = prepare_analysis(connection, workflow_id, body)
    if chart["genes"]:
        payload["plot_png"] = base64.b64encode(analysis_plot(chart)).decode("ascii")
    return payload


def update_run(connection, run_id, body):
    run = one(connection, "SELECT * FROM runs WHERE id=?", (run_id,))
    if not run:
        raise ValueError("找不到这次实验")
    if run["step"] == "rna":
        return {"id": save_rna(connection, run["workflow_id"], body, run_id)}
    if run["step"] == "rt":
        return save_rt(connection, run["workflow_id"], body, run_id)
    if run["step"] == "qpcr":
        return save_plate(connection, run["workflow_id"], body, run_id)
    if run["step"] == "analysis":
        return save_analysis(connection, run["workflow_id"], body, run_id)
    raise ValueError("这次记录不能修改")


def load_demo(connection):
    for project in rows(connection, "SELECT id FROM projects WHERE is_demo=1"):
        delete_project(connection, project["id"])
    connection.execute("DELETE FROM reagents WHERE is_demo=1")
    kit_rt = write_reagent(connection, reagent_fields({
        "category": "试剂盒", "name": "【示例】High-Capacity 反转录试剂盒", "brand": "Thermo",
        "storage": "-20℃", "status": "使用中", "kit_for": "逆转录", "quantity_note": "1 盒",
    }), is_demo=1)
    kit_sybr = write_reagent(connection, reagent_fields({
        "category": "试剂盒", "name": "【示例】SYBR Mix", "brand": "全式金",
        "storage": "-20℃", "status": "使用中", "kit_for": "qPCR", "quantity_note": "1 盒",
    }), is_demo=1)
    primers = []
    for gene in ("GAPDH", "YWHAZ", "DPP4", "GLP1R"):
        primers.append(write_reagent(connection, reagent_fields({
            "category": "引物", "name": f"【示例】{gene}", "gene": gene, "storage": "-20℃",
            "status": "使用中", "seq_f": "ATCGATCGATCGATCGATCG", "seq_r": "CGATCGATCGATCGATCGAT",
            "product_bp": "150", "primer_source": "示例", "quantity_note": "F/R 各 1 管",
        }), is_demo=1))
    cursor = connection.execute(
        "INSERT INTO projects (title, project_type, note, is_demo, created_at) VALUES (?,?,?,1,?)",
        ("【示例】人群队列", "人群", "预览数据。重新载入示例会替换这一条。", now()),
    )
    project_id = cursor.lastrowid
    groups = {}
    for index, (code, name) in enumerate((("T", "处理"), ("C", "对照"))):
        cursor = connection.execute(
            "INSERT INTO groups (project_id, name, code, sort_order) VALUES (?,?,?,?)",
            (project_id, name, code, index),
        )
        groups[code] = cursor.lastrowid
    cursor = connection.execute(
        "INSERT INTO material_types (project_id, name, code) VALUES (?,?,?)",
        (project_id, "全血", "b"),
    )
    material_id = cursor.lastrowid
    concentrations = {"T1": 80, "T2": 62.5, "C1": 110, "C2": 48}
    for code in ("T1", "T2", "C1", "C2"):
        stock_in(connection, project_id, {
            "sample_code": code,
            "group_id": groups[code[0]],
            "received_date": "2026-11-02",
            "materials": [{"material_type_id": material_id, "volume": 2, "unit": "mL", "location": "血样盒 A"}],
        })
    cursor = connection.execute(
        "INSERT INTO workflows (project_id, kind, name, created_at) VALUES (?,?,?,?)",
        (project_id, "qpcr", "qPCR", now()),
    )
    workflow_id = cursor.lastrowid
    stocks = rows(connection, "SELECT * FROM lots WHERE project_id=? AND level='stock' ORDER BY id", (project_id,))
    save_rna(connection, workflow_id, {
        "run_date": "2026-11-02",
        "reagent_id": None,
        "items": [
            {
                "lot_id": lot["id"], "used": 200, "unit": "μL", "concentration": concentrations[lot["lot_code"][:2]],
                "out_volume": 50, "out_unit": "μL", "location": "RNA 盒",
            }
            for lot in stocks
        ],
    })
    rnas = rows(connection, "SELECT id FROM lots WHERE workflow_id=? AND level='rna' ORDER BY id", (workflow_id,))
    save_rt(connection, workflow_id, {
        "run_date": "2026-11-03",
        "reagent_id": kit_rt,
        "volume_ul": 25,
        "mass_ug": 0.5,
        "extra_reactions": 1,
        "lot_ids": [lot["id"] for lot in rnas],
        "cdna_volume": 25,
        "cdna_unit": "μL",
    })
    cdnas = rows(
        connection,
        """SELECT lots.*, samples.code AS sample_code, samples.group_id
           FROM lots JOIN samples ON samples.id = lots.sample_id
           WHERE lots.workflow_id=? AND lots.level='cdna' ORDER BY lots.id""",
        (workflow_id,),
    )
    group_code = {row["id"]: row["code"] for row in rows(connection, "SELECT id, code FROM groups WHERE project_id=?", (project_id,))}
    laid = calc.layout_plate(
        "sample_row",
        [{
            "sample_id": lot["sample_id"], "lot_id": lot["id"], "label": lot["sample_code"],
            "group_name": group_code.get(lot["group_id"], ""), "dilution": "10倍",
        } for lot in cdnas],
        [{"gene": gene, "primer_id": primer_id} for gene, primer_id in zip(("GAPDH", "YWHAZ", "DPP4", "GLP1R"), primers)],
        2,
    )
    save_plate(connection, workflow_id, {
        "run_date": "2026-11-04",
        "title": "孔板 1",
        "orientation": "sample_row",
        "replicates": 2,
        "extra_wells": 0,
        "sybr_reagent_id": kit_sybr,
        "wells": laid["wells"],
        "uses": [],
    })
    return project_id


def html_text(value):
    return str(value or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def load_json_value(value, fallback):
    if isinstance(fallback, dict) and isinstance(value, dict):
        return value
    if isinstance(fallback, list) and isinstance(value, list):
        return value
    if value in (None, ""):
        return fallback
    try:
        parsed = json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return fallback
    if isinstance(fallback, dict) and not isinstance(parsed, dict):
        return fallback
    if isinstance(fallback, list) and not isinstance(parsed, list):
        return fallback
    return parsed


def clean_steps(value):
    steps = []
    for item in value or []:
        if isinstance(item, str):
            label, done = text(item), False
        elif isinstance(item, dict):
            label, done = text(item.get("text")), bool(item.get("done"))
        else:
            continue
        if label:
            steps.append({"text": label, "done": done})
    return steps


def clean_result_table(value):
    table = value if isinstance(value, dict) else load_json_value(value, {})
    columns = [text(item) for item in (table.get("columns") or []) if text(item)]
    table_rows = []
    for row in table.get("rows") or []:
        if isinstance(row, list):
            table_rows.append([text(cell) for cell in row])
    return {"columns": columns, "rows": table_rows}


def record_fields(body, existing=None):
    current = existing or {}
    status = text(body.get("status")) or current.get("status") or "计划中"
    if status not in RECORD_STATUSES:
        raise ValueError("记录状态无效")
    kind = text(body.get("kind")) or current.get("kind") or ""
    if not kind:
        raise ValueError("选择实验类型")
    title = text(body.get("title")) or current.get("title") or ""
    if not title:
        raise ValueError("填写记录标题")
    attachments = []
    for item in body.get("attachments") or []:
        path = text(item)
        if path and path not in attachments:
            attachments.append(path)
    steps = body.get("steps")
    if steps is None and current.get("steps_json"):
        steps = load_json_value(current.get("steps_json"), [])
    table = body.get("results_table")
    if table is None and current.get("results_table_json"):
        table = load_json_value(current.get("results_table_json"), {})
    return {
        "kind": kind,
        "title": title,
        "record_date": text(body.get("record_date")) if "record_date" in body else (current.get("record_date") or ""),
        "status": status,
        "objective": text(body.get("objective")) if "objective" in body else (current.get("objective") or ""),
        "protocol": text(body.get("protocol")) if "protocol" in body else (current.get("protocol") or ""),
        "steps_json": json.dumps(clean_steps(steps), ensure_ascii=False),
        "results": text(body.get("results")) if "results" in body else (current.get("results") or ""),
        "results_table_json": json.dumps(clean_result_table(table), ensure_ascii=False),
        "conclusion": text(body.get("conclusion")) if "conclusion" in body else (current.get("conclusion") or ""),
        "attachments": json.dumps(attachments if "attachments" in body else options_store.parse_uses_value(current.get("attachments")), ensure_ascii=False),
        "tags": text(body.get("tags")) if "tags" in body else (current.get("tags") or ""),
    }


def public_record(item, connection=None):
    row = dict(item)
    row["steps"] = clean_steps(load_json_value(row.get("steps_json"), []))
    row["results_table"] = clean_result_table(row.get("results_table_json"))
    row["attachments"] = options_store.parse_uses_value(row.get("attachments"))
    row["sop_snapshot"] = load_json_value(row.get("sop_snapshot_json"), {})
    if connection is not None:
        row["inputs"] = rows(
            connection,
            """SELECT record_inputs.*, lots.lot_code, lots.level
               FROM record_inputs JOIN lots ON lots.id = record_inputs.lot_id
               WHERE record_id=? ORDER BY record_inputs.id""",
            (row["id"],),
        )
        row["reagents"] = rows(connection, "SELECT * FROM reagent_usage WHERE record_id=? ORDER BY id", (row["id"],))
        row["record_revision"] = record_drafts.revision(row)
    return row


def project_records(connection, project_id):
    if "records" not in table_names(connection):
        return []
    items = rows(
        connection,
        "SELECT * FROM records WHERE project_id=? AND COALESCE(deleted_at, '')='' ORDER BY record_date DESC, id DESC",
        (project_id,),
    )
    result = [public_record(item, connection) for item in items]
    if result and "field_receipts" in table_names(connection):
        photos = {r[0] for r in connection.execute(
            "SELECT f.record_id FROM field_receipts f JOIN records r ON r.id=f.record_id "
            "WHERE r.project_id=? AND f.photo IS NOT NULL", (project_id,))}
        for item in result:
            if item["id"] in photos:
                item["field_photo"] = True
    return result


def replace_record_inputs(connection, record, inputs):
    for item in rows(connection, "SELECT * FROM record_inputs WHERE record_id=?", (record["id"],)):
        if item.get("applied") in (None, 1):
            adjust_remaining(connection, item["lot_id"], item["amount"] or 0)
    connection.execute("DELETE FROM record_inputs WHERE record_id=?", (record["id"],))
    for item in inputs or []:
        lot = one(connection, "SELECT * FROM lots WHERE id=?", (item.get("lot_id"),))
        if not lot or lot["project_id"] != record["project_id"] or lot["level"] not in SOURCE_LEVELS:
            raise ValueError("通用记录只能选择本项目的入库、分装或派生材料")
        stored = amount_in_lot_unit(item.get("amount"), item.get("unit") or lot.get("unit"), lot)
        adjust_remaining(connection, lot["id"], -stored)
        connection.execute(
            "INSERT INTO record_inputs (record_id, lot_id, amount, unit, applied) VALUES (?,?,?,?,1)",
            (record["id"], lot["id"], stored, lot.get("unit") or "μL"),
        )


def save_record(connection, project_id, body, record_id=None):
    if not one(connection, "SELECT id FROM projects WHERE id=? AND COALESCE(deleted_at, '')=''", (project_id,)):
        raise ValueError("找不到这个实验项目")
    existing = None
    if record_id:
        existing = one(connection, "SELECT * FROM records WHERE id=? AND project_id=?", (record_id, project_id))
        if not existing or existing.get("deleted_at"):
            raise ValueError("找不到这条实验记录")
        record_drafts.before_save(connection, record_id, body)
    fields = record_fields(body, existing)
    if record_id:
        assignments = ",".join(f"{key}=?" for key in fields)
        connection.execute(
            f"UPDATE records SET {assignments}, updated_at=? WHERE id=?",
            [*fields.values(), now(), record_id],
        )
    else:
        columns = ["project_id", *fields.keys(), "created_at", "updated_at"]
        values = [project_id, *fields.values(), now(), now()]
        cursor = connection.execute(
            f"INSERT INTO records ({','.join(columns)}) VALUES ({','.join('?' for _ in values)})",
            values,
        )
        record_id = cursor.lastrowid
    record = one(connection, "SELECT * FROM records WHERE id=?", (record_id,))
    if "inputs" in body:
        replace_record_inputs(connection, record, body.get("inputs") or [])
    if "reagents" in body:
        record_reagent_uses(connection, body.get("reagents") or [], body.get("record_date"), fields["title"], record_id=record_id)
    if body.get("sop_id"):
        saved = load_json_value((existing or {}).get("sop_snapshot_json"), {})
        snapshot = saved if saved.get("id") == int(body["sop_id"]) and not body.get("reapply_sop") else sop_service.snapshot(connection, int(body["sop_id"]))
        connection.execute(
            "UPDATE records SET sop_ref=?, sop_snapshot_json=? WHERE id=?",
            (f"{snapshot['title']} v{snapshot['version']}", json.dumps(snapshot, ensure_ascii=False), record_id),
        )
    elif "sop_ref" in body:
        connection.execute("UPDATE records SET sop_ref=? WHERE id=?", (text(body.get("sop_ref")), record_id))
    if existing:
        record_drafts.clear(connection, record_id)
    audit(connection, "record", record_id, "update" if existing else "create", None, {"title": fields["title"], "kind": fields["kind"]})
    return public_record(one(connection, "SELECT * FROM records WHERE id=?", (record_id,)), connection)


def release_record_effects(connection, record_id):
    for item in rows(connection, "SELECT * FROM record_inputs WHERE record_id=?", (record_id,)):
        if item.get("applied") in (None, 1):
            adjust_remaining(connection, item["lot_id"], item["amount"] or 0)
            connection.execute("UPDATE record_inputs SET applied=0 WHERE id=?", (item["id"],))
    for usage in rows(connection, "SELECT * FROM reagent_usage WHERE record_id=?", (record_id,)):
        if usage.get("applied") in (None, 1):
            bottle_ledger.refund_usage(connection, usage)
        connection.execute("UPDATE reagent_usage SET applied=0 WHERE id=?", (usage["id"],))


def restore_record_effects(connection, record_id):
    for item in rows(connection, "SELECT * FROM record_inputs WHERE record_id=? AND applied=0", (record_id,)):
        adjust_remaining(connection, item["lot_id"], -(item["amount"] or 0))
        connection.execute("UPDATE record_inputs SET applied=1 WHERE id=?", (item["id"],))
    for usage in rows(connection, "SELECT * FROM reagent_usage WHERE record_id=? AND applied=0", (record_id,)):
        if bottle_ledger.reapply_usage(connection, usage):
            connection.execute("UPDATE reagent_usage SET applied=1 WHERE id=?", (usage["id"],))
            continue
        delta = usage.get("stock_delta") or 0
        if delta:
            reagent = one(connection, "SELECT * FROM reagents WHERE id=?", (usage["reagent_id"],))
            if not reagent or reagent.get("stock_qty") is None:
                pass
            elif reagent["stock_qty"] - delta < -1e-9:
                raise ValueError(f"{reagent['name']} 库存不够，不能恢复这条记录")
            else:
                connection.execute("UPDATE reagents SET stock_qty=? WHERE id=?", (reagent["stock_qty"] - delta, reagent["id"]))
        connection.execute("UPDATE reagent_usage SET applied=1 WHERE id=?", (usage["id"],))


def delete_record(connection, record_id):
    record = one(connection, "SELECT * FROM records WHERE id=?", (record_id,))
    if not record or record.get("deleted_at"):
        raise ValueError("找不到这条实验记录")
    trash_put(connection, "record", record_id, {"title": record.get("title"), "kind": record.get("kind")})
    record_drafts.clear(connection, record_id)
    release_record_effects(connection, record_id)
    audit(connection, "record", record_id, "delete", {"title": record.get("title")}, None)
    connection.execute("UPDATE records SET deleted_at=?, updated_at=? WHERE id=?", (now(), now(), record_id))
    return {"ok": True}


def start_study(connection, project_id, body):
    kind = text(body.get("kind") or "qpcr")
    options = options_store.load_options()
    known = {item["id"]: item["label"] for item in options["workflow_types"]}
    if kind not in known:
        raise ValueError("这个实验类型不在选项里")
    name = text(body.get("name")) or known[kind]
    if kind in WORKFLOW_MODULES:
        cursor = connection.execute(
            "INSERT INTO workflows (project_id, kind, name, created_at) VALUES (?,?,?,?)",
            (project_id, kind, name, now()),
        )
        return {"id": cursor.lastrowid, "entity": "workflow", "kind": kind}
    saved = save_record(connection, project_id, {
        "kind": kind,
        "title": name,
        "record_date": datetime.now().strftime("%Y-%m-%d"),
        "status": "计划中",
        "inputs": [],
        "reagents": [],
    })
    return {"id": saved["id"], "entity": "record", "kind": kind}


def record_html(record):
    steps = "".join(
        f"<li>{'完成' if item.get('done') else '未完成'} · {html_text(item.get('text'))}</li>"
        for item in record.get("steps") or []
    )
    table = record.get("results_table") or {}
    header = "".join(f"<th>{html_text(cell)}</th>" for cell in table.get("columns") or [])
    body = "".join(
        "<tr>" + "".join(f"<td>{html_text(cell)}</td>" for cell in row) + "</tr>"
        for row in table.get("rows") or []
    )
    inputs = "、".join(
        f"{html_text(item.get('lot_code'))} {item.get('amount')} {html_text(item.get('unit'))}"
        for item in record.get("inputs") or []
    )
    return (
        f"<h1>{html_text(record.get('title') or '实验记录')}</h1>"
        f"<p>{html_text(record.get('record_date'))} · {html_text(record.get('kind'))} · {html_text(record.get('status'))}</p>"
        f"<h2>目的</h2><p>{html_text(record.get('objective'))}</p>"
        f"<h2>方案</h2><p>{html_text(record.get('protocol')).replace(chr(10), '<br>')}</p>"
        f"<h2>步骤</h2><ul>{steps}</ul>"
        f"<h2>样本</h2><p>{inputs or '无'}</p>"
        f"<h2>结果</h2><p>{html_text(record.get('results')).replace(chr(10), '<br>')}</p>"
        f"<table>{('<tr>' + header + '</tr>') if header else ''}{body}</table>"
        f"<h2>结论</h2><p>{html_text(record.get('conclusion'))}</p>"
    )


def export_record_pdf(connection, record_id):
    record = one(connection, "SELECT * FROM records WHERE id=? AND COALESCE(deleted_at, '')=''", (record_id,))
    if not record:
        raise ValueError("找不到这条实验记录")
    full = public_record(record, connection)
    path = pdf_export.export_pdf(record_html(full), full.get("title") or "实验记录", "portrait")
    return {"name": path.name, "folder": str(path.parent), "path": str(path)}


def open_local_file(raw):
    target = Path(text(raw))
    if not target.is_file():
        raise ValueError("找不到这个文件")
    if os.name != "nt":
        raise ValueError("当前系统不能直接打开文件")
    os.startfile(target)
    return {"ok": True}


def dispatch(method, path, body):
    parts = [part for part in path.split("/") if part]
    if parts == ["api", "health"] and method == "GET":
        return {"ok": True}
    if len(parts) == 3 and parts[0] == "api" and parts[1] in ("daily", "safety", "progress", "record-images"):
        if parts[1] == "daily":
            import daily_board as handler
        elif parts[1] == "progress":
            import progress_report as handler
        elif parts[1] == "record-images":
            import record_images as handler
        else:
            import backup_health as handler
        with LOCK, closing(connect()) as connection, connection:
            return handler.route(connection, method, parts[2], body)
    if len(parts) == 3 and parts[:2] in (["api", "field"], ["api", "bench"]):
        with LOCK, closing(connect()) as connection, connection:
            handler = field_service if parts[1] == "field" else bench_tools
            return handler.route(connection, method, parts[2], body)
    if parts == ["api", "dashboard"] and method in {"GET", "PUT"}:
        with LOCK, closing(connect()) as connection, connection:
            choices = workspace_service.dashboard_options(connection, (body or {}) if method == "PUT" else None)
            if method == "PUT":
                return choices
            return {**catalog_search.feed(connection, choices["limit"]), "choices": choices}
    if parts == ["api", "search"] and method == "POST":
        with LOCK, connect() as connection:
            return catalog_search.search(connection, (body or {}).get("q") if isinstance(body, dict) else "")
    if parts == ["api", "bootstrap"] and method == "GET":
        with LOCK, closing(connect()) as connection:
            return {
                "reagents": ledger_quick.visible_reagents(connection),
                "projects": project_list(connection),
                "toolbar": bench_tools.toolbar(connection),
                "options": options_store.load_options(),
                "reagent_schema": reagent_schema.CATEGORY_FIELDS,
                "reagent_status": list(REAGENT_STATUS),
                "export_settings": export_settings.status(),
                "release_update": release_update.status(DATA),
            }
    if parts == ["api", "update-check"] and method == "GET":
        return release_update.status(DATA)
    if parts == ["api", "update-check"] and method == "POST":
        return release_update.start(DATA, body.get("manual") if isinstance(body, dict) else None)
    if parts == ["api", "update-settings"] and method == "PUT":
        return release_update.save(DATA, body.get("enabled") if isinstance(body, dict) else None)
    if parts == ["api", "export-settings"] and method == "GET":
        return export_settings.status()
    if parts == ["api", "export-settings"] and method == "PUT":
        if not isinstance(body, dict) or "export_directory" not in body:
            raise ValueError("请选择一个导出文件夹，或明确恢复默认。")
        return export_settings.save(body["export_directory"])
    if parts == ["api", "options"] and method == "GET":
        return options_store.load_options()
    if parts == ["api", "options"] and method == "PUT":
        with LOCK, connect() as connection:
            saved = options_store.apply_options(connection, body)
            connection.commit()
            return saved
    if parts == ["api", "options", "fill-defaults"] and method == "POST":
        return options_store.fill_defaults()
    if parts == ["api", "trash"] and method == "GET":
        with LOCK, connect() as connection:
            return list_trash(connection)
    if len(parts) == 4 and parts[:2] == ["api", "trash"] and parts[3] == "restore" and method == "POST":
        with LOCK, connect() as connection:
            result = restore_trash(connection, int(parts[2]))
            connection.commit()
            return result
    if parts == ["api", "audit"] and method == "GET":
        with LOCK, connect() as connection:
            return rows(connection, "SELECT * FROM audit_log ORDER BY id DESC LIMIT 200")
    if parts == ["api", "backup"] and method == "POST":
        return backup_now()
    if parts == ["api", "restore"] and method == "POST":
        return restore_backup((body or {}).get("path"))
    if parts == ["api", "demo"] and method == "POST":
        with LOCK, connect() as connection:
            project_id = load_demo(connection)
            connection.commit()
            return {"project_id": project_id}
    if parts == ["api", "reagents"] and method == "POST":
        fields = reagent_fields(body)
        with LOCK, connect() as connection:
            reagent_id = write_reagent(connection, fields)
            connection.commit()
            return public_reagent(one(connection, "SELECT * FROM reagents WHERE id=?", (reagent_id,)))
    if parts == ["api", "reagents", "template"] and method == "GET":
        return {"filename": "试剂台账模板.csv", "csv": bottle_ledger.template_csv()}
    if parts == ["api", "reagents", "export"] and method == "POST":
        kind = "xlsx" if isinstance(body, dict) and body.get("format") == "xlsx" else "csv"
        with LOCK, connect() as connection:
            return bottle_ledger.export_table(connection, kind)
    if parts == ["api", "reagents", "import"] and method == "POST":
        if not isinstance(body, dict):
            raise ValueError("没有可导入的表格")
        if body.get("xlsx_base64"):
            parsed = bottle_ledger.rows_from_xlsx(base64.b64decode(body["xlsx_base64"]))
        else:
            parsed = bottle_ledger.rows_from_csv(body.get("csv") or "")
        with LOCK, connect() as connection:
            result = bottle_ledger.import_table(connection, parsed, bool(body.get("commit")))
            if result["committed"]:
                connection.commit()
            return result
    if len(parts) == 4 and parts[:2] == ["api", "reagents"] and parts[3] in ledger_quick.MUTATIONS | {"favorite"}:
        with LOCK, closing(connect()) as connection, connection:
            reagent_id = int(parts[2])
            if parts[3] == "quick-use" and method == "GET":
                return ledger_quick.context(connection, reagent_id)
            connection.execute("BEGIN IMMEDIATE")
            if parts[3] == "favorite" and method == "PUT":
                return ledger_quick.favorite(connection, reagent_id, body)
            if parts[3] in ledger_quick.MUTATIONS and method == "POST":
                return ledger_quick.mutate(connection, reagent_id, parts[3], body)
            raise ValueError("试剂操作无效")
    if len(parts) == 4 and parts[:2] == ["api", "reagents"] and parts[3] == "bottles" and method == "GET":
        with LOCK, connect() as connection:
            return bottle_ledger.list_bottles(connection, int(parts[2]))
    if len(parts) == 4 and parts[:2] == ["api", "reagents"] and parts[3] == "bottles" and method == "POST":
        with LOCK, connect() as connection:
            ledger_quick.guard_bottle(connection, int(parts[2]), body or {})
            created = bottle_ledger.add_bottle(connection, int(parts[2]), body or {})
            connection.commit()
            return created
    if len(parts) == 3 and parts[:2] == ["api", "bottles"] and method == "PUT":
        with LOCK, connect() as connection:
            saved = bottle_ledger.update_bottle(connection, int(parts[2]), body or {})
            connection.commit()
            return saved
    if len(parts) == 3 and parts[:2] == ["api", "bottles"] and method == "DELETE":
        with LOCK, connect() as connection:
            result = bottle_ledger.delete_bottle(connection, int(parts[2]))
            connection.commit()
            return result
    if len(parts) == 4 and parts[:2] == ["api", "reagents"] and parts[3] == "usage" and method == "GET":
        with LOCK, connect() as connection:
            return reagent_usage_rows(connection, int(parts[2]))
    if len(parts) == 3 and parts[:2] == ["api", "reagents"] and method in {"PUT", "DELETE"}:
        reagent_id = int(parts[2])
        with LOCK, connect() as connection:
            if method == "DELETE":
                soft_delete_reagent(connection, reagent_id)
            else:
                fields = reagent_fields(body)
                ledger_quick.guard_edit(connection, reagent_id, body, fields)
                write_reagent(connection, fields, reagent_id)
            connection.commit()
            return {"ok": True}
    if parts == ["api", "projects"] and method == "POST":
        title = text(body.get("title"))
        project_type = text(body.get("project_type"))
        if not title:
            raise ValueError("填写实验名称")
        if project_type not in options_store.labels(options_store.load_options(), "project_types"):
            raise ValueError("选择实验类型")
        with LOCK, connect() as connection:
            cursor = connection.execute(
                "INSERT INTO projects (title, project_type, note, created_at) VALUES (?,?,?,?)",
                (title, project_type, text(body.get("note")), now()),
            )
            connection.commit()
            return {"id": cursor.lastrowid}
    if len(parts) == 3 and parts[:2] == ["api", "projects"] and method == "GET":
        with LOCK, connect() as connection:
            return project_payload(connection, int(parts[2]))
    if len(parts) == 3 and parts[:2] == ["api", "projects"] and method == "PUT":
        with LOCK, connect() as connection:
            connection.execute(
                "UPDATE projects SET title=?, project_type=?, note=? WHERE id=?",
                (text(body.get("title")) or "未命名实验", text(body.get("project_type")), text(body.get("note")), int(parts[2])),
            )
            connection.commit()
            return {"ok": True}
    if len(parts) == 3 and parts[:2] == ["api", "projects"] and method == "DELETE":
        with LOCK, connect() as connection:
            soft_delete_project(connection, int(parts[2]))
            connection.commit()
            return {"ok": True}
    if len(parts) == 4 and parts[:2] == ["api", "projects"] and parts[3] == "groups" and method == "POST":
        name = text(body.get("name"))
        code = text(body.get("code"))
        if not name:
            raise ValueError("填写分组名称")
        with LOCK, connect() as connection:
            cursor = connection.execute(
                "INSERT INTO groups (project_id, name, code, sort_order, factors_json) VALUES (?,?,?,?,?)",
                (int(parts[2]), name, code, int(body.get("sort_order") or 0), json.dumps(storage_service.clean_factors(body.get("factors")), ensure_ascii=False)),
            )
            connection.commit()
            return {"id": cursor.lastrowid}
    if len(parts) == 3 and parts[:2] == ["api", "groups"] and method == "PUT":
        with LOCK, connect() as connection:
            group = one(connection, "SELECT * FROM groups WHERE id=?", (int(parts[2]),))
            if not group:
                raise ValueError("找不到这个分组")
            connection.execute(
                "UPDATE groups SET name=?, code=?, factors_json=? WHERE id=?",
                (text(body.get("name")) or group["name"], text(body.get("code")) if "code" in body else group.get("code") or "",
                 json.dumps(storage_service.clean_factors(body.get("factors") if "factors" in body else json.loads(group.get("factors_json") or "{}")), ensure_ascii=False),
                 group["id"]),
            )
            connection.commit()
            saved = one(connection, "SELECT * FROM groups WHERE id=?", (group["id"],))
            return storage_service.attach_factors(saved)
    if parts == ["api", "boxes", "search"] and method == "POST":
        with LOCK, closing(connect()) as connection:
            return storage_service.search_lots(connection, (body or {}).get("q"))
    if parts == ["api", "boxes"] and method == "GET":
        with LOCK, closing(connect()) as connection:
            return storage_service.list_boxes(connection)
    if parts == ["api", "boxes"] and method == "POST":
        with LOCK, connect() as connection:
            created = storage_service.create_box(connection, body or {})
            connection.commit()
            return created
    if len(parts) == 3 and parts[:2] == ["api", "boxes"] and method == "GET":
        with LOCK, connect() as connection:
            return storage_service.box_detail(connection, int(parts[2]))
    if len(parts) == 4 and parts[:2] == ["api", "boxes"] and parts[3] == "preview" and method == "POST":
        with LOCK, closing(connect()) as connection:
            return storage_service.preview_placement(connection,int(parts[2]),(body or {}).get("count",0),(body or {}).get("start",""))
    if len(parts) == 4 and parts[:2] == ["api", "boxes"] and parts[3] == "assign" and method == "POST":
        with LOCK, closing(connect()) as connection, connection:
            return storage_service.assign_unboxed(
                connection, int(parts[2]), (body or {}).get("lot_ids"),
                (body or {}).get("start"), (body or {}).get("positions"),
            )
    if len(parts) == 4 and parts[:2] == ["api", "boxes"] and parts[3] == "place" and method == "POST":
        with LOCK, connect() as connection:
            placed = storage_service.place_lots(
                connection, int(parts[2]), (body or {}).get("lot_ids") or [],
                (body or {}).get("start") or "", (body or {}).get("at") or "",
            )
            connection.commit()
            return placed
    if parts == ["api", "lots", "unboxed"] and method == "GET":
        with LOCK, closing(connect()) as connection:
            return storage_service.unboxed_lots(connection)
    if len(parts) == 4 and parts[:2] == ["api", "lots"] and parts[3] == "undo-move" and method == "POST":
        with LOCK, closing(connect()) as connection, connection:
            return storage_service.undo_move(connection,int(parts[2]))
    if len(parts) == 4 and parts[:2] == ["api", "lots"] and parts[3] == "unbox" and method == "POST":
        with LOCK, connect() as connection:
            result = storage_service.clear_lot(connection, int(parts[2]))
            connection.commit()
            return result
    if len(parts) == 4 and parts[:2] == ["api", "projects"] and parts[3] == "sample-template" and method == "GET":
        return {"filename": "样本模板.csv", "csv": storage_service.sample_template()}
    if len(parts) == 4 and parts[:2] == ["api", "projects"] and parts[3] == "sample-import" and method == "POST":
        with LOCK, closing(connect()) as connection, connection:
            return storage_service.import_samples(connection, int(parts[2]), body)
    if parts == ["api", "sops"] and method == "GET":
        with LOCK, closing(connect()) as connection:
            return sop_service.list_sops(connection, "")
    if parts == ["api", "sops"] and method == "POST":
        with LOCK, connect() as connection:
            saved = sop_service.save_sop(connection, body or {})
            connection.commit()
            return saved
    if len(parts) == 3 and parts[:2] == ["api", "sops"] and method == "GET":
        with LOCK, closing(connect()) as connection:
            return sop_service.snapshot(connection, int(parts[2]))
    if len(parts) == 3 and parts[:2] == ["api", "sops"] and method == "PUT":
        with LOCK, connect() as connection:
            saved = sop_service.save_sop(connection, body or {}, int(parts[2]))
            connection.commit()
            return saved
    if len(parts) == 3 and parts[:2] == ["api", "sops"] and method == "DELETE":
        with LOCK, connect() as connection:
            result = sop_service.delete_sop(connection, int(parts[2]))
            connection.commit()
            return result
    if len(parts) == 4 and parts[:2] == ["api", "sops"] and parts[3] == "copy" and method == "POST":
        with LOCK, connect() as connection:
            saved = sop_service.copy_sop(connection, int(parts[2]))
            connection.commit()
            return saved
    if len(parts) == 4 and parts[:2] == ["api", "projects"] and parts[3] == "timeline" and method == "GET":
        with LOCK, connect() as connection:
            return sop_service.timeline(connection, int(parts[2]))
    if parts == ["api", "labels"] and method == "POST":
        with LOCK, connect() as connection:
            html = storage_service.label_html(connection, (body or {}).get("lot_ids") or [])
            return {"html": html}
    if len(parts) == 3 and parts[:2] == ["api", "groups"] and method == "DELETE":
        with LOCK, connect() as connection:
            used = one(connection, "SELECT COUNT(*) AS n FROM samples WHERE group_id=?", (int(parts[2]),))["n"]
            if used:
                raise ValueError("这个分组下已经有样本")
            connection.execute("DELETE FROM groups WHERE id=?", (int(parts[2]),))
            connection.commit()
            return {"ok": True}
    if len(parts) == 4 and parts[:2] == ["api", "projects"] and parts[3] == "materials" and method == "POST":
        name = text(body.get("name"))
        code = text(body.get("code"))
        if not name:
            raise ValueError("填写材料名称")
        if not CODE_RE.fullmatch(code or ""):
            raise ValueError("短码用 1 到 6 位字母或数字，例如全血用 b")
        with LOCK, connect() as connection:
            exists = one(
                connection,
                "SELECT id FROM material_types WHERE project_id=? AND lower(code)=lower(?)",
                (int(parts[2]), code),
            )
            if exists:
                raise ValueError("这个短码已经用过")
            cursor = connection.execute(
                "INSERT INTO material_types (project_id, name, code) VALUES (?,?,?)",
                (int(parts[2]), name, code),
            )
            connection.commit()
            return {"id": cursor.lastrowid}
    if len(parts) == 3 and parts[:2] == ["api", "material-types"] and method == "DELETE":
        with LOCK, connect() as connection:
            used = one(connection, "SELECT COUNT(*) AS n FROM lots WHERE material_type_id=?", (int(parts[2]),))["n"]
            if used:
                raise ValueError("已经有样本入库使用了这种材料")
            connection.execute("DELETE FROM material_types WHERE id=?", (int(parts[2]),))
            connection.commit()
            return {"ok": True}
    if len(parts) == 4 and parts[:2] == ["api", "projects"] and parts[3] == "stock" and method == "POST":
        with LOCK, connect() as connection:
            created = stock_in(connection, int(parts[2]), body)
            if body.get("box_id"):
                storage_service.place_lots(connection, int(body["box_id"]), created["lot_ids"], body.get("box_start") or "")
            connection.commit()
            return created
    if len(parts) == 4 and parts[:2] == ["api", "projects"] and parts[3] == "stock-batch" and method == "POST":
        codes = []
        for code in body.get("codes") or []:
            cleaned = text(code)
            if cleaned and cleaned not in codes:
                codes.append(cleaned)
        if not codes:
            raise ValueError("没有样本编号")
        if len(codes) > 500:
            raise ValueError("一次最多入库 500 个样本")
        with LOCK, connect() as connection:
            lot_ids = []
            for code in codes:
                created = stock_in(connection, int(parts[2]), {**body, "sample_code": code})
                lot_ids.extend(created["lot_ids"])
            if body.get("box_id"):
                storage_service.place_lots(connection, int(body["box_id"]), lot_ids, body.get("box_start") or "")
            connection.commit()
            return {"count": len(codes), "lot_ids": lot_ids}
    if len(parts) == 3 and parts[:2] == ["api", "samples"] and method == "PUT":
        with LOCK, connect() as connection:
            saved = update_sample(connection, int(parts[2]), body)
            connection.commit()
            return saved
    if len(parts) == 4 and parts[:2] == ["api", "lots"] and parts[3] == "aliquot" and method == "POST":
        with LOCK, connect() as connection:
            created = aliquot_lot(connection, int(parts[2]), body)
            connection.commit()
            return created
    if len(parts) == 4 and parts[:2] == ["api", "lots"] and parts[3] == "derive" and method == "POST":
        with LOCK, connect() as connection:
            created = derive_lot(connection, int(parts[2]), body)
            connection.commit()
            return created
    if len(parts) == 3 and parts[:2] == ["api", "lots"] and method == "PUT":
        with LOCK, connect() as connection:
            saved = update_lot_status(connection, int(parts[2]), body)
            connection.commit()
            return saved
    if len(parts) == 4 and parts[:2] == ["api", "projects"] and parts[3] == "workflows" and method == "POST":
        with LOCK, connect() as connection:
            created = start_study(connection, int(parts[2]), body)
            connection.commit()
            return created
    if len(parts) == 4 and parts[:2] == ["api", "projects"] and parts[3] == "records" and method == "POST":
        with LOCK, connect() as connection:
            saved = save_record(connection, int(parts[2]), body)
            connection.commit()
            return saved
    if len(parts) == 4 and parts[:2] == ["api", "records"] and parts[3] == "draft" and method in {"GET", "PUT"}:
        with LOCK, closing(connect()) as connection, connection:
            return record_drafts.access(connection, int(parts[2]), (body or {}) if method == "PUT" else None)
    if len(parts) == 3 and parts[:2] == ["api", "records"] and method == "PUT":
        with LOCK, connect() as connection:
            current = one(connection, "SELECT project_id FROM records WHERE id=?", (int(parts[2]),))
            if not current:
                raise ValueError("找不到这条实验记录")
            saved = save_record(connection, current["project_id"], body, int(parts[2]))
            connection.commit()
            return saved
    if len(parts) == 3 and parts[:2] == ["api", "records"] and method == "DELETE":
        with LOCK, connect() as connection:
            result = delete_record(connection, int(parts[2]))
            connection.commit()
            return result
    if len(parts) == 4 and parts[:2] == ["api", "records"] and parts[3] == "export" and method == "POST":
        with LOCK, connect() as connection:
            return export_record_pdf(connection, int(parts[2]))
    if parts == ["api", "open-path"] and method == "POST":
        return open_local_file(body.get("path"))
    if len(parts) == 3 and parts[:2] == ["api", "workflows"] and method == "DELETE":
        with LOCK, connect() as connection:
            delete_workflow(connection, int(parts[2]))
            connection.commit()
            return {"ok": True}
    if len(parts) == 4 and parts[:2] == ["api", "workflows"] and parts[3] == "rna" and method == "POST":
        with LOCK, connect() as connection:
            run_id = save_rna(connection, int(parts[2]), body)
            connection.commit()
            return {"id": run_id}
    if len(parts) == 4 and parts[:2] == ["api", "workflows"] and parts[3] == "rt" and method == "POST":
        with LOCK, connect() as connection:
            if body.get("save"):
                result = save_rt(connection, int(parts[2]), body)
                connection.commit()
                return result
            plan = plan_rt(connection, int(parts[2]), body)
            plan.pop("workflow", None)
            return {"plan": plan}
    if len(parts) == 4 and parts[:2] == ["api", "workflows"] and parts[3] == "plate" and method == "POST":
        with LOCK, connect() as connection:
            bench_tools.consume_plate(connection, int(parts[2]), (body or {}).get("plate_draft_token"), body)
            result = save_plate(connection, int(parts[2]), body)
            connection.commit()
            return result
    if len(parts) == 3 and parts[:2] == ["api", "runs"] and method == "PUT":
        with LOCK, connect() as connection:
            result = update_run(connection, int(parts[2]), body)
            connection.commit()
            return result
    if len(parts) == 3 and parts[:2] == ["api", "runs"] and method == "DELETE":
        with LOCK, connect() as connection:
            delete_run(connection, int(parts[2]))
            connection.commit()
            return {"ok": True}
    if parts == ["api", "export-pdf"] and method == "POST":
        html = str(body.get("html") or "")
        if not html.strip():
            raise ValueError("没有可生成的打印内容")
        if len(html) > 1_500_000:
            raise ValueError("打印内容太大")
        orientation = "landscape" if body.get("orientation") == "landscape" else "portrait"
        path = pdf_export.export_pdf(html, body.get("name"), orientation)
        return {"name": path.name, "folder": str(path.parent), "path": str(path)}
    if len(parts) == 4 and parts[:2] == ["api", "workflows"] and parts[3] == "analyze" and method == "POST":
        with LOCK, connect() as connection:
            return analyze_workflow(connection, int(parts[2]), body)
    if parts == ["api", "qpcr", "inspect"] and method == "POST":
        return qpcr_import.inspect_file(body)
    if len(parts) == 4 and parts[:2] == ["api", "workflows"] and parts[3] == "analysis-draft" and method in {"GET", "PUT"}:
        with LOCK, closing(connect()) as connection, connection:
            return qpcr_import.access(connection, int(parts[2]), body if method == "PUT" else None)
    if len(parts) == 4 and parts[:2] == ["api", "workflows"] and parts[3] == "analysis" and method == "POST":
        with LOCK, connect() as connection:
            if body.get("save"):
                result = save_analysis(connection, int(parts[2]), body)
                connection.commit()
                return result
            return analyze_workflow(connection, int(parts[2]), body)
    if len(parts) == 4 and parts[:2] == ["api", "runs"] and parts[3] == "export-analysis" and method == "POST":
        with LOCK, connect() as connection:
            return export_analysis_files(connection, int(parts[2]))
    if parts == ["api", "workspace", "timers"] and method in {"GET", "PUT"}:
        with LOCK, connect() as connection:
            return workspace_service.timers(connection, (body or {}) if method == "PUT" else None)
    if parts == ["api", "workspace", "appearance"] and method in {"GET", "PUT"}:
        with LOCK, closing(connect()) as connection, connection:
            if method == "PUT":
                return workspace_service.save_preferences(connection, body or {})
            return workspace_service.get_preferences(connection)
    if len(parts) == 4 and parts[:2] == ["api", "workflows"] and parts[3] == "draft" and method in {"GET", "PUT"}:
        with LOCK, closing(connect()) as connection, connection:
            workflow_id = int(parts[2])
            if method == "PUT":
                return workspace_service.save_draft(connection, workflow_id, body or {})
            return workspace_service.get_draft(connection, workflow_id)
    if parts[:3] == ["api", "assays", "templates"]:
        with LOCK, closing(connect()) as connection, connection:
            if len(parts) == 4 and method == "GET":
                return assay_templates.list_templates(connection, parts[3])
            if len(parts) == 4 and method == "POST":
                return assay_templates.create(connection, parts[3], body)
            if len(parts) == 5 and method == "DELETE":
                return assay_templates.remove(connection, parts[3], parts[4])
        raise ValueError("不支持的排布模板操作")
    if parts == ["api", "assays", "parse-table"] and method == "POST":
        return assay_service.parse_signal_table(assay_service.grid_from_body(body or {}))
    if parts == ["api", "assays", "elisa"] and method == "POST":
        return assay_service.compute_elisa(body or {})
    if parts == ["api", "assays", "bca"] and method == "POST":
        return assay_service.compute_bca(body or {})
    if parts == ["api", "assays", "balance"] and method == "POST":
        return assay_service.balance_rows((body or {}).get("rows") or [], body.get("target_ug") or 20, body.get("final_ul") or 20, body.get("buffer_fold") or 5)
    if parts == ["api", "lots", "concentrations"] and method == "POST":
        with LOCK, connect() as connection:
            result = assay_service.write_concentrations(connection, (body or {}).get("items") or [], (body or {}).get("project_id"))
            connection.commit()
            return result
    if len(parts) == 4 and parts[:2] == ["api", "workflows"] and parts[3] == "extract" and method == "POST":
        with LOCK, connect() as connection:
            workflow = one(connection, "SELECT project_id FROM workflows WHERE id=?", (int(parts[2]),))
            if not workflow:
                raise ValueError("找不到这个实验")
            result = workspace_service.once(
                connection, f"extract:{parts[2]}", body or {},
                lambda: assay_service.extract_proteins(connection, workflow["project_id"], body or {}),
            )
            connection.commit()
            return result
    if len(parts) == 4 and parts[:2] == ["api", "workflows"] and parts[3] == "assay" and method == "POST":
        with LOCK, connect() as connection:
            result = workspace_service.once(
                connection, f"assay:{parts[2]}", body or {},
                lambda: assay_service.save_run(connection, int(parts[2]), body or {}),
            )
            connection.commit()
            return result
    if parts == ["api", "assays", "wb"] and method == "POST":
        return assay_service.normalize_wb(body or {})
    if parts == ["api", "assays", "animal"] and method == "POST":
        return assay_service.animal_curve(body or {})
    if len(parts) == 4 and parts[:2] == ["api", "projects"] and parts[3] == "harvest" and method == "POST":
        with LOCK, connect() as connection:
            result = workspace_service.once(
                connection, f"harvest:{parts[2]}", body or {},
                lambda: assay_service.harvest_cells(connection, int(parts[2]), body or {}),
            )
            connection.commit()
            return result
    if parts == ["api", "preview-image"] and method == "POST":
        return assay_service.read_image((body or {}).get("path"))
    if parts == ["api", "layout"] and method == "POST":
        return calc.layout_plate(
            body.get("orientation") or "sample_row",
            body.get("sample_lines") or [],
            body.get("gene_lines") or [],
            int(body.get("replicates") or 2),
        )
    raise ValueError("没有这个功能")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print("[lab-bench]", self.address_string(), fmt % args, flush=True)

    def do_GET(self):
        path = urlparse(self.path).path
        parts = [part for part in path.split("/") if part]
        if len(parts) == 4 and parts[:2] == ["api", "runs"] and parts[3] == "plot":
            self._plot(int(parts[2]))
            return
        if path.startswith("/api/"):
            self._api("GET")
            return
        self._static(path)

    def _plot(self, run_id):
        try:
            with LOCK, connect() as connection:
                run = one(connection, "SELECT * FROM runs WHERE id=?", (run_id,))
            if not run or not run.get("calc_json"):
                raise ValueError("这次分析还没有图")
            payload = json.loads(run["calc_json"])
            chart = _analysis_chart(payload)
            png = analysis_plot(chart)
        except Exception as exc:
            self._json({"error": str(exc)}, 400)
            return
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.send_header("Content-Length", str(len(png)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(png)

    def do_POST(self):
        self._api("POST")

    def do_PUT(self):
        self._api("PUT")

    def do_DELETE(self):
        self._api("DELETE")

    def _body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 <= length <= 16_000_000:
            raise ValueError("文件太大")
        raw = self.rfile.read(length) if length else b""
        if not raw:
            return {}
        return json.loads(raw.decode("utf-8"))

    def _api(self, method):
        try:
            path = "/" + "/".join(part for part in urlparse(self.path).path.split("/") if part)
            if path.startswith("/api/"):
                port = self.server.server_port
                host = self.headers.get("Host", "")
                origin = self.headers.get("Origin")
                valid_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
                if host not in valid_hosts or (origin and origin != f"http://{host}"):
                    self._json({"error": "请从本机实验登记本窗口进行此操作。"}, 403)
                    return
                if method in {"POST", "PUT"} and self.headers.get_content_type() != "application/json":
                    self._json({"error": "请在实验登记本窗口中操作。"}, 415)
                    return
            payload = self._body() if method in {"POST", "PUT"} else {}
            result = dispatch(method, path, payload)
            self._json({"ok": True} if result is None else result)
        except ValueError as exc:
            self._json({"error": str(exc)}, 400)
        except Exception as exc:
            self._json({"error": f"处理失败：{exc}"}, 500)

    def _json(self, payload, status=200):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _static(self, path):
        rel = path.lstrip("/") or "index.html"
        if rel == "mobile/":
            rel += "index.html"
        target = (STATIC / rel).resolve()
        root = STATIC.resolve()
        if root != target and root not in target.parents:
            self.send_error(404)
            return
        if not target.is_file():
            self.send_error(404)
            return
        data = target.read_bytes()
        if rel == "index.html" and initial_theme() == "graphite-dark":
            data = data.replace(b'data-theme="graphite"', b'data-theme="graphite-dark"', 1)
        mime = {".html": "text/html", ".css": "text/css", ".js": "text/javascript",
                ".webmanifest": "application/manifest+json"}.get(target.suffix) \
            or mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", f"{mime}; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)


def self_check():
    global DB_PATH
    original = DB_PATH
    original_options = options_store.OPTIONS_PATH
    DB_PATH = DATA / "_check.sqlite"
    options_store.OPTIONS_PATH = DATA / "_check_options.json"
    if DB_PATH.exists():
        DB_PATH.unlink()
    if options_store.OPTIONS_PATH.exists():
        options_store.OPTIONS_PATH.unlink()
    try:
        init_db()
        project_id = dispatch("POST", "/api/demo", {})["project_id"]
        detail = dispatch("GET", f"/api/projects/{project_id}", {})
        codes = {lot["lot_code"]: lot for lot in detail["lots"]}
        assert "T1b" in codes and "T1b-RNA" in codes and "T1b-cDNA" in codes
        assert abs(codes["T1b"]["remaining_ul"] - 1800) < 1e-6
        assert abs(codes["T1b-RNA"]["remaining_ul"] - (50 - 6.25)) < 1e-6
        plate = next(run for run in detail["workflows"][0]["runs"] if run["step"] == "qpcr")
        assert len(plate["wells"]) == 32
        assert plate["wells"][0]["label"] == "T1"
        cdnas = [lot for lot in detail["lots"] if lot["level"] == "cdna"]
        genes = []
        seen_genes = set()
        for well in plate["wells"]:
            if well["gene"] in seen_genes:
                continue
            seen_genes.add(well["gene"])
            genes.append({"gene": well["gene"], "primer_id": well["primer_id"]})
        laid = calc.layout_plate(
            "strip8",
            [
                {"sample_id": cdnas[0]["sample_id"], "lot_id": cdnas[0]["id"], "label": "IRC", "role": "irc", "dilution": "10倍"},
                {"sample_id": cdnas[1]["sample_id"], "lot_id": cdnas[1]["id"], "label": "T2", "dilution": "10倍"},
            ],
            genes[:1],
            2,
        )
        saved = dispatch("POST", f"/api/workflows/{detail['workflows'][0]['id']}/plate", {
            "run_date": "2026-11-05",
            "title": "八联排",
            "orientation": "strip8",
            "replicates": 2,
            "wells": laid["wells"],
            "uses": [],
        })
        detail = dispatch("GET", f"/api/projects/{project_id}", {})
        strip = next(run for run in detail["workflows"][0]["runs"] if run["id"] == saved["id"])
        assert strip["orientation"] == "strip8"
        assert strip["wells"][0]["role"] == "irc" and strip["wells"][0]["row_letter"] == "A"
        csv_rows = ["Well,Cq"]
        for well in strip["wells"]:
            cq = 20 if well["role"] == "irc" else 22
            csv_rows.append(f"{well['row_letter']}{int(well['col_num']):02d},{cq}")
        checked = dispatch("POST", f"/api/workflows/{detail['workflows'][0]['id']}/analyze", {
            "references": ["GAPDH"],
            "control_group": "C",
            "plates": [{
                "run_id": strip["id"],
                "filename": "strip.csv",
                "content_base64": base64.b64encode("\n".join(csv_rows).encode("utf-8")).decode("ascii"),
            }],
        })
        assert checked["plates"][0]["matched"] == len(strip["wells"])
        assert checked["expression"] == []
        dispatch("DELETE", f"/api/runs/{strip['id']}", {})
        dispatch("DELETE", f"/api/runs/{plate['id']}", {})
        dispatch("DELETE", f"/api/runs/{next(run['id'] for run in detail['workflows'][0]['runs'] if run['step']=='rt')}", {})
        try:
            dispatch("DELETE", f"/api/runs/{next(run['id'] for run in detail['workflows'][0]['runs'] if run['step']=='rt')}", {})
        except ValueError:
            pass
        detail = dispatch("GET", f"/api/projects/{project_id}", {})
        rna = next(lot for lot in detail["lots"] if lot["lot_code"] == "T1b-RNA")
        assert abs(rna["remaining_ul"] - 50) < 1e-6
        rna_run = next(run for run in detail["workflows"][0]["runs"] if run["step"] == "rna")
        dispatch("PUT", f"/api/runs/{rna_run['id']}", {
            "run_date": rna_run["run_date"],
            "used": 200,
            "used_unit": "μL",
            "out_volume": 50,
            "items": [
                {"lot_id": item["lot_id"], "concentration": 90 if item["lot_code"].startswith("T1") else 40}
                for item in rna_run["inputs"]
            ],
        })
        detail = dispatch("GET", f"/api/projects/{project_id}", {})
        rna = next(lot for lot in detail["lots"] if lot["lot_code"] == "T1b-RNA")
        assert abs(rna["concentration"] - 90) < 1e-6
        assert abs(next(lot["remaining_ul"] for lot in detail["lots"] if lot["lot_code"] == "T1b") - 1800) < 1e-6
        options = options_store.load_options()
        options["reagent_categories"][0]["label"] = "试剂盒甲"
        options["storage_conditions"] = ["常温", "4℃", "冷冻20", "-80℃"]
        options["renames"] = {"storage_conditions": {"-20℃": "冷冻20"}}
        with connect() as connection:
            options_store.apply_options(connection, options)
            connection.commit()
        renamed = dispatch("GET", "/api/bootstrap", {})
        assert any(item["category"] == "试剂盒甲" for item in renamed["reagents"])
        assert all(item["storage"] != "-20℃" for item in renamed["reagents"])
        options = options_store.load_options()
        options["workflow_types"].append({"id": "elisa", "label": "ELISA"})
        with connect() as connection:
            options_store.apply_options(connection, options)
            connection.commit()
        created = dispatch("POST", f"/api/projects/{project_id}/workflows", {"kind": "elisa", "name": "ELISA"})
        generic = dispatch("POST", f"/api/projects/{project_id}/workflows", {"kind": "histology", "name": "染色"})
        with connect() as connection:
            names = table_names(connection)
        assert {"records", "record_inputs", "reagent_usage", "trash", "audit_log"} <= names
        assert created["entity"] == "workflow" and created["kind"] == "elisa"
        assert generic["entity"] == "record" and generic["kind"] == "histology"
        detail = dispatch("GET", f"/api/projects/{project_id}", {})
        assert any(item["name"] == "ELISA" and item["kind"] == "elisa" for item in detail["workflows"])
        assert any(item["title"] == "染色" and item["kind"] == "histology" for item in detail["records"])
        qpcr = dispatch("POST", f"/api/projects/{project_id}/workflows", {"kind": "qpcr", "name": "另一块 qPCR"})
        assert qpcr["entity"] == "workflow" and qpcr["kind"] == "qpcr"
        boot = dispatch("GET", "/api/bootstrap", {})
        reagent_id = boot["reagents"][0]["id"]
        dispatch("DELETE", f"/api/reagents/{reagent_id}", {})
        hidden = dispatch("GET", "/api/bootstrap", {})
        assert all(item["id"] != reagent_id for item in hidden["reagents"])
        trash = dispatch("GET", "/api/trash", {})
        entry = next(item for item in trash if item["entity"] == "reagent" and item["entity_id"] == reagent_id)
        assert entry["restorable"]
        dispatch("POST", f"/api/trash/{entry['id']}/restore", {})
        restored = dispatch("GET", "/api/bootstrap", {})
        assert any(item["id"] == reagent_id for item in restored["reagents"])
        assert dispatch("GET", "/api/audit", {})
        print("server self-check ok")
    finally:
        DB_PATH = original
        options_store.OPTIONS_PATH = original_options
        for check in (DATA / "_check.sqlite", DATA / "_check_options.json"):
            if check.exists():
                try:
                    check.unlink()
                except OSError:
                    pass


def main():
    import sys
    if "--check" in sys.argv:
        self_check()
        return
    init_db()
    port = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else 8731
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"实验登记本预览  http://127.0.0.1:{port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
