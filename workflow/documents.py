# /// script
# requires-python = ">=3.11"
# dependencies = ["reportlab==4.4.9","pypdf==6.21.4","openpyxl==3.1.5","python-docx==1.2.0"]
# ///
"""File I/O boundary for the invoice proof. JSON requests, JSON responses."""
import base64
import hashlib
import io
import json
import sys
from pathlib import Path

from docx import Document
from openpyxl import Workbook, load_workbook
from pypdf import PdfReader
from reportlab.pdfgen.canvas import Canvas


def make(root, entries):
    root.mkdir(parents=True, exist_ok=True)
    pdf = Canvas(str(root / "invoices.pdf"), invariant=True)
    for invoice, amount in entries:
        pdf.drawString(80, 700, f"{invoice} {amount} cents")
        pdf.showPage()
    pdf.save()


def dispatch(req):
    op = req["op"]
    if op == "make":
        make(Path(req["root"]), req.get("entries", [("INV-01", 1234), ("INV-02", 7650)]))
        return True
    if op == "extract":
        data = Path(req["pdf"]).read_bytes()
        return {"sha256": hashlib.sha256(data).hexdigest(),
                "pages": [p.extract_text().strip() for p in PdfReader(io.BytesIO(data)).pages]}
    stream = io.BytesIO()
    if op == "xlsx":
        book = Workbook()
        for row in req["rows"]:
            book.active.append(row)
        book.save(stream)
    elif op == "docx":
        doc = Document()
        for line in req["paragraphs"]:
            doc.add_paragraph(line)
        doc.save(stream)
    elif op == "inspect":
        rows = list(load_workbook(req["xlsx"], read_only=True).active.values)
        text = [p.text for p in Document(req["docx"]).paragraphs] if req.get("docx") else []
        return {"rows": rows, "paragraphs": text}
    else:
        raise ValueError(op)
    return base64.b64encode(stream.getvalue()).decode("ascii")


if __name__ == "__main__":
    print(json.dumps(dispatch(json.load(sys.stdin)), ensure_ascii=True))
