"""相对表达柱状图。风格对齐实验图：分组色条、样本圆点、标准差和对照比较的星号。"""

from __future__ import annotations

import io

from matplotlib import font_manager, pyplot as plt
from matplotlib.lines import Line2D
from matplotlib.ticker import FormatStrFormatter, MaxNLocator


def _font():
    installed = {font.name for font in font_manager.fontManager.ttflist}
    for name in ("Microsoft YaHei", "Microsoft YaHei UI", "SimHei", "Segoe UI"):
        if name in installed:
            return name
    return "DejaVu Sans"


def render_png(chart):
    genes = chart.get("genes") or []
    groups = chart.get("groups") or []
    if not genes or not groups:
        raise ValueError("还没有可以画成柱状图的相对表达")
    plt.rcParams["font.sans-serif"] = [_font()]
    plt.rcParams["axes.unicode_minus"] = False
    n_groups = len(groups)
    bar_w = 0.2
    gap = 0.46
    cluster = bar_w * n_groups
    width = max(6.4, len(genes) * (cluster + gap) + 2.2)
    fig, ax = plt.subplots(figsize=(width, 4.9), dpi=140)
    fig.patch.set_facecolor("white")
    ax.set_facecolor("white")
    centers = []
    heights = [1.0]
    for gene_index, gene in enumerate(genes):
        center = gene_index * (cluster + gap)
        centers.append(center)
        series = chart["series"][gene]
        for group_index, group in enumerate(groups):
            stats = series.get(group["id"]) or {}
            values = stats.get("values") or []
            if not values or stats.get("mean") is None:
                continue
            x = center + (group_index - (n_groups - 1) / 2) * bar_w
            mean = stats["mean"]
            sd = stats.get("sd") or 0
            ax.bar(x, mean, width=bar_w * 0.9, color=group["color"], zorder=2, linewidth=0)
            if len(values) >= 2 and sd > 0:
                ax.errorbar(x, mean, yerr=sd, fmt="none", ecolor="black", elinewidth=0.9, capsize=3, capthick=0.9, zorder=3)
            if len(values) == 1:
                offsets = [0]
            else:
                span = bar_w * 0.46
                offsets = [(-0.5 + index / (len(values) - 1)) * span for index in range(len(values))]
            ax.scatter(
                [x + offset for offset in offsets],
                values,
                s=32,
                facecolors="white",
                edgecolors=group["color"],
                linewidths=1.15,
                zorder=4,
            )
            heights.append(mean + sd)
            heights.extend(values)
    tests = chart.get("tests") or []
    by_gene = {}
    for test in tests:
        by_gene.setdefault(test["gene"], []).append(test)
    group_at = {group["id"]: index for index, group in enumerate(groups)}
    span = max(heights) if heights else 1
    step = max(span * 0.1, 0.16)
    for gene_index, gene in enumerate(genes):
        gene_tests = by_gene.get(gene) or []
        if not gene_tests:
            continue
        center = centers[gene_index]
        series = chart["series"][gene]
        local = []
        for group in groups:
            stats = series.get(group["id"]) or {}
            if stats.get("mean") is None:
                continue
            local.append(stats["mean"] + (stats.get("sd") or 0))
            local.extend(stats.get("values") or [])
        level = (max(local) if local else 0) + step * 0.55
        ordered = sorted(gene_tests, key=lambda item: group_at.get(item["group"], 0))
        for test in ordered:
            left = group_at.get(chart.get("control"), 0)
            right = group_at.get(test["group"], 0)
            x1 = center + (left - (n_groups - 1) / 2) * bar_w
            x2 = center + (right - (n_groups - 1) / 2) * bar_w
            if x2 < x1:
                x1, x2 = x2, x1
            tick = step * 0.18
            ax.plot([x1, x1, x2, x2], [level, level + tick, level + tick, level], color="black", lw=0.8, solid_capstyle="butt")
            ax.text((x1 + x2) / 2, level + tick * 0.2, test["stars"], ha="center", va="bottom", fontsize=9, color="black")
            level += step
        heights.append(level)
    ax.set_ylim(0, max(heights) * 1.06)
    ax.yaxis.set_major_locator(MaxNLocator(nbins=4, steps=[1, 2, 5, 10], min_n_ticks=3))
    ax.yaxis.set_major_formatter(FormatStrFormatter("%g"))
    ax.set_xticks(centers)
    ax.set_xticklabels(genes, fontsize=8 if len(genes) > 8 else 10)
    if len(genes) > 8:
        for label in ax.get_xticklabels():
            label.set_rotation(35)
            label.set_ha("right")
    ax.set_ylabel("相对表达")
    ax.set_xlabel("基因")
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.tick_params(direction="out", length=3.5, width=0.8)
    handles = [
        Line2D([0], [0], marker="o", linestyle="none", markerfacecolor="white", markeredgecolor=group["color"], markeredgewidth=1.3, markersize=7, label=group["label"])
        for group in groups
    ]
    ax.legend(handles=handles, frameon=True, loc="center left", bbox_to_anchor=(1.02, 0.55), borderaxespad=0)
    fig.tight_layout()
    buffer = io.BytesIO()
    fig.savefig(buffer, format="png", bbox_inches="tight", facecolor="white")
    plt.close(fig)
    return buffer.getvalue()
