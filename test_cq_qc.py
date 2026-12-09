import copy
import io
import math
import unittest
import zipfile

import calc


def make_xlsx(*sheets):
    doc_ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    rel_ns = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as book:
        refs = "".join(f'<sheet name="sheet-{i}" r:id="rId{i}"/>' for i in range(len(sheets)))
        book.writestr("xl/workbook.xml", f'<workbook xmlns="{doc_ns}" xmlns:r="{rel_ns}"><sheets>{refs}</sheets></workbook>')
        rels = "".join(f'<Relationship Id="rId{i}" Target="worksheets/sheet{i}.xml"/>' for i in range(len(sheets)))
        book.writestr("xl/_rels/workbook.xml.rels", f"<Relationships>{rels}</Relationships>")
        for i, rows in enumerate(sheets):
            # Deliberately stale worksheet dimensions must not hide usable rows.
            book.writestr(f"xl/worksheets/sheet{i}.xml", f'<worksheet xmlns="{doc_ns}"><dimension ref="A1"/><sheetData>{rows}</sheetData></worksheet>')
    return buffer.getvalue()


HEADERS = ('<row r="1"><c r="A1" t="inlineStr"><is><t>Well</t></is></c>'
           '<c r="B1" t="inlineStr"><is><t>Cq</t></is></c></row>')
BAD_SHARED_INDEX = '<row r="2"><c r="A2" t="s"><v>99</v></c><c r="B2"><v>21.7</v></c></row>'
GOOD_VALUES = ('<row r="2"><c r="A2" t="inlineStr"><is><t>A01</t></is></c><c r="B2"><v>21.7</v></c></row>'
               '<row r="3"><c r="A3" t="inlineStr"><is><t>A02</t></is></c><c r="B3" t="e"><v>#N/A</v></c></row>')


class CQImportTest(unittest.TestCase):
    def test_incomplete_shared_strings_produces_actionable_error_not_indexerror(self):
        with self.assertRaisesRegex(ValueError, "共享文本"):
            calc.parse_cq_file("bad.xlsx", make_xlsx(HEADERS + BAD_SHARED_INDEX))

    def test_later_valid_sheet_hidden_by_stale_dimension_is_read(self):
        parsed = calc.parse_cq_file("valid.xlsx", make_xlsx(HEADERS + BAD_SHARED_INDEX, HEADERS, HEADERS + GOOD_VALUES))
        self.assertEqual(parsed["sheet"], "sheet-2")
        self.assertEqual([point["cq"] for point in parsed["points"]], [21.7, None])
        self.assertEqual([point["cq_raw"] for point in parsed["points"]], ["21.7", "#N/A"])

    def test_cfx_lowercase_shared_strings_are_resolved(self):
        namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
        rows = ('<row r="1"><c r="B1" t="s"><v>0</v></c><c r="H1" t="s"><v>1</v></c></row>'
                '<row r="2"><c r="B2" t="s"><v>2</v></c><c r="H2"><v>23.4</v></c></row>'
                '<row r="3"><c r="B3" t="s"><v>3</v></c><c r="H3" t="s"><v>4</v></c></row>')
        buffer = io.BytesIO(make_xlsx(rows))
        with zipfile.ZipFile(buffer, "a") as book:
            book.writestr("xl/sharedstrings.xml", f'<sst xmlns="{namespace}">'
                          '<si><t>Well</t></si><si><t>Cq</t></si><si><t>A01</t></si>'
                          '<si><t>A02</t></si><si><t>NA</t></si></sst>')
        parsed = calc.parse_cq_file("instrument.xlsx", buffer.getvalue())
        self.assertEqual([(point["cq"],point["cq_raw"]) for point in parsed["points"]], [(23.4,"23.4"),(None,"NA")])

    def test_missing_and_nonfinite_remain_missing(self):
        for raw in ("", "NA", "n/a", "#N/A", "Undetermined", "NaN", "-Inf", "inf", math.nan, math.inf, None, False):
            with self.subTest(raw=repr(raw)):
                self.assertIsNone(calc.parse_cq_value(raw))
        points = calc.parse_cq_file("cq.txt", b"Well\\tCt\\nA01\\tNA\\nA02\\t0\\nA03\\tinf\\n"
                                   .replace(b"\\t", b"\t").replace(b"\\n", b"\n"))["points"]
        self.assertEqual([point["cq"] for point in points], [None, 0, None])
        self.assertEqual([point["cq_raw"] for point in points], ["NA", "0", "inf"])


def wells(values, *, label="S1", sample_id=1, group="C", gene="REF", dilution="10倍", role="", row="A", start=1):
    return [dict(plate_id=1, row=row, col=col, cq=value, label=label, sample_id=sample_id,
                 gene=gene, group_name=group, dilution=dilution, role=role)
            for col, value in enumerate(values, start)]


class TechnicalReplicateTest(unittest.TestCase):
    def analyze(self, *records, exclude=None, plates=None):
        if plates is None:
            plates = [{"plate_id": 1, "records": sum(records, [])}]
        return calc.analyze_plates(plates, ["REF"], excluded_wells=exclude)

    def test_majority_outlier_uses_agreeing_pair_without_mutating_raw(self):
        raw = wells([20, 20.2, 31, "NA"])
        snapshot = copy.deepcopy(raw)
        result = self.analyze(raw)
        row = result["technical"][0]
        self.assertAlmostEqual(row["mean_cq"], 20.1)
        self.assertEqual(row["n_used"], 2)
        self.assertEqual(row["qc_codes"], ["missing_cq", "auto_excluded"])
        self.assertEqual([item["status"] for item in result["well_qc"]], ["used", "used", "auto_excluded", "missing"])
        self.assertEqual([item["cq"] for item in result["well_qc"]], [20, 20.2, 31, None])
        self.assertEqual(raw, snapshot)

    def test_only_two_discordant_wells_are_ambiguous_then_manual_pick_is_single(self):
        bank = wells([20, 26])
        result = self.analyze(bank)
        self.assertEqual(result["technical"][0]["qc_codes"], ["ambiguous"])
        self.assertIsNone(result["technical"][0]["mean_cq"])
        self.assertEqual([item["status"] for item in result["well_qc"]], ["ambiguous", "ambiguous"])
        result = self.analyze(bank, exclude={"1": ["A2"]})
        self.assertTrue(result["technical"][0]["usable"])
        self.assertEqual(result["technical"][0]["mean_cq"], 20)
        self.assertEqual(result["technical"][0]["qc_codes"], ["manual_excluded", "single_replicate"])
        self.assertEqual([item["status"] for item in result["well_qc"]], ["used", "manual_excluded"])

    def test_lone_valid_value_survives_missing_wells_but_late_value_does_not(self):
        for value in (21, 37):
            with self.subTest(value=value):
                result = self.analyze(wells([value, math.inf, None]))
                row = result["technical"][0]
                self.assertEqual(row["mean_cq"], value)
                self.assertEqual(row["usable"], value < 35)
                self.assertIn("single_replicate", row["qc_codes"])
                self.assertEqual(result["well_qc"][1]["status"], "missing")

    def test_different_samples_targets_dilutions_and_roles_are_not_cross_screened(self):
        result = self.analyze(
            wells([20, 20.1], label="S1", sample_id=1, row="A"),
            wells([32, 32.1], label="S2", sample_id=2, row="B"),
            wells([29, 29.1], label="S1", sample_id=1, gene="ALT", row="C"),
            wells([33, 33.1], label="S1", sample_id=1, dilution="20倍", row="D"),
            wells([26.2, 26.3], label="IRC · 合样", sample_id=None, role="irc", row="H"),
        )
        self.assertEqual(len(result["technical"]), 5)
        self.assertTrue(all(item["status"] == "used" for item in result["well_qc"]))

    def test_exactly_five_cycles_and_small_spread_do_not_auto_remove(self):
        for values in ([20, 25], [20, 20.1, 25.1], [20, 21], [20, 20.1, 27, 27.1]):
            with self.subTest(values=values):
                result = self.analyze(wells(values))
                self.assertFalse(result["technical"][0]["usable"])
                self.assertNotIn("auto_excluded", {item["status"] for item in result["well_qc"]})

    def test_repeat_of_one_biological_sample_does_not_inflate_n(self):
        refs_and_irc = (
            wells([20,20.1], gene="REF")
            + wells([24,24.1], gene="ALT", row="B")
            + wells([22,22.1], label="IRC · QA", sample_id=None, role="irc", row="H", gene="ALT")
        )
        with_both_plates = self.analyze(plates=[
            {"plate_id": 1, "records": refs_and_irc},
            {"plate_id": 2, "records": [row for row in refs_and_irc if row["gene"] == "ALT"]},
        ])
        expression = with_both_plates["expression"]
        self.assertEqual(len(expression), 1)
        self.assertEqual(expression[0]["relative_expression"], 1)
        self.assertEqual(calc.chart_from_expression(expression, "C")["series"]["ALT"]["C"]["n"], 1)

    def test_exclusion_is_scoped_to_plate_and_pooled_irc_is_not_sample(self):
        shared = dict(label="IRC · 合样", sample_id=None, group="IRC", role="irc", row="H")
        p1 = wells([20, 20.1], **shared) + wells([21, 21.1]) + wells([24, 24.1], gene="ALT", row="B")
        p2 = wells([22, 22.1], **shared) + wells([24, 24.1], label="S2", sample_id=2, group="T")
        result = self.analyze(plates=[{"plate_id": 1, "records": p1}, {"plate_id": 2, "records": p2}],
                              exclude={1: ["H02"]})
        out = [well for well in result["well_qc"] if well["well_id"] == "H02"]
        self.assertEqual([(well["plate_id"], well["status"]) for well in out], [(1, "manual_excluded"), (2, "used")])
        self.assertTrue(all(item["role"] != "irc" for item in result["expression"]))


if __name__ == "__main__":
    unittest.main()
