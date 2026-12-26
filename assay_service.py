"""ELISA、BCA、WB、动物和细胞实验的保存与计算入口。"""

from __future__ import annotations

import base64
import json
import math
import re

import calc_assays
import plot_assays
import xlsx_assays


def _curve(fit, low, high):
    if high <= low:
        high = low + 1
    xs = [low + (high - low) * index / 39 for index in range(40)]
    if fit.get("model") == "4pl":
        ys = calc_assays.four_pl(xs, fit["a"], fit["b"], fit["c"], fit["d"]).tolist()
    elif fit.get("model") == "quadratic":
        ys = [fit["intercept"] + fit["slope"] * value + fit["square"] * value ** 2 for value in xs]
    else:
        ys = [calc_assays.linear_predict(value, fit) for value in xs]
    return xs, ys


def compute_elisa(body):
    standards = body.get("standards") or []
    samples = body.get("samples") or []
    result = calc_assays.quantify(standards, samples, body.get("model") or "linear", body.get("blank_signals") or [])
    summary = calc_assays.replicate_summary(result["rows"])
    comparisons = calc_assays.compare_groups(summary, body.get("control") or "")
    low, high = result["range"]
    curve = _curve(result["fit"], low, high)
    plot = plot_assays.standard_curve(
        [point["concentration"] for point in standards],
        result and [point["signal"] - result["blank"] for point in standards],
        curve,
        body.get("unit") or "浓度",
        "空白扣除后的信号",
    )
    groups = []
    values = []
    for row in summary:
        if row.get("group") and row.get("mean") is not None:
            if row["group"] not in groups:
                groups.append(row["group"])
                values.append([])
            values[groups.index(row["group"])].append(row["mean"])
    bars = plot_assays.bar_scatter(groups, values, body.get("unit") or "浓度") if groups else b""
    payload = {
        **result, "summary": summary, "comparisons": comparisons,
        "qc_wells": body.get("qc_wells") or [],
        "plate_signal": [{"well":row.get("well"),"lot_id":row.get("lot_id"),"sample":row.get("sample"),"od":row.get("signal")} for row in samples if row.get("well")],
    }
    workbook = xlsx_assays.elisa_workbook(payload)
    payload["plot_png"] = base64.b64encode(plot).decode("ascii")
    payload["bar_png"] = base64.b64encode(bars).decode("ascii") if bars else ""
    payload["xlsx_base64"] = base64.b64encode(workbook).decode("ascii")
    return payload


def compute_bca(body):
    return compute_elisa({**body, "model": body.get("model") or "linear", "unit": body.get("unit") or "μg/μL"})


def balance_rows(rows, target_ug=20, final_ul=20, buffer_fold=5):
    planned = []
    for row in rows or []:
        plan = calc_assays.loading_plan(row.get("concentration"), target_ug, final_ul, buffer_fold)
        planned.append({"label": row.get("label") or "", "concentration": row.get("concentration"), **plan})
    return {"rows": planned, "xlsx_base64": base64.b64encode(xlsx_assays.balance_workbook(planned)).decode("ascii")}


def ensure_protein_material(connection, project_id):
    import server
    found = server.one(connection, "SELECT * FROM material_types WHERE project_id=? AND lower(code)=lower(?)", (project_id, "pr"))
    if found:
        return found
    cursor = connection.execute(
        "INSERT INTO material_types (project_id, name, code) VALUES (?,?,?)",
        (project_id, "蛋白裂解液", "pr"),
    )
    return server.one(connection, "SELECT * FROM material_types WHERE id=?", (cursor.lastrowid,))


def extract_proteins(connection, project_id, body):
    import server
    material = ensure_protein_material(connection, project_id)
    created = []
    for lot_id in dict.fromkeys(body.get("lot_ids") or []):
        lot = server.one(connection, "SELECT id,project_id FROM lots WHERE id=?", (int(lot_id),))
        if not lot or lot["project_id"] != project_id:
            raise ValueError("蛋白派生只能取用本项目的批次")
        created.append(server.derive_lot(connection, int(lot_id), {
            "material_type_id": material["id"],
            "used": body.get("used") or 0,
            "used_unit": body.get("used_unit") or "μL",
            "out_volume": body.get("out_volume") or 0,
            "out_unit": body.get("out_unit") or "μL",
        }))
    return {"material_id": material["id"], "created": created}


def write_concentrations(connection, items, project_id=None):
    import server
    updated = []
    for item in items or []:
        lot = server.one(connection, "SELECT id,project_id,concentration FROM lots WHERE id=?", (int(item.get("lot_id")),))
        if not lot or (project_id is not None and int(project_id) != lot["project_id"]):
            raise ValueError("找不到本项目要回填的批次")
        if "previous" in item and item["previous"] != lot["concentration"]:
            raise ValueError("批次浓度已变化，请重新读取批次后再回填")
        concentration = server.as_float(item.get("concentration"), "浓度")
        if concentration is None or not math.isfinite(concentration) or concentration < 0:
            raise ValueError("批次浓度必须是非负数字")
        connection.execute("UPDATE lots SET concentration=? WHERE id=?", (concentration, lot["id"]))
        server.audit(connection,"lot",lot["id"],"concentration",{"concentration":lot["concentration"]},{"concentration":concentration})
        updated.append({"lot_id": lot["id"], "concentration": concentration})
    return {"updated": updated}


def grid_from_csv(text):
    import csv
    import io
    sample = str(text or "").lstrip("\ufeff")
    if not sample.strip():
        return []
    try:
        dialect = csv.Sniffer().sniff(sample[:2000], delimiters=",\t;")
    except csv.Error:
        dialect = csv.excel
    return [[str(cell or "").strip() for cell in row] for row in csv.reader(io.StringIO(sample), dialect)]


def grid_from_body(body):
    import calc
    if body.get("xlsx_base64"):
        try:
            blob = base64.b64decode(body["xlsx_base64"], validate=True)
        except (TypeError, ValueError) as exc:
            raise ValueError("工作簿数据不完整，请重新选择 Excel 文件") from exc
        calc.check_xlsx(blob)
        # A two-column plate export occupies 97 rows with the header. Never
        # silently accept a truncated series or a partial plate.
        tables = calc._xlsx_rows(blob, max_row=5001, max_col=128, strict_bounds=True, first_sheet_only=True)
        if not tables:
            raise ValueError("这个 Excel 读不出来")
        if tables[0].get("error"):
            raise ValueError("这个 Excel 读不出来，" + tables[0]["error"])
        return [[str(cell or "").strip() for cell in row] for row in (tables[0].get("rows") or [])]
    return grid_from_csv(body.get("csv") or "")


def _number(value):
    try:
        number = float(str(value).strip())
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _well_name(value):
    token = str(value or "").strip().upper()
    matched = re.fullmatch(r"([A-H])0*(\d{1,2})", token)
    if not matched:
        return ""
    column = int(matched.group(2))
    if not 1 <= column <= 12:
        return ""
    return f"{matched.group(1)}{column}"


def parse_signal_table(grid):
    rows = [[str(cell if cell is not None else "").strip() for cell in row] for row in grid or []]
    if len(rows) == 8 and all(len(row) == 12 for row in rows) and all(
        not cell or _number(cell) is not None for row in rows for cell in row
    ):
        # Keep empty physical rows in an unlabelled 8 × 12 range.
        signals = [{"well": f"{chr(65 + i)}{j + 1}", "signal": _number(value)}
                   for i, row in enumerate(rows) for j, value in enumerate(row) if value]
        if signals:
            return {"format": "matrix", "signals": signals}
    rows = [row for row in rows if any(row)]
    if not rows:
        raise ValueError("文件里没有数据")
    header = [cell.lower().replace(" ", "") for cell in rows[0]]

    def column(*names):
        for name in names:
            if name in header:
                return header.index(name)
        return None

    signal_at = column("od", "signal", "信号", "吸光度", "od562", "od450", "读数", "value", "数值")
    well_at = column("well", "孔", "孔号", "wellid")
    conc_at = column("浓度", "conc", "concentration", "std")
    subject_at = column("个体", "样本", "subject", "sample", "动物", "名称")
    group_at = column("分组", "group")
    time_at = column("时间", "time", "min", "分钟")
    if well_at is not None and signal_at is not None:
        signals = []
        seen = set()
        for number,row in enumerate(rows[1:],2):
            if max(well_at, signal_at) >= len(row):
                raise ValueError(f"第 {number} 行缺孔号或读数")
            well = _well_name(row[well_at])
            signal = _number(row[signal_at])
            if not well or signal is None or not math.isfinite(signal):
                raise ValueError(f"第 {number} 行孔号或读数无效")
            if well in seen:
                raise ValueError(f"孔位 {well} 在文件中重复")
            seen.add(well)
            signals.append({"well": well, "signal": signal})
        if not signals:
            raise ValueError("没有读到孔号和信号")
        return {"format": "wells", "signals": signals}
    if conc_at is not None and signal_at is not None:
        standards = []
        for row in rows[1:]:
            if max(conc_at, signal_at) >= len(row):
                continue
            concentration = _number(row[conc_at])
            signal = _number(row[signal_at])
            if concentration is not None and signal is not None:
                standards.append({"concentration": concentration, "signal": signal})
        if standards:
            return {"format": "standards", "standards": standards}
    if subject_at is not None and time_at is not None and signal_at is not None:
        series = []
        for row in rows[1:]:
            if max(subject_at, time_at, signal_at) >= len(row):
                continue
            moment = _number(row[time_at])
            value = _number(row[signal_at])
            if moment is None or value is None or not row[subject_at]:
                continue
            series.append({
                "subject": row[subject_at],
                "group": row[group_at] if group_at is not None and group_at < len(row) else "",
                "time": moment,
                "value": value,
            })
        if series:
            return {"format": "series", "rows": series}
    if subject_at is not None and group_at is not None and time_at is None:
        times = [(index,_number(value)) for index,value in enumerate(header) if index not in {subject_at,group_at}]
        if times and all(time is not None and math.isfinite(time) for _,time in times):
            if len({time for _,time in times}) != len(times):
                raise ValueError("观测矩阵的时间列重复")
            series = []
            for number,row in enumerate(rows[1:],2):
                if max(subject_at,group_at) >= len(row) or not row[subject_at] or not row[group_at]:
                    raise ValueError(f"第 {number} 行缺少个体或分组")
                for index,time in times:
                    if index >= len(row) or not row[index]:
                        continue
                    value = _number(row[index])
                    if value is None or not math.isfinite(value):
                        raise ValueError(f"第 {number} 行的读数无效")
                    series.append({"subject":row[subject_at],"group":row[group_at],"time":time,"value":value})
            if series:
                return {"format":"series","rows":series,"times":[time for _,time in times]}
    sample_at = column("批次", "批号", "lot", "lotcode", "名称")
    if sample_at is None and time_at is None:
        sample_at = subject_at
    dilution_at = column("稀释", "dilution")
    if sample_at is not None and signal_at is not None and time_at is None:
        samples = []
        for row in rows[1:]:
            if max(sample_at, signal_at) >= len(row) or not row[sample_at]:
                continue
            signal = _number(row[signal_at])
            if signal is None:
                continue
            dilution = 1
            if dilution_at is not None and dilution_at < len(row):
                parsed = _number(row[dilution_at])
                if parsed:
                    dilution = parsed
            group = row[group_at] if group_at is not None and group_at < len(row) else ""
            samples.append({
                "sample": row[sample_at], "group": group, "signal": signal, "dilution": dilution,
            })
        if samples:
            return {"format": "samples", "samples": samples}
    matrix = []
    columns = list(range(1, 13))
    for index, row in enumerate(rows):
        letter = str(row[0] if row else "").strip().upper()
        if len(letter) == 1 and "A" <= letter <= "H":
            if not matrix and index and rows[index-1][0].lower() in {"", "well", "孔", "孔位", "row"}:
                labels = rows[index-1][1:]
                while labels and not labels[-1]:
                    labels.pop()
                if labels and all(_number(value) is not None for value in labels):
                    columns = [_number(value) for value in labels]
                    if len(set(columns)) != len(columns) or not all(c.is_integer() and 1 <= c <= 12 for c in columns):
                        raise ValueError("孔板矩阵的列号无效或重复")
                    columns = [int(c) for c in columns]
            if any(row[len(columns)+1:]):
                raise ValueError(f"孔板矩阵中 {letter} 行超出列号范围")
            numbers = [_number(cell) for cell in row[1:len(columns)+1]]
            if any(cell and value is None for cell, value in zip(row[1:], numbers)):
                raise ValueError(f"孔板矩阵中 {letter} 行读数无效")
            if any(entry[0] == letter for entry in matrix):
                raise ValueError(f"孔板矩阵中 {letter} 行重复")
            matrix.append((letter, numbers))
    if matrix:
        signals = []
        for letter, numbers in matrix:
            for index, signal in zip(columns, numbers):
                if signal is not None:
                    signals.append({"well": f"{letter}{index}", "signal": signal})
        if not signals:
            raise ValueError("孔板矩阵没有有效读数")
        return {"format": "matrix", "signals": signals}
    pairs = []
    seen = set()
    for number, row in enumerate(rows, 1):
        if len(row) < 2:
            if pairs or _well_name(row[0]):
                raise ValueError(f"第 {number} 行缺少读数")
            continue
        well = _well_name(row[0])
        signal = _number(row[1])
        if well and well in seen:
            raise ValueError(f"孔位 {well} 在文件中重复")
        if (pairs or well) and (not well or signal is None):
            raise ValueError(f"第 {number} 行孔号或读数无效")
        if well and signal is not None:
            seen.add(well)
            pairs.append({"well": well, "signal": signal})
    if len(pairs) >= 2:
        return {"format": "wells", "signals": pairs}
    raise ValueError("没有识别出 8×12 矩阵或两列数据")


def save_run(connection, workflow_id, body):
    import server
    workflow = server.one(connection, "SELECT * FROM workflows WHERE id=?", (workflow_id,))
    if not workflow:
        raise ValueError("找不到这个实验")
    step = server.text(body.get("step")) or "result"
    if workflow["kind"] == "qpcr" or step not in server.WORKFLOW_MODULES.get(workflow["kind"], {}).get("steps", []):
        raise ValueError("实验步骤与流程类型不符")
    calc_payload = dict(body.get("calc") or {})
    if body.get("sop_id"):
        import sop_service
        calc_payload["sop_snapshot"] = sop_service.snapshot(connection, int(body["sop_id"]))
    payload = json.dumps(calc_payload, ensure_ascii=False)
    run_id = body.get("run_id")
    if run_id:
        current = server.one(connection, "SELECT id FROM runs WHERE id=? AND workflow_id=?", (int(run_id), workflow_id))
        if not current:
            raise ValueError("找不到这次记录")
        connection.execute(
            "UPDATE runs SET run_date=?, title=?, note=?, step=?, calc_json=? WHERE id=?",
            (server.text(body.get("run_date")), server.text(body.get("title")), server.text(body.get("note")), step, payload, int(run_id)),
        )
    else:
        cursor = connection.execute(
            "INSERT INTO runs (workflow_id, step, run_date, title, note, status, calc_json) VALUES (?,?,?,?,?,?,?)",
            (workflow_id, step, server.text(body.get("run_date")), server.text(body.get("title")), server.text(body.get("note")), "已完成", payload),
        )
        run_id = cursor.lastrowid
    if isinstance(body, dict) and "reagents" in body:
        server.record_reagent_uses(
            connection, body.get("reagents") or [], body.get("run_date"),
            server.text(body.get("title")), run_id=int(run_id),
        )
    return {"id": int(run_id)}


def normalize_wb(body):
    result = calc_assays.normalize_bands(body.get("rows") or [], body.get("control") or "")
    summary = [{"sample": row.get("lane"), "group": row.get("group"), "mean": row.get("fold"), "n": 1} for row in result["rows"] if row.get("fold") is not None]
    comparisons = calc_assays.compare_groups(summary, body.get("control") or "")
    groups, values = [], []
    for row in summary:
        if row["group"] not in groups:
            groups.append(row["group"])
            values.append([])
        values[groups.index(row["group"])].append(row["mean"])
    plot = plot_assays.bar_scatter(groups, values, "相对表达") if groups else b""
    payload = {**result, "comparisons": comparisons}
    payload["plot_png"] = base64.b64encode(plot).decode("ascii") if plot else ""
    payload["xlsx_base64"] = base64.b64encode(xlsx_assays.wb_workbook(payload)).decode("ascii")
    return payload


def animal_curve(body):
    rows = body.get("rows") or []
    if not rows:
        raise ValueError("请先录入观测值")
    by_subject = {}
    # An explicitly provided time column remains required even when blank for
    # every subject. Older submissions without a schedule use observed times.
    schedule = body.get("planned_times", [])
    if not isinstance(schedule, list):
        raise ValueError("计划时间点格式无效")
    planned = {_number(value) for value in schedule}
    if None in planned or len(planned) != len(schedule):
        raise ValueError("计划时间点包含无效值或重复值")
    clean_rows = []
    groups_by_subject = {}
    for item in rows:
        subject = str(item.get("subject") or "").strip()
        group = str(item.get("group") or "").strip()
        if not subject or not group:
            raise ValueError("每条观测要有个体和分组")
        if groups_by_subject.setdefault(subject,group) != group:
            raise ValueError(f"{subject} 的分组前后不一致")
        try:
            moment = float(item["time"])
            value = float(item["value"])
        except (TypeError,ValueError,KeyError) as exc:
            raise ValueError(f"{subject} 的时间或读数无效") from exc
        if not (math.isfinite(moment) and math.isfinite(value)):
            raise ValueError(f"{subject} 的时间或读数无效")
        points = by_subject.setdefault((subject,group),{})
        if moment in points:
            raise ValueError(f"{subject} 在 {moment:g} 有重复观测")
        points[moment] = value
        planned.add(moment)
        clean_rows.append({"subject":subject,"group":group,"time":moment,"value":value})
    summary = calc_assays.series_summary(clean_rows)
    areas = []
    for (subject,group),points in by_subject.items():
        times = sorted(points)
        complete = len(times)>=2 and set(times)==planned
        areas.append({
            "subject":subject,"group":group,"time_start":times[0],"time_end":times[-1],
            "n":len(times),"status":"完整" if complete else "时间点不全",
            "auc":calc_assays.auc_trapezoid(times,[points[t] for t in times]) if complete else None,
        })
    comparisons = calc_assays.compare_groups(
        [{"sample":r["subject"],"group":r["group"],"mean":r["auc"],"n":1} for r in areas if r["auc"] is not None],
        body.get("control") or "",
    )
    plot = plot_assays.grouped_lines(summary, body.get("time_label") or "时间", body.get("value_label") or "数值") if summary else b""
    payload = {"summary":summary,"auc":areas,"comparisons":comparisons,"observations":clean_rows}
    payload["plot_png"] = base64.b64encode(plot).decode("ascii") if plot else ""
    payload["xlsx_base64"] = base64.b64encode(xlsx_assays.animal_workbook(summary,areas,clean_rows)).decode("ascii")
    return payload


def read_image(path):
    import base64 as _b64
    from pathlib import Path
    target = Path(str(path or "")).expanduser()
    allowed = {
        ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
        ".webp": "image/webp", ".bmp": "image/bmp", ".tif": "image/tiff", ".tiff": "image/tiff",
    }
    mime = allowed.get(target.suffix.lower())
    if not mime:
        raise ValueError("只能预览图片文件")
    if not target.is_file():
        raise ValueError("找不到这张图片")
    data = target.read_bytes()
    if len(data) > 20_000_000:
        raise ValueError("图片太大")
    return {"mime": mime, "data": _b64.b64encode(data).decode("ascii")}


def harvest_cells(connection,project_id,body):
    import server
    import storage_service
    output_specs=body.get("outputs") or [{
        "name":body.get("material_name") or "细胞沉淀","code":body.get("material_code") or "c",
        "unit":None,"amount":None,
    }]
    samples=body.get("samples") or []
    if not samples:
        raise ValueError("先填写要收获的样本")
    codes=[server.text(item.get("code")) for item in samples]
    if len(codes)!=len(set(codes)):
        raise ValueError("同次收获的样本编号重复")
    resolved=[]
    used=set()
    for item in output_specs:
        code=server.text(item.get("code"))
        name=server.text(item.get("name"))
        if not name or not server.CODE_RE.fullmatch(code) or code.lower() in used:
            raise ValueError("产物名称必填，材料短码需唯一且为 1 到 6 位字母或数字")
        used.add(code.lower())
        found=server.one(connection,
            "SELECT id FROM material_types WHERE project_id=? AND lower(code)=lower(?)",(project_id,code))
        material_id=found["id"] if found else connection.execute(
            "INSERT INTO material_types(project_id,name,code) VALUES (?,?,?)",(project_id,name,code)
        ).lastrowid
        resolved.append((material_id,item))
    workflow_id=body.get("workflow_id")
    run_id=None
    if workflow_id:
        workflow=server.one(connection,"SELECT id FROM workflows WHERE id=? AND project_id=? AND kind='cell_culture'",(workflow_id,project_id))
        if not workflow:
            raise ValueError("找不到本项目的细胞培养流程")
        run_id=save_run(connection,workflow_id,{
            "step":"cell_log","title":body.get("title") or "细胞收获","run_date":body.get("received_date"),
            "calc":body.get("calc") or {},
        })["id"]
    created=[]
    lots=[]
    for item in samples:
        group=server.one(connection,"SELECT id FROM groups WHERE id=? AND project_id=?",(item.get("group_id"),project_id))
        if not group:
            raise ValueError("请为收获物选择本项目的分组")
        materials=[{"material_type_id":material_id,"volume":spec.get("amount") if spec.get("amount") is not None else (item.get("amount") or 1),
                    "unit":spec.get("unit") or item.get("unit") or "份"} for material_id,spec in resolved]
        saved=server.stock_in(connection,project_id,{
            "sample_code":item.get("code"),"group_id":group["id"],"received_date":body.get("received_date"),
            "note":item.get("note"),"materials":materials,
        })
        created.append(saved)
        lots.extend(saved["lot_ids"])
    if run_id:
        connection.executemany("UPDATE lots SET source_run_id=? WHERE id=?",[(run_id,lot) for lot in lots])
    placed=storage_service.place_lots(connection,int(body["box_id"]),lots,body.get("box_start") or "")["placed"] if body.get("box_id") else []
    return {"material_id":resolved[0][0],"created":created,"placed":placed,"run_id":run_id}
