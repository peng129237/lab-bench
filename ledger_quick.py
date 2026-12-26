"""台账常用项、独立领用及撤销。沿用已有库存流水、审计和幂等提交表。"""

from __future__ import annotations

import hashlib
import json
import math
from datetime import date

import bottle_ledger
import workspace_service

MUTATIONS = {"quick-use", "quick-undo", "quick-open", "quick-arrival"}


def _favorites(connection):
    row = connection.execute("SELECT value FROM workspace_preferences WHERE key='ledger_favorites'").fetchone()
    try:
        saved = json.loads(row["value"]) if row else {}
    except (ValueError, TypeError):
        return {}
    return saved if isinstance(saved, dict) else {}


def visible_reagents(connection):
    """查多瓶批号时不用逐条请求，也不在本地浏览器保存台账数据。"""
    import server
    favorites = _favorites(connection)
    items = {}
    for row in server.rows(connection, "SELECT * FROM reagents WHERE COALESCE(deleted_at,'')='' ORDER BY id DESC"):
        item = server.public_reagent(row)
        key = str(item["id"])
        item["favorite"] = key in favorites and favorites[key] == item.get("created_at")
        item["bottle_refs"] = []
        items[item["id"]] = item
    for bottle in server.rows(connection, "SELECT reagent_id,id,lot,location FROM reagent_bottles ORDER BY id"):
        item = items.get(bottle.pop("reagent_id"))
        if item and (bottle["lot"] or bottle["location"]):
            item["bottle_refs"].append(bottle)
    return list(items.values())


def _reagent(connection, reagent_id):
    import server
    item = server.one(connection, "SELECT * FROM reagents WHERE id=? AND COALESCE(deleted_at,'')=''", (reagent_id,))
    if not item:
        raise ValueError("找不到这支试剂，请刷新台账")
    return item


def favorite(connection, reagent_id, body):
    item = _reagent(connection, reagent_id)
    if not isinstance(body, dict) or not isinstance(body.get("favorite"), bool):
        raise ValueError("请选择是否设为常用")
    saved = _favorites(connection)
    if body["favorite"]:
        saved[str(reagent_id)] = item.get("created_at")
    else:
        saved.pop(str(reagent_id), None)
    connection.execute(
        "INSERT INTO workspace_preferences(key,value) VALUES ('ledger_favorites',?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (workspace_service.encode(saved),))
    return {"favorite": body["favorite"]}


def current_stock(connection, reagent_id, body):
    current = _reagent(connection, reagent_id)
    snapshot = body.get("expected_stock")
    fields = ("stock_qty", "stock_unit", "status", "open_date", "expiry_date")
    if snapshot is not None and snapshot != [current.get(key) for key in fields]:
        raise ValueError("库存已变化，请重新打开这支试剂，核对后再保存")
    return current


def guard_bottle(connection, reagent_id, body):
    import server
    item = current_stock(connection, reagent_id, body)
    unit = server.text(body.get("unit")) or item["stock_unit"]
    if unit and item["stock_unit"] and server.convertible_stock_delta(1, unit, item["stock_unit"]) is None:
        raise ValueError("瓶子单位与台账库存单位无法换算")
    if body.get("expected_stock") is not None and not bottle_ledger.has_bottles(connection, reagent_id):
        if _arrival_mode(connection, item, []) == "separate":
            raise ValueError("这支试剂有关联用量或库存状态不适合分瓶，请用「领用 / 到货」登记新批号")


def guard_edit(connection, reagent_id, body, fields):
    """库存已扣减时拒绝旧表单。按瓶管理后不能再用旧总量覆盖各瓶合计。"""
    current = current_stock(connection, reagent_id, body)
    bottles = bottle_ledger.list_bottles(connection, reagent_id)
    if bottles:
        fields["stock_qty"] = current["stock_qty"]
        fields["stock_unit"] = current["stock_unit"]
        if any(b.get("expiry_date") and b["status"] not in bottle_ledger.CLOSED for b in bottles):
            fields["expiry_date"] = current["expiry_date"]


def _state(connection, reagent_id):
    import server
    item = _reagent(connection, reagent_id)
    bottles = bottle_ledger.list_bottles(connection, reagent_id)
    latest = server.one(connection, "SELECT * FROM reagent_usage WHERE reagent_id=? ORDER BY id DESC LIMIT 1",
                        (reagent_id,))
    # Only reclaim this exact state. Include bottle identity and the latest entry even when undone.
    revision = hashlib.sha256(workspace_service.encode([item, bottles, latest]).encode("utf-8")).hexdigest()
    return item, bottles, latest, revision


def _submission_revision(connection, reagent_id, stock_revision):
    """A separate arrival adds a sibling row, without changing the original stock.

    Invalidate stale forms for this item, but leave the independent proof for
    undoing an actual debit tied only to the stock that the debit changed.
    """
    row = connection.execute(
        "SELECT id FROM audit_log WHERE entity='reagent' AND entity_id=? AND action='同款到货' "
        "ORDER BY id DESC LIMIT 1", (reagent_id,)).fetchone()
    if not row:
        return stock_revision
    return hashlib.sha256(f"{stock_revision}:{row[0]}".encode("ascii")).hexdigest()


def _status_reason(item, source):
    import server
    for status in (item["status"], source["status"]):
        if status in ("用完", "已过期", "报废", "借出"):
            return f"当前状态为{status}"
    flags = server.reagent_alerts(source)
    if "expired" in flags:
        return "有效期已过"
    if "opened" in flags:
        return "已超过开封有效期"
    return ""


def _quantity_reason(item, source):
    if not source.get("unit") or not item.get("stock_unit"):
        return "请先填写库存单位"
    if source["qty"] is None:
        return "请先填写库存数量"
    if source["qty"] <= 0:
        return "没有余量"
    return ""


def _targets(item, bottles):
    import server
    if not bottles:
        sources = [{**item, "id": None, "qty": item["stock_qty"], "unit": item["stock_unit"]}]
    else:
        sources = bottles
    targets = []
    reason = ""
    if bottles:
        amounts = [server.convertible_stock_delta(b["qty"], b.get("unit"), item["stock_unit"])
                   for b in bottles if b["status"] not in bottle_ledger.CLOSED and b["qty"] is not None]
        if None in amounts:
            reason = "各瓶单位无法合计，请核对库存单位"
        elif item["stock_qty"] is None or not math.isclose(math.fsum(amounts), item["stock_qty"], rel_tol=1e-12):
            reason = "各瓶余量与台账库存不符，请先核对"
    for source in sources:
        if source.get("open_shelf_days") is None:
            source = {**source, "open_shelf_days": item.get("open_shelf_days")}
        target = {key: source.get(key) for key in
                  ("id", "qty", "unit", "lot", "location", "expiry_date", "status", "open_date", "open_shelf_days")}
        blocked = _status_reason(item, source)
        target["reason"] = blocked or reason or _quantity_reason(item, source)
        target["can_open"] = not blocked and not target["open_date"] and source["qty"] != 0
        targets.append(target)
    return sorted(targets, key=lambda t: (bool(t["reason"]), t["expiry_date"] or "9999-12-31", t["id"]))


def _undo_proof(connection, reagent_id, latest, revision):
    """只认本模块写入的、最后一条仍生效且库存未改动的独立领用。"""
    if not latest or not latest["applied"] or latest["run_id"] is not None or latest["record_id"] is not None:
        return None
    row = connection.execute(
        "SELECT diff_json FROM audit_log WHERE entity='reagent' AND entity_id=? AND action='领用' "
        "ORDER BY id DESC LIMIT 1", (reagent_id,)).fetchone()
    if row:
        try:
            proof = json.loads(row["diff_json"])
            if proof["after"]["revision"] == revision and proof["after"]["usage_id"] == latest["id"]:
                return proof["before"]
        except (KeyError, TypeError, ValueError):
            pass
    return None


def _arrival_mode(connection, item, bottles):
    # Single-line experimental debits can still be refunded, even after restoring a trashed record.
    # Preserve the original row for such refunds instead of redirecting them to the new bottle.
    if item["status"] in ("报废", "借出", "已过期"):
        return "separate"
    if bottles:
        return "bottle"
    if connection.execute(
        "SELECT 1 FROM reagent_usage WHERE reagent_id=? AND bottle_id IS NULL "
        "AND (run_id IS NOT NULL OR record_id IS NOT NULL) AND stock_delta>0 LIMIT 1", (item["id"],),
    ).fetchone():
        return "separate"
    if item["stock_qty"] and (not item["stock_unit"] or item["status"] == "用完"):
        return "separate"
    return "split" if item["stock_qty"] else "first"


def context(connection, reagent_id):
    import server
    item, bottles, latest, revision = _state(connection, reagent_id)
    recent = server.one(connection,
        """SELECT id, amount, unit, used_at, note, bottle_id FROM reagent_usage
           WHERE reagent_id=? AND applied=1 AND record_id IS NULL AND run_id IS NULL AND stock_delta>0
           ORDER BY id DESC LIMIT 1""", (reagent_id,))
    if recent:
        recent["can_undo"] = bool(_undo_proof(connection, reagent_id, latest, revision))
    arrival = {"mode": _arrival_mode(connection, item, bottles), "qty": item["stock_qty"],
               "unit": item["stock_unit"], "location": item["location"], "lot": item["lot"]}
    return {"id": reagent_id, "name": item["name"], "brand": item["brand"], "catalog_no": item["catalog_no"],
            "targets": _targets(item, bottles), "revision": _submission_revision(connection, reagent_id, revision),
            "recent": recent,
            "today": date.today().isoformat(), "arrival": arrival}


def _snapshot(item, bottles, bottle_id):
    state = {key: item[key] for key in ("stock_qty", "status", "expiry_date")}
    if bottle_id is not None:
        bottle = next(b for b in bottles if b["id"] == bottle_id)
        state["bottle"] = {key: bottle[key] for key in ("id", "qty", "status", "unit", "lot")}
    return state


def _target(body, item, bottles, opening=False):
    bottle_id = body.get("bottle_id")
    if bottle_id is not None and type(bottle_id) is not int:
        raise ValueError("请选择本次领用的瓶子")
    target = next((t for t in _targets(item, bottles) if t["id"] == bottle_id), None)
    if not target:
        raise ValueError("请选择本次领用的瓶子")
    if target["reason"] and not (opening and target["can_open"]):
        raise ValueError(target["reason"])
    return target


def _open_today(connection, reagent_id, body, item, bottles):
    import server
    target = _target(body, item, bottles, opening=True)
    if not target["can_open"]:
        raise ValueError("已登记开封日期，请勿重复开封")
    today = date.today().isoformat()
    status = "使用中" if target["status"] == "未开封" else target["status"]
    if bottles:
        connection.execute(
            "UPDATE reagent_bottles SET open_date=?,open_shelf_days=?,status=? WHERE id=? AND reagent_id=?",
            (today, target["open_shelf_days"], status, target["id"], reagent_id))
    else:
        connection.execute("UPDATE reagents SET open_date=?,status=? WHERE id=?", (today, status, reagent_id))
    server.audit(connection, "reagent", reagent_id, "开封", target,
                 {**target, "open_date": today, "status": status, "can_open": False})
    return {"ok": True, "open_date": today}


def _arrival(connection, reagent_id, body, item, bottles):
    import server
    mode = _arrival_mode(connection, item, bottles)
    if body.get("mode") != mode:
        raise ValueError("台账登记方式已变化，请刷新并重新核对到货信息")
    qty = server.optional_number(body.get("qty"), "到货数量")
    unit = server.text(body.get("unit"))
    if isinstance(body.get("qty"), bool) or not qty or not unit:
        raise ValueError("请填写大于 0 的到货数量并选择单位")
    today = date.today().isoformat()
    expiry = server.text(body.get("expiry_date"))
    if expiry and (not server._as_date(expiry) or len(expiry) != 10 or expiry < today):
        raise ValueError("有效期需要是今天或之后的日期")
    fields = {"lot": server.text(body.get("lot")), "expiry_date": expiry, "status": "未开封",
              "location": server.text(body.get("location")), "arrival_date": today}
    if mode == "separate":
        if not fields["lot"] or fields["lot"] == item["lot"]:
            raise ValueError("单独登记时请填写可区分原记录的新批号")
        original = server.public_reagent(item)
        minimum = server.convertible_stock_delta(item["min_qty"], item["stock_unit"], unit) if item["stock_unit"] else None
        if item["stock_unit"] and server.convertible_stock_delta(1, item["stock_unit"], unit) is None:
            raise ValueError("到货单位与原试剂单位无法换算")
        payload = {**original, **original["extra"], **fields, "stock_qty": qty, "stock_unit": unit,
                   "min_qty": minimum, "open_date": "", "quantity_note": "",
                   "effect": "尚未使用", "effect_note": "", "attachments": []}
        new_id = server.write_reagent(connection, server.reagent_fields(payload))
        server.audit(connection, "reagent", reagent_id, "同款到货", None, {"reagent_id": new_id, "lot": fields["lot"]})
        return {"ok": True, "reagent_id": new_id}
    delta = server.convertible_stock_delta(qty, unit, item["stock_unit"] or unit)
    if not delta or not math.isfinite(delta):
        raise ValueError("到货单位与台账库存单位无法换算")
    before = _snapshot(item, bottles, None)
    if mode == "split":
        bottle_ledger.add_bottle(connection, reagent_id, {**item, "qty": item["stock_qty"], "unit": item["stock_unit"]})
    if not bottles:
        connection.execute("UPDATE reagents SET open_date='',expiry_date='',status='未开封' WHERE id=?", (reagent_id,))
    elif item["status"] == "用完":
        connection.execute("UPDATE reagents SET status='未开封' WHERE id=?", (reagent_id,))
    created = bottle_ledger.add_bottle(connection, reagent_id,
        {**fields, "qty": qty, "unit": unit, "open_shelf_days": item.get("open_shelf_days")})
    current = _reagent(connection, reagent_id)
    previous = item["stock_qty"] or 0
    if (current["stock_qty"] is None or current["stock_qty"] <= previous
            or not math.isclose(current["stock_qty"], previous + delta, rel_tol=1e-12)):
        raise ValueError("到货数量无法正确合计，请核对各瓶单位")
    server.audit(connection, "reagent", reagent_id, "到货", before,
                 {"stock_qty": current["stock_qty"], "bottle_id": created["id"], "lot": created["lot"]})
    return {"ok": True, "reagent_id": reagent_id, "bottle_id": created["id"]}


def _use(connection, reagent_id, body, item, bottles):
    import server
    target = _target(body, item, bottles)
    bottle_id = target["id"]
    amount = server.optional_number(body.get("amount"), "用量")
    if isinstance(body.get("amount"), bool) or not amount:
        raise ValueError("用量必须大于 0")
    unit = server.text(body.get("unit"))
    if not unit:
        raise ValueError("请选择领用单位")
    need = server.convertible_stock_delta(amount, unit, target["unit"])
    if need is None or not math.isfinite(need) or need <= 0:
        raise ValueError("用量与库存单位无法换算")
    if need > target["qty"]:
        raise ValueError("用量超过当前余量")
    if target["qty"] - need == target["qty"]:
        raise ValueError("用量过小，请核对数量和单位")
    note = server.text(body.get("note"))
    if len(note) > 200:
        raise ValueError("备注最多 200 字")
    entry = {"reagent_id": reagent_id, "bottle_id": bottle_id, "amount": amount, "unit": unit}
    server.record_reagent_uses(connection, [entry], date.today().isoformat(), "台账领用" + (" · " + note if note else ""))
    if not bottles:
        status = "用完" if target["qty"] == need else ("使用中" if item["status"] == "未开封" else item["status"])
        connection.execute("UPDATE reagents SET status=? WHERE id=?", (status, reagent_id))
    fresh, after_bottles, latest, revision = _state(connection, reagent_id)
    if (not latest["stock_delta"] or fresh["stock_qty"] >= item["stock_qty"]
            or not math.isclose(fresh["stock_qty"] + latest["stock_delta"], item["stock_qty"], rel_tol=1e-12)):
        raise ValueError("库存未能扣减，请核对用量和单位")
    before = _snapshot(item, bottles, bottle_id)
    after = _snapshot(fresh, after_bottles, bottle_id)
    after.update(revision=revision, usage_id=latest["id"])
    server.audit(connection, "reagent", reagent_id, "领用", before, after)
    return {"ok": True, "usage_id": latest["id"]}


def _undo(connection, reagent_id, body, item, bottles, latest, revision):
    import server
    proof = _undo_proof(connection, reagent_id, latest, revision)
    if not proof or type(body.get("usage_id")) is not int or body["usage_id"] != latest["id"]:
        raise ValueError("只能撤销最近一次台账领用，且库存和批次必须保持不变")
    before = _snapshot(item, bottles, latest["bottle_id"])
    if latest["bottle_id"] is not None:
        bottle = proof["bottle"]
        if bottle["id"] != latest["bottle_id"]:
            raise ValueError("领用瓶号与记录不符")
        connection.execute("UPDATE reagent_bottles SET qty=?,status=? WHERE id=? AND reagent_id=?",
                           (bottle["qty"], bottle["status"], bottle["id"], reagent_id))
    connection.execute("UPDATE reagents SET stock_qty=?,status=?,expiry_date=? WHERE id=?",
                       (proof["stock_qty"], proof["status"], proof["expiry_date"], reagent_id))
    connection.execute("UPDATE reagent_usage SET applied=0 WHERE id=?", (latest["id"],))
    server.audit(connection, "reagent", reagent_id, "撤销领用", before, {**proof, "usage_id": latest["id"]})
    return {"ok": True, "usage_id": latest["id"]}


def mutate(connection, reagent_id, action, body):
    if not isinstance(body, dict) or not body.get("operation_id"):
        raise ValueError("缺少领用提交编号")

    def apply():
        item, bottles, latest, revision = _state(connection, reagent_id)
        if body.get("revision") != _submission_revision(connection, reagent_id, revision):
            raise ValueError("库存、到货或领用记录已变化，请刷新并核对后再操作")
        if action == "quick-undo":
            return _undo(connection, reagent_id, body, item, bottles, latest, revision)
        if body.get("date") != date.today().isoformat():
            raise ValueError("日期已变化，请刷新并核对登记日期")
        if action == "quick-open":
            return _open_today(connection, reagent_id, body, item, bottles)
        if action == "quick-arrival":
            return _arrival(connection, reagent_id, body, item, bottles)
        if action != "quick-use":
            raise ValueError("试剂操作无效")
        return _use(connection, reagent_id, body, item, bottles)

    return workspace_service.once(connection, f"reagent:{reagent_id}:{action}", body, apply)
