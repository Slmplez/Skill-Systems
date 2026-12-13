"""Translate only the identified cross-language failure cohort and its negative control."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
from host import ROOT, TASKS, RESULTS, executable

cases={key:q for key,q,_ in TASKS if key in {"revision","sheet","tide"}}
schema={"type":"object","properties":{key:{"type":"string"} for key in cases},
        "additionalProperties":False,"required":list(cases)}
with tempfile.TemporaryDirectory() as temp:
    root=Path(temp)
    spec=root/"schema.json"
    spec.write_text(json.dumps(schema),encoding="utf-8")
    prompt="Translate each request into a compact English search phrase preserving its intent. Return the same keys.\n"+json.dumps(cases,ensure_ascii=False)
    args=executable()+["exec","--ignore-user-config","--ephemeral","--skip-git-repo-check","--json",
        "-s","read-only","--disable","apps","--disable","plugins","--disable","shell_tool","--disable","unified_exec",
        "--enable","skip_host_skill_discovery","-m","gpt-6.2-sol","-c",'model_provider="bench"',
        "-c",'model_providers.bench={name="OpenAI",wire_api="responses",requires_openai_auth=true,supports_websockets=false}',
        "-c",'model_reasoning_effort="low"',"-c",'web_search="disabled"', "--output-schema",str(spec),"-o",str(root/"translation.json"),prompt]
    start=time.monotonic()
    p=subprocess.run(args,cwd=temp,capture_output=True,encoding="utf-8",errors="replace",timeout=180,check=True)
    usage=[json.loads(l)["usage"] for l in p.stdout.splitlines() if l.startswith("{") and json.loads(l).get("type")=="turn.completed"]
    out={"model":"gpt-6.2-sol","seconds":time.monotonic()-start,"usage":usage,"queries":json.loads((root/"translation.json").read_text(encoding="utf-8-sig"))}
    (RESULTS/"translations.json").write_text(json.dumps(out,indent=2,ensure_ascii=False),encoding="utf-8")
