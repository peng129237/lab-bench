"""ELISA、BCA、Western 和动物曲线的计算。不改 qPCR。"""

from __future__ import annotations

import math

import numpy as np

import calc


def _column(values):
    numbers = []
    for value in values:
        try:
            number = float(value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(number):
            numbers.append(number)
    return numbers


def _r2(actual, predicted):
    if len(actual) < 2:
        return 1.0
    mean = sum(actual) / len(actual)
    total = sum((value - mean) ** 2 for value in actual)
    residual = sum((left - right) ** 2 for left, right in zip(actual, predicted))
    if total <= 1e-18:
        return 1.0 if residual <= 1e-18 else 0.0
    return 1.0 - residual / total


def linear_fit(xs, ys):
    x = _column(xs)
    y = _column(ys)
    if len(x) != len(y) or len(x) < 2:
        raise ValueError("线性标曲至少需要两个点")
    mean_x = sum(x) / len(x)
    mean_y = sum(y) / len(y)
    sxx = sum((value - mean_x) ** 2 for value in x)
    if sxx <= 1e-18:
        raise ValueError("标准品浓度没有变化，不能拟合")
    sxy = sum((left - mean_x) * (right - mean_y) for left, right in zip(x, y))
    slope = sxy / sxx
    intercept = mean_y - slope * mean_x
    predicted = [intercept + slope * value for value in x]
    return {"model": "linear", "intercept": intercept, "slope": slope, "r2": _r2(y, predicted)}


def linear_predict(x, fit):
    return fit["intercept"] + fit["slope"] * float(x)


def linear_invert(y, fit):
    if abs(fit["slope"]) <= 1e-15:
        return None
    return (float(y) - fit["intercept"]) / fit["slope"]


def quadratic_fit(xs, ys):
    x = np.asarray(_column(xs), dtype=float)
    y = np.asarray(_column(ys), dtype=float)
    if len(x) != len(y) or len(x) < 3:
        raise ValueError("二次标曲至少需要三个点")
    design = np.column_stack([np.ones(len(x)), x, x ** 2])
    coef, *_ = np.linalg.lstsq(design, y, rcond=None)
    intercept, slope, square = (float(value) for value in coef)
    predicted = intercept + slope * x + square * x ** 2
    return {
        "model": "quadratic",
        "intercept": intercept,
        "slope": slope,
        "square": square,
        "r2": _r2(y.tolist(), predicted.tolist()),
    }


def quadratic_invert(y, fit, low, high):
    intercept = fit["intercept"] - float(y)
    slope = fit["slope"]
    square = fit["square"]
    if abs(square) <= 1e-15:
        if abs(slope) <= 1e-15:
            return None
        return -intercept / slope
    disc = slope ** 2 - 4 * square * intercept
    if disc < 0:
        return None
    root = math.sqrt(disc)
    candidates = [(-slope + root) / (2 * square), (-slope - root) / (2 * square)]
    inside = [value for value in candidates if low - 1e-8 <= value <= high + 1e-8 and math.isfinite(value)]
    if inside:
        return min(inside, key=lambda value: abs(value - (low + high) / 2))
    finite = [value for value in candidates if math.isfinite(value)]
    return finite[0] if finite else None


def four_pl(xs, a, b, c, d):
    x = np.maximum(np.asarray(xs, dtype=float), 1e-12)
    ec50 = max(float(c), 1e-12)
    hill = float(b)
    return float(d) + (float(a) - float(d)) / (1.0 + np.power(x / ec50, hill))


def fit_4pl(xs, ys, rounds=60):
    x = np.asarray(_column(xs), dtype=float)
    y = np.asarray(_column(ys), dtype=float)
    if len(x) != len(y) or len(x) < 4:
        raise ValueError("四参数标曲至少需要四个点")
    order = np.argsort(x)
    x = x[order]
    y = y[order]
    bottom = float(np.min(y))
    top = float(np.max(y))
    if y[-1] < y[0]:
        bottom, top = top, bottom
        hill = -1.0
    else:
        hill = 1.0
    positive = x[x > 0]
    ec50 = float(np.median(positive)) if len(positive) else 1.0
    params = np.array([bottom, hill, max(ec50, 1e-6), top], dtype=float)
    lam = 1e-2
    for _ in range(rounds):
        predicted = four_pl(x, *params)
        residual = y - predicted
        jacobian = np.zeros((len(x), 4))
        for index in range(4):
            step = max(1e-6, abs(params[index]) * 1e-5)
            trial = params.copy()
            trial[index] += step
            trial[2] = abs(trial[2])
            jacobian[:, index] = (four_pl(x, *trial) - predicted) / step
        gram = jacobian.T @ jacobian + lam * np.eye(4)
        try:
            delta = np.linalg.solve(gram, jacobian.T @ residual)
        except np.linalg.LinAlgError:
            lam *= 10
            continue
        candidate = params + delta
        candidate[2] = abs(candidate[2])
        if np.sum((y - four_pl(x, *candidate)) ** 2) <= np.sum(residual ** 2):
            params = candidate
            lam = max(lam / 3, 1e-9)
            if np.max(np.abs(delta)) < 1e-8:
                break
        else:
            lam *= 4
    predicted = four_pl(x, *params)
    return {
        "model": "4pl",
        "a": float(params[0]),
        "b": float(params[1]),
        "c": float(params[2]),
        "d": float(params[3]),
        "r2": _r2(y.tolist(), predicted.tolist()),
    }


def invert_4pl(y, fit):
    bottom, hill, ec50, top = fit["a"], fit["b"], fit["c"], fit["d"]
    span = bottom - top
    if abs(span) <= 1e-12 or abs(hill) <= 1e-12 or ec50 <= 0:
        return None
    ratio = (float(y) - top) / span
    if ratio <= 1e-9 or ratio >= 1 - 1e-9:
        return None
    inner = (1.0 / ratio) - 1.0
    if inner <= 0:
        return None
    try:
        value = ec50 * inner ** (1.0 / hill)
    except (OverflowError, ValueError, ZeroDivisionError):
        return None
    return value if math.isfinite(value) and value > 0 else None


def subtract_blank(values, blank_values):
    blanks = _column(blank_values)
    baseline = sum(blanks) / len(blanks) if blanks else 0.0
    return [float(value) - baseline for value in values], baseline


def fit_standards(points, model="linear"):
    xs = [point["concentration"] for point in points]
    ys = [point["signal"] for point in points]
    if model == "4pl":
        return fit_4pl(xs, ys)
    if model == "quadratic":
        return quadratic_fit(xs, ys)
    return linear_fit(xs, ys)


def invert_signal(signal, fit, low, high):
    if fit["model"] == "4pl":
        return invert_4pl(signal, fit)
    if fit["model"] == "quadratic":
        return quadratic_invert(signal, fit, low, high)
    return linear_invert(signal, fit)


def quantify(standards, samples, model="linear", blank_signals=None):
    blank_signals = blank_signals or []
    std_signals, baseline = subtract_blank([point["signal"] for point in standards], blank_signals)
    sample_signals, _ = subtract_blank([point["signal"] for point in samples], blank_signals)
    fitted_standards = [{"concentration": point["concentration"], "signal": signal} for point, signal in zip(standards, std_signals)]
    fit = fit_standards(fitted_standards, model)
    concentrations = _column(point["concentration"] for point in standards)
    low, high = min(concentrations), max(concentrations)
    rows = []
    for point, signal in zip(samples, sample_signals):
        raw = invert_signal(signal, fit, low, high)
        dilution = float(point.get("dilution") or 1) or 1
        final = raw * dilution if raw is not None else None
        flag = ""
        if raw is None or (final is not None and final < low * dilution):
            flag = "BLOQ" if raw is None or raw < low else ""
        if raw is not None and raw > high:
            flag = "ALOQ"
        if raw is None and not flag:
            flag = "BLOQ"
        rows.append({
            **point,
            "signal_blanked": signal,
            "concentration": final,
            "flag": flag,
        })
    return {"fit": fit, "blank": baseline, "rows": rows, "range": [low, high]}


def replicate_summary(rows, cv_limit=15):
    groups = {}
    for row in rows:
        key = row.get("sample") or row.get("label") or ""
        groups.setdefault(key, []).append(row)
    summary = []
    for key, items in groups.items():
        values = [item["concentration"] for item in items if item.get("concentration") is not None and not item.get("flag")]
        mean = sum(values) / len(values) if values else None
        if mean and len(values) >= 2:
            variance = sum((value - mean) ** 2 for value in values) / (len(values) - 1)
            cv = math.sqrt(variance) / abs(mean) * 100 if mean else None
        else:
            cv = None
        summary.append({
            "sample": key,
            "group": items[0].get("group") or "",
            "n": len(values),
            "mean": mean,
            "cv": cv,
            "cv_high": cv is not None and cv > cv_limit,
            "flags": sorted({item.get("flag") for item in items if item.get("flag")}),
        })
    return summary


def compare_groups(summary, control):
    buckets = {}
    for row in summary:
        if row.get("mean") is None or not row.get("group"):
            continue
        buckets.setdefault(row["group"], []).append(row["mean"])
    comparisons = []
    for group, values in buckets.items():
        if group == control:
            continue
        p_value = calc.welch_p(buckets.get(control, []), values)
        comparisons.append({"group": group, "control": control, "p": p_value, "n": len(values), "control_n": len(buckets.get(control, []))})
    calc._adjust_bh(comparisons)
    return comparisons


def loading_plan(concentration, target_ug=20, final_ul=20, buffer_fold=5):
    try:
        conc = float(concentration)
        target = float(target_ug)
        final = float(final_ul)
        fold = float(buffer_fold)
    except (TypeError, ValueError) as exc:
        raise ValueError("配平参数要是数字") from exc
    if conc <= 0 or target <= 0 or final <= 0 or fold <= 0:
        raise ValueError("浓度、上样量、终体积和缓冲液倍数都要大于 0")
    buffer = final / fold
    protein = target / conc
    diluent = final - protein - buffer
    return {
        "protein_ul": protein,
        "buffer_ul": buffer,
        "diluent_ul": diluent,
        "over": diluent < -1e-9,
    }


def normalize_bands(rows, control):
    prepared = []
    for row in rows:
        target = row.get("target")
        reference = row.get("reference")
        try:
            ratio = float(target) / float(reference) if reference not in (None, "", 0, "0") else None
        except (TypeError, ValueError, ZeroDivisionError):
            ratio = None
        prepared.append({**row, "ratio": ratio})
    baseline_values = [row["ratio"] for row in prepared if row.get("group") == control and row["ratio"] is not None]
    baseline = sum(baseline_values) / len(baseline_values) if baseline_values else None
    for row in prepared:
        row["fold"] = row["ratio"] / baseline if row["ratio"] is not None and baseline else None
    return {"baseline": baseline, "rows": prepared}


def auc_trapezoid(times, values):
    points = list(zip(_column(times), _column(values)))
    if len(points) < 2:
        raise ValueError("曲线至少需要两个时间点")
    total = 0.0
    for (left_time, left_value), (right_time, right_value) in zip(points, points[1:]):
        total += (left_value + right_value) / 2 * (right_time - left_time)
    return total


def series_summary(rows):
    """rows: {group, subject, time, value} -> {group: {time: {mean, sd, n}}}"""
    bucket = {}
    for row in rows:
        try:
            value = float(row["value"])
            time = float(row["time"])
        except (TypeError, ValueError, KeyError):
            continue
        if not math.isfinite(value) or not math.isfinite(time):
            continue
        bucket.setdefault(row.get("group") or "", {}).setdefault(time, []).append(value)
    summary = {}
    for group, times in bucket.items():
        summary[group] = {}
        for time, values in sorted(times.items()):
            mean = sum(values) / len(values)
            if len(values) >= 2:
                variance = sum((value - mean) ** 2 for value in values) / (len(values) - 1)
                sd = math.sqrt(variance)
            else:
                sd = None
            summary[group][time] = {"mean": mean, "sd": sd, "n": len(values)}
    return summary
