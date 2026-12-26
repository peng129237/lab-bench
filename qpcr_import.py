"""Read instrument exports without side effects, and manage explicit local drafts."""

import base64
import binascii
import hashlib
import json
import math
import uuid
import zipfile
import zlib
from datetime import datetime

import calc
from workspace_service import encode


MAX_FILE_BYTES = 8_000_000
_PREFIX = "qpcr-analysis:"


def inspect_file(body):
    if not isinstance(body, dict):
        raise ValueError("请选择仪器导出的 Cq 文件")
    name = str(body.get("filename") or "")
    if not name.lower().endswith((".xlsx", ".csv", ".txt", ".tsv")) or name.startswith("~$"):
        raise ValueError("请选择 XLSX、CSV、TSV 或 TXT 文件，旧版 XLS 请先另存为 XLSX")
    raw = body.get("content_base64")
    if not isinstance(raw, str) or not raw:
        raise ValueError("文件为空，请重新选择")
    if len(raw) > 4 * ((MAX_FILE_BYTES + 2) // 3):
        raise ValueError("单个文件不能超过 8 MB")
    try:
        blob = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("文件没有读全，请重新选择") from exc
    if len(blob) > MAX_FILE_BYTES:
        raise ValueError("单个文件不能超过 8 MB")
    try:
        if name.lower().endswith(".xlsx"):
            calc.check_xlsx(blob)
        tables = calc.parse_cq_tables(name, blob)
    except (zipfile.BadZipFile, IndexError, RuntimeError, EOFError, zlib.error) as exc:
        raise ValueError("无法读取工作簿，请重新导出或另存为 CSV") from exc
    results = []
    for table in tables:
        sheet = table.get("sheet") or ""
        if "error" in table:
            results.append({"sheet": sheet, "error": table["error"]})
            continue
        if table.get("unsupported_wells"):
            places = "、".join(table["unsupported_wells"])
            results.append({"sheet": sheet, "error": f"孔位 {places} 超出 A1–H12，请按 96 孔板拆分后重试"})
            continue
        duplicates = list(dict.fromkeys(table["duplicate_wells"]))
        if duplicates:
            places = "、".join(duplicates[:6]) + (" 等" if len(duplicates) > 6 else "")
            results.append({"sheet": sheet, "error": f"孔位 {places} 重复，请按板或通道拆分后重试"})
            continue
        points = [{key: point[key] for key in ("row", "col", "cq", "cq_raw", "sample_hint", "target_hint")}
                  for point in table["points"]]
        results.append({"sheet": sheet, "points": points, "skipped_rows": table["skipped_rows"]})
    return {"tables": results}


def revision(run, wells=()):
    """A saved analysis or plate layout must still match the user's starting copy."""
    source = [run[k] for k in ("id", "workflow_id", "step", "title", "run_date", "note", "calc_json")]
    if run["step"] == "qpcr":
        source.append(sorted((dict(w) for w in wells), key=lambda w: (w["row_letter"], w["col_num"])))
    return hashlib.sha256(encode(source).encode("utf-8")).hexdigest()


def clear(connection, workflow_id):
    connection.execute("DELETE FROM workspace_preferences WHERE key=?", (_PREFIX + str(workflow_id),))


def clear_project(connection, project_id):
    connection.execute(
        "DELETE FROM workspace_preferences WHERE key IN (SELECT ? || id FROM workflows WHERE project_id=?)",
        (_PREFIX, project_id),
    )


def _entry(connection, workflow_id):
    row = connection.execute(
        "SELECT value FROM workspace_preferences WHERE key=?", (_PREFIX + str(workflow_id),)
    ).fetchone()
    return json.loads(row["value"]) if row else {}


def _check_source(connection, workflow_id, run_id, step, expected):
    if type(run_id) is not int or not 0 < run_id < 2**63:
        raise ValueError("孔板或来源分析的编号不正确")
    run = connection.execute("SELECT * FROM runs WHERE id=? AND workflow_id=? AND step=?",
                             (run_id, workflow_id, step)).fetchone()
    wells = connection.execute("SELECT * FROM plate_wells WHERE run_id=?", (run_id,)) if step == "qpcr" else ()
    if not run or not expected or revision(run, wells) != expected:
        raise ValueError("孔板或来源分析已修改或删除，请重新打开流程并核对")


def verify_history(connection, workflow_id, item):
    if item.get("source_analysis_id") is not None:
        _check_source(connection, workflow_id, item["source_analysis_id"], "analysis",
                      item.get("source_analysis_revision"))


def _check_file(file):
    texts = {"name", "reason", "basis", "duplicate"}
    if (not isinstance(file, dict) or set(file) - texts - {"sourceId", "points", "target"}
            or not all(isinstance(file.get(k, ""), str) for k in texts)
            or not isinstance(file.get("points"), list) or not file["points"]):
        raise ValueError("暂存结果格式不正确")
    seen = set()
    for point in file["points"]:
        if (not isinstance(point, dict) or set(point) - {"row", "col", "cq", "cq_raw", "sample_hint", "target_hint"}
                or point.get("row") not in calc.ROWS or type(point.get("col")) is not int
                or not 1 <= point["col"] <= 12 or (point["row"], point["col"]) in seen
                or not all(isinstance(point.get(k, ""), str) for k in ("cq_raw", "sample_hint", "target_hint"))):
            raise ValueError("暂存结果中的孔位无效或重复")
        seen.add((point["row"], point["col"]))
        cq = point.get("cq")
        if cq is not None and (type(cq) not in (int, float) or abs(cq) > 1e308 or not math.isfinite(cq)):
            raise ValueError("暂存 Cq 数值无效")


def _check_draft(connection, workflow_id, draft):
    texts = {"title", "note", "date", "control", "dilution"}
    fields = {"workflowId", "editId", "files", "plateIds", "references", "excluded", "unmatched", "links"}
    if (not isinstance(draft, dict) or set(draft) - texts - fields or type(draft.get("workflowId")) is not int
            or draft["workflowId"] != workflow_id
            or not all(isinstance(draft.get(k), str) for k in texts)
            or not all(isinstance(draft.get(k), list) for k in ("plateIds", "references", "unmatched"))
            or not all(isinstance(g, str) for g in draft["references"])
            or not all(isinstance(draft.get(k), dict) for k in ("files", "excluded", "links"))
            or not all(isinstance(v, str) for v in draft["excluded"].values())):
        raise ValueError("请检查当前流程的分析暂存内容")
    sources = [] if draft.get("editId") is None else [draft["editId"]]
    plates = draft["plateIds"][:]
    for key in set(draft["files"]) | set(draft["excluded"]):
        if not key.isdecimal() or not key.isascii() or str(int(key)) != key:
            raise ValueError("暂存里的孔板编号不正确")
        plates.append(int(key))
    for item in list(draft["files"].values()) + draft["unmatched"]:
        _check_file(item)
        if item.get("sourceId") is not None:
            sources.append(item["sourceId"])
        if item.get("target") is not None:
            plates.append(item["target"])
    if any(type(i) is not int or not 0 < i < 2**63 for i in plates + sources):
        raise ValueError("暂存里的记录编号不正确")
    if len(set(draft["plateIds"])) != len(draft["plateIds"]) or set(draft["links"]) != {str(i) for i in plates + sources}:
        raise ValueError("暂存的孔板或来源分析不完整")
    for step, ids in (("analysis", sources), ("qpcr", plates)):
        for run_id in set(ids):
            _check_source(connection, workflow_id, run_id, step, draft["links"][str(run_id)])


def access(connection, workflow_id, body=None):
    workflow = connection.execute(
        """SELECT w.id FROM workflows w JOIN projects p ON p.id=w.project_id
           WHERE w.id=? AND w.kind='qpcr' AND COALESCE(p.deleted_at,'')=''""", (workflow_id,)
    ).fetchone()
    if not workflow:
        raise ValueError("找不到当前 qPCR 流程")
    entry = _entry(connection, workflow_id)
    if body is None:
        if entry:
            try:
                _check_draft(connection, workflow_id, entry["draft"])
            except ValueError as exc:
                return {"draft": None, "draft_token": entry["draft_token"], "stale": str(exc)}
        return {"draft": None, **entry}
    if not isinstance(body, dict) or "draft" not in body:
        raise ValueError("缺少暂存内容")
    if body.get("draft_token") != entry.get("draft_token"):
        raise ValueError("暂存已在其他窗口变更，请重新打开流程后核对")
    if body["draft"] is None:
        clear(connection, workflow_id)
        return {"draft": None}
    _check_draft(connection, workflow_id, body["draft"])
    result = {"draft": body["draft"], "draft_token": uuid.uuid4().hex,
              "updated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S")}
    encoded = encode(result)
    if len(encoded.encode("utf-8")) > MAX_FILE_BYTES:
        raise ValueError("暂存超过 8 MB，请移除不需要的结果")
    connection.execute("INSERT INTO workspace_preferences(key,value) VALUES (?,?) "
                       "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (_PREFIX + str(workflow_id), encoded))
    return {"draft_token": result["draft_token"], "updated_at": result["updated_at"]}


def before_save(connection, workflow_id, run_id, body):
    if run_id and body.get("analysis_revision"):
        _check_source(connection, workflow_id, run_id, "analysis", body["analysis_revision"])
    token = body.get("analysis_draft_token")
    if not token:
        return False
    entry = _entry(connection, workflow_id)
    if token != entry.get("draft_token") or entry["draft"].get("editId") != run_id:
        raise ValueError("暂存已变更，请重新打开当前流程后核对")
    _check_draft(connection, workflow_id, entry["draft"])
    return True
