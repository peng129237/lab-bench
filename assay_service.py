"""ELISA、BCA、WB、动物和细胞实验的保存与计算入口。"""

from __future__ import annotations

import base64
import json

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
    payload = {**result, "summary": summary, "comparisons": comparisons}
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
    for lot_id in body.get("lot_ids") or []:
        created.append(server.derive_lot(connection, int(lot_id), {
            "material_type_id": material["id"],
            "used": body.get("used") or 0,
            "used_unit": body.get("used_unit") or "μL",
            "out_volume": body.get("out_volume") or 0,
            "out_unit": body.get("out_unit") or "μL",
        }))
    return {"material_id": material["id"], "created": created}


def write_concentrations(connection, items):
    import server
    updated = []
    for item in items or []:
        lot = server.one(connection, "SELECT id FROM lots WHERE id=?", (int(item.get("lot_id")),))
        if not lot:
            raise ValueError("找不到要回填的批次")
        concentration = server.as_float(item.get("concentration"), "浓度")
        connection.execute("UPDATE lots SET concentration=? WHERE id=?", (concentration, lot["id"]))
        updated.append({"lot_id": lot["id"], "concentration": concentration})
    return {"updated": updated}


def save_run(connection, workflow_id, body):
    import server
    workflow = server.one(connection, "SELECT * FROM workflows WHERE id=?", (workflow_id,))
    if not workflow:
        raise ValueError("找不到这个实验")
    step = server.text(body.get("step")) or "result"
    payload = json.dumps(body.get("calc") or {}, ensure_ascii=False)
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
    return {"id": run_id}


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
    summary = calc_assays.series_summary(rows)
    by_subject = {}
    for row in rows:
        by_subject.setdefault((row.get("subject"), row.get("group")), []).append(row)
    areas = []
    for (subject, group), points in by_subject.items():
        ordered = sorted(points, key=lambda item: float(item["time"]))
        areas.append({
            "subject": subject,
            "group": group,
            "auc": calc_assays.auc_trapezoid([item["time"] for item in ordered], [item["value"] for item in ordered]),
        })
    comparisons = calc_assays.compare_groups(
        [{"sample": row["subject"], "group": row["group"], "mean": row["auc"], "n": 1} for row in areas],
        body.get("control") or "",
    )
    plot = plot_assays.grouped_lines(summary, body.get("time_label") or "时间", body.get("value_label") or "数值") if summary else b""
    payload = {"summary": summary, "auc": areas, "comparisons": comparisons}
    payload["plot_png"] = base64.b64encode(plot).decode("ascii") if plot else ""
    payload["xlsx_base64"] = base64.b64encode(xlsx_assays.animal_workbook(summary, areas)).decode("ascii")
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


def harvest_cells(connection, project_id, body):
    import server
    material_name = server.text(body.get("material_name")) or "细胞沉淀"
    material_code = server.text(body.get("material_code")) or "c"
    found = server.one(
        connection,
        "SELECT * FROM material_types WHERE project_id=? AND lower(code)=lower(?)",
        (project_id, material_code),
    )
    if not found:
        if not server.CODE_RE.fullmatch(material_code):
            raise ValueError("材料短码用 1 到 6 位字母或数字")
        cursor = connection.execute(
            "INSERT INTO material_types (project_id, name, code) VALUES (?,?,?)",
            (project_id, material_name, material_code),
        )
        found = server.one(connection, "SELECT * FROM material_types WHERE id=?", (cursor.lastrowid,))
    created = []
    for item in body.get("samples") or []:
        saved = server.stock_in(connection, project_id, {
            "sample_code": item.get("code"),
            "group_id": item.get("group_id"),
            "received_date": server.text(body.get("received_date")),
            "note": server.text(item.get("note")),
            "materials": [{
                "material_type_id": found["id"],
                "volume": item.get("amount") or 1,
                "unit": item.get("unit") or "份",
            }],
        })
        created.append(saved)
    return {"material_id": found["id"], "created": created}
