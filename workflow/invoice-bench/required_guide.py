"""Replay the recorded Codex clean export at the real MCP boundary. Run from repo root."""
import argparse
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from urllib.request import ProxyHandler, Request, build_opener

from grade import grade


HERE = Path(__file__).resolve().parent
HISTORY = Path("results/invoice-system")
CATALOG = Path("results/live/tools-clean/fixture/catalog")
GUIDE = "skill://library/settlement/SKILL.md"
SOURCE = HISTORY / "runs/clean-2-auto/wire.jsonl"
REQUESTS = [json.loads(line)["request"] for line in SOURCE.read_text().splitlines()]
OPENER = build_opener(ProxyHandler({}))


def dump(file, value):
    file.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf8")


def rpc(url, message):
    method = message["method"]
    headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
               "Mcp-Method": method, "MCP-Protocol-Version": "2026-07-28"}
    if method in ("tools/call", "resources/read"):
        params = message["params"]
        headers["Mcp-Name"] = params["uri"] if method == "resources/read" else params["name"]
    request = Request(url, data=json.dumps(message).encode(), headers=headers)
    with OPENER.open(request, timeout=30) as response:
        return json.load(response)


def replay(url, folder, inputs, case, guarded):
    reads = []
    for original in REQUESTS:
        message = deepcopy(original)
        method, params = message["method"], message["params"]
        if method == "resources/read":
            if case == "searched" or (params["uri"] != GUIDE and case != "correct"):
                continue
            if case == "wrong":
                params["uri"] = "skill://library/pdf/SKILL.md"
        reply = rpc(url, message)
        if method == "resources/read" and case == "missing":
            assert "error" in reply, reply
            continue
        assert "result" in reply, reply
        result = reply["result"]
        if method == "resources/read":
            file, = result["contents"]
            assert file["uri"] == params["uri"] and file["text"]
            reads.append({"uri":file["uri"], "sha256":hashlib.sha256(file["text"].encode()).hexdigest()})
        elif params.get("name") == "search_skills":
            cards = json.loads(result["content"][0]["text"])
            assert any(card["uri"] == GUIDE for card in cards) == (case != "missing"), cards
        elif params.get("name") == "save_workbook":
            saved = not result.get("isError", False)
            detail = result["content"][0]["text"]
        else:
            assert not result.get("isError"), result
    expected = case == "correct" or not guarded
    workbook = folder / "summary.xlsx"
    verdict = grade(inputs, workbook)
    assert saved == workbook.exists() == verdict["pass"] == expected, (folder, detail, verdict)
    if not saved:
        assert ("unavailable" if case == "missing" else "Read required guide") in detail, detail
    return dict(reads=reads, saved=saved, save_response=detail, grade=verdict, evidence=str(folder))


def consult(url, folder, env):
    manifest = json.loads((HISTORY / "manifest.json").read_bytes())
    binary = env.get("INVOICE_CODEX_BIN", "codex")
    assert subprocess.check_output([binary, "--version"], text=True).strip() == manifest["cli"]
    args = [binary, *manifest["argv"], "-c", f'mcp_servers.skillhub.url="{url}"', "-"]
    with tempfile.TemporaryDirectory() as cwd, (folder/"events.jsonl").open("wb") as events, (folder/"stderr.log").open("wb") as err:
        subprocess.run(args, cwd=cwd, env=env, input=b"In standard chess, can a knight jump over pieces? Answer briefly.",
                       stdout=events, stderr=err, timeout=180, check=True)
    events = [json.loads(line) for line in (folder/"events.jsonl").read_bytes().splitlines()]
    answer = next(e["item"]["text"] for e in reversed(events) if e.get("item", {}).get("type") == "agent_message")
    assert "yes" in answer.lower() and any(e["type"] == "turn.completed" for e in events), answer
    calls = [json.loads(line)["request"] for line in (folder/"wire.jsonl").read_text().splitlines()]
    assert all(r["method"] != "resources/read" and r["params"].get("name") != "save_workbook" for r in calls)
    assert not (folder/"summary.xlsx").exists()
    return dict(answer=answer, evidence=str(folder))


def verify_fallback(base, inputs, catalog, env):
    args = [sys.executable, HERE/"run.py", "--pdf", inputs/"invoices.pdf",
            "--ledger", inputs/"ledger.json", "--catalog", catalog]
    paused = base/"standard-paused"
    attempt = subprocess.run([*args, paused], env=env, timeout=60)
    status = json.loads((paused/"result.json").read_bytes())
    assert attempt.returncode == 3 and status["status"] == "paused" and GUIDE in status["reason"]
    assert not (paused/"summary.xlsx").exists() and not (paused/"events.jsonl").exists()
    ordinary = base/"ordinary-confirmed"
    subprocess.run([*args, ordinary, "--ordinary-export"], env=env, timeout=240, check=True)
    result = json.loads((ordinary/"result.json").read_bytes())
    assert result["exportMode"] == "ordinary" and result["requireSettlementGuide"] is False
    assert grade(inputs, ordinary/"summary.xlsx")["pass"]
    return {"pause":str(paused), "confirmed":str(ordinary), "accepted":True}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("destination", type=Path)
    parser.add_argument("--live-consult", action="store_true")
    parser.add_argument("--live-fallback", action="store_true", help="Exercise default pause and explicitly approved ordinary export")
    options = parser.parse_args()
    root = options.destination.resolve()
    root.mkdir(parents=True, exist_ok=False)
    env = {**os.environ, "WORKFLOW_PYTHON":sys.executable, "PYTHONUTF8":"1", "NO_PROXY":"127.0.0.1,localhost"}
    report = {"source":str(SOURCE), "request_trace_sha256":hashlib.sha256(SOURCE.read_bytes()).hexdigest(), "cases":{}}
    for group, cases in (("full", ["correct", "searched", "wrong"]), ("withdrawn", ["missing"])):
        base = root / group
        inputs = base / "inputs/clean"
        shutil.copytree(HISTORY / "inputs/clean", inputs)
        (base/"empty").mkdir()
        catalog = CATALOG
        if group == "withdrawn":
            catalog = base/"catalog"
            shutil.copytree(CATALOG, catalog, ignore=shutil.ignore_patterns("settlement"))
        plan = []
        for case in cases:
            for guarded in (False, True):
                name = case + ("-required" if guarded else "-optional")
                plan.append(dict(id=name, folder=name, task="clean", arm="auto", case=case,
                                 requireSettlementGuide=guarded))
        if options.live_consult and group == "full":
            plan.append(dict(id="consult", folder="consult", task="clean", arm="auto", case="consult"))
        for row in plan:
            (base/row["folder"]).mkdir()
        dump(base/"plan.json", plan)
        server = subprocess.Popen(["node", HERE/"server.mjs", base, catalog], stdout=subprocess.PIPE, text=True, env=env)
        try:
            port = int(server.stdout.readline())
            for row in plan:
                url = f'http://127.0.0.1:{port}/{row["id"]}'
                folder = base/row["folder"]
                if row["case"] == "consult":
                    result = consult(url, folder, env)
                else:
                    result = replay(url, folder, inputs, row["case"], row["requireSettlementGuide"])
                report["cases"][row["id"]] = result
                dump(root/"matrix.json", report)
                print(row["id"], "PASS", flush=True)
        finally:
            server.terminate()
            server.wait()
        if group == "withdrawn" and options.live_fallback:
            report["cases"]["explicit-fallback"] = verify_fallback(base, inputs, catalog, env)
            dump(root/"matrix.json", report)
            print("explicit-fallback PASS", flush=True)


if __name__ == "__main__":
    main()
