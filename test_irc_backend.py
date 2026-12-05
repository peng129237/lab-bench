import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import calc
import server


class PooledIRCIntegrationTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        path = Path(temp.name)
        for target, field, value in (
            (server, "DATA", path),
            (server, "DB_PATH", path / "lab.sqlite"),
            (server.options_store, "OPTIONS_PATH", path / "options.json"),
        ):
            override = patch.object(target, field, value)
            override.start()
            self.addCleanup(override.stop)
        # sqlite3's context manager commits/rolls back but does not close.
        # Track these isolated handles so Windows can remove the fixture DB.
        connections = []
        connect = server.connect

        def track_connection():
            connection = connect()
            connections.append(connection)
            return connection

        self.enterContext(patch.object(server, "connect", track_connection))
        self.addCleanup(lambda: [connection.close() for connection in connections])
        server.init_db()
        self.project_id = server.dispatch("POST", "/api/demo", {})["project_id"]
        detail = self.project()
        self.workflow_id = detail["workflows"][0]["id"]
        self.path = f"/api/workflows/{self.workflow_id}"
        self.stock = {item["lot_code"]: item for item in detail["lots"] if item["level"] == "cdna"}
        self.lots = {}
        for name in ("C1", "T1"):
            sample = next(row for row in detail["samples"] if row["code"] == name)
            self.lots[name] = next(row for row in self.stock.values() if row["sample_id"] == sample["id"])

    def project(self):
        return server.dispatch("GET", f"/api/projects/{self.project_id}", {})

    def create_plate(self, label, pool, cells, *, offset=0, linked=False):
        lot = self.lots[label]
        wells = []
        for gene, cols in (("GAPDH", (1, 2)), ("TARGET", (3, 4))):
            for col in cols:
                wells.append(dict(row="A", col=col, sample_id=lot["sample_id"], lot_id=lot["id"],
                                  role="", gene=gene, label=label, dilution="10倍"))
        for index, col in enumerate(cells):
            wells.append(dict(row="H", col=col, role="irc", label=pool,
                              gene="GAPDH" if index < 2 else "TARGET", dilution="10倍",
                              lot_id=lot["id"] if linked else None,
                              sample_id=lot["sample_id"] if linked else None))
        body = {"title": label, "wells": wells}
        run = server.dispatch("POST", self.path + "/plate", body)["id"]
        points = [
            {"row": well["row"], "col": well["col"],
             "cq": ({"GAPDH": 20, "TARGET": 23}[well["gene"]] if well["role"] == "irc"
                    else {"GAPDH": 22, "TARGET": 26 if label == "C1" else 25}[well["gene"]]) + offset}
            for well in wells
        ]
        return run, points, body

    def analyze(self, *plates):
        return server.dispatch("POST", self.path + "/analyze", {
            "references": ["GAPDH"], "control_group": "C",
            "plates": [{"run_id": plate[0], "points": plate[1]} for plate in plates],
        })

    def test_round_trip_custom_positions_and_unchanged_stock(self):
        a = self.create_plate("C1", "IRC · 合样 A ", [9, 10, 11, 12])
        b = self.create_plate("T1", "IRC · 合样 A", [5, 6, 9, 10], offset=2)
        first = next(row for row in self.project()["workflows"][0]["runs"] if row["id"] == a[0])
        self.assertEqual(first["inputs"], [])
        self.assertEqual(first["wells"][-1]["label"], "IRC · 合样 A")
        self.assertTrue(all(well["sample_id"] is None and well["lot_id"] is None
                            for well in first["wells"] if well["role"] == "irc"))
        self.assertEqual([well["col_num"] for well in first["wells"] if well["role"] == "irc"], [9, 10, 11, 12])
        # Re-save and verify the explicitly marked wells are not re-laid out by the API.
        server.dispatch("PUT", f"/api/runs/{a[0]}", a[2])
        after = self.project()
        self.assertEqual(
            {item["lot_code"]: item["remaining_ul"] for item in after["lots"] if item["level"] == "cdna"},
            {name: item["remaining_ul"] for name, item in self.stock.items()},
        )
        report = self.analyze(a, b)
        self.assertEqual(report["missing_irc"], [])
        self.assertTrue(all(row["applied"] and row["matched_plates"] == 2 for row in report["irc_scope"]))
        self.assertEqual({row["label"]: row["relative_expression"] for row in report["expression"]},
                         {"C1": 1.0, "T1": 2.0})
        self.assertTrue(all(row["sample_id"] and row["irc_calibrated"] for row in report["expression"]))
        self.assertEqual([row["matched"] for row in report["plates"]], [8, 8])

    def test_unmatched_named_pools_are_not_mixed(self):
        report = self.analyze(self.create_plate("C1", "IRC · 批次 A", [9, 10, 11, 12]),
                              self.create_plate("T1", "IRC · 批次 B", [5, 6, 9, 10], offset=2))
        self.assertEqual(report["expression"], [])
        self.assertEqual({row["reason"] for row in report["missing_irc"]}, {"no_shared_irc"})
        self.assertTrue(all(not row["applied"] for row in report["irc_scope"]))

    def test_linked_historical_irc_remains_compatible_but_does_not_match_pool(self):
        old_a = self.create_plate("C1", "IRC", [9, 10, 11, 12], linked=True)
        old_b = self.create_plate("T1", "IRC", [9, 10, 11, 12], linked=True, offset=2)
        self.assertEqual(len(self.analyze(old_a, old_b)["expression"]), 2)
        new_b = self.create_plate("T1", "IRC · 独立", [9, 10, 11, 12], offset=2)
        self.assertEqual(self.analyze(old_a, new_b)["expression"], [])


class IRCLayoutTest(unittest.TestCase):
    def test_pool_default_and_placement_in_all_modes(self):
        lines = [dict(sample_id=1, lot_id=1, label="S1"), dict(role="irc")]
        genes = [dict(gene="GAPDH")]
        for mode in ("sample_row", "gene_row", "strip8"):
            with self.subTest(mode=mode):
                layout = calc.layout_plate(mode, lines, genes, 2)
                wells = [well for well in layout["wells"] if not well["empty"]]
                self.assertEqual([well["label"] for well in wells], ["S1", "S1", "IRC · 混合样本", "IRC · 混合样本"])
                self.assertTrue(all(well["sample_id"] is None and well["lot_id"] is None for well in wells[2:]))

    def test_pool_label_validation(self):
        self.assertEqual(calc.pooled_irc_label("IRC ·    "), "IRC · 混合样本")
        for name in ("A\nB", "a" * 65):
            with self.subTest(name=name), self.assertRaises(ValueError):
                calc.pooled_irc_label(name)


if __name__ == "__main__":
    unittest.main()
