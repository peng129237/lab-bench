"""试剂台账之外的计算。

反转录比例来自 Thermo High-Capacity cDNA Reverse Transcription Kit 的 20 μL 体系，
按实验填写的总体积放大，与现有 25 μL / 40 μL 计算表一致。
qPCR 相对表达按样本的 2^-ΔΔCq 计算。同一个基因跨多块板时用 IRC 校正。
"""

from __future__ import annotations

import csv
import io
import math
import re
import statistics
import zipfile
import xml.etree.ElementTree as ET

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
ROWS = list("ABCDEFGH")
UNDETERMINED = {"", "undetermined", "nan", "na", "n/a", "none", "null", "-"}


def fmt_num(value, digits=2):
    if value is None:
        return None
    text = f"{value:.{digits}f}".rstrip("0").rstrip(".")
    return text if text not in {"", "-"} else "0"


def rt_plan(volume_ul, mass_ug, samples, extra_reactions=0):
    """samples: [{id, sample_id, code, concentration}]"""
    volume = float(volume_ul)
    mass = float(mass_ug)
    extra = int(extra_reactions)
    if volume <= 0:
        raise ValueError("反应体系体积要大于 0")
    if mass <= 0:
        raise ValueError("投入 RNA 量要大于 0")
    if extra < 0:
        raise ValueError("额外反应数不能为负")

    scale = volume / 20.0
    per = {
        "buffer_ul": 2.0 * scale,
        "dntp_ul": 0.8 * scale,
        "primer_ul": 2.0 * scale,
        "enzyme_ul": 1.0 * scale,
    }
    fixed = sum(per.values())
    slot = volume - fixed
    tubes = []
    for sample in samples:
        conc_raw = sample.get("concentration")
        conc = float(conc_raw) if conc_raw not in (None, "") else 0.0
        item = {
            "rna_tube_id": sample.get("id"),
            "sample_id": sample.get("sample_id"),
            "code": sample.get("code") or "",
            "concentration": conc if conc > 0 else None,
            "buffer_ul": per["buffer_ul"],
            "dntp_ul": per["dntp_ul"],
            "primer_ul": per["primer_ul"],
            "enzyme_ul": per["enzyme_ul"],
            "mix_ul": fixed,
        }
        if conc <= 0:
            item.update(rna_ul=None, water_ul=None, ok=0, note="缺少 RNA 浓度")
        else:
            rna_ul = mass * 1000.0 / conc
            water_ul = slot - rna_ul
            item.update(rna_ul=rna_ul, water_ul=water_ul, ok=1 if water_ul >= -1e-9 else 0)
            if water_ul < -1e-9:
                item["note"] = "该浓度装不下所填的 RNA 量"
            elif abs(water_ul) < 1e-9:
                item["water_ul"] = 0.0
                item["note"] = ""
            else:
                item["note"] = ""
        tubes.append(item)

    ok_n = sum(1 for tube in tubes if tube["ok"])
    pool_n = ok_n + extra
    pool = {key: value * pool_n for key, value in per.items()}
    pool["total_ul"] = fixed * pool_n
    return {
        "volume_ul": volume,
        "mass_ug": mass,
        "extra_reactions": extra,
        "per_tube": {**per, "mix_ul": fixed, "rna_water_slot_ul": slot},
        "ok_count": ok_n,
        "pool_count": pool_n,
        "pool": pool,
        "tubes": tubes,
    }


POOLED_IRC_PREFIX = "IRC · "
POOLED_IRC_DEFAULT = "混合样本"
POOLED_IRC_BATCH_MAX = 64


def pooled_irc_label(label):
    """Keep pooled material identity in the saved label without changing the schema."""
    batch = str(label or "").strip()
    if batch.startswith("IRC ·"):
        batch = batch[len("IRC ·"):].strip()
    if not batch or batch == "IRC":
        batch = POOLED_IRC_DEFAULT
    if len(batch) > POOLED_IRC_BATCH_MAX or any(ord(char) < 32 for char in batch):
        raise ValueError("混合 IRC 的批次名称最多 64 个字符，不能包含换行或控制字符")
    return POOLED_IRC_PREFIX + batch


def _irc_identity(well):
    label = well.get("label") or ""
    if not well.get("sample_id") and not well.get("lot_id") and label.startswith(POOLED_IRC_PREFIX):
        return ("pooled", label)
    # Historical releases treated all linked/legacy IRC wells as one class.
    return ("legacy", "")


def layout_plate(orientation, sample_lines, gene_lines, replicates):
    sample_lines = [
        {**line, "label": pooled_irc_label(line.get("label"))}
        if line.get("role") == "irc" and not line.get("sample_id") and not line.get("lot_id") else line
        for line in sample_lines
    ]
    replicates = int(replicates)
    if orientation not in {"sample_row", "gene_row", "strip8"}:
        raise ValueError("排板方向无效")
    if orientation == "strip8":
        return _layout_strip8(sample_lines, gene_lines, replicates)
    if replicates < 1:
        raise ValueError("重复数至少为 1")
    if not sample_lines or not gene_lines:
        raise ValueError("先选择 cDNA 样本和基因")

    if orientation == "sample_row":
        blocks = [[(sample, gene) for gene in gene_lines] for sample in sample_lines]
        fresh_name = "每个样本"
    else:
        blocks = [[(sample, gene) for sample in sample_lines] for gene in gene_lines]
        fresh_name = "每个基因"

    need = len(sample_lines) * len(gene_lines) * replicates
    if need > 96:
        raise ValueError(f"需要 {need} 个孔，超过 96。请减少样本、基因或重复，或拆成下一块板。")

    def cell_for(row_i, col_i, sample, gene, rep):
        return {
            "row": ROWS[row_i],
            "col": col_i + 1,
            "sample_id": sample.get("sample_id"),
            "lot_id": sample.get("lot_id"),
            "rt_tube_id": sample.get("rt_tube_id"),
            "label": sample.get("label") or sample.get("code") or "",
            "group_name": sample.get("group_name") or "",
            "dilution": sample.get("dilution") or "",
            "gene": gene.get("gene") or "",
            "primer_id": gene.get("primer_id"),
            "rep": rep,
            "role": sample.get("role") or "",
            "empty": False,
        }

    def place_vertical():
        """复孔放不进同一行时，改成同一列上下相邻，避免一列里出现两种基因。"""
        if replicates < 2 or not blocks:
            return None
        across = len(blocks[0])
        if not 1 <= across <= 12 or any(len(group) != across for group in blocks):
            return None
        if across * replicates <= 12 or len(blocks) * replicates > 8:
            return None
        occupied = {}
        for block_index, group in enumerate(blocks):
            row0 = block_index * replicates
            for index, (sample, gene) in enumerate(group):
                for rep in range(1, replicates + 1):
                    occupied[(row0 + rep - 1, index)] = cell_for(row0 + rep - 1, index, sample, gene, rep)
        return occupied

    def place_fresh():
        occupied = {}
        row = 0
        for groups in blocks:
            if row >= 8:
                return None
            col = 0
            for sample, gene in groups:
                if replicates <= 12 and col + replicates > 12:
                    row += 1
                    col = 0
                    if row >= 8:
                        return None
                for rep in range(1, replicates + 1):
                    if col >= 12:
                        row += 1
                        col = 0
                        if row >= 8:
                            return None
                    occupied[(row, col)] = cell_for(row, col, sample, gene, rep)
                    col += 1
            row += 1
        return occupied

    def place_linear(keep_reps):
        occupied = {}
        cursor = 0
        for groups in blocks:
            for sample, gene in groups:
                if keep_reps and replicates <= 12:
                    if cursor >= 96:
                        return None
                    _row, col = divmod(cursor, 12)
                    if 12 - col < replicates:
                        cursor += 12 - col
                if cursor + replicates > 96:
                    return None
                for rep in range(1, replicates + 1):
                    row_i, col_i = divmod(cursor, 12)
                    occupied[(row_i, col_i)] = cell_for(row_i, col_i, sample, gene, rep)
                    cursor += 1
        return occupied

    occupied = place_vertical()
    if occupied is not None:
        unit = "样本" if orientation == "sample_row" else "基因"
        column_item = "基因" if orientation == "sample_row" else "样本"
        warning = f"复孔改为上下相邻。每个{unit}占 {replicates} 行，同一列只有一个{column_item}。"
    else:
        occupied = place_fresh()
        warning = ""
    if occupied is None and not warning:
        occupied = place_linear(True)
        warning = f"按{fresh_name}另起一行会超出 96 孔，已改为连续排孔。可以再手动调整。"
    if occupied is None:
        occupied = place_linear(False)
        warning = f"按{fresh_name}另起一行会超出 96 孔，已改为连续排孔。部分重复孔分到了下一行，可以再手动调整。"

    wells = []
    for row_i, row in enumerate(ROWS):
        for col in range(1, 13):
            wells.append(occupied.get((row_i, col - 1)) or {
                "row": row,
                "col": col,
                "empty": True,
            })
    return {"wells": wells, "warning": warning, "used": need, "capacity": 96}


def _layout_strip8(sample_lines, gene_lines, replicates):
    """一列是一排八联管。复孔在同一列里上下紧挨，不把一组拆到两排上。"""
    replicates = int(replicates)
    if replicates < 1:
        raise ValueError("重复数至少为 1")
    if replicates > 8:
        raise ValueError("一组复孔超过 8 个，放不进一个八联排")
    if not sample_lines or not gene_lines:
        raise ValueError("先选择 cDNA 样本和基因")
    need = len(sample_lines) * len(gene_lines) * replicates
    if need > 96:
        raise ValueError(f"需要 {need} 个孔，超过 96。请减少样本、基因或重复，或拆成下一块板。")
    groups = []
    for sample in sample_lines:
        for gene in gene_lines:
            groups.append([(sample, gene, rep) for rep in range(1, replicates + 1)])
    strips = []
    current = []
    for group in groups:
        if len(current) + len(group) > 8:
            strips.append(current)
            current = []
        current.extend(group)
    if current:
        strips.append(current)
    if len(strips) > 12:
        raise ValueError(f"需要 {len(strips)} 个八联排，一块板最多 12 排")
    wells = []
    for row_i, row in enumerate(ROWS):
        for col in range(1, 13):
            item = strips[col - 1][row_i] if col - 1 < len(strips) and row_i < len(strips[col - 1]) else None
            if item is None:
                wells.append({"row": row, "col": col, "empty": True})
                continue
            sample, gene, rep = item
            wells.append({
                "row": row,
                "col": col,
                "sample_id": sample.get("sample_id"),
                "lot_id": sample.get("lot_id"),
                "rt_tube_id": sample.get("rt_tube_id"),
                "label": sample.get("label") or sample.get("code") or "",
                "group_name": sample.get("group_name") or "",
                "dilution": sample.get("dilution") or "",
                "gene": gene.get("gene") or "",
                "primer_id": gene.get("primer_id"),
                "rep": rep,
                "role": sample.get("role") or "",
                "empty": False,
            })
    warning = f"按八联排排布：每一列是一排 8 管，复孔上下相邻。这块用了 {len(strips)} 排。"
    return {"wells": wells, "warning": warning, "used": need, "capacity": 96}


def working_solutions(wells, extra_wells=0):
    extra = int(extra_wells or 0)
    if extra < 0:
        raise ValueError("额外孔数不能为负")
    genes = {}
    samples = {}
    for well in wells:
        if well.get("empty") or not well.get("gene"):
            continue
        gene_key = (well.get("gene") or "", well.get("primer_id"))
        gene = genes.setdefault(gene_key, {"gene": gene_key[0], "primer_id": gene_key[1], "wells": 0})
        gene["wells"] += 1
        sample_key = (
            well.get("sample_id"),
            well.get("rt_tube_id"),
            well.get("label") or "",
            well.get("dilution") or "",
        )
        sample = samples.setdefault(sample_key, {
            "sample_id": sample_key[0],
            "rt_tube_id": sample_key[1],
            "label": sample_key[2],
            "dilution": sample_key[3],
            "wells": 0,
        })
        sample["wells"] += 1

    ws1 = []
    for gene in genes.values():
        n = gene["wells"] + extra
        ws1.append({
            **gene,
            "extra": extra,
            "forward_ul": 0.5 * n,
            "reverse_ul": 0.5 * n,
            "sybr_ul": 10.0 * n,
            "total_ul": 11.0 * n,
        })
    ws2 = []
    for sample in samples.values():
        n = sample["wells"] + extra
        ws2.append({**sample, "extra": extra, "cdna_ul": 9.0 * n})
    ws1.sort(key=lambda item: item["gene"])
    ws2.sort(key=lambda item: (item["label"], item["dilution"]))
    return {"ws1": ws1, "ws2": ws2}


def _cell_text(cell, shared):
    kind = cell.attrib.get("t")
    value = cell.find("m:v", NS)
    inline = cell.find("m:is", NS)
    if kind == "s" and value is not None and value.text:
        try:
            index = int(value.text)
        except ValueError as exc:
            raise ValueError("Excel 单元格的共享文本编号无效") from exc
        if not 0 <= index < len(shared):
            raise ValueError("Excel 单元格引用了缺失的共享文本。请用 Excel 另存为 .xlsx 或 CSV 后再导入。")
        return shared[index]
    if kind == "inlineStr" and inline is not None:
        return "".join(node.text or "" for node in inline.findall(".//m:t", NS))
    if value is not None and value.text:
        return value.text
    return ""


def check_xlsx(blob):
    """Bound package expansion before an import reads worksheet XML."""
    try:
        with zipfile.ZipFile(io.BytesIO(blob)) as book:
            parts = book.infolist()
            if not any(p.filename.casefold() == "xl/workbook.xml" for p in parts):
                raise ValueError("缺少 Excel 工作簿，请另存为 XLSX 或 CSV")
            xml_size = sum(p.file_size for p in parts if p.filename.lower().endswith((".xml", ".rels")))
            if len(parts) > 4096 or xml_size > 64_000_000 or sum(p.file_size for p in parts) > 128_000_000:
                raise ValueError("工作簿过大，请单独导出需要的工作表或另存为 CSV")
            if any(p.flag_bits & 1 for p in parts):
                raise ValueError("无法读取加密工作簿，请另存为未加密的 XLSX 或 CSV")
    except (zipfile.BadZipFile, EOFError) as exc:
        raise ValueError("无法读取工作簿，请重新导出或另存为 CSV") from exc


def _xlsx_rows(blob, max_row=400, max_col=40, *, strict_bounds=False, first_sheet_only=False,
               reject_formulas=False):
    with zipfile.ZipFile(io.BytesIO(blob)) as book:
        # Instrument exporters can lowercase the package part names.
        names = set(book.namelist())
        folded_names = {name.casefold(): name for name in sorted(names)}
        def part(name):
            return name if name in names else folded_names.get(name.casefold(), name)
        shared = []
        strings_part = part("xl/sharedStrings.xml")
        if strings_part in names:
            root = ET.fromstring(book.read(strings_part))
            for item in root.findall("m:si", NS):
                shared.append("".join(node.text or "" for node in item.findall(".//m:t", NS)))
        workbook = ET.fromstring(book.read(part("xl/workbook.xml")))
        rels = ET.fromstring(book.read(part("xl/_rels/workbook.xml.rels")))
        targets = {rel.attrib["Id"]: rel.attrib["Target"] for rel in rels}
        sheets = []
        for sheet in workbook.findall("m:sheets/m:sheet", NS):
            rid = sheet.attrib["{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"]
            target = targets[rid].lstrip("/")
            if not target.startswith("xl/"):
                target = "xl/" + target
            sheets.append((sheet.attrib["name"], target))
        tables = []
        for name, target in (sheets[:1] if first_sheet_only else sheets):
            try:
                root = ET.fromstring(book.read(part(target)))
                grid = {}
                for cell in root.findall(".//m:c", NS):
                    ref = cell.attrib.get("r", "")
                    if reject_formulas and (cell.find("m:f", NS) is not None or cell.attrib.get("t") == "e"):
                        raise ValueError(f"{name}!{ref or '?'} 含公式或错误值，请核对后复制为值再导入")
                    if not ref:
                        continue
                    letters = "".join(ch for ch in ref if ch.isalpha())
                    numbers = "".join(ch for ch in ref if ch.isdigit())
                    if not letters or not numbers:
                        continue
                    col = 0
                    for ch in letters:
                        col = col * 26 + ord(ch) - 64
                    row = int(numbers)
                    if row > max_row or col > max_col:
                        if strict_bounds and (_cell_text(cell, shared).strip() or cell.find("m:f", NS) is not None):
                            raise ValueError(f"{name} 的 {ref} 超过 {max_row} 行 × {max_col} 列，请拆分后导入")
                        continue
                    grid.setdefault(row, {})[col] = _cell_text(cell, shared).strip()
                rows = []
                for row in range(1, (max(grid) if grid else 0) + 1):
                    values = grid.get(row, {})
                    last = max(values) if values else 0
                    rows.append([values.get(col, "") for col in range(1, last + 1)])
                tables.append({"sheet": name, "rows": rows})
            except (ValueError, KeyError, ET.ParseError) as exc:
                tables.append({"sheet": name, "error": str(exc)})
        return tables


def _decode_text(blob):
    encodings = ["utf-8-sig", "gb18030"]
    if blob.startswith((b"\xff\xfe", b"\xfe\xff")):
        encodings.insert(0, "utf-16")
    elif b"\x00" in blob[:128]:
        encodings[:0] = ["utf-16-be" if blob[:1] == b"\x00" else "utf-16-le"]
    for encoding in encodings:
        try:
            return blob.decode(encoding)
        except UnicodeError:
            continue
    return blob.decode("utf-8", errors="replace")


def parse_well(text):
    token = str(text or "").strip().upper().replace(" ", "")
    match = re.fullmatch(r"([A-H])0*([0-9]{1,2})", token)
    if not match:
        return None
    col = int(match.group(2))
    if not 1 <= col <= 12:
        return None
    return match.group(1), col


def parse_cq_value(text):
    if text is None or isinstance(text, bool):
        return None
    token = str(text).strip()
    if token.lower() in UNDETERMINED:
        return None
    try:
        value = float(token)
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def _header_map(row):
    found = {}
    for index, name in enumerate(row):
        key = re.sub(r"[\s_]+", " ", str(name).strip().lower())
        if key in {"ct", "cq value", "ct value", "c(t)", "c(q)", "ct值", "cq值", "ct 值", "cq 值"}:
            key = "cq"
        elif key in {"well position", "well location", "well id", "孔位", "孔号"}:
            key = "well position"
        elif key in {"样本", "样本名", "样本名称"}:
            key = "sample name"
        elif key in {"靶标", "靶基因", "基因名称"}:
            key = "target name"
        found.setdefault(key, index)
    # Some instruments export a serial number in Well alongside A1 in Well Position.
    if "well position" in found:
        found.setdefault("well", found["well position"])
    return found


def extract_cq(rows):
    header_at = None
    header = None
    for index, row in enumerate(rows[:40]):
        mapping = _header_map(row)
        if "well" in mapping and "cq" in mapping:
            header_at = index
            header = mapping
            break
    if header is None:
        raise ValueError("没有找到 Well 和 Cq 列。请使用仪器导出的 Cq 表，或两列表头为 Well、Cq 的文件。")
    if "well position" in header:
        position = header["well position"]
        if any(len(row) > position and parse_well(row[position]) for row in rows[header_at + 1:]):
            header["well"] = position

    sample_index = None
    for key in ("sample", "sample name", "biological set name"):
        if key in header:
            sample_index = header[key]
            break
    target_index = next((header[key] for key in ("target name", "target", "gene") if key in header), None)
    points = {}
    duplicates = []
    unsupported = []
    skipped = 0
    for row in rows[header_at + 1:]:
        if header["well"] >= len(row):
            continue
        parsed = parse_well(row[header["well"]])
        if not parsed:
            token = str(row[header["well"]]).strip().upper().replace(" ", "")
            if re.fullmatch(r"[A-Z]\d{1,3}", token) and len(unsupported) < 5:
                unsupported.append(token)
            if any(str(cell).strip() for cell in row):
                skipped += 1
            continue
        cq_text = row[header["cq"]] if header["cq"] < len(row) else ""
        hint = ""
        if sample_index is not None and sample_index < len(row):
            hint = row[sample_index].strip()
        target = row[target_index].strip() if target_index is not None and target_index < len(row) else ""
        if parsed in points:
            duplicates.append(f"{parsed[0]}{parsed[1]}")
        points[parsed] = {
            "row": parsed[0],
            "col": parsed[1],
            "cq": parse_cq_value(cq_text),
            "cq_raw": str(cq_text).strip(),
            "raw_well": str(row[header["well"]]).strip(),
            "sample_hint": hint,
            "target_hint": target,
        }
    if not points:
        raise ValueError("找到了 Well 和 Cq 列，但没有有效孔位（A01–H12）")
    return {
        "points": list(points.values()),
        "duplicate_wells": duplicates,
        "unsupported_wells": unsupported,
        "skipped_rows": skipped,
    }


def parse_cq_tables(filename, blob, *, first_only=False):
    """Return every Cq table in workbook order, skipping summary and setup sheets."""
    name = (filename or "").lower()
    if name.endswith(".xlsx"):
        try:
            tables = (_xlsx_rows(blob) if first_only else
                      _xlsx_rows(blob, max_row=2048, max_col=128, strict_bounds=True))
        except (zipfile.BadZipFile, KeyError, ET.ParseError) as exc:
            raise ValueError("无法读取这个 .xlsx 文件。请用 Excel 另存为 .xlsx 或 CSV 后再导入。") from exc
        errors = []
        found = []
        for table in tables:
            try:
                if "error" in table:
                    raise ValueError(table["error"])
                parsed = extract_cq(table["rows"])
                parsed["sheet"] = table["sheet"]
                found.append(parsed)
                if first_only:
                    break
            except ValueError as exc:
                errors.append(f"{table['sheet']}: {exc}")
                has_header = any({"well", "cq"} <= _header_map(row).keys() for row in table.get("rows", [])[:40])
                if not first_only and ("error" in table or has_header):
                    found.append({"sheet": table["sheet"], "error": str(exc)})
        if found:
            return found
        raise ValueError("；".join(errors) or "Excel 里没有可用的 Cq 表")
    text = _decode_text(blob)
    errors = []
    for delimiter in (",", "\t", ";"):
        try:
            return [extract_cq(list(csv.reader(io.StringIO(text), delimiter=delimiter)))]
        except (csv.Error, ValueError) as exc:
            errors.append(exc)
    raise ValueError(str(errors[0]))


def parse_cq_file(filename, blob):
    return parse_cq_tables(filename, blob, first_only=True)[0]


def align_results(wells, points):
    design = {}
    for well in wells:
        if well.get("empty") or not well.get("gene"):
            continue
        design[(well["row"], int(well["col"]))] = well
    found = {(point["row"], int(point["col"])): point for point in points}
    aligned = []
    conflicts = []
    for key, well in sorted(design.items(), key=lambda item: (item[0][0], item[0][1])):
        point = found.get(key)
        hint = (point or {}).get("sample_hint") or ""
        label = well.get("label") or ""
        if hint and label and _loose(hint) != _loose(label):
            conflicts.append({"well": f"{key[0]}{key[1]}", "file": hint, "design": label})
        aligned.append({
            "well_id": f"{key[0]}{int(key[1]):02d}",
            "row": key[0],
            "col": key[1],
            "label": label,
            "sample_id": well.get("sample_id"),
            "lot_id": well.get("lot_id"),
            "group_name": well.get("group_name") or "",
            "gene": well.get("gene") or "",
            "dilution": well.get("dilution") or "",
            "rep": well.get("rep"),
            "role": well.get("role") or "",
            "cq": None if point is None else parse_cq_value(point.get("cq")),
            "cq_raw": None if point is None else point.get("cq_raw"),
            "in_file": point is not None,
            "raw_well": "" if point is None else point.get("raw_well") or "",
        })
    unmatched = []
    for key, point in sorted(found.items()):
        if key not in design:
            unmatched.append({
                "well": f"{key[0]}{key[1]}",
                "cq": parse_cq_value(point.get("cq")),
                "cq_raw": point.get("cq_raw"),
                "sample_hint": point.get("sample_hint") or "",
            })
    return {"aligned": aligned, "unmatched": unmatched, "conflicts": conflicts}


def _loose(text):
    return re.sub(r"[^A-Z0-9]", "", str(text).upper())


def dilution_key(text):
    digits = re.findall(r"\d+", str(text or ""))
    if digits:
        return str(int(digits[0]))
    token = str(text or "").strip()
    return token or "未标稀释"


def _mean(values):
    values = list(values)
    return sum(values) / len(values) if values else None


def analyze_plate(records, references, reference_candidates=None, control_group="C",
                  treatment_group="T", dilution=None, max_cq=35, max_rep_delta=0.5):
    """records: aligned wells with cq, label, group_name, gene, dilution."""
    references = [gene for gene in references if gene]
    if not references:
        raise ValueError("先选择至少一个内参基因")
    candidates = list(dict.fromkeys([*(reference_candidates or []), *references]))
    try:
        max_cq = float(max_cq)
        max_rep_delta = float(max_rep_delta)
    except (TypeError, ValueError) as exc:
        raise ValueError("质控阈值要是数字") from exc

    chosen = str(dilution).strip() if dilution not in (None, "", "全部") else ""
    grouped = {}
    for record in records:
        if not record.get("gene"):
            continue
        key = dilution_key(record.get("dilution"))
        if chosen and key != dilution_key(chosen):
            continue
        bucket = grouped.setdefault((
            record.get("sample_id"),
            record.get("label") or "",
            record.get("group_name") or "",
            record.get("gene") or "",
            key,
        ), [])
        bucket.append(parse_cq_value(record.get("cq")))

    technical = []
    for (sample_id, label, group, gene, dil), values in grouped.items():
        finite = [value for value in values if isinstance(value, (int, float))]
        n_wells = len(values)
        n_ok = len(finite)
        mean_cq = _mean(finite)
        rep_delta = (max(finite) - min(finite)) if n_ok >= 2 else None
        notes = []
        if n_ok < n_wells:
            notes.append("有孔没有 Cq")
        if n_wells < 2:
            notes.append("重复不足")
        if rep_delta is not None and rep_delta > max_rep_delta:
            notes.append("重复差值偏大")
        if mean_cq is not None and mean_cq > max_cq:
            notes.append("Cq 晚于阈值")
        usable = (
            n_wells >= 2
            and n_ok == n_wells
            and mean_cq is not None
            and mean_cq <= max_cq
            and rep_delta is not None
            and rep_delta <= max_rep_delta
        )
        technical.append({
            "sample_id": sample_id,
            "label": label,
            "group_name": group,
            "gene": gene,
            "dilution": dil,
            "n_wells": n_wells,
            "n_ok": n_ok,
            "mean_cq": mean_cq,
            "rep_delta": rep_delta,
            "usable": usable,
            "note": "；".join(notes),
        })

    usable_rows = [row for row in technical if row["usable"]]
    ref_stats = []
    for gene in references:
        rows = [row for row in usable_rows if row["gene"] == gene]
        means = [row["mean_cq"] for row in rows]
        ref_stats.append({
            "gene": gene,
            "n_samples": len(means),
            "sd_cq": statistics.stdev(means) if len(means) >= 2 else None,
            "range_cq": (max(means) - min(means)) if len(means) >= 2 else None,
        })

    ref_pairs = []
    if len(references) >= 2:
        left, right = references[0], references[1]
        by_sample = {}
        for row in usable_rows:
            if row["gene"] in {left, right}:
                by_sample.setdefault((row["label"], row["group_name"], row["dilution"]), {})[row["gene"]] = row["mean_cq"]
        for (label, group, dil), genes in sorted(by_sample.items()):
            if left in genes and right in genes:
                ref_pairs.append({
                    "label": label,
                    "group_name": group,
                    "dilution": dil,
                    "left": left,
                    "right": right,
                    "delta": genes[left] - genes[right],
                })

    ref_mean = {}
    for row in usable_rows:
        if row["gene"] not in references:
            continue
        key = (row["sample_id"], row["label"], row["group_name"], row["dilution"])
        ref_mean.setdefault(key, set()).add(row["gene"])
    ref_values = {}
    for row in usable_rows:
        if row["gene"] not in references:
            continue
        key = (row["sample_id"], row["label"], row["group_name"], row["dilution"])
        if ref_mean.get(key) == set(references):
            ref_values.setdefault(key, []).append(row["mean_cq"])

    expression = []
    for row in usable_rows:
        if row["gene"] in candidates:
            continue
        key = (row["sample_id"], row["label"], row["group_name"], row["dilution"])
        if key not in ref_values:
            continue
        ref_cq = _mean(ref_values[key])
        delta = row["mean_cq"] - ref_cq
        expression.append({
            **row,
            "ref_cq": ref_cq,
            "delta_cq": delta,
            "normalized_q": 2 ** (-delta),
        })

    control_means = {}
    for row in expression:
        if row["group_name"] == control_group:
            control_means.setdefault((row["gene"], row["dilution"]), []).append(row["normalized_q"])
    for row in expression:
        base = _mean(control_means.get((row["gene"], row["dilution"]), []))
        row["control_mean_q"] = base
        row["relative_expression"] = None if not base else row["normalized_q"] / base

    folds = []
    by_gene = {}
    for row in expression:
        by_gene.setdefault((row["gene"], row["dilution"]), []).append(row)
    for (gene, dil), rows in by_gene.items():
        treated = [row for row in rows if row["group_name"] == treatment_group]
        control = [row for row in rows if row["group_name"] == control_group]
        fold = None
        classical = None
        if len(treated) >= 2 and len(control) >= 2:
            fold = _mean(row["normalized_q"] for row in treated) / _mean(row["normalized_q"] for row in control)
            classical = 2 ** (-(
                _mean(row["delta_cq"] for row in treated) - _mean(row["delta_cq"] for row in control)
            ))
        folds.append({
            "gene": gene,
            "dilution": dil,
            "n_treatment": len(treated),
            "n_control": len(control),
            "fc_mean_quantities": fold,
            "fc_classical_ddcq": classical,
        })

    dropped = []
    expressed_keys = {(row["label"], row["gene"], row["dilution"]) for row in expression}
    for row in usable_rows:
        key = (row["label"], row["gene"], row["dilution"])
        if row["gene"] in candidates or key in expressed_keys:
            continue
        dropped.append({
            "label": row["label"],
            "gene": row["gene"],
            "dilution": row["dilution"],
            "note": "内参没有全部通过质控，未计算表达量",
        })

    return {
        "technical": technical,
        "reference_stats": ref_stats,
        "reference_pairs": ref_pairs,
        "expression": expression,
        "folds": folds,
        "dropped": dropped,
        "settings": {
            "references": references,
            "reference_candidates": candidates,
            "control_group": control_group,
            "treatment_group": treatment_group,
            "dilution": chosen or "全部",
            "max_cq": max_cq,
            "max_rep_delta": max_rep_delta,
        },
    }


IRC_DISCORDANCE_CQ = 5.0


def _well_code(record):
    parsed = parse_well(record.get("well_id")) or parse_well(f"{record.get('row', '')}{record.get('col', '')}")
    return None if parsed is None else f"{parsed[0]}{parsed[1]:02d}"


def _majority_replicates(values, max_rep_delta):
    """Return the unique compact majority around the median, or no safe choice.

    A narrow majority alone is not enough: every omitted value must also differ
    by strictly more than 5 cycles from every retained one.
    """
    ordered = sorted(range(len(values)), key=values.__getitem__)
    if len(ordered) < 3:
        return None
    candidates = set()
    for start in range(len(ordered)):
        stop = start
        while stop < len(ordered) and values[ordered[stop]] - values[ordered[start]] <= max_rep_delta:
            stop += 1
        if (stop - start) * 2 <= len(ordered):
            continue
        low = values[ordered[start]]
        high = values[ordered[stop - 1]]
        if start > 0 and low - values[ordered[start - 1]] <= IRC_DISCORDANCE_CQ:
            continue
        if stop < len(ordered) and values[ordered[stop]] - high <= IRC_DISCORDANCE_CQ:
            continue
        candidates.add(frozenset(ordered[start:stop]))
    return next(iter(candidates)) if len(candidates) == 1 else None


def _replicate_quality(records, excluded, max_cq, max_rep_delta):
    """Screen only within a single plate/sample (or IRC)/target/dilution group."""
    audit = []
    pending = []
    notes = []
    codes = []
    for record in records:
        well_id = _well_code(record)
        cq = parse_cq_value(record.get("cq"))
        item = {
            "plate_id": record.get("plate_id"),
            "well_id": well_id,
            "label": record.get("label") or "",
            "gene": record.get("gene") or "",
            "dilution": dilution_key(record.get("dilution")),
            "role": record.get("role") or "",
            "cq": cq,
            "cq_raw": record.get("cq_raw"),
            "status": "used",
            "reason": "",
        }
        audit.append(item)
        if well_id and well_id in excluded:
            item.update(status="manual_excluded", reason="手动排除")
        elif cq is None or cq < 0:
            reason = "无有效 Cq" if cq is None else "Cq 不能为负"
            item.update(status="missing", reason=reason)
        else:
            pending.append(item)
    if any(item["status"] == "missing" for item in audit):
        notes.append("有孔没有有效 Cq")
        codes.append("missing_cq")
    if any(item["status"] == "manual_excluded" for item in audit):
        notes.append("已手动排除孔")
        codes.append("manual_excluded")

    ambiguous = False
    values = [item["cq"] for item in pending]
    if len(values) >= 2 and max(values) - min(values) > IRC_DISCORDANCE_CQ:
        kept = _majority_replicates(values, max_rep_delta)
        if kept:
            for index, item in enumerate(pending):
                if index not in kept:
                    item.update(status="auto_excluded", reason="与一致的多数复孔相差超过 5 Cq")
            pending = [item for index, item in enumerate(pending) if index in kept]
            notes.append("已自动排除与一致复孔相差超过 5 Cq 的孔")
            codes.append("auto_excluded")
        else:
            for item in pending:
                item.update(status="ambiguous", reason="复孔相差超过 5 Cq，无法自动判断哪孔异常")
            ambiguous = True
            notes.append("复孔相差超过 5 Cq，需人工复核")
            codes.append("ambiguous")

    kept_cq = [] if ambiguous else [item["cq"] for item in pending]
    mean_cq = _mean(kept_cq)
    rep_delta = max(kept_cq) - min(kept_cq) if len(kept_cq) >= 2 else None
    if len(kept_cq) == 1:
        notes.append("仅 1 个有效复孔")
        codes.append("single_replicate")
        pending[0]["reason"] = "仅 1 个有效复孔"
    if not kept_cq and not ambiguous:
        notes.append("无可用复孔")
        codes.append("no_valid_replicates")
    rejected = []
    if rep_delta is not None and rep_delta > max_rep_delta:
        rejected.append("复孔差值超过阈值")
        codes.append("replicate_spread")
    if mean_cq is not None and mean_cq > max_cq:
        rejected.append("Cq 晚于阈值")
        codes.append("late_cq")
    notes.extend(rejected)
    if rejected:
        for item in pending:
            item.update(status="group_qc", reason="；".join(rejected))
    usable = bool(kept_cq) and not rejected
    return {
        "n_wells": len(records),
        "n_ok": sum(item["cq"] is not None and item["cq"] >= 0 for item in audit),
        "n_used": len(kept_cq) if usable else 0,
        "mean_cq": mean_cq,
        "rep_delta": rep_delta,
        "usable": usable,
        "note": "；".join(notes),
        "qc_codes": codes,
    }, audit


def analyze_plates(plates, references, control_group="C", max_cq=35, max_rep_delta=0.5, excluded_wells=None):
    """多块孔板的 2^-ΔΔCq。同一个基因出现在多块板上时，用 IRC 校正板间差异。

    只在一块板上的基因不做校正。校正后 ΔCq = Cq_目标 - Cq_内参，
    ΔΔCq = ΔCq - 对照样本 ΔCq 的均值，相对表达 = 2^(-ΔΔCq)。IRC 不进入组间比较。
    """
    references = [gene for gene in references if gene]
    if not references:
        raise ValueError("先选择至少一个内参基因")
    max_cq = float(max_cq)
    max_rep_delta = float(max_rep_delta)
    if not math.isfinite(max_cq) or not math.isfinite(max_rep_delta) or max_cq <= 0 or max_rep_delta < 0:
        raise ValueError("Cq 和复孔差值阈值必须是有效数字")
    excluded_by_plate = {
        str(plate_id): {
            f"{parsed[0]}{parsed[1]:02d}" for name in names
            if (parsed := parse_well(name)) is not None
        }
        for plate_id, names in (excluded_wells or {}).items()
    }
    wells = []
    for plate in plates:
        for record in plate.get("records") or []:
            wells.append({
                **record,
                "plate_id": plate.get("plate_id"),
                "plate_name": plate.get("plate_name") or "",
                "role": record.get("role") or "",
            })
    grouped = {}
    for record in wells:
        if not record.get("gene"):
            continue
        key = (
            record.get("plate_id"),
            record.get("sample_id"),
            record.get("label") or "",
            record.get("group_name") or "",
            record.get("gene") or "",
            dilution_key(record.get("dilution")),
            record.get("role") or "",
            _irc_identity(record) if record.get("role") == "irc" else None,
        )
        grouped.setdefault(key, []).append(record)
    technical = []
    well_qc = []
    for key, records in grouped.items():
        plate_id, sample_id, label, group, gene, dil, role, irc_identity = key
        metrics, audit = _replicate_quality(records, excluded_by_plate.get(str(plate_id), ()), max_cq, max_rep_delta)
        well_qc.extend(audit)
        technical.append({
            "plate_id": plate_id,
            "sample_id": sample_id,
            "label": label,
            "group_name": group,
            "gene": gene,
            "dilution": dil,
            "role": role,
            "irc_identity": irc_identity,
            **metrics,
        })
    gene_plates = {}
    for row in technical:
        if row["role"] == "irc":
            continue
        gene_plates.setdefault((row["gene"], row["dilution"]), set()).add(row["plate_id"])
    irc_by_identity = {}
    for row in technical:
        if row["role"] != "irc" or not row["usable"]:
            continue
        gene_key = (row["gene"], row["dilution"])
        irc_by_identity.setdefault(gene_key, {}).setdefault(row["irc_identity"], {}).setdefault(
            row["plate_id"], []
        ).append(row["mean_cq"])

    offsets_by_gene = {}
    reason_by_gene = {}
    for gene_key, on_plates in gene_plates.items():
        if len(on_plates) <= 1:
            continue
        # Keep centers separate by material. Never average absolute Cq values
        # from unlike material, or assume they link disjoint plate groups.
        pools = [
            {plate_id: _mean(values) for plate_id, values in by_plate.items() if plate_id in on_plates}
            for by_plate in irc_by_identity.get(gene_key, {}).values()
        ]
        covered = {plate_id for pool in pools for plate_id in pool}
        largest = max((len(pool) for pool in pools), default=0)
        candidates = [pool for pool in pools if len(pool) == largest and largest >= 2]
        if not candidates or any(pool.keys() != candidates[0].keys() for pool in candidates):
            reason_by_gene[gene_key] = "no_shared_irc" if len(covered) >= 2 else "missing_or_failed_irc"
            continue
        centers = [_mean(pool.values()) for pool in candidates]
        offsets_by_gene[gene_key] = {
            plate_id: _mean(pool[plate_id] - center for pool, center in zip(candidates, centers))
            for plate_id in candidates[0]
        }

    calibrated = []
    missing_irc = []
    for row in technical:
        if row["role"] == "irc" or not row["usable"]:
            continue
        gene_key = (row["gene"], row["dilution"])
        on_plates = gene_plates.get(gene_key, set())
        if len(on_plates) <= 1:
            calibrated.append({**row, "cq_cal": row["mean_cq"], "irc_calibrated": False})
            continue
        offsets = offsets_by_gene.get(gene_key, {})
        if row["plate_id"] not in offsets:
            missing_irc.append({
                "label": row["label"],
                "gene": row["gene"],
                "dilution": row["dilution"],
                "plate_id": row["plate_id"],
                "reason": reason_by_gene.get(gene_key, "missing_matched_irc"),
            })
            continue
        calibrated.append({
            **row,
            "cq_cal": row["mean_cq"] - offsets[row["plate_id"]],
            "irc_calibrated": True,
        })
    irc_scope = []
    for gene_key, on_plates in sorted(gene_plates.items()):
        gene, dil = gene_key
        matched = len(offsets_by_gene.get(gene_key, {}))
        irc_scope.append({
            "gene": gene,
            "dilution": dil,
            "plates": len(on_plates),
            "matched_plates": matched,
            "applied": matched >= 2,
        })
    def sample_key(row):
        identity = ("id", row["sample_id"]) if row["sample_id"] is not None else ("label", row["label"])
        return (identity, row["group_name"], row["dilution"])

    # Once registered plates are calibrated, a sample re-run on several plates
    # is still one biological sample. Average each gene before normalizing.
    samples_by_gene = {}
    for row in calibrated:
        samples_by_gene.setdefault((sample_key(row), row["gene"]), []).append(row)
    sample_measurements = []
    for _, repeats in samples_by_gene.items():
        sample_measurements.append({
            **repeats[0],
            "cq_cal": _mean(row["cq_cal"] for row in repeats),
            "irc_calibrated": any(row["irc_calibrated"] for row in repeats),
        })

    ref_values = {}
    for row in sample_measurements:
        if row["gene"] in references:
            ref_values.setdefault(sample_key(row), {})[row["gene"]] = row["cq_cal"]
    expression = []
    normalization_qc = []
    for row in sample_measurements:
        if row["gene"] in references:
            continue
        refs = ref_values.get(sample_key(row), {})
        missing = [gene for gene in references if gene not in refs]
        if missing:
            normalization_qc.append({"label": row["label"], "gene": row["gene"],
                                     "note": "缺少有效内参：" + "、".join(missing)})
            continue
        ref_cq = _mean(refs.values())
        delta = row["cq_cal"] - ref_cq
        expression.append({**row, "ref_cq": ref_cq, "delta_cq": delta, "rq": 2 ** (-delta)})
    control_delta = {}
    for row in expression:
        if row["group_name"] == control_group:
            control_delta.setdefault((row["gene"], row["dilution"]), []).append(row["delta_cq"])
    for row in expression:
        base = _mean(control_delta.get((row["gene"], row["dilution"]), []))
        row["control_delta_cq"] = base
        if base is None:
            row["delta_delta_cq"] = None
            row["relative_expression"] = None
            normalization_qc.append({"label": row["label"], "gene": row["gene"],
                                     "note": "此基因没有有效的对照组样本，无法计算相对表达"})
        else:
            row["delta_delta_cq"] = row["delta_cq"] - base
            row["relative_expression"] = 2 ** (-row["delta_delta_cq"])
    return {
        "technical": technical,
        "well_qc": well_qc,
        "normalization_qc": normalization_qc,
        "calibrated": calibrated,
        "expression": expression,
        "missing_irc": missing_irc,
        "irc_scope": irc_scope,
        "settings": {
            "references": references,
            "control_group": control_group,
            "max_cq": max_cq,
            "max_rep_delta": max_rep_delta,
        },
    }


CHART_COLORS = ["#4C78A8", "#9ECAE1", "#8FBF9F", "#6E6E6E", "#E6C35C", "#D98B6A", "#7E6B8F", "#5B8E7D"]


def _betacf(a, b, x):
    max_iter = 200
    eps = 3e-14
    tiny = 1e-300
    qab = a + b
    qap = a + 1
    qam = a - 1
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < tiny:
        d = tiny
    d = 1.0 / d
    h = d
    for m in range(1, max_iter + 1):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < tiny:
            d = tiny
        c = 1.0 + aa / c
        if abs(c) < tiny:
            c = tiny
        d = 1.0 / d
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < tiny:
            d = tiny
        c = 1.0 + aa / c
        if abs(c) < tiny:
            c = tiny
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < eps:
            break
    return h


def _regularized_beta(a, b, x):
    if x <= 0:
        return 0.0
    if x >= 1:
        return 1.0
    log_beta = math.lgamma(a) + math.lgamma(b) - math.lgamma(a + b)
    if x < (a + 1) / (a + b + 2):
        front = math.exp(a * math.log(x) + b * math.log(1 - x) - log_beta) / a
        return front * _betacf(a, b, x)
    front = math.exp(b * math.log(1 - x) + a * math.log(x) - log_beta) / b
    return 1 - front * _betacf(b, a, 1 - x)


def student_t_two_tail(t_value, df):
    """双侧 t 检验的 p 值。t=2.228、自由度 10 时约为 0.05。"""
    if df <= 0:
        return None
    x = df / (df + t_value * t_value)
    return _regularized_beta(df / 2, 0.5, x)


def _finite_number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        return float(value) if math.isfinite(value) else None
    except OverflowError:
        return None


def welch_p(left, right):
    left = [number for value in left if (number := _finite_number(value)) is not None]
    right = [number for value in right if (number := _finite_number(value)) is not None]
    n1, n2 = len(left), len(right)
    if n1 < 2 or n2 < 2:
        return None
    m1, m2 = _mean(left), _mean(right)
    v1 = statistics.variance(left) / n1
    v2 = statistics.variance(right) / n2
    se2 = v1 + v2
    # Two zero-variance groups do not have an estimable test statistic.
    if se2 <= 0:
        return None
    df = 1 / ((v1 / se2) ** 2 / (n1 - 1) + (v2 / se2) ** 2 / (n2 - 1))
    p = student_t_two_tail(abs(m1 - m2) / math.sqrt(se2), df)
    return max(0.0, min(1.0, p)) if p is not None and math.isfinite(p) else None


def significance_stars(p_value):
    if p_value is None or not 0 <= p_value < 0.05:
        return ""
    if p_value < 0.001:
        return "***"
    if p_value < 0.01:
        return "**"
    return "*"


def _adjust_bh(comparisons):
    """Adjust the entire planned family among estimable comparisons only."""
    estimable = sorted((row for row in comparisons if row["p"] is not None), key=lambda row: row["p"])
    n = len(estimable)
    tail = 1.0
    for rank in range(n, 0, -1):
        row = estimable[rank - 1]
        tail = min(tail, row["p"] * n / rank)
        row["p_adjusted"] = tail
        row["stars"] = significance_stars(tail)
    return n


def chart_from_expression(rows, control_group, labels=None, *, planned_genes=None, planned_groups=None):
    """Fold plots show biological mean and SD; Welch tests use biological ΔCq."""
    labels = labels or {}
    codes = set(planned_groups or ())
    genes = set(planned_genes or ())
    by_cell = {}
    # Files made before rerun deduplication can contain several rows for one
    # biological sample. Collapse them, not count plate runs as extra samples.
    for index, row in enumerate(rows):
        gene = row.get("gene") or ""
        expression = _finite_number(row.get("relative_expression"))
        delta = _finite_number(row.get("delta_cq"))
        if not gene or (expression is None and delta is None):
            continue
        code = row.get("group_name") or ""
        genes.add(gene)
        codes.add(code)
        sample_id = row.get("sample_id")
        if sample_id is not None and sample_id != "":
            identity = ("id", str(sample_id))
        elif row.get("label"):
            identity = ("label", row["label"])
        else:
            identity = ("unidentified", index)
        sample = by_cell.setdefault((gene, code), {}).setdefault(identity, {
            "first": row, "fold": [], "delta": [], "cq_cal": [], "irc_calibrated": False,
        })
        if expression is not None:
            sample["fold"].append(expression)
        sample["delta"].append(delta)
        if (cq_cal := _finite_number(row.get("cq_cal"))) is not None:
            sample["cq_cal"].append(cq_cal)
        sample["irc_calibrated"] |= bool(row.get("irc_calibrated"))
    genes = sorted(genes)
    codes = sorted(codes, key=lambda code: (code != control_group, code))
    groups = [
        {"id": code, "label": labels.get(code) or code or "未分组", "color": CHART_COLORS[index % len(CHART_COLORS)]}
        for index, code in enumerate(codes)
    ]
    series = {}
    comparisons = []
    point_rows = []
    for gene in genes:
        series[gene] = {}
        deltas = {}
        missing_delta = {}
        # Consider the control even when it has no planned or measured groups.
        for code in dict.fromkeys([control_group, *codes]):
            samples = by_cell.get((gene, code), {})
            points = [{
                "sample_id": sample["first"].get("sample_id"),
                "label": sample["first"].get("label") or "",
                "group_name": code,
                "gene": gene,
                "dilution": sample["first"].get("dilution") or "",
                "cq_cal": _mean(sample["cq_cal"]),
                "delta_cq": _mean(sample["delta"]) if all(value is not None for value in sample["delta"]) else None,
                "relative_expression": _mean(sample["fold"]),
                "irc_calibrated": sample["irc_calibrated"],
                "source_rows": len(sample["delta"]),
            } for sample in samples.values() if sample["fold"]]
            if code in codes:
                point_rows.extend(points)
                values = [point["relative_expression"] for point in points]
                series[gene][code] = {
                    "values": values,
                    "mean": _mean(values),
                    "sd": statistics.stdev(values) if len(values) >= 2 else None,
                    "n": len(values),
                }
            missing_delta[code] = any(
                any(value is None for value in sample["delta"]) for sample in samples.values()
            )
            deltas[code] = [
                _mean(sample["delta"]) for identity, sample in samples.items()
                if identity[0] != "unidentified" and all(value is not None for value in sample["delta"])
            ]
        control_delta = deltas[control_group]
        for code in codes:
            if code == control_group:
                continue
            treatment_delta = deltas[code]
            p = None
            if missing_delta[code] or missing_delta[control_group]:
                # Never use stored folds to reconstruct or substitute for ΔCq.
                state = "missing_delta_cq"
            elif len(treatment_delta) < 2 or len(control_delta) < 2:
                state = "insufficient_n"
            else:
                p = welch_p(treatment_delta, control_delta)
                state = "ok" if p is not None else "zero_variance"
            comparisons.append({
                "gene": gene, "group": code, "control": control_group,
                "p": p, "p_adjusted": None, "stars": "",
                "n_group": len(treatment_delta), "n_control": len(control_delta), "state": state,
            })
    n_estimable = _adjust_bh(comparisons)
    return {
        "genes": genes, "groups": groups, "series": series,
        "tests": [row for row in comparisons if row["stars"]],
        "comparisons": comparisons, "point_rows": point_rows, "control": control_group,
        "statistics": {
            "method": "welch_delta_cq", "adjustment": "BH",
            "family": "estimable_gene_vs_control_comparisons", "stars_basis": "p_adjusted",
            "n_planned": len(comparisons), "n_estimable": n_estimable,
        },
    }


def _assert_close(actual, expected, tolerance=1e-6):
    if actual is None or abs(actual - expected) > tolerance:
        raise AssertionError(f"{actual} != {expected}")


def _self_check():
    plan = rt_plan(25, 0.3, [{"id": 1, "sample_id": 1, "code": "T1", "concentration": 38.7}])
    tube = plan["tubes"][0]
    _assert_close(tube["buffer_ul"], 2.5)
    _assert_close(tube["dntp_ul"], 1.0)
    _assert_close(tube["primer_ul"], 2.5)
    _assert_close(tube["enzyme_ul"], 1.25)
    _assert_close(tube["rna_ul"], 7.751937984496124)
    _assert_close(tube["water_ul"], 9.998062015503876)
    plan40 = rt_plan(40, 0.5, [{"id": 1, "sample_id": 1, "code": "T1", "concentration": 38.7}], 0)
    _assert_close(plan40["tubes"][0]["mix_ul"], 11.6)
    _assert_close(plan40["tubes"][0]["rna_ul"], 12.919896640826873, 1e-6)
    low = rt_plan(20, 1.0, [{"code": "C2", "concentration": 20}])
    if low["tubes"][0]["ok"] != 0:
        raise AssertionError("low concentration should not fit")

    samples = [{"sample_id": i, "label": f"S{i}", "dilution": "20"} for i in range(1, 5)]
    genes = [{"gene": f"G{i}", "primer_id": i} for i in range(1, 13)]
    plate = layout_plate("sample_row", samples, genes, 2)
    filled = [well for well in plate["wells"] if not well.get("empty")]
    if len(filled) != 96:
        raise AssertionError("4 samples x 12 genes x 2 should fill the plate by sample row")
    if plate["wells"][0]["gene"] != "G1" or plate["wells"][1]["gene"] != "G2":
        raise AssertionError("12 genes should place one gene per column")
    if plate["wells"][12]["gene"] != "G1" or plate["wells"][12]["rep"] != 2:
        raise AssertionError("replicates should stack in the same column")
    if plate["wells"][24]["sample_id"] != 2:
        raise AssertionError("second sample should start on row C")
    if "上下" not in plate["warning"]:
        raise AssertionError("vertical replicate layout should be explained")

    lines = []
    for dilution in ("10倍", "20倍"):
        for sample_id in range(1, 5):
            lines.append({"sample_id": sample_id, "label": f"S{sample_id}", "dilution": dilution})
    pilot = layout_plate("sample_row", lines, [{"gene": f"G{i}"} for i in range(1, 7)], 2)
    if pilot["wells"][0]["dilution"] != "10倍" or pilot["wells"][48]["dilution"] != "20倍":
        raise AssertionError("dilution blocks should occupy successive rows")

    gapped = layout_plate(
        "sample_row",
        [{"sample_id": i, "label": f"S{i}"} for i in range(1, 4)],
        [{"gene": f"G{i}"} for i in range(1, 9)],
        2,
    )
    if "上下" not in gapped["warning"] or not gapped["wells"][8]["empty"] or gapped["wells"][24]["sample_id"] != 2:
        raise AssertionError("wrapped replicates should stack by column and the next sample starts after those rows")
    if gapped["wells"][0]["gene"] != "G1" or gapped["wells"][12]["rep"] != 2:
        raise AssertionError("eight genes should keep both replicates in one column")

    tight = layout_plate(
        "gene_row",
        [{"sample_id": i, "label": f"S{i}"} for i in range(1, 5)],
        [{"gene": f"G{i}"} for i in range(1, 13)],
        2,
    )
    if not tight["warning"] or sum(1 for well in tight["wells"] if not well.get("empty")) != 96:
        raise AssertionError("gene-row packing should warn and still fit 96 wells")

    strips = _layout_strip8(
        [{"sample_id": index, "label": f"S{index}", "role": "irc" if index == 0 else ""} for index in range(5)],
        [{"gene": "GAPDH"}],
        2,
    )
    filled_strips = [well for well in strips["wells"] if not well.get("empty")]
    if len(filled_strips) != 10 or strips["wells"][0]["label"] != "S0" or strips["wells"][12]["rep"] != 2:
        raise AssertionError("8-strip layout should stack replicates down the first column")
    if strips["wells"][0]["role"] != "irc" or strips["wells"][24]["label"] != "S1" or strips["wells"][24]["row"] != "C":
        raise AssertionError("next sample should continue down the same strip")

    def _pair(cq):
        return [cq, cq]
    plates = [
        {"plate_id": 1, "plate_name": "P1", "records": [
            {"sample_id": 9, "label": "IRC", "group_name": "IRC", "gene": "GAPDH", "role": "irc", "cq": 20.0},
            {"sample_id": 9, "label": "IRC", "group_name": "IRC", "gene": "GAPDH", "role": "irc", "cq": 20.2},
            {"sample_id": 9, "label": "IRC", "group_name": "IRC", "gene": "TARGET", "role": "irc", "cq": 24.0},
            {"sample_id": 9, "label": "IRC", "group_name": "IRC", "gene": "TARGET", "role": "irc", "cq": 24.2},
            {"sample_id": 1, "label": "T1", "group_name": "T", "gene": "GAPDH", "cq": 20.0},
            {"sample_id": 1, "label": "T1", "group_name": "T", "gene": "GAPDH", "cq": 20.0},
            {"sample_id": 1, "label": "T1", "group_name": "T", "gene": "TARGET", "cq": 26.0},
            {"sample_id": 1, "label": "T1", "group_name": "T", "gene": "TARGET", "cq": 26.0},
            {"sample_id": 2, "label": "C1", "group_name": "C", "gene": "GAPDH", "cq": 20.0},
            {"sample_id": 2, "label": "C1", "group_name": "C", "gene": "GAPDH", "cq": 20.0},
            {"sample_id": 2, "label": "C1", "group_name": "C", "gene": "TARGET", "cq": 24.0},
            {"sample_id": 2, "label": "C1", "group_name": "C", "gene": "TARGET", "cq": 24.0},
        ]},
        {"plate_id": 2, "plate_name": "P2", "records": [
            {"sample_id": 9, "label": "IRC", "group_name": "IRC", "gene": "GAPDH", "role": "irc", "cq": 21.1},
            {"sample_id": 9, "label": "IRC", "group_name": "IRC", "gene": "GAPDH", "role": "irc", "cq": 21.1},
            {"sample_id": 9, "label": "IRC", "group_name": "IRC", "gene": "TARGET", "role": "irc", "cq": 26.1},
            {"sample_id": 9, "label": "IRC", "group_name": "IRC", "gene": "TARGET", "role": "irc", "cq": 26.1},
            {"sample_id": 3, "label": "T2", "group_name": "T", "gene": "GAPDH", "cq": 21.0},
            {"sample_id": 3, "label": "T2", "group_name": "T", "gene": "GAPDH", "cq": 21.0},
            {"sample_id": 3, "label": "T2", "group_name": "T", "gene": "TARGET", "cq": 28.0},
            {"sample_id": 3, "label": "T2", "group_name": "T", "gene": "TARGET", "cq": 28.0},
        ]},
    ]
    checked = analyze_plates(plates, ["GAPDH"], control_group="C")
    by_label = {row["label"]: row for row in checked["expression"]}
    _assert_close(by_label["C1"]["relative_expression"], 1.0)
    _assert_close(by_label["T2"]["delta_cq"], 6.5)
    _assert_close(by_label["T2"]["relative_expression"], 0.25)
    if not any(item["gene"] == "TARGET" and item["applied"] for item in checked["irc_scope"]):
        raise AssertionError("a gene measured on two plates should use IRC")
    alone = analyze_plates([plates[0]], ["GAPDH"], control_group="C")
    alone_row = next(row for row in alone["calibrated"] if row["label"] == "T1" and row["gene"] == "GAPDH")
    _assert_close(alone_row["cq_cal"], 20.0)
    if alone_row["irc_calibrated"] or alone["missing_irc"]:
        raise AssertionError("a gene on one plate should keep its Cq and not ask for IRC")
    if abs(student_t_two_tail(2.228, 10) - 0.05) > 0.002:
        raise AssertionError("two-sided t probability is off")
    chart = chart_from_expression(
        [
            {"gene": "DPP4", "group_name": group, "sample_id": f"{group}{i}",
             "delta_cq": delta, "relative_expression": 2 ** (3 - delta)}
            for group, values in (("C", (2.9, 3.0, 3.1)), ("T", (1.9, 2.0, 2.1)))
            for i, delta in enumerate(values)
        ],
        "C",
        {"C": "对照", "T": "处理"},
    )
    if chart["groups"][0]["label"] != "对照" or not chart["tests"] or chart["tests"][0]["stars"] == "":
        raise AssertionError("expression chart should compare treatment with control")

    mixes = working_solutions([
        {"gene": "DPP4", "primer_id": 1, "sample_id": 1, "label": "T1", "dilution": "10倍"},
        {"gene": "DPP4", "primer_id": 1, "sample_id": 1, "label": "T1", "dilution": "10倍"},
        {"gene": "GAPDH", "primer_id": 2, "sample_id": 2, "label": "C1", "dilution": "10倍"},
    ], 0)
    dpp4 = next(item for item in mixes["ws1"] if item["gene"] == "DPP4")
    _assert_close(dpp4["forward_ul"], 1.0)
    _assert_close(dpp4["sybr_ul"], 20.0)
    _assert_close(dpp4["total_ul"], 22.0)

    parsed = extract_cq([
        ["", "Well", "Cq", "Sample"],
        ["", "A01", "25.5", "T1"],
        ["", "A2", "Undetermined", "T1"],
        ["", "H12", "30", ""],
    ])
    if len(parsed["points"]) != 3 or parsed["points"][1]["cq"] is not None:
        raise AssertionError("Cq parser failed")

    records = []
    for group, sampleset, gapdh, dpp4 in (
        ("T", ("T1", "T2"), (20.0, 20.2), (28.0, 28.2)),
        ("C", ("C1", "C2"), (21.0, 21.2), (30.0, 30.2)),
    ):
        for label in sampleset:
            for gene, pair in (("GAPDH", gapdh), ("DPP4", dpp4)):
                for offset, cq in enumerate(pair):
                    records.append({
                        "sample_id": label,
                        "label": label,
                        "group_name": group,
                        "gene": gene,
                        "dilution": "10",
                        "cq": cq + offset * 0.01,
                    })
    result = analyze_plate(records, ["GAPDH"], control_group="C", treatment_group="T", dilution="10")
    if len(result["expression"]) != 4:
        raise AssertionError("expected four target sample results")
    fold = result["folds"][0]["fc_mean_quantities"]
    if fold is None or fold < 2:
        raise AssertionError("treatment should be higher than control")
    print("calc self-check ok")


if __name__ == "__main__":
    _self_check()
