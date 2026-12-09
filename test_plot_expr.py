"""Rendering regressions for sparse biological-sample summaries."""

from __future__ import annotations

import io
import math
import unittest

from matplotlib.collections import PathCollection
from matplotlib.container import BarContainer, ErrorbarContainer
from PIL import Image

import calc
import plot_expr
import server


def group(code, color):
    return {"id": code, "label": f"Group {code}", "color": color}


def stats(*values):
    # The plot derives N and moments from the actual displayed values, not
    # from old or partially filled summary fields in a stored chart.
    return {"n": 999, "mean": None, "sd": 123, "values": values}


class PlotTests(unittest.TestCase):
    def setUp(self):
        self.groups = [group("C", "#849fc0"), group("T", "#75a98a"), group("M", "#b8a6c8")]

    def test_missing_slots_single_replicates_and_every_dot(self):
        chart = {
            "genes": ["G1", "G2", "NoResults"],
            "groups": self.groups,
            "control": "C",
            "series": {
                "G1": {"C": stats(1, 2), "T": stats(2.0, None, True, "5", math.nan, math.inf, -1)},
                "G2": {"M": stats(3)},
            },
            "tests": [
                {"gene": "G1", "group": "T", "p": 0.0001, "stars": "***"},
                {"gene": "G1", "group": "M", "p": 0.02, "stars": "*"},
            ],
        }
        ax = plot_expr._draw_chart(chart).axes[0]
        count_labels = [artist for artist in ax.texts if artist.get_text().startswith("n=")]
        self.assertEqual(
            [artist.get_text() for artist in count_labels],
            ["n=2", "n=1", "n=0", "n=0", "n=0", "n=1", "n=0", "n=0", "n=0"],
        )
        for label in count_labels:
            self.assertGreater(label.get_position()[0], ax.get_xlim()[0])
            self.assertLess(label.get_position()[0], ax.get_xlim()[1])
            self.assertFalse(label.get_clip_on())
        self.assertEqual([len(coll.get_offsets()) for coll in ax.collections if isinstance(coll, PathCollection)], [2, 1, 1])
        self.assertEqual(sum(isinstance(artist, BarContainer) for artist in ax.containers), 3)
        self.assertEqual(sum(isinstance(artist, ErrorbarContainer) for artist in ax.containers), 1)
        self.assertFalse(any(artist.get_text() in {"*", "**", "***"} for artist in ax.texts))
        self.assertEqual(len(ax.lines), 2)  # Error bar caps only. No brackets.

    def test_significance_only_for_available_non_degenerate_comparisons(self):
        groups = self.groups + [group("U", "#d3b183")]
        chart = {
            "genes": ["G1", "BothConstant"],
            "groups": groups,
            "control": "C",
            "series": {
                "G1": {"C": stats(1, 2), "T": stats(4, 6), "M": stats(1, 2), "U": stats(3, 5)},
                "BothConstant": {"C": stats(1, 1), "T": stats(2, 2)},
            },
            "tests": [
                {"gene": "G1", "group": "T", "p": 0.008, "stars": "**"},
                {"gene": "G1", "group": "M", "p": None, "stars": "*"},
                {"gene": "G1", "group": "U", "p": math.nan, "stars": "***"},
                {"gene": "BothConstant", "group": "T", "p": 0, "stars": "***"},
                {"gene": "G1", "group": "Unknown", "p": 0.008, "stars": "**"},
            ],
        }
        fig = plot_expr._draw_chart(chart)
        stars = [item.get_text() for item in fig.axes[0].texts if item.get_text() in {"*", "**", "***"}]
        self.assertEqual(stars, ["**"])

    def test_synthetic_welch_plot_uses_small_solid_dots_and_only_valid_stars(self):
        biologic = {
            ("G1", "C"): [0.9, 1.0, 1.1],
            ("G1", "T"): [2.1, 2.2, 2.3],
            ("G1", "M"): [2.4],
            ("G2", "C"): [0.9, 1.0, 1.1],
            ("G2", "T"): [2.2],
        }
        rows = [
            {
                "sample_id": i, "gene": gene, "group_name": group_id,
                "relative_expression": relative, "delta_cq": 5.0 - math.log2(relative),
            }
            for (gene, group_id), values in biologic.items()
            for i, relative in enumerate(values, start={"C": 10, "T": 20, "M": 30}[group_id])
        ]
        chart = calc.chart_from_expression(rows, "C")
        ax = plot_expr._draw_chart(chart).axes[0]
        stars = [artist.get_text() for artist in ax.texts if artist.get_text() in {"*", "**", "***"}]
        self.assertEqual(stars, ["**"])
        comparisons = {(item["gene"], item["group"]): item for item in chart["comparisons"]}
        self.assertLess(comparisons["G1", "T"]["p_adjusted"], 0.01)
        self.assertIsNone(comparisons["G1", "M"]["p"])
        self.assertIsNone(comparisons["G2", "T"]["p_adjusted"])
        dots = [artist for artist in ax.collections if isinstance(artist, PathCollection)]
        self.assertEqual(sum(len(artist.get_offsets()) for artist in dots), len(rows))
        for sample_points in dots:
            self.assertLessEqual(float(max(sample_points.get_sizes())), 14)
            fills = sample_points.get_facecolors()
            self.assertTrue(len(fills))
            self.assertTrue(all(float(max(rgba[:3])) < 0.55 and rgba[3] == 1 for rgba in fills))
            self.assertTrue(all(width == 0 for width in sample_points.get_linewidths()))
        output = server.analysis_plot(chart)
        with Image.open(io.BytesIO(output)) as image:
            image.verify()

    def test_server_png_path_accepts_a_chart_with_no_valid_group_values(self):
        chart = {"genes": ["Default", "NoResults"], "groups": self.groups, "control": "C"}
        ax = plot_expr._draw_chart(chart).axes[0]
        self.assertEqual([item.get_text() for item in ax.texts], ["n=0"] * 6)
        self.assertEqual(len(ax.patches), 0)
        output = server.analysis_plot(chart)
        self.assertTrue(output.startswith(b"\x89PNG\r\n\x1a\n"))
        with Image.open(io.BytesIO(output)) as image:
            self.assertGreater(image.width, 200)
            self.assertGreater(image.height, 200)
            image.verify()


if __name__ == "__main__":
    unittest.main()

