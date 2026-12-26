"""Quick desktop lookups and locally saved layouts."""


from __future__ import annotations

from datetime import datetime
import hashlib
import json
import re
import uuid

from workspace_service import encode


PINNABLE = frozenset(("daily", "use", "pick", "math", "mobile", "progress", "drafts", "samples",
                      "new-study", "restock", "new-reagent", "stock", "sop", "clock", "safety"))


def toolbar(connection, body=None):
    """No write on first use. Keep identifiers only, never commands or file names."""
    if body is None:
        found = connection.execute("SELECT value FROM workspace_preferences WHERE key='toolbar'").fetchone()
        try:
            keys = json.loads(found[0]) if found else None
        except (ValueError, TypeError):
            return None
    else:
        keys = body.get("keys") if isinstance(body, dict) else None
    if not (isinstance(keys, list) and len(keys) <= 5 and
            all(isinstance(k, str) and k in PINNABLE for k in keys) and len(set(keys)) == len(keys)):
        if body is not None:
            raise ValueError("请选择至多 5 项不同的常用操作")
        return None
    if body is not None:
        connection.execute("INSERT INTO workspace_preferences(key,value) VALUES('toolbar',?) "
                           "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (encode(keys),))
    return keys


def summary(connection):
    """Only names and locations of work, not draft contents or raw result files."""
    import server
    workflows = server.rows(connection, """
        SELECT w.id,w.kind,w.name,p.id AS project_id,p.title AS project,
               count(r.id) AS plates,max(r.run_date) AS day
        FROM workflows w JOIN projects p ON w.project_id=p.id
        LEFT JOIN runs r ON r.workflow_id=w.id AND r.step='qpcr'
        WHERE COALESCE(p.deleted_at,'')='' AND w.kind='qpcr'
        GROUP BY w.id ORDER BY day DESC,w.id DESC""")
    drafts = server.rows(connection, """
        SELECT r.id,r.title,r.project_id,p.title AS project,'record' AS kind,'record' AS step,
               json_extract(pref.value,'$.updated_at') AS updated
        FROM records r JOIN projects p ON p.id=r.project_id
        JOIN workspace_preferences pref ON pref.key='record-draft:'||r.id
        WHERE COALESCE(p.deleted_at,'')='' AND COALESCE(r.deleted_at,'')='' AND json_valid(pref.value)
        UNION ALL
        SELECT w.id,w.name,w.project_id,p.title,w.kind,
               CASE WHEN pref.key LIKE 'qpcr-plate:%' THEN 'qpcr' ELSE 'analysis' END,
               json_extract(pref.value,'$.updated_at')
        FROM workflows w JOIN projects p ON p.id=w.project_id
        JOIN workspace_preferences pref ON pref.key IN ('qpcr-plate:'||w.id,'qpcr-analysis:'||w.id)
        WHERE w.kind='qpcr' AND COALESCE(p.deleted_at,'')='' AND json_valid(pref.value)
        UNION ALL
        SELECT w.id,w.name,w.project_id,p.title,w.kind,json_extract(d.payload,'$.step'),d.updated_at
        FROM workflows w JOIN projects p ON p.id=w.project_id JOIN assay_drafts d ON d.workflow_id=w.id
        WHERE COALESCE(p.deleted_at,'')='' AND w.kind!='qpcr' AND json_valid(d.payload)
        ORDER BY updated DESC""")
    return {"workflows": workflows, "drafts": drafts}


def _workflow(connection, wid):
    import server
    if type(wid) is not int or not 0 < wid < 2**53:
        raise ValueError("流程编号无效")
    wf = server.one(connection, """SELECT w.id,w.project_id,w.created_at FROM workflows w
                    JOIN projects p ON p.id=w.project_id WHERE w.id=? AND w.kind='qpcr'
                    AND COALESCE(p.deleted_at,'')=''""", (wid,))
    if not wf:
        raise ValueError("找不到当前 qPCR 流程")
    return wf


def _plate_refs(connection, wid, d, *, final=False):
    """Validate references at both ends of the draft's lifetime, without applying any use."""
    import server
    workflow = _workflow(connection, wid)
    if (not isinstance(d, dict) or len(encode(d).encode()) > 500_000
            or not all(isinstance(d.get(k), list) for k in ("lines", "wells", "genes", "dilutions"))
            or len(d["wells"]) > 96 or d.get("orientation") not in ("sample_row", "gene_row", "strip8")
            or any(not isinstance(s, str) for s in d["dilutions"])):
        raise ValueError("孔板草稿格式无效")
    if (d.get("blockOrder", "dilution") not in ("sample", "dilution")
            or d.get("ircPlacement", "last") not in ("first", "last", "manual")
            or type(d.get("replicates", 2)) is not int or not 1 <= d.get("replicates", 2) <= 96
            or type(d.get("extra", 0)) is not int or d.get("extra", 0) < 0
            or not all(isinstance(d.get(k, ""), str) for k in
                       ("title", "date", "geneText", "note", "ircPoolName", "sybrUnit"))):
        raise ValueError("请核对孔板方向、重复数和额外孔数")
    lots, reagents, primers, labels = {}, set(), {}, {}

    def numeric(n):
        s = str(n)
        if not re.fullmatch("[1-9][0-9]{0,14}", s):
            raise ValueError("草稿中的材料或试剂编号无效")
        return int(s)

    if d.get("ircLotId") and d["ircLotId"] != "pooled":
        lots[numeric(d["ircLotId"])] = None
    if d.get("sybr"):
        reagents.add(numeric(d["sybr"]))
    selected = set()
    for line in d["lines"]:
        if not isinstance(line, dict):
            raise ValueError("请检查已选材料")
        lid = numeric(line.get("lot_id"))
        if lid in selected:
            raise ValueError("已选材料中同一 cDNA 批次重复出现")
        selected.add(lid)
        if line.get("use") not in (None, "", 0, "0"):
            raise ValueError("排板暂存不能包含未在表单中显示的 cDNA 用量")
    for m in (*d["lines"], *d["wells"], *d["genes"]):
        if not isinstance(m, dict):
            raise ValueError("请检查孔板与基因设置")
        if m.get("lot_id"):
            lot_id = numeric(m["lot_id"])
            sample_id = numeric(m.get("sample_id"))
            if type(m["lot_id"]) is not int or type(m["sample_id"]) is not int:
                raise ValueError("请检查材料与样本编号")
            if lots.get(lot_id) and lots[lot_id] != sample_id:
                raise ValueError("同一批次对应的样本不一致")
            lots[lot_id] = sample_id
            if m.get("role") != "irc" and m.get("label"):
                if not isinstance(m["label"], str):
                    raise ValueError("样本标签格式无效")
                labels.setdefault(lot_id, set()).add(m["label"])
        if m.get("primer_id"):
            primer = numeric(m["primer_id"])
            reagents.add(primer)
            primers.setdefault(primer, set()).add(str(m.get("gene") or "").casefold())
    for well in d["wells"]:
        pooled = well.get("role") == "irc" and not well.get("sample_id") and not well.get("lot_id")
        if not pooled and not well.get("lot_id"):
            raise ValueError("普通孔位必须关联当前流程的 cDNA 批次")
        if (well.get("role", "") not in ("", "irc") or type(well.get("col")) is not int
                or well.get("row") not in tuple("ABCDEFGH")
                or not isinstance(well.get("gene"), str) or not well["gene"].strip()):
            raise ValueError("草稿孔位、基因或角色格式无效")
        if not final and well.get("role") != "irc" and well["lot_id"] not in selected:
            raise ValueError("部分孔位的样本已取消选择，请重新排板或恢复选样")
    if d["wells"]:
        try:
            wells = server.clean_wells(d["wells"])
        except (TypeError, AttributeError, OverflowError):
            raise ValueError("草稿孔位格式无效") from None
        if len(wells) != len(d["wells"]):
            raise ValueError("草稿有缺失的孔位内容")
    references = [workflow]
    for lid, sid in sorted(lots.items()):
        lot = server.one(connection, """SELECT l.id,l.sample_id,l.lot_code,l.source_run_id,s.code,s.group_id FROM lots l
                         JOIN samples s ON s.id=l.sample_id WHERE l.id=? AND l.workflow_id=? AND l.level='cdna'
                         AND l.project_id=? AND s.project_id=l.project_id AND l.remaining_ul>0
                         AND COALESCE(NULLIF(l.status,''),'在库')='在库'""", (lid, wid, workflow["project_id"]))
        if not lot or (sid and lot["sample_id"] != sid):
            raise ValueError("草稿对应的 cDNA 批次已变更或不可用，请重新选样")
        if labels.get(lid, set()) - {lot["code"], lot["lot_code"]}:
            raise ValueError("孔位标签与 cDNA 批次不一致，请核对样本编号")
        references.append(lot)
    for rid in sorted(reagents):
        reagent = server.one(connection, """SELECT id,name,gene,lot,category,status,seq_f,seq_r FROM reagents
                            WHERE id=? AND COALESCE(deleted_at,'')=''""", (rid,))
        if not reagent:
            raise ValueError("草稿中的试剂已移除，请重新核对")
        if rid in primers and primers[rid] != {str(reagent["gene"] or "").strip().casefold()}:
            raise ValueError("孔板基因与所选引物不一致，请重新核对")
        references.append(reagent)
    return hashlib.sha256(encode(references).encode()).hexdigest()


def clear_plate(connection, wid):
    connection.execute("DELETE FROM workspace_preferences WHERE key=?", (f"qpcr-plate:{wid}",))


def clear_project(connection, project_id):
    connection.execute("DELETE FROM workspace_preferences WHERE key IN "
                       "(SELECT 'qpcr-plate:'||id FROM workflows WHERE project_id=?)", (project_id,))


def plate_draft(connection, body):
    wid = body.get("workflow_id")
    _workflow(connection, wid)
    key = f"qpcr-plate:{wid}"
    raw = connection.execute("SELECT value FROM workspace_preferences WHERE key=?", (key,)).fetchone()
    prev = json.loads(raw[0]) if raw else {}
    if "draft" not in body:
        out = {k: prev.get(k) for k in ("token", "updated_at")}
        if prev and body.get("load"):
            signature = _plate_refs(connection, wid, prev["draft"])
            if signature != prev["references"]:
                raise ValueError("样本或试剂信息已改变，请核对后重新排板")
            out["draft"] = prev["draft"]
        return out
    if body.get("token") != prev.get("token"):
        raise ValueError("暂存内容已变化，请重新打开孔板")
    if body["draft"] is None:
        clear_plate(connection, wid)
        return {}
    checked = _plate_refs(connection, wid, body["draft"])
    result = {"token": uuid.uuid4().hex, "updated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S")}
    connection.execute("INSERT INTO workspace_preferences(key,value) VALUES (?,?) ON CONFLICT(key) "
                       "DO UPDATE SET value=excluded.value",
                       (key, encode({**result, "draft": body["draft"], "references": checked})))
    return result


def consume_plate(connection, wid, token, body=None):
    if token is None:
        return
    previous = plate_draft(connection, {"workflow_id": wid, "load": True})
    if not token or previous.get("token") != token:
        raise ValueError("暂存内容已变化，请重新核对后再保存孔板")
    if body is not None:
        # A restored plate may be edited. Validate the submitted identities against
        # the live notebook as well as the original snapshot, without posting usage.
        draft = {"lines": [], "genes": [], "dilutions": [], "wells": body.get("wells"),
                 "orientation": body.get("orientation", "sample_row"), "sybr": body.get("sybr_reagent_id"),
                 "replicates": body.get("replicates", 2), "extra": body.get("extra_wells", 0)}
        _plate_refs(connection, wid, draft, final=True)
        used = set()
        linked = {well.get("lot_id") for well in draft["wells"] if well.get("lot_id")}
        for item in body.get("uses") or []:
            if not isinstance(item, dict) or type(item.get("lot_id")) is not int:
                raise ValueError("请检查孔板用量中的批次编号")
            lid, volume = item["lot_id"], item.get("volume_used_ul")
            if lid not in linked or lid in used:
                raise ValueError("扣减的批次必须与孔位一致且不能重复")
            if type(volume) not in (int, float) or not 0 <= volume <= 1e308:
                raise ValueError("请检查 cDNA 用量")
            used.add(lid)
    clear_plate(connection, wid)


def route(connection, method, action, body):
    if method == "PUT" and action == "toolbar" and isinstance(body, dict):
        return {"keys": toolbar(connection, body)}
    if method == "GET" and action == "summary":
        return summary(connection)
    if method == "POST" and action == "plate-draft" and isinstance(body, dict):
        return plate_draft(connection, body)
    raise ValueError("没有这个工作台操作")
