"""相对表达图：每个圆点代表一个有效生物学样本，柱高为均值。"""

from __future__ import annotations

import io
import math
from numbers import Real
from statistics import mean, stdev

from matplotlib import font_manager
from matplotlib.colors import to_rgb
from matplotlib.figure import Figure
from matplotlib.lines import Line2D
from matplotlib.ticker import FormatStrFormatter, MaxNLocator


def _font():
    installed = {font.name for font in font_manager.fontManager.ttflist}
    for name in ("Microsoft YaHei", "Microsoft YaHei UI", "SimHei", "Segoe UI"):
        if name in installed:
            return name
    return "DejaVu Sans"


def _finite_number(value):
    if not isinstance(value, Real) or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (OverflowError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _values(stats):
    # Count the exact sample values that will actually be drawn. A missing
    # value must never become an artificial zero, bar or error mark.
    return [
        n for value in stats.get("values") or ()
        if (n := _finite_number(value)) is not None and n >= 0
    ]


def _dot_color(bar_color):
    # Keep the hue of the sample group but use a much darker fill so the
    # small dots remain visible on both the bar and the white background.
    return tuple(component * 0.48 for component in to_rgb(bar_color))


def _draw_chart(chart):
    genes = chart.get("genes") or []
    groups = chart.get("groups") or []
    if not genes or not groups:
        raise ValueError("还没有可以画成柱状图的相对表达")

    font = _font()
    n_groups = len(groups)
    bar_w = 0.24
    gap = 0.52
    cluster = bar_w * n_groups
    width = max(6.4, len(genes) * (cluster + gap) + 2.2)
    fig = Figure(figsize=(width, 5.1), dpi=140, facecolor="white")
    ax = fig.subplots()
    ax.set_facecolor("white")
    centers = [index * (cluster + gap) for index in range(len(genes))]
    group_offsets = [(index - (n_groups - 1) / 2) * bar_w for index in range(n_groups)]
    heights = [1.0]
    gene_stats = {}
    series = chart.get("series") or {}

    for gene, center in zip(genes, centers):
        plot_group = {}
        gene_stats[gene] = plot_group
        gene_series = series.get(gene) or {}
        for group, offset in zip(groups, group_offsets):
            code = group["id"]
            x = center + offset
            values = _values(gene_series.get(code) or {})
            n = len(values)
            ax.text(
                x, -0.045, f"n={n}", transform=ax.get_xaxis_transform(),
                ha="center", va="top", fontsize=7.5, color="#242424",
                fontfamily=font, clip_on=False,
            )
            if n == 0:
                continue

            middle = mean(values)
            sd = stdev(values) if n >= 2 else None
            top = max(middle + (sd or 0.0), *values)
            plot_group[code] = (n, sd, top)
            color = group["color"]
            ax.bar(
                x, middle, width=bar_w * 0.89, color=color, alpha=0.88,
                edgecolor=_dot_color(color), linewidth=0.6, zorder=2,
            )
            if sd is not None and sd > 0:
                ax.errorbar(
                    x, middle, yerr=sd, fmt="none", ecolor="black", elinewidth=0.9,
                    capsize=3, capthick=0.9, zorder=3,
                )
            if n == 1:
                point_x = [x]
            else:
                span = bar_w * 0.72
                point_x = [x + (-0.5 + index / (n - 1)) * span for index in range(n)]
            ax.scatter(
                point_x, values, s=max(4, 14 * min(1, 6 / n) ** 2),
                color=_dot_color(color), edgecolors="none", linewidths=0, zorder=4,
            )
            heights.append(top)

    group_at = {group["id"]: index for index, group in enumerate(groups)}
    control = chart.get("control")
    tests = {}
    for test in chart.get("tests") or ():
        gene = test.get("gene")
        group = test.get("group")
        p = _finite_number(test.get("p"))
        stars = test.get("stars")
        if gene not in gene_stats or group == control or p is None or not 0 <= p < 0.05 or stars not in {"*", "**", "***"}:
            continue
        ctrl_stats = gene_stats[gene].get(control)
        other_stats = gene_stats[gene].get(group)
        if not ctrl_stats or not other_stats or ctrl_stats[0] < 2 or other_stats[0] < 2:
            continue
        if ctrl_stats[1] == 0 and other_stats[1] == 0:
            continue  # Welch's standard error is undefined for this comparison.
        tests.setdefault(gene, {})[group] = stars

    step = max(max(heights) * 0.1, 0.16)
    for gene, center in zip(genes, centers):
        if gene not in tests:
            continue
        level = max(stats[2] for stats in gene_stats[gene].values()) + step * 0.55
        for group, stars in sorted(tests[gene].items(), key=lambda item: group_at[item[0]]):
            x1, x2 = sorted((center + group_offsets[group_at[control]], center + group_offsets[group_at[group]]))
            tick = step * 0.18
            ax.plot(
                [x1, x1, x2, x2], [level, level + tick, level + tick, level],
                color="black", lw=0.8, solid_capstyle="butt",
            )
            ax.text(
                (x1 + x2) / 2, level + tick * 1.05, stars,
                ha="center", va="bottom", fontsize=9, color="black",
            )
            level += step
        heights.append(level)

    # Give wholly missing groups and genes the same horizontal space as the
    # populated ones so that each n=0 remains visible at its intended slot.
    edge = (n_groups / 2 + 0.32) * bar_w
    ax.set_xlim(centers[0] - edge, centers[-1] + edge)
    ax.set_ylim(0, max(heights) * 1.06)
    ax.yaxis.set_major_locator(MaxNLocator(nbins=4, steps=[1, 2, 5, 10], min_n_ticks=3))
    ax.yaxis.set_major_formatter(FormatStrFormatter("%g"))
    ax.set_xticks(centers, [str(gene) for gene in genes], fontsize=8 if len(genes) > 8 else 10, fontfamily=font)
    if len(genes) > 8:
        for label in ax.get_xticklabels():
            label.set_rotation(35)
            label.set_ha("right")
    ax.set_ylabel("相对表达", fontfamily=font)
    ax.set_xlabel("基因", fontfamily=font)
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.yaxis.grid(True, linestyle="-", linewidth=0.6, color="#E6E8EC", zorder=0)
    ax.set_axisbelow(True)
    ax.tick_params(axis="y", direction="out", length=3.5, width=0.8)
    ax.tick_params(axis="x", direction="out", length=0, pad=20)
    handles = [
        Line2D(
            [0], [0], marker="o", linestyle="none", markerfacecolor=_dot_color(group["color"]),
            markeredgecolor="none", markeredgewidth=0, markersize=4.5,
            label=group["label"],
        )
        for group in groups
    ]
    ax.legend(
        handles=handles, frameon=True, loc="center left", bbox_to_anchor=(1.02, 0.55),
        borderaxespad=0, prop={"family": font},
    )
    fig.text(
        0.02, 0.015, "圆点：生物学样本；柱：均值；误差线：标准差（n≥2）",
        ha="left", va="bottom", fontfamily=font, fontsize=8, color="#303030",
    )
    fig.tight_layout(rect=(0, 0.055, 1, 1))
    return fig


def render_png(chart):
    fig = _draw_chart(chart)
    with io.BytesIO() as buffer:
        fig.savefig(buffer, format="png", dpi=300, bbox_inches="tight", facecolor="white")
        return buffer.getvalue()
