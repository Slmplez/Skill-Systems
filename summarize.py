import json
import statistics as st
from pathlib import Path

base=Path(__file__).resolve().parent
out=base/"results"
def load(name):
    return json.loads((out/name).read_text(encoding="utf8"))
def save(name,obj):
    (out/name).write_text(json.dumps(obj,ensure_ascii=False,indent=2),encoding="utf8")
tasks=json.loads((base/"tasks.json").read_text(encoding="utf8"))
wire=[json.loads(l) for l in (out/"wire.jsonl").read_text(encoding="utf8").splitlines()]
resources=load("catalog.json")["resources"]
result={}
observed=[]
for mode in ["native","keyword","tagged"]:
    rows=[]
    times=[]
    for key,_,target in tasks:
        trial=load(f"trial-{mode}-{key}.json")
        assert not trial["error"] and trial["events"][-1]["type"]=="turn.completed", trial
        trace=[v for v in wire if v.get("run")==trial["run"] and v["mode"]==mode]
        assert trace and all(v["version"]=="2026-07-28" and v["rpcVersion"]==v["version"] for v in trace)
        observed.extend(trace)
        want=f"skill://anthropic/{target}/SKILL.md" if target else None
        calls=[v for v in trace if v["method"]=="tools/call" and not v.get("error")]
        lists=[v for v in trace if v["method"]=="resources/list" and not v.get("error")]
        ranked=[v["candidates"] for v in calls]
        files=[uri for v in trace for uri in v.get("read",[])]
        bodies=[u for u in files if u.endswith("/SKILL.md")]
        usage=trial["events"][-1]["usage"]
        row=dict(task=key,goal=target,searchCalls=len(calls),listCalls=len(lists),
            top5=any(want in group for group in ranked) if target else None,
            exposed=(any(want in group for group in ranked) or (bool(lists) and want in resources)) if target else None,
            read=bodies,files=files,correct=bool(want and bodies and bodies[-1]==want),
            falseRead=bool(not target and bodies),input=usage['input_tokens'],cached=usage['cached_input_tokens'],
            jsonBytes=sum(v['resultBytes'] for v in trace),turnSeconds=round(trial['seconds'],2))
        times.extend(v["elapsedMs"] for v in (lists if mode=="native" else calls))
        rows.append(row)
    result[mode]=dict(rows=rows,positive=sum(bool(r['goal']) for r in rows),
        rankedHit=sum(r['top5'] is True for r in rows),exposed=sum(r['exposed'] is True for r in rows),
        correct=sum(r['correct'] for r in rows),falseRead=sum(r['falseRead'] for r in rows),
        searchCalls=sum(r['searchCalls'] for r in rows),queryN=len(times),queryMs=round(st.median(times),3) if times else None,
        totalInput=sum(r['input'] for r in rows),totalCached=sum(r['cached'] for r in rows),
        medianInput=st.median(r['input'] for r in rows),medianTurnS=st.median(r['turnSeconds'] for r in rows))
    print(mode,{k:v for k,v in result[mode].items() if k!="rows"})
save("summary.json",result)
repeats=[]
for prefix in ["trial","repeat2","repeat3"]:
    for mode in ["keyword","tagged"]:
        for key,_,target in (task for task in tasks if task[0] in {"poster","sheet"}):
            trial=load(f"{prefix}-{mode}-{key}.json")
            assert not trial["error"] and trial["events"][-1]["type"]=="turn.completed"
            trace=[v for v in wire if v["mode"]==mode and v.get("run")==trial["run"]]
            if prefix!="trial": observed.extend(trace)
            reads=[u for v in trace for u in v.get("read",[]) if u.endswith("/SKILL.md")]
            repeats.append(dict(repetition=prefix,mode=mode,task=key,run=trial["run"],reads=reads,
                correct=bool(reads and reads[-1]==f"skill://anthropic/{target}/SKILL.md"),
                candidates=[v["candidates"] for v in trace if "candidates" in v]))
save("repeats.json",repeats)
(out/"trial-wire.jsonl").write_text("".join(json.dumps(v,ensure_ascii=False)+"\n" for v in observed),encoding="utf8")
for mode in result:
    print(mode,[(r['task'],r['top5'],r['exposed'],r['correct'],r['searchCalls']) for r in result[mode]['rows']])
for n in [100,1000,10000]:
    runs=[x for x in load("scale.json") if x['n']==n]
    print(n,[round(st.median(x[a]+(x[b] if b else 0) for x in runs),2) for a,b in [('loadMs','indexMs'),('updateScanMs','updateIndexMs'),('peakMiB',None),('searchP95Ms',None)]])
