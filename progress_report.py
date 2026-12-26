"""Read-only project brief. Only dated source titles, identifiers and states leave SQLite."""

import base64
from datetime import date, datetime, timedelta
from hashlib import sha256
from io import BytesIO
import json
import re
from zipfile import ZipFile

from analysis_xlsx import write_workbook


_GROUPS = ("本期进展", "待跟进")
_SOURCES = {"run": "实验", "record": "记录", "plan": "安排"}
_STEPS = {"rna": "RNA 提取", "rt": "反转录", "qpcr": "孔板", "analysis": "表达分析",
          "elisa_plate": "孔板与标曲", "elisa_analysis": "定量分析", "bca_extract": "裂解派生",
          "bca_quant": "定量与配平", "wb_gel": "上样", "wb_blot": "抗体与曝光",
          "wb_quant": "灰度定量", "animal_plan": "给药方案", "animal_series": "纵表与曲线",
          "cell_log": "处理与收获"}
_CHANGED = "来源或日期已变化，请刷新周报并重新核对勾选项。"


def _day(value):
    if isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        try:
            day = date.fromisoformat(value)
            if 1900 <= day.year <= 9998:
                return day
        except ValueError:
            pass
    raise ValueError("请选择有效日期（1900 至 9998 年）。")


def _range(body, today):
    period = body.get("period", "week")
    if period == "custom":
        start, end = _day(body.get("start")), _day(body.get("end"))
        if start > end:
            raise ValueError("结束日期不能早于开始日期。")
    elif period == "last7":
        start, end = today - timedelta(days=6), today
    elif period in ("week", "previous"):
        start = today - timedelta(days=today.weekday() + (7 if period == "previous" else 0))
        end = start + timedelta(days=6)
    else:
        raise ValueError("请选择周报日期范围。")
    return start.isoformat(), end.isoformat()


def _title(value, default):
    # A pasted line break or tab must not produce extra bullets or spreadsheet cells.
    return " ".join(str(value or "").split()) or default


def _plans(db, project, start, end):
    # daily_board indexes plans by bucket, nominal date and id. The handoff bucket
    # itself indicates an outstanding handoff. Never retrieve its free text.
    for bucket in ("open", "handoff", "archive"):
        prefix = "daily.v1." + bucket + "."
        rows = db.execute("""
            SELECT key, json_extract(value,'$.project_id'), json_extract(value,'$.date'),
                   json_extract(value,'$.id'), json_extract(value,'$.title'),
                   json_extract(value,'$.start'), json_extract(value,'$.end'),
                   json_extract(value,'$.state')
            FROM workspace_preferences
            WHERE key>=? AND key<? AND json_valid(value)
              AND json_type(value,'$.project_id')='integer'
              AND (? IS NULL OR json_extract(value,'$.project_id')=?)
              AND json_extract(value,'$.state') IN ('open','done')
            """, (prefix + start + ".", prefix + end + ".~", project, project))
        for key, pid, day, uid, title, begin, finish, state in rows:
            if (not isinstance(uid, str) or not re.fullmatch("[0-9a-f]{32}", uid)
                    or key != f"{prefix}{day}.{uid}" or (state == "open") != (bucket == "open")):
                continue
            status = {"open": "待办", "handoff": "已完成，待交接", "archive": "已完成"}[bucket]
            hours = "–".join(t for t in (begin, finish) if isinstance(t, str)
                             and re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", t))
            yield pid, day, uid, title, status, hours


def _preview(db, body, today):
    start, end = _range(body, today)
    project = body.get("project_id")
    if project is not None and (type(project) is not int or project <= 0):
        raise ValueError("请选择有效项目。")
    projects = {pid: _title(name, f"未命名项目 #{pid}") for pid, name in db.execute(
        "SELECT id, title FROM projects WHERE COALESCE(deleted_at,'')='' ORDER BY id DESC")}
    if project is not None and project not in projects:
        raise ValueError("项目已移除或不存在，请重新选择项目。")

    items = []

    def add(kind, pid, day, uid, title, status, hours="", workflow_id=None):
        if pid not in projects or not isinstance(day, str):
            return
        try:
            _day(day)
        except ValueError:
            return  # An undated or invalid entry cannot be placed in a reporting period.
        if not start <= day <= end:
            return
        source = _SOURCES[kind]
        title = _title(title, f"未命名{source}")
        if status not in ("已完成", "待办", "已完成，待交接", "计划中", "进行中", "失败需重做"):
            status = "状态待核对"
        if status == "待办" and day < today.isoformat():
            status = "逾期待办"
        short = str(uid)[:8] if kind == "plan" else str(uid)
        label = f"{source} #{short}"
        when = (day[5:] if start[:4] == end[:4] else day) + (" " + hours if hours else "")
        prefix = f"【{projects[pid]}】" if project is None else ""
        items.append({"key": f"{kind}:{uid}", "kind": kind, "id": uid, "workflow_id": workflow_id,
                      "project_id": pid, "date": day, "time": hours, "title": title, "status": status,
                      "group": _GROUPS[0 if status == "已完成" else 1], "source": label,
                      "line": f"• {when}  {prefix}{title}（{status}，{label}）"})

    params = start, end, project, project
    for pid, day, uid, title, status, wid, name, step in db.execute("""
            SELECT w.project_id, r.run_date, r.id, r.title, r.status, w.id, w.name, r.step
            FROM runs r JOIN workflows w ON w.id=r.workflow_id
            WHERE r.run_date BETWEEN ? AND ? AND (? IS NULL OR w.project_id=?)
            """, params):
        parts = dict.fromkeys((_title(name, ""), _title(title, _STEPS.get(step, ""))))
        add("run", pid, day, uid, " · ".join(filter(None, parts)), status, workflow_id=wid)
    for row in db.execute("""
            SELECT project_id, record_date, id, title, status FROM records
            WHERE COALESCE(deleted_at,'')='' AND record_date BETWEEN ? AND ?
              AND (? IS NULL OR project_id=?)
            """, params):
        add("record", *row)
    for plan in _plans(db, project, start, end):
        add("plan", *plan)

    items.sort(key=lambda r: (r["group"] != _GROUPS[0], r["date"], r["time"] or "24:00",
                              r["project_id"], r["kind"], r["id"]))
    scope = projects[project] if project is not None else "全部项目"
    heading = f"项目周报｜{scope}\n{start} 至 {end}（按登记日期，状态截至 {today}）"
    revision = sha256(json.dumps([project, heading, items], ensure_ascii=False).encode()).hexdigest()
    return {"today": today.isoformat(), "start": start, "end": end, "project_id": project,
            "projects": [{"id": pid, "title": title} for pid, title in projects.items()],
            "heading": heading, "groups": list(_GROUPS), "items": items, "revision": revision}


def _workbook(brief, details):
    # Keep the shared writer's inline strings (including leading =, +, - and @)
    # and frozen header. Give the long Chinese labels room when Excel first opens.
    blob = write_workbook([("组会提要", brief), ("来源明细", details)])
    widths = {"xl/worksheets/sheet1.xml": [115],
              "xl/worksheets/sheet2.xml": [15, 15, 17, 30, 52, 22, 12, 36, 14, 14, 40]}
    out = BytesIO()
    with ZipFile(BytesIO(blob)) as src, ZipFile(out, "w") as dest:
        for entry in src.infolist():
            data = src.read(entry)
            if entry.filename in widths:
                cols = "".join(f'<col min="{i}" max="{i}" width="{w}" customWidth="1"/>'
                               for i, w in enumerate(widths[entry.filename], 1))
                data = data.replace(b"<sheetData>", f"<cols>{cols}</cols><sheetData>".encode(), 1)
                if entry.filename.endswith("sheet2.xml"):
                    data = data.replace(b"</sheetData>", (
                        f'</sheetData><autoFilter ref="A1:K{len(details)}"/>').encode(), 1)
            dest.writestr(entry, data)
    return out.getvalue()


def _export(report, body):
    if body.get("revision") != report["revision"]:
        raise ValueError(_CHANGED)
    keys = body.get("selected")
    if not isinstance(keys, list) or not keys or any(not isinstance(k, str) for k in keys):
        raise ValueError("请先勾选要导出的条目。")
    selected = set(keys)
    items = [r for r in report["items"] if r["key"] in selected]
    if len(items) != len(keys) or len(selected) != len(keys):
        raise ValueError(_CHANGED)
    projects = {p["id"]: p["title"] for p in report["projects"]}
    brief = [[line] for line in report["heading"].splitlines()]
    details = [["归类", "登记日期", "安排时间", "项目", "事项", "当前状态", "来源", "来源编号",
                "项目编号", "实验编号", "组会补充 / 下一步"]]
    for group in report["groups"]:
        rows = [r for r in items if r["group"] == group]
        if rows:
            brief.extend([[], [f"{group}（{len(rows)} 项）"]])
        for r in rows:
            brief.append([r["line"]])
            details.append([group, r["date"], r["time"], projects[r["project_id"]], r["title"],
                            r["status"], _SOURCES[r["kind"]], str(r["id"]), str(r["project_id"]),
                            str(r["workflow_id"] or ""), ""])
    return {"filename": f"项目周报_{report['start']}_{report['end']}.xlsx",
            "xlsx_base64": base64.b64encode(_workbook(brief, details)).decode("ascii")}


def route(connection, method, action, body):
    """The caller owns the transaction. Export re-reads the reviewed rows by key."""
    if method == "GET" and action == "preview" and body is None:
        body = {}
    if (method, action) not in (("GET", "preview"), ("POST", "preview"), ("POST", "export")):
        raise ValueError("没有这个周报操作。")
    if not isinstance(body, dict):
        raise ValueError("请提交有效的周报筛选条件。")
    if not connection.in_transaction:
        connection.execute("BEGIN")
    report = _preview(connection, body, datetime.now().date())
    return _export(report, body) if action == "export" else report
