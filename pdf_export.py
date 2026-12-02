"""把加样单写成 PDF，放到本文件夹的「打印」目录。使用本机 Edge，不启动 R。"""

from __future__ import annotations

import re
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PRINT_DIR = ROOT / "打印"
EDGE = (
    Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
    Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
)

PAGE_CSS = """
@page { size: %s; margin: 12mm; }
html, body { margin: 0; color: black; background: white;
  font-family: "Microsoft YaHei", "Segoe UI", sans-serif; }
h1 { font-size: 16pt; margin: 0 0 4mm; }
p, .strip-label { font-size: 10pt; margin: 3mm 0 1.5mm; }
.print-plate, .print-strip, .print-mix { width: 100%%; border-collapse: collapse; }
.print-plate td, .print-plate th, .print-strip td, .print-mix td, .print-mix th {
  border: 1px solid black; color: black; background: white; text-align: center; vertical-align: middle;
}
.print-plate td, .print-plate th { height: 11mm; font-size: 8pt; font-weight: 400; }
.print-plate th { height: 6mm; }
.print-strip { table-layout: fixed; }
.print-strip td { width: 12.5%%; line-height: 1.25; }
.print-strip strong { display: block; }
.print-strip .lot { font-size: 0.85em; }
.print-mix { margin-top: 6mm; }
.print-mix td, .print-mix th { padding: 1.5mm 2mm; font-size: 10pt; text-align: left; }
"""


def safe_name(name):
    cleaned = re.sub(r'[\\/:*?"<>|]+', "_", str(name or "").strip())
    cleaned = cleaned.strip(" .")
    return cleaned[:80] or "加样单"


def unique_pdf(name):
    PRINT_DIR.mkdir(parents=True, exist_ok=True)
    path = PRINT_DIR / f"{safe_name(name)}.pdf"
    number = 2
    while path.exists():
        path = PRINT_DIR / f"{safe_name(name)}_{number}.pdf"
        number += 1
    return path


def edge_path():
    return next((path for path in EDGE if path.exists()), None)


def export_pdf(html_body, name, orientation="portrait"):
    edge = edge_path()
    if edge is None:
        raise RuntimeError("这台电脑没有找到 Edge，暂时不能生成 PDF")
    page = "A4 landscape" if orientation == "landscape" else "A4 portrait"
    document = (
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><style>"
        + PAGE_CSS % page
        + "</style></head><body>"
        + (html_body or "")
        + "</body></html>"
    )
    pdf_path = unique_pdf(name)
    with tempfile.TemporaryDirectory(prefix="lab-bench-pdf-") as temp:
        html_path = Path(temp) / "sheet.html"
        html_path.write_text(document, encoding="utf-8")
        profile = Path(temp) / "edge"
        command = [
            str(edge),
            "--headless=new",
            "--disable-gpu",
            "--no-first-run",
            "--no-pdf-header-footer",
            f"--user-data-dir={profile}",
            f"--print-to-pdf={pdf_path}",
            html_path.as_uri(),
        ]
        completed = subprocess.run(command, timeout=45, capture_output=True, check=False)
        if not pdf_path.exists() or pdf_path.stat().st_size < 800:
            detail = (completed.stderr or completed.stdout or b"").decode("utf-8", "ignore")[-400:]
            raise RuntimeError(detail or "PDF 没有生成出来")
    return pdf_path
