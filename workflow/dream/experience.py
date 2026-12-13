"""Local evidence index. Run from the repository root. Raw history stays at its source."""
import argparse
from contextlib import closing
import difflib
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import tempfile


def digest(data):
    return hashlib.sha256(data).hexdigest()


def load(path):
    return json.loads(Path(path).read_bytes())


def remember(db, topic, summary, files):
    evidence = [{"file":str(file), "sha256":digest(Path(file).read_bytes())} for file in files]
    record = json.dumps([topic, summary, evidence], ensure_ascii=False)
    db.execute("INSERT OR IGNORE INTO notes VALUES (?,?,?,?)",
               (digest(record.encode()), topic, summary, json.dumps(evidence)))


def capture_invoice(db):
    base = Path("results/invoice-system")
    failed = base/"runs/clean-1-off/result.json"
    repaired = base/"header-replay/checks.json"
    before = load(failed)["acceptance"]
    assert before["exact_rows"] and not before["header"] and not before["pass"]
    assert load(repaired)["clean-1-off"]["pass"]
    remember(db, "settlement workbook headers",
             "In clean-1-off the rows matched. Replacing the header alone passed the workbook grader. Test rule placement.",
             [failed, repaired, base/"runs/clean-1-auto/wire.jsonl"])


def capture_async(db):
    runs = Path("results/benchmark-auto-v0")
    case = Path("runs/2/async-restart/generated")
    source = runs/case
    fixed = runs/"async-replay"/case
    plan = load(source/"plan.json")
    wanted = next(s for s in plan["answer"]["steps"] if s["tool"] == "runTests")
    assert any(c["uri"] == wanted["uri"] for q in plan["search"] for c in q["shown"])
    assert any(s["tool"] == "summarizeStatus" for s in plan["answer"]["steps"])
    assert "summarizeStatus" in load(source/"view.json")["reason"]
    assert [s["tool"] for s in load(fixed/"plan.json")["answer"]["steps"]] == ["runTests"]
    assert load(fixed/"view.json")["code"] == "USER_ORDER_VIOLATION"
    assert any(edge["after"] == "summarizeStatus" for edge in load(source/"request-order.json")["order"])
    remember(db, "async test resume order",
             "Host regression. A test guide was selected. The planner added a summary and the order record still required it after plan repair.",
             [source/"plan.json", source/"request-order.json", source/"view.json",
              fixed/"plan.json", fixed/"request-order.json", fixed/"view.json"])


def search(db, words):
    tokens = words.casefold().split()
    if not tokens:
        return []
    rows = db.execute("SELECT id,topic,summary FROM notes ORDER BY topic,id")
    return [dict(row) for row in rows if all(t in (row["topic"]+" "+row["summary"]).casefold() for t in tokens)]


def open_note(db, note_id):
    note = db.execute("SELECT * FROM notes WHERE id=?", (note_id,)).fetchone()
    if note is None:
        raise ValueError("Unknown evidence ID")
    refs = json.loads(note["refs"])
    for ref in refs:
        if digest(Path(ref["file"]).read_bytes()) != ref["sha256"]:
            raise ValueError("Evidence changed: "+ref["file"])
    return {**dict(note), "refs":refs}


def replay(db):
    note, = search(db, "async resume")
    files = open_note(db, note["id"])["refs"]
    results = []
    for i in (0, 3):
        plan, order, original = (Path(r["file"]) for r in files[i:i+3])
        with tempfile.TemporaryDirectory() as folder:
            dest = Path(folder)
            (dest/"plan.json").write_bytes(plan.read_bytes())
            (dest/"request-order.json").write_bytes(order.read_bytes())
            subprocess.run(["node","workflow/benchmark/execute-run.mjs",dest,"http://127.0.0.1:1"],check=True)
            result = load(dest/"view.json")
            assert result == load(original) and not (dest/"state").exists()
            events = [json.loads(s)["event"] for s in (dest/"execute.jsonl").read_text().splitlines()]
            assert events == ["failure"]
            results.append({"plan":str(plan),"result":result,"events":events})
    return {"source":note["id"], "route":"host", "skill_patch":None, "replays":results}


def layout_review(db, root):
    note, = search(db, "workbook headers")
    origin = open_note(db, note["id"])
    original = Path("results/live/tools-clean/fixture/catalog")
    candidate = root/"inline"
    main = Path("settlement/SKILL.md")
    extra = Path("settlement/references/columns.md")
    files = [main, extra]
    def inventory(base):
        return {p.relative_to(base):digest(p.read_bytes()) for p in base.rglob("*") if p.is_file()}
    parent, child = inventory(original), inventory(candidate)
    changed = {p for p in parent.keys() | child.keys() if parent.get(p) != child.get(p)}
    assert changed == set(files)
    assert (candidate/main).read_bytes().count((original/extra).read_bytes()) == 1
    patch = []
    for member in files:
        after = candidate/member
        patch.extend(difflib.unified_diff(
            (original/member).read_text(encoding="utf8").splitlines(True),
            after.read_text(encoding="utf8").splitlines(True) if after.exists() else [],
            "a/"+member.as_posix(), "b/"+member.as_posix() if after.exists() else "/dev/null"))
    (root/"inline.patch").write_text("".join(patch),encoding="utf8")
    proposal_pdf = Path("results/invoice-system/inputs/clean/invoices.pdf")
    observed = load(root/"layout.json")
    official = load(root/"results.json")
    proposal = load(root/"proposal.json")
    assert proposal["source"] == note["id"] and proposal["development_evidence"] == origin["refs"]
    assert proposal["parent"] == parent[main] and proposal["candidate"] == child[main] and proposal["rule"] == parent[extra]
    reference = Path("results/invoice-system/runs/clean-2-auto/wire.jsonl")
    history = [json.loads(line) for line in reference.read_bytes().splitlines()]
    search_event = next(e for e in history if e["request"]["params"].get("name") == "search_skills")
    cards = json.loads(json.loads(search_event["response"])["result"]["content"][0]["text"])
    expected_candidates = [card["uri"] for card in cards]
    for row in observed["rows"]:
        assert all(batch == expected_candidates for batch in row["candidates"])
    assert len(official) == len(observed["rows"]) == 20
    pairs = {}
    session_ids = set()
    prompts = set()
    for trial in official:
        pairs.setdefault((trial["task"],trial["rep"]),set()).add(trial["arm"])
        assert digest((root/"inputs"/trial["task"]/"invoices.pdf").read_bytes()) != digest(proposal_pdf.read_bytes())
        trial_dir = root/trial["folder"]
        prompts.add(digest((trial_dir/"prompt.txt").read_bytes()))
        for line in (trial_dir/"events.jsonl").read_bytes().splitlines():
            event = json.loads(line)
            if event.get("type") == "thread.started":
                session_ids.add(event["thread_id"])
    assert len(session_ids) == len(official) and len(prompts) == 1
    assert len(pairs) == 10 and all(arms == {"linked","inline"} for arms in pairs.values())
    for row in observed["rows"]:
        for read in row["reads"]:
            assert read["uri"].startswith("skill://library/")
            member = Path(read["uri"].removeprefix("skill://library/"))
            assert read["sha256"] == (parent if row["arm"] == "linked" else child)[member]
    example = next((row for row in observed["rows"] if row["arm"] == "linked" and row["accepted"]
                   and any(f["uri"].endswith("/references/columns.md") for f in row["reads"])), observed["rows"][0])
    wins = {"linked":0,"inline":0}
    token_delta = []
    for task, rep in pairs:
        trials = {r["arm"]:r for r in official if r["task"] == task and r["rep"] == rep}
        passed = [arm for arm,r in trials.items() if r["acceptance"]["pass"]]
        if len(passed) == 1:
            wins[passed[0]] += 1
        if all(r["usage"] for r in trials.values()):
            token_delta.append(trials["inline"]["usage"]["input_tokens"] - trials["linked"]["usage"]["input_tokens"])
    decision = "Keep the published layout. No paired delivery advantage for inline."
    if wins["inline"] > wins["linked"]:
        decision = "Review inline on another invoice template before publishing; this pilot covers one template."
    elif all(r["acceptance"]["pass"] for r in official) and len(token_delta) == len(pairs) and max(token_delta) < 0:
        decision = ("Prefer inline for this mandatory export rule on the tested tasks: equal paired outcomes "
                    "and lower cumulative input in every pair. Retain the published general guide pending broader validation.")
    comparison = {"origin":origin, "candidate_patch":"inline.patch", "parent_files":{str(k):parent[k] for k in files},
                  "candidate_source":{"file":str(reference),"sha256":digest(reference.read_bytes()),"uris":expected_candidates},
                  "sessions":len(session_ids), "prompt_digest":next(iter(prompts)),
                  "candidate_body":child[main],"holdout":"layout.json","metrics":observed["stats"],
                  "wire":example["folder"]+"/wire.jsonl","workbook":example["folder"]+"/summary.xlsx",
                  "paired_wins":wins, "paired_input_delta_inline_minus_linked":token_delta, "adoption":decision,
                  "release_evidence":"release/publication-proof.json"}
    (root/"decision-trace.json").write_text(json.dumps(comparison,indent=2),encoding="utf8")
    remember(db, "settlement layout pilot", comparison["adoption"],
             [root/"decision-trace.json", root/"layout.json", root/"inline.patch"])
    return comparison


def initialize(db):
    db.row_factory = sqlite3.Row
    db.execute("CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,topic TEXT,summary TEXT,refs TEXT)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Project-local SQLite directory")
    parser.add_argument("action", choices=["capture","search","open","replay","layout-review"])
    parser.add_argument("argument", nargs="?", default="")
    args = parser.parse_args()
    args.directory.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(args.directory/"experience.sqlite")) as db, db:
        initialize(db)
        if args.action == "capture":
            capture_invoice(db)
            capture_async(db)
            result = {"observations":db.execute("SELECT count(*) FROM notes").fetchone()[0]}
        elif args.action == "search":
            result = search(db, args.argument)
        elif args.action == "open":
            result = open_note(db, args.argument)
        elif args.action == "layout-review":
            result = layout_review(db, args.directory)
        else:
            result = replay(db)
            (args.directory/"host-replay.json").write_text(json.dumps(result,indent=2),encoding="utf8")
        print(json.dumps(result, ensure_ascii=False, indent=2))
