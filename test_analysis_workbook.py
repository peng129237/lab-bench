import io
import unittest
import xml.etree.ElementTree as ET
from zipfile import ZipFile

import analysis_xlsx
import server


def read_table(zip_file, index):
    sheet = ET.fromstring(zip_file.read(f"xl/worksheets/sheet{index}.xml"))
    prefix = "{" + analysis_xlsx.MAIN + "}"
    records = []
    for row in sheet.findall(f"{prefix}sheetData/{prefix}row"):
        records.append({cell.attrib["r"]: (cell.findtext(f".//{prefix}t") if cell.get("t") == "inlineStr" else cell.findtext(prefix+"v"))
                        for cell in row})
    return records


class WorkbookTest(unittest.TestCase):
    def test_unicode_literal_and_real_numeric_cells(self):
        data = analysis_xlsx.write_workbook([("结果", [["字段", "值"], ["=not-a-formula", 0.025]])])
        with ZipFile(io.BytesIO(data)) as book:
            self.assertIsNone(book.testzip())
            self.assertEqual(read_table(book, 1)[1], {"A2": "=not-a-formula", "B2": "0.025"})
            self.assertNotIn(b"<f>", book.read("xl/worksheets/sheet1.xml"))

    def test_workbook_same_points_n_and_comparisons_as_chart(self):
        row = lambda n, group, d: dict(sample_id=n, label=f"Q{n}", group_name=group,
                                        gene="target", delta_cq=d, relative_expression=2 ** (2-d))
        rows = [row(1,"C",2),row(2,"C",2.1),row(3,"T",0.1),row(3,"T",0.1),row(4,"T",0.2)]
        payload = {"expression":rows,"control_group":"C","planned_genes":["target"],"planned_groups":["C","T","ABSENT"]}
        chart = server._analysis_chart(payload)
        with ZipFile(io.BytesIO(server.analysis_workbook(payload,chart))) as book:
            dots = read_table(book, 2)
            bars = read_table(book, 3)
            tests = read_table(book, 4)
            self.assertEqual(len(dots)-1,4)
            self.assertEqual([int(row[f"D{i}"]) for i,row in enumerate(bars[1:],2)],[2,0,2])
            self.assertEqual(len(tests)-1,2)
            self.assertTrue(any(row.get(f"H{i}") for i,row in enumerate(tests[1:],2)))
            self.assertTrue(any(row.get(f"I{i}")=="有效样本不足" for i,row in enumerate(tests[1:],2)))


if __name__ == "__main__":
    unittest.main()
