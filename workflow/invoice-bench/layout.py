"""Move one frozen rule, then measure successful wire reads and independently graded outputs."""
import base64
from contextlib import closing
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3
import statistics
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from documents import make
from dream.experience import capture_invoice, initialize, open_note, search


def prepare(root):
    # The candidate builder can see development evidence before held-out inputs exist.
    with closing(sqlite3.connect(root/"experience.sqlite")) as db, db:
        initialize(db)
        capture_invoice(db)
        note, = search(db, "workbook headers")
        origin = open_note(db, note["id"])
    catalog = Path("results/live/tools-clean/fixture/catalog")
    target = root / "inline"
    shutil.copytree(catalog, target)
    main = target / "settlement/SKILL.md"
    attachment = target / "settlement/references/columns.md"
    guide = main.read_bytes()
    rules = attachment.read_bytes()
    pointer = next(line for line in guide.splitlines() if b"](references/columns.md)" in line)
    assert guide.count(pointer) == 1
    main.write_bytes(guide.replace(pointer, rules))
    attachment.unlink()
    (root/"proposal.json").write_text(json.dumps({
        "source":origin["id"], "development_evidence":origin["refs"],
        "edit":"replace the attachment pointer with the exact rule bytes and remove the attachment",
        "parent":hashlib.sha256(guide).hexdigest(),"rule":hashlib.sha256(rules).hexdigest(),
        "candidate":hashlib.sha256(main.read_bytes()).hexdigest()
    },indent=2))
    cases = {
        "held-clean": ([("INV-481", 2190), ("INV-782", 611)], {"INV-782":611, "INV-481":2190}),
        "held-delta": ([("INV-214", 803), ("INV-509", 2911)], {"INV-509":2936, "INV-214":803}),
    }
    for name, (invoices, ledger) in cases.items():
        folder = root / "inputs" / name
        make(folder, invoices)
        (folder / "ledger.json").write_text(json.dumps(ledger))
    return list(cases)


def measure(root, results):
    rows = []
    for result in results:
        events = [json.loads(line) for line in (root/result["folder"]/"wire.jsonl").read_text(encoding="utf8").splitlines()]
        reads = []
        searches = []
        errors = 0
        protocol = events[0]["request"]["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"]
        assert protocol == "2026-07-28"
        for event in events:
            answer = json.loads(event["response"]) if event["status"] == 200 else {}
            if event["status"] != 200 or "error" in answer or answer.get("result", {}).get("isError"):
                errors += 1
            if event["request"]["method"] == "resources/read":
                for item in answer.get("result", {}).get("contents", []):
                    data = item["text"].encode() if "text" in item else base64.b64decode(item["blob"])
                    reads.append({"uri":item["uri"], "sha256":hashlib.sha256(data).hexdigest()})
            if event["request"].get("params", {}).get("name") == "search_skills" and "result" in answer:
                cards = json.loads(answer["result"]["content"][0]["text"])
                searches.append([c["uri"] for c in cards])
        rows.append({"folder":result["folder"], "arm":result["arm"], "reads":reads,
                     "candidates":searches, "protocol":protocol,
                     "accepted":result["acceptance"]["pass"], "input":(result["usage"] or {}).get("input_tokens"),
                     "cached_input":(result["usage"] or {}).get("cached_input_tokens"),
                     "seconds":result["seconds"], "exit":result["exit"], "errors":errors})
    stats = {}
    for arm in ("linked","inline"):
        group = [r for r in rows if r["arm"] == arm]
        inputs = [r["input"] for r in group if r["input"] is not None]
        def read_count(suffix):
            return sum(any(f["uri"].endswith(suffix) for f in r["reads"]) for r in group)
        stats[arm] = dict(n=len(group), guide=read_count("/settlement/SKILL.md"),
                          attachment=read_count("/settlement/references/columns.md"), passed=sum(r["accepted"] for r in group),
                          input_samples=len(inputs), median_input=statistics.median(inputs) if inputs else None,
                          input_range=[min(inputs),max(inputs)] if inputs else [],
                          total_input=sum(inputs), cached_input=sum(r["cached_input"] or 0 for r in group),
                          median_seconds=statistics.median(r["seconds"] for r in group),
                          seconds_range=[min(r["seconds"] for r in group),max(r["seconds"] for r in group)],
                          errors=sum(r["errors"] for r in group))
    (root/"layout.json").write_text(json.dumps({"stats":stats,"rows":rows},indent=2))


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    measure(folder, json.loads((folder/"results.json").read_bytes()))
