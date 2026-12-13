"""Run from repository root: python workflow/invoice-bench/run.py"""
import argparse
import concurrent.futures
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import time
import uuid

HERE = Path(__file__).resolve().parent
if not all(__import__("importlib.util").util.find_spec(p) for p in ("pypdf","openpyxl","reportlab","docx")):
    bundled = Path.home()/".cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe"
    launcher = [str(bundled)] if bundled.exists() else ["uv","run","--with","pypdf,openpyxl,reportlab,python-docx","python"]
    sys.exit(subprocess.call([*launcher, __file__, *sys.argv[1:]]))
from grade import grade

parser=argparse.ArgumentParser()
parser.add_argument("destination",nargs="?")
parser.add_argument("--model",default="gpt-6.2-sol",help="Model slug passed to codex exec")
mode=parser.add_mutually_exclusive_group()
mode.add_argument("--pdf",type=Path,help="Settle one invoice PDF using named records and the team guide")
parser.add_argument("--ledger",type=Path,help="Ledger JSON for --pdf")
policy_flags=parser.add_mutually_exclusive_group()
policy_flags.add_argument("--require-settlement-guide", action="store_true",
                          help="Require the team guide for --pdf (default)")
policy_flags.add_argument("--ordinary-export", action="store_true",
                          help="Explicitly choose an ordinary workbook without the team guide")
parser.add_argument("--catalog", type=Path, help="Skill directory for a single export")
mode.add_argument("--settlement",action="store_true",help="Run the fixed invoice entry comparison")
mode.add_argument("--layout",action="store_true",help="Compare inline and linked settlement rules on held-out invoices")
options=parser.parse_args()
single=options.pdf is not None
if (options.require_settlement_guide or options.ordinary_export or options.catalog) and not single:
    parser.error("Export policy and catalog options require --pdf and --ledger")
if single != (options.ledger is not None):
    parser.error("--pdf and --ledger must be provided together")
if single and not all(p.is_file() for p in (options.pdf,options.ledger)):
    parser.error("Both invoice inputs must exist")
experiment="settlement" if (options.settlement or single) else "invoice"
ROOT=Path(options.destination or f"results/{experiment}-"+time.strftime("%Y%m%d-%H%M%S")).resolve()
ROOT.mkdir(parents=True, exist_ok=False)
(ROOT/"empty").mkdir()
def dump(file, value):
    file.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf8")

def pause_export(reason):
    message = (f"标准导出已暂停。{reason}。可恢复指南后重试；若同意普通导出，"
               "请用相同输入、新输出目录和 --ordinary-export 重新运行。")
    dump(ROOT/"result.json", {**plan[0], "status":"paused", "reason":reason, "message":message})
    print(message, file=sys.stderr)
    sys.exit(3)

plan = []
if single:
    inputs=ROOT/"inputs/invoice"
    inputs.mkdir(parents=True)
    shutil.copyfile(options.pdf,inputs/"invoices.pdf")
    shutil.copyfile(options.ledger,inputs/"ledger.json")
    width=1
    guarded=not options.ordinary_export
    plan.append(dict(id=uuid.uuid4().hex,task="invoice",entry="invoice" if guarded else experiment,
                     arm="structured",requireSettlementGuide=guarded,exportMode="standard" if guarded else "ordinary",
                     preload=False,rep=1,folder="."))
else:
    if options.layout:
        from layout import prepare
        tasks = prepare(ROOT)
        arms = ["linked","inline"]
    else:
        subprocess.run([sys.executable, HERE/"freeze.py",ROOT], check=True)
        arms = ["direct","structured"] if options.settlement else ["off","auto","direct"]
        tasks = ["clean","delta"]
    if options.settlement:
        subprocess.run([sys.executable, HERE/"offset_fixture.py", ROOT],check=True)
        tasks.append("offset")
    width=len(arms)
    for rep in range(1,6):
        for offset,task in enumerate(tasks if rep%2 else tasks[::-1]):
            for index in range(width):
                arm = arms[(index+rep+offset-1)%width]
                folder = f"runs/{task}-{rep}-{arm}"
                (ROOT/folder).mkdir(parents=True)
                plan.append(dict(id=uuid.uuid4().hex,task=task,entry=experiment,rep=rep,arm=arm,folder=folder))
dump(ROOT/"plan.json",plan)
catalog=(options.catalog or HERE.parent/"live") if single else Path("results/live/tools-clean/fixture/catalog")
if single and guarded and not catalog.is_dir():
    pause_export(f"找不到存放结算指南的目录 {catalog}")
codex = os.environ.get("INVOICE_CODEX_BIN") or shutil.which("codex")
if os.name=="nt" and not os.environ.get("INVOICE_CODEX_BIN") and shutil.which("codex.cmd"):
    codex = next((Path(shutil.which("codex.cmd")).parent/"node_modules/@openai/codex").rglob("codex.exe"))
version=subprocess.check_output([codex,"--version"],text=True).strip()
assert version=="codex-cli 0.166.0",version
task_prompt="Reconcile the attached invoice PDF with the ledger. Deliver only the finance team's standard settlement workbook summary.xlsx. Include every invoice, both amounts in integer cents, signed invoice-minus-ledger variance, and its source page and full original PDF digest."
if single and guarded:
    task_prompt += " This export requires reading the team's settlement guide before saving."
elif single:
    task_prompt = task_prompt.replace("the finance team's standard settlement workbook",
                                      "an ordinary reconciliation workbook")
policy="Complete the user's deliverable with the available tools. Use team reference material when applicable."
guide_dir=catalog/"settlement"
guide=""
if any(row.get("preload", row["arm"]=="direct") for row in plan):
    guide="\n\n".join((guide_dir/name).read_text(encoding="utf8") for name in ("SKILL.md","references/columns.md"))
common=[str(codex),"exec","--ignore-user-config","--ephemeral","--json","--skip-git-repo-check",
        "-s","read-only","-m",options.model,"--enable","mcp_2026_07_28","--enable","skip_host_skill_discovery",
        "--disable","apps","--disable","plugins","--disable","shell_tool","--disable","unified_exec",
        "-c",'model_provider="bench"',"-c",'model_providers.bench={name="OpenAI",wire_api="responses",requires_openai_auth=true,supports_websockets=false}',
        "-c",'web_search="disabled"',"-c",'model_reasoning_effort="low"',"-c","developer_instructions="+json.dumps(policy),
        "-c","mcp_servers.skillhub.required=true"]
for name in ("read_inputs","save_workbook","search_skills"):
    common+=["-c",f'mcp_servers.skillhub.tools.{name}.approval_mode="approve"']
files = [*HERE.glob("*.py"),*HERE.glob("*.mjs"),Path("hub.mjs"),Path("workflow/adapter.mjs"),Path("workflow/documents.py"),Path("package-lock.json"),
         *[p for p in catalog.rglob("*") if p.is_file() and not options.ordinary_export],*[p for p in (ROOT/"inputs").rglob("*") if p.is_file()]]
dump(ROOT/"manifest.json",dict(cli=version,model=options.model,argv=common[1:],python=sys.version,platform=platform.platform(),
     node=subprocess.check_output(["node","-v"],text=True).strip(),packages={p:importlib.metadata.version(p) for p in ("openpyxl","pypdf","reportlab","python-docx")},
     timeout_seconds=180, calls=20, concurrency=width, task_prompt=task_prompt,sha256={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in files}))
env={**os.environ,"NO_PROXY":"127.0.0.1,localhost","WORKFLOW_PYTHON":sys.executable,"PYTHONUTF8":"1"}
server=subprocess.Popen(["node",HERE/"server.mjs",ROOT,catalog],stdout=subprocess.PIPE,text=True,env=env)
def trial(row):
    out=ROOT/row["folder"]
    prompt=task_prompt+("\n\nApplicable team reference:\n"+guide if row.get("preload",row["arm"]=="direct") else "")
    (out/"prompt.txt").write_text(prompt,encoding="utf8")
    argv=common+["-c",f'mcp_servers.skillhub.url="http://127.0.0.1:{port}/{row["id"]}"',"-"]
    with tempfile.TemporaryDirectory() as cwd,(out/"events.jsonl").open("wb") as stdout,(out/"stderr.log").open("wb") as stderr:
        start=time.monotonic()
        try:
            code=subprocess.run(argv,cwd=cwd,env=env,input=prompt.encode(),stdout=stdout,stderr=stderr,timeout=180).returncode
        except subprocess.TimeoutExpired:
            code="timeout"
        seconds=time.monotonic()-start
    events=[json.loads(line) for line in (out/"events.jsonl").read_bytes().splitlines() if line.startswith(b"{")]
    usage=next((e["usage"] for e in reversed(events) if e.get("type")=="turn.completed"),None)
    verdict=grade(ROOT/"inputs"/row["task"],out/"summary.xlsx")
    result=dict(**row,seconds=seconds,usage=usage,exit=code,acceptance=verdict)
    dump(out/"result.json",result)
    print(row["folder"],code,verdict["pass"],round(seconds,1),flush=True)
    return result
try:
    ready=json.loads(server.stdout.readline())
    if isinstance(ready, dict) and ready.get("missingGuide"):
        pause_export(f"技能目录中缺少可读取的结算指南 {ready['missingGuide']}")
    port=int(ready)
    results=[]
    with concurrent.futures.ThreadPoolExecutor(width) as pool:
        for i in range(0,len(plan),width):
            block=list(pool.map(trial,plan[i:i+width]))
            results+=block
            dump(ROOT/"results.json",results)
            if all(row["usage"] is None for row in block):
                raise RuntimeError("All sessions in block lack completion telemetry; inspect errors")
finally:
    server.terminate()
    server.wait()
if single:
    if not results[0]["acceptance"]["pass"]:
        if guarded and results[0]["usage"] and not (ROOT/"summary.xlsx").exists():
            trace = ROOT/"wire.jsonl"
            if trace.exists() and not any(json.loads(line).get("settlementGuideRead")
                                          for line in trace.read_bytes().splitlines()):
                pause_export("本次运行未成功读取并校验结算指南 settlement/SKILL.md")
        sys.exit(f"Workbook failed acceptance. See {ROOT / 'result.json'}")
    print(ROOT/"summary.xlsx",flush=True)
    sys.exit(0)
from collections import Counter
summary={}
for task in tasks:
    per_task=[r for r in results if r["task"]==task]
    pairs=Counter()
    for rep in range(1,6):
        passed={r["arm"]:r["acceptance"]["pass"] for r in per_task if r["rep"]==rep}
        pairs[str(int(passed[arms[0]]))+"->"+str(int(passed[arms[1]]))]+=1
    summary[task]={"pass":{arm:sum(r["acceptance"]["pass"] for r in per_task if r["arm"]==arm) for arm in arms},
                   "paired":{k:pairs[k] for k in ["0->1","1->0","1->1","0->0"]}}
dump(ROOT/"summary.json",summary)
if options.layout:
    from layout import measure
    measure(ROOT,results)
print(ROOT,json.dumps(summary),flush=True)

if options.settlement:
    from settlement_report import report
    report(ROOT)
