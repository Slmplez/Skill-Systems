"""Run fresh Codex sessions. Persist minimal telemetry, never provider credentials."""
import argparse
import concurrent.futures
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parent
RESULTS = ROOT / "results"
TASKS = json.loads((ROOT / "tasks.json").read_text(encoding="utf-8"))
POLICY = "You are a workflow adviser. Ground advice in your team's available reference material when applicable. A task may have no relevant guide. Give a concise answer. Do not modify files."

def executable():
    if os.name == "nt":
        npm = Path(shutil.which("codex.cmd")).parent
        return ["node", str(npm / "node_modules/@openai/codex/bin/codex.js")]
    return ["codex"]

def trial(item):
    mode, (key, prompt, _) = item
    run = mode + "-" + key + "-" + str(time.time_ns())
    args = executable() + ["exec", "--ignore-user-config", "--ephemeral", "--json",
        "--skip-git-repo-check", "-s", "read-only", "-m", "gpt-6.2-sol", "--enable", "mcp_2026_07_28",
        "-c", 'model_provider="bench"', "-c", 'model_providers.bench={name="OpenAI",wire_api="responses",requires_openai_auth=true,supports_websockets=false}',
        "--enable", "skip_host_skill_discovery", "--disable", "apps", "--disable", "plugins",
        "--disable", "shell_tool", "--disable", "unified_exec",
        "-c", 'web_search="disabled"', "-c", 'model_reasoning_effort="low"',
        "-c", "developer_instructions="+json.dumps(POLICY),
        "-c", 'mcp_servers.skillhub.url="http://127.0.0.1:7319/'+mode+'/'+run+'"',
        "-c", "mcp_servers.skillhub.required=true",
        "-c", 'mcp_servers.skillhub.tools.search_skills.approval_mode="approve"', prompt]
    before=time.monotonic()
    events=[]
    with tempfile.TemporaryDirectory() as cwd:
        try:
            env=dict(os.environ)
            env["NO_PROXY"]=",".join(filter(None,[env.get("NO_PROXY"),"127.0.0.1","localhost"]))
            proc=subprocess.run(args,cwd=cwd,env=env,capture_output=True,encoding="utf-8",errors="replace",timeout=180)
            for line in proc.stdout.splitlines():
                try: ev=json.loads(line)
                except ValueError: continue
                it=ev.get("item",{})
                row={k:ev[k] for k in ["type","usage","message","error"] if k in ev}
                if it: row["item"]={k:it[k] for k in ["type","tool","status","text","error","message"] if k in it}
                events.append(row)
            error=proc.stderr[-1600:] if proc.returncode else None
        except subprocess.TimeoutExpired:
            error="timeout after 180s"
    row=dict(mode=mode,task=key,run=run,seconds=time.monotonic()-before,events=events,error=error)
    file=RESULTS/f"{OUTPUT_PREFIX}-{mode}-{key}.json"
    file.write_text(json.dumps(row,ensure_ascii=False,indent=2),encoding="utf-8")
    print(mode,key,round(row["seconds"],1),events[-1:] if not error else error,flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--modes",nargs="+",choices=["native","keyword","tagged"],default=["native","keyword","tagged"])
    parser.add_argument("--tasks",nargs="+")
    parser.add_argument("--jobs",type=int,default=3)
    parser.add_argument("--repeat",type=int,choices=[2,3])
    a=parser.parse_args()
    OUTPUT_PREFIX=f"repeat{a.repeat}" if a.repeat else "trial"
    RESULTS.mkdir(exist_ok=True)
    version=subprocess.check_output(executable()+["--version"],text=True).strip()
    if version!="codex-cli 0.166.0": raise SystemExit("expected codex-cli 0.166.0, got "+version)
    pairs=[(m,t) for m in a.modes for t in TASKS if not a.tasks or t[0] in a.tasks]
    with concurrent.futures.ThreadPoolExecutor(a.jobs) as pool: list(pool.map(trial,pairs))
