"""One command for the live run, frozen controls, paired table and header replay."""
import os
from pathlib import Path
import subprocess
import sys
import time

if __name__=="__main__":
    here=Path(__file__).resolve().parent
    os.chdir(here.parents[1])
    dest=Path("results")/("invoice-"+time.strftime("%Y%m%d-%H%M%S"))
    subprocess.run([sys.executable, here/"run.py", dest],check=True)
    bundled=Path.home()/".cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe"
    if bundled.exists():
        python=[str(bundled)]
    else:
        from importlib.util import find_spec
        python=[sys.executable] if all(find_spec(p) for p in ("openpyxl","pypdf")) else ["uv","run","--with","pypdf,openpyxl","python"]
    subprocess.run([*python,here/"analyze.py",dest],check=True)
    print((dest/"REPORT.md").resolve())
