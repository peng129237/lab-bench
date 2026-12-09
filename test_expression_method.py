import math
import unittest

import calc


def samples(gene, group, deltas, *, baseline=3.0):
    return [
        {"gene": gene, "group_name": group, "sample_id": f"{group}{index}",
         "delta_cq": value, "relative_expression": 2.0 ** (baseline - value)}
        for index, value in enumerate(deltas, 1)
    ]


class RelativeExpressionTest(unittest.TestCase):
    def test_one_cycle_in_delta_cq_gives_exactly_two_fold(self):
        wells = []
        for sample, group, target in ((1, "C", 24), (2, "T", 23)):
            for gene, cq in (("ACTB", 20), ("TARGET", target)):
                for replicate in (1, 2):
                    wells.append({
                        "sample_id": sample,
                        "label": f"sample {sample}",
                        "group_name": group,
                        "gene": gene,
                        "cq": cq,
                        "dilution": "5倍",
                        "rep": replicate,
                    })
        result = calc.analyze_plates([{"plate_id": 1, "records": wells}], ["ACTB"], "C")
        by_group = {row["group_name"]: row for row in result["expression"]}
        self.assertEqual(by_group["C"]["delta_cq"], 4.0)
        self.assertEqual(by_group["T"]["delta_cq"], 3.0)
        self.assertEqual(by_group["T"]["delta_delta_cq"], -1.0)
        self.assertEqual(by_group["C"]["relative_expression"], 1.0)
        self.assertEqual(by_group["T"]["relative_expression"], 2.0)


class ExpressionStatisticsTest(unittest.TestCase):
    def test_known_unequal_variance_reference(self):
        # Reference: scipy.stats.ttest_ind(..., equal_var=False), no runtime SciPy dependency.
        p = calc.welch_p([1, 2, 4, 5, 8], [0, 1, 1, 2, 3, 4, 6, 9])
        self.assertAlmostEqual(p, 0.6546156708299657, places=12)
        self.assertIsNone(calc.welch_p([20, 20], [22, 22]))
        self.assertIsNotNone(calc.welch_p([20, 20], [21, 22, 23]))
        self.assertIsNone(calc.welch_p([21, math.nan], [22, 23]))

    def test_chart_keeps_folds_but_tests_deltas_and_uses_bh_for_stars(self):
        a = samples("A", "C", [2, 3, 4]) + samples("A", "T", [-0.5, 0.5, 1.5])
        b = samples("B", "C", [2, 3, 4]) + samples("B", "T", [1.9, 2.9, 3.9])
        chart = calc.chart_from_expression(a + b, "C", planned_genes=["A", "B", "missing"], planned_groups=["C", "T"])
        rows = {row["gene"]: row for row in chart["comparisons"]}
        self.assertAlmostEqual(rows["A"]["p"], 0.03759011151114645)
        self.assertNotAlmostEqual(rows["A"]["p"], calc.welch_p(
            chart["series"]["A"]["C"]["values"], chart["series"]["A"]["T"]["values"]
        ))
        self.assertAlmostEqual(rows["A"]["p_adjusted"], 2 * rows["A"]["p"])
        self.assertEqual(rows["A"]["stars"], "")
        self.assertEqual(rows["missing"]["state"], "insufficient_n")
        self.assertIsNone(rows["missing"]["p_adjusted"])
        self.assertEqual(chart["statistics"]["n_estimable"], 2)
        self.assertEqual(chart["statistics"]["n_planned"], 3)
        self.assertEqual(chart["statistics"]["stars_basis"], "p_adjusted")
        self.assertEqual(chart["tests"], [])

    def test_adjusted_thresholds_and_expected_plot_test_contract(self):
        controls = samples("A", "C", [2, 3, 4])
        treatment = samples("A", "T", [-2, -1, 0])
        baseline = samples("B", "C", [2, 3, 4]) + samples("B", "T", [2.1, 3.1, 4.1])
        chart = calc.chart_from_expression(controls + treatment + baseline, "C")
        [test] = chart["tests"]
        self.assertEqual((test["gene"], test["group"], test["control"]), ("A", "T", "C"))
        self.assertAlmostEqual(test["p"], 0.00804989310083772)
        self.assertAlmostEqual(test["p_adjusted"], 0.01609978620167544)
        self.assertEqual(test["stars"], "*")  # Raw p would have given two stars.
        for value, expected in ((0.05, ""), (0.049, "*"), (0.01, "*"), (0.009, "**"),
                                (0.001, "**"), (0.0009, "***"), (math.nan, ""), (None, "")):
            with self.subTest(value=value):
                self.assertEqual(calc.significance_stars(value), expected)

    def test_missing_delta_does_not_fall_back_to_stored_fold(self):
        rows = samples("A", "C", [2, 3, 4]) + samples("A", "T", [-2, -1, 0])
        rows[-1].pop("delta_cq")
        chart = calc.chart_from_expression(rows, "C")
        [comparison] = chart["comparisons"]
        self.assertEqual(comparison["state"], "missing_delta_cq")
        self.assertEqual(chart["series"]["A"]["T"]["n"], 3)
        self.assertEqual(comparison["n_group"], 2)
        self.assertIsNone(comparison["p"])
        self.assertEqual(chart["tests"], [])

    def test_absent_and_single_groups_show_undefined_sd_and_no_fake_significance(self):
        data = samples("G", "C", [2, 2]) + samples("G", "T", [3, 3]) + samples("G", "Single", [4])
        chart = calc.chart_from_expression(data, "C", planned_groups=["C", "T", "Single", "Absent"], planned_genes=["Empty", "G"])
        comparisons = {(row["gene"], row["group"]): row for row in chart["comparisons"]}
        self.assertEqual(comparisons[("G", "T")]["state"], "zero_variance")
        self.assertEqual(comparisons[("G", "Single")]["state"], "insufficient_n")
        self.assertEqual(comparisons[("G", "Absent")]["state"], "insufficient_n")
        self.assertEqual(chart["series"]["G"]["Single"], {"values": [0.5], "mean": 0.5, "sd": None, "n": 1})
        self.assertEqual(chart["series"]["Empty"]["Absent"], {"values": [], "mean": None, "sd": None, "n": 0})
        self.assertEqual(chart["statistics"]["n_planned"], 6)
        self.assertEqual(chart["statistics"]["n_estimable"], 0)

    def test_repeated_run_of_same_biological_sample_is_not_an_extra_n(self):
        rows = samples("G", "C", [2, 3]) + samples("G", "T", [4, 5])
        rows.extend([dict(rows[0]), dict(rows[-1])])
        chart = calc.chart_from_expression(rows, "C")
        [comparison] = chart["comparisons"]
        self.assertEqual((comparison["n_control"], comparison["n_group"]), (2, 2))
        self.assertEqual(chart["series"]["G"]["C"]["n"], 2)
        self.assertEqual(chart["series"]["G"]["T"]["n"], 2)

    def test_point_export_is_exact_series_including_deduplicated_y_values(self):
        rows = samples("G", "C", [2, 3]) + samples("G", "T", [4, 5])
        duplicate = dict(rows[0], relative_expression=4.0, delta_cq=1.0)
        chart = calc.chart_from_expression(rows + [duplicate], "C")
        points = [row for row in chart["point_rows"] if row["gene"] == "G" and row["group_name"] == "C"]
        self.assertEqual([row["relative_expression"] for row in points], chart["series"]["G"]["C"]["values"])
        self.assertEqual(points[0]["sample_id"], rows[0]["sample_id"])
        self.assertEqual(points[0]["relative_expression"], 3.0)
        self.assertEqual(points[0]["delta_cq"], 1.5)
        self.assertEqual(points[0]["source_rows"], 2)
