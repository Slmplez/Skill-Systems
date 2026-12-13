import json
import shutil
import sys
from pathlib import Path

from openpyxl import Workbook, load_workbook
from grade import HEADER, expected, grade

root = Path(sys.argv[1])
fixtures = Path("results/live")
for case in ("clean", "delta"):
    folder = root / "inputs" / case
    folder.mkdir(parents=True)
    for name in ("invoices.pdf", "ledger.json"):
        shutil.copyfile(fixtures / ("tools-" + case) / "fixture" / name, folder / name)
    (folder.parent / (case + ".expected.json")).write_text(json.dumps([HEADER, *expected(folder)], indent=2))

controls = root / "controls"
controls.mkdir()
source = root / "inputs/delta"
book = Workbook()
for row in [HEADER, *expected(source)]:
    book.active.append(row)
book.save(controls / "correct.xlsx")
book.active["D3"] = 0
book.save(controls / "missed.xlsx")
checks = {key: grade(source, controls / (key + ".xlsx")) for key in ("correct", "missed")}
assert checks["correct"]["pass"] and checks["missed"]["header"] and not checks["missed"]["pass"]
(controls / "checks.json").write_text(json.dumps(checks, indent=2))
