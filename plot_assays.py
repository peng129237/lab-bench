"""ELISA、BCA、WB 和动物曲线的出版风格图。"""

from __future__ import annotations

import io

from matplotlib.figure import Figure
from matplotlib.ticker import MaxNLocator

import plot_expr


def _style(ax):
    ax.set_facecolor("white")
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.yaxis.grid(True, color="#E6E8EC", linewidth=0.6, zorder=0)
    ax.set_axisbelow(True)
    ax.tick_params(direction="out", length=3.5, width=0.8)


def _png(fig):
    with io.BytesIO() as buffer:
        fig.savefig(buffer, format="png", dpi=300, bbox_inches="tight", facecolor="white")
        return buffer.getvalue()


def standard_curve(xs, ys, curve, xlabel, ylabel):
    font = plot_expr._font()
    fig = Figure(figsize=(5.2, 4.2), dpi=140, facecolor="white")
    ax = fig.subplots()
    _style(ax)
    ax.scatter(xs, ys, s=18, color="#214F6C", zorder=3)
    if curve:
        ax.plot(curve[0], curve[1], color="#2E6689", linewidth=1.4, zorder=2)
    ax.set_xlabel(xlabel, fontfamily=font)
    ax.set_ylabel(ylabel, fontfamily=font)
    fig.tight_layout()
    return _png(fig)


def bar_scatter(groups, values, ylabel, stars=None):
    font = plot_expr._font()
    fig = Figure(figsize=(max(4.8, len(groups) * 1.1), 4.4), dpi=140, facecolor="white")
    ax = fig.subplots()
    _style(ax)
    positions = list(range(len(groups)))
    means = []
    for index, series in enumerate(values):
        finite = [value for value in series if value is not None]
        mean = sum(finite) / len(finite) if finite else 0
        means.append(mean)
        ax.bar(index, mean, width=0.62, color="#8EAEB8", edgecolor="#214F6C", linewidth=0.6, alpha=0.88, zorder=2)
        if len(finite) >= 2:
            variance = sum((value - mean) ** 2 for value in finite) / (len(finite) - 1)
            ax.errorbar(index, mean, yerr=variance ** 0.5, fmt="none", ecolor="#13222F", elinewidth=0.8, capsize=3, zorder=3)
        span = 0.28
        xs = [index + (-0.5 + offset / max(len(finite) - 1, 1)) * span for offset in range(len(finite))] if len(finite) > 1 else [index]
        ax.scatter(xs, finite, s=16, color="#214F6C", zorder=4)
    ax.set_xticks(positions, groups, fontfamily=font)
    ax.set_ylabel(ylabel, fontfamily=font)
    ax.yaxis.set_major_locator(MaxNLocator(nbins=5))
    if stars:
        top = max(means or [1]) * 1.15
        for index, mark in enumerate(stars):
            if mark:
                ax.text(index, top, mark, ha="center", fontfamily=font)
    fig.tight_layout()
    return _png(fig)


def grouped_lines(series, xlabel, ylabel):
    font = plot_expr._font()
    fig = Figure(figsize=(5.6, 4.2), dpi=140, facecolor="white")
    ax = fig.subplots()
    _style(ax)
    colors = ["#2E6689", "#8A5A12", "#1F6E50", "#8E3B36", "#5C4A32"]
    for index, (name, points) in enumerate(series.items()):
        times = sorted(points)
        means = [points[time]["mean"] for time in times]
        ax.plot(times, means, color=colors[index % len(colors)], marker="o", linewidth=1.4, label=name)
        sds = [points[time]["sd"] or 0 for time in times]
        lower = [mean - sd for mean, sd in zip(means, sds)]
        upper = [mean + sd for mean, sd in zip(means, sds)]
        ax.fill_between(times, lower, upper, color=colors[index % len(colors)], alpha=0.15, linewidth=0)
    ax.set_xlabel(xlabel, fontfamily=font)
    ax.set_ylabel(ylabel, fontfamily=font)
    ax.legend(frameon=False, prop={"family": font})
    fig.tight_layout()
    return _png(fig)
