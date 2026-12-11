"""新实验模块的 Excel 导出。"""

from __future__ import annotations

import analysis_xlsx


def _fit_rows(fit):
    rows = [["参数", "值"]]
    for key, value in fit.items():
        rows.append([key, value])
    return rows


def elisa_workbook(result):
    fit = _fit_rows(result.get("fit") or {})
    wells = [["样本", "分组", "信号", "浓度", "标记"]]
    for row in result.get("rows") or []:
        wells.append([row.get("sample") or row.get("label") or "", row.get("group") or "", row.get("signal_blanked"), row.get("concentration"), row.get("flag") or ""])
    summary = [["样本", "分组", "n", "均值", "CV%", "标记"]]
    for row in result.get("summary") or []:
        summary.append([row.get("sample"), row.get("group"), row.get("n"), row.get("mean"), row.get("cv"), "、".join(row.get("flags") or [])])
    tests = [["组别", "对照", "n", "p", "BH", "星号"]]
    for row in result.get("comparisons") or []:
        tests.append([row.get("group"), row.get("control"), row.get("n"), row.get("p"), row.get("p_adjusted"), row.get("stars")])
    sheets=[("标曲参数",fit),("孔位明细",wells),("样本汇总",summary),("组间检验",tests)]
    if result.get("plate_signal"):
        sheets.append(("原始孔位读数",[["孔位","批次ID","批次","OD"]]+[
            [row.get(key) for key in ("well","lot_id","sample","od")] for row in result["plate_signal"]
        ]))
    if result.get("qc_wells"):
        sheets.append(("质控孔",[["孔位","信号"]]+[[row.get("well"),row.get("signal")] for row in result["qc_wells"]]))
    return analysis_xlsx.write_workbook(sheets)


def balance_workbook(rows):
    table = [["批次", "浓度", "蛋白μL", "缓冲液μL", "补液μL", "超量"]]
    for row in rows:
        table.append([row.get("label"), row.get("concentration"), row.get("protein_ul"), row.get("buffer_ul"), row.get("diluent_ul"), "是" if row.get("over") else ""])
    return analysis_xlsx.write_workbook([("上样配平", table)])


def wb_workbook(result):
    table = [["泳道", "分组", "目的", "内参", "比值", "相对表达"]]
    for row in result.get("rows") or []:
        table.append([row.get("lane"), row.get("group"), row.get("target"), row.get("reference"), row.get("ratio"), row.get("fold")])
    tests = [["组别", "对照", "p", "BH", "星号"]]
    for row in result.get("comparisons") or []:
        tests.append([row.get("group"), row.get("control"), row.get("p"), row.get("p_adjusted"), row.get("stars")])
    return analysis_xlsx.write_workbook([("灰度", table), ("检验", tests)])


def animal_workbook(summary, auc_rows, observations=None):
    lines = [["分组", "时间", "均值", "SD", "n"]]
    for group, times in (summary or {}).items():
        for time, stats in times.items():
            lines.append([group, time, stats.get("mean"), stats.get("sd"), stats.get("n")])
    areas = [["个体", "分组", "起点", "终点", "观测数", "状态", "AUC"]]
    for row in auc_rows or []:
        areas.append([row.get(key) for key in ("subject","group","time_start","time_end","n","status","auc")])
    sheets=[("时间序列",lines),("AUC",areas)]
    if observations:
        sheets.append(("原始观测",[["个体","分组","时间","读数"]]+[[row.get(key) for key in ("subject","group","time","value")] for row in observations]))
    return analysis_xlsx.write_workbook(sheets)
