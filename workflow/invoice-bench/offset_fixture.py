"""Freeze the third case and confirm both forms of missed discrepancies are rejected."""
import json
import shutil
import sys
from pathlib import Path

from openpyxl import Workbook
from grade import HEADER, expected, grade

root=Path(sys.argv[1])
prior=Path("results/invoice-system")
controls=root/"controls"
for name in ("clean","delta"):
    for file in ("ledger.json","invoices.pdf"):
        assert (root/"inputs"/name/file).read_bytes()==(prior/"inputs"/name/file).read_bytes()
for name,want in (("correct.xlsx",True),("missed.xlsx",False)):
    shutil.copyfile(prior/"controls"/name,controls/name)
    assert grade(root/"inputs/delta",controls/name)["pass"]==want

folder=root/"inputs/offset"
folder.mkdir()
shutil.copyfile(root/"inputs/clean/invoices.pdf",folder/"invoices.pdf")
(folder/"ledger.json").write_text('{"INV-02":7700,"INV-01":1184}')
rows=expected(folder)
assert [r[3] for r in rows]==[50,-50]
(folder.parent/"offset.expected.json").write_text(json.dumps([HEADER,*rows],indent=2))
book=Workbook()
for row in [HEADER,*rows]:
    book.active.append(row)
book.save(controls/"offset-correct.xlsx")
for cell in ("D2","D3"):
    book.active[cell]=0
book.save(controls/"offset-missed.xlsx")
checks={name:grade(folder,controls/(name+".xlsx")) for name in ("offset-correct","offset-missed")}
assert checks["offset-correct"]["pass"] and not checks["offset-missed"]["pass"]
(controls/"offset-checks.json").write_text(json.dumps(checks,indent=2))
