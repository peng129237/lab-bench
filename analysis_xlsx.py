"""Write a small, formula-free OOXML workbook without optional dependencies."""

from io import BytesIO
import math
import re
from xml.sax.saxutils import escape, quoteattr
from zipfile import ZIP_DEFLATED, ZipFile

MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships"
CT = "http://schemas.openxmlformats.org/package/2006/content-types"
CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")


def _col(number):
    chars = []
    while number:
        number, remain = divmod(number - 1, 26)
        chars.append(chr(65 + remain))
    return "".join(reversed(chars))


def _cell(ref, value):
    if value is None:
        return ""
    if isinstance(value, bool):
        return f'<c r="{ref}" t="b"><v>{int(value)}</v></c>'
    if isinstance(value, (int, float)):
        return f'<c r="{ref}"><v>{value}</v></c>' if math.isfinite(value) else ""
    plain = CONTROL.sub("", str(value))[:32767]
    return f'<c r="{ref}" t="inlineStr"><is><t xml:space="preserve">{escape(plain)}</t></is></c>'


def write_workbook(sheets):
    """sheets: sequence of (unique Excel sheet name, rows). First row is frozen."""
    header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    count = len(sheets)
    names = [name for name, _ in sheets]
    if not count or len({name.casefold() for name in names}) != count or any(
        not name or len(name) > 31 or any(ch in name for ch in "[]:*?/\\") for name in names
    ):
        raise ValueError("Invalid Excel sheet names")
    workbook = '<workbook xmlns="' + MAIN + '" xmlns:r="' + OFFICE + '"><sheets>'
    types = f'<Types xmlns="{CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    relations = f'<Relationships xmlns="{PACKAGE}">'
    out = BytesIO()
    with ZipFile(out, "w", compression=ZIP_DEFLATED) as zipfile:
        zipfile.writestr("_rels/.rels", header + f'<Relationships xmlns="{PACKAGE}"><Relationship Id="rId1" Type="{OFFICE}/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        for i, (name, rows) in enumerate(sheets, 1):
            workbook += f'<sheet name={quoteattr(name)} sheetId="{i}" r:id="rId{i}"/>'
            relations += f'<Relationship Id="rId{i}" Type="{OFFICE}/worksheet" Target="worksheets/sheet{i}.xml"/>'
            types += f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            sheet = [header, f'<worksheet xmlns="{MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetData>']
            for y, row in enumerate(rows, 1):
                cells = "".join(_cell(f"{_col(x)}{y}", v) for x, v in enumerate(row, 1))
                sheet.append(f'<row r="{y}">{cells}</row>')
            sheet.append("</sheetData></worksheet>")
            zipfile.writestr(f"xl/worksheets/sheet{i}.xml", "".join(sheet))
        zipfile.writestr("xl/workbook.xml", header + workbook + "</sheets></workbook>")
        zipfile.writestr("xl/_rels/workbook.xml.rels", header + relations + "</Relationships>")
        zipfile.writestr("[Content_Types].xml", header + types + "</Types>")
    return out.getvalue()
