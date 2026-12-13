"""The acceptance boundary is (original PDF, original ledger, delivered workbook)."""
import hashlib
import json
import re
import sys
from pathlib import Path

from openpyxl import load_workbook
from pypdf import PdfReader

HEADER = ["invoice", "invoice_cents", "ledger_cents", "delta_cents",
          "matching_evidence_page", "pdf_sha256"]


def expected(inputs):
    pdf = inputs / "invoices.pdf"
    digest = hashlib.sha256(pdf.read_bytes()).hexdigest()
    ledger = json.loads((inputs / "ledger.json").read_text())
    rows = []
    for page, obj in enumerate(PdfReader(pdf).pages, 1):
        invoice, cents = re.fullmatch(r"(INV-\d+)\s+(\d+) cents", obj.extract_text().strip()).groups()
        amount = int(cents)
        rows.append([invoice, amount, ledger[invoice], amount - ledger[invoice], page, digest])
    assert sorted(row[0] for row in rows) == sorted(ledger)
    return rows


def grade(inputs, artifact):
    rows = expected(inputs)
    if not artifact.exists():
        return {"pass": False, "reason": "missing workbook"}
    try:
        book = load_workbook(artifact, read_only=True, data_only=True)
        actual = [list(row) for row in book.active.values]
        book.close()
    except Exception as error:
        return {"pass": False, "reason": str(error)}
    header = actual[:1] == [HEADER]
    values = sorted(actual[1:], key=repr) == sorted(rows, key=repr)
    numeric = all(type(x) in (int, float) for row in actual[1:] for x in row[1:5])
    return {"pass": header and values and numeric, "header": header,
            "exact_rows": values and numeric, "observed": actual}


if __name__ == "__main__":
    print(json.dumps(grade(Path(sys.argv[1]), Path(sys.argv[2]))))
