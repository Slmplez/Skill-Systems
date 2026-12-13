"""Analyze completed sessions; the header-only intervention never reads invoice inputs."""
import json
import statistics
import sys
from collections import Counter
from pathlib import Path

from openpyxl import load_workbook
from grade import HEADER, grade


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def trace(folder):
    actions = []
    for line, raw in enumerate((folder/"wire.jsonl").read_text(encoding="utf8").splitlines(),1):
        event = json.loads(raw)
        req = event["request"]
        method = req["method"]
        if method in ("server/discover","tools/list"):
            continue
        params=req.get("params",{})
        args=params.get("arguments",{})
        reply=json.loads(event["response"])
        result=reply.get("result",{})
        value=result.get("content",result.get("contents",result))
        name=params.get("name",method)
        label=name
        if result.get("isError") or reply.get("error"):
            label+=" → 调用错误"
        elif name=="search_skills":
            candidates=json.loads(value[0]["text"])
            label+=" → "+(", ".join(x["name"] for x in candidates) or "空")
        if "uri" in params:
            label+=" "+params["uri"].replace("skill://library/","")
        actions.append((line,label,(name,params.get("uri"),args,value)))
    return actions


def standard_header(source,destination):
    book=load_workbook(source)
    for col,name in enumerate(HEADER,1):
        book.active.cell(1,col,name)
    book.save(destination)
    book.close()


def analyze(root):
    rows=read(root/"results.json")
    assert len(rows)==30 and len({r["id"] for r in rows})==30
    threads=set()
    tool_specs=set()
    inputs_by_task={}
    audit=[]
    for row in rows:
        folder=root/row["folder"]
        events=[json.loads(line) for line in (folder/"events.jsonl").read_bytes().splitlines()]
        tid=next(e["thread_id"] for e in events if e["type"]=="thread.started")
        assert tid not in threads
        threads.add(tid)
        assert row["usage"] is not None and row["exit"]==0
        artifact=folder/"summary.xlsx"
        assert grade(root/"inputs"/row["task"],artifact)==row["acceptance"]
        seen_inputs=[]
        read_columns=False
        wire_errors=[]
        for line in (folder/"wire.jsonl").read_bytes().splitlines():
            event=json.loads(line)
            req=event["request"]
            response=json.loads(event["response"])
            payload=response.get("result",{})
            if payload.get("isError") or response.get("error"):
                wire_errors.append(req.get("id"))
            if req["method"]=="resources/read" and req["params"]["uri"].endswith("/settlement/references/columns.md"):
                for content in payload.get("contents",[]):
                    if content["uri"]==req["params"]["uri"] and "matching_evidence_page" in content.get("text",""):
                        read_columns=True
            if req["method"]=="tools/list":
                tools=json.loads(event["response"])["result"]["tools"]
                tool_specs.add(json.dumps(tools,sort_keys=True))
            if req.get("params",{}).get("name")=="read_inputs":
                source=json.loads(json.loads(event["response"])["result"]["content"][0]["text"])
                seen_inputs.append(source)
                assert inputs_by_task.setdefault(row["task"],source)==source
        assert seen_inputs
        errors=[e["item"] for e in events if e["type"]=="item.completed" and
                e.get("item",{}).get("type")=="mcp_tool_call" and
                (e["item"].get("error") or e["item"].get("status")=="failed" or (e["item"].get("result") or {}).get("isError"))]
        audit.append({"run":row["folder"],"thread_id":tid, "returned_columns":read_columns,
                      "wire_error_ids":wire_errors,
                      "client_call_errors":[item["id"] for item in errors]})
    assert len(tool_specs)==1
    assert len(inputs_by_task)==2 and len(threads)==30
    (root/"audit.json").write_text(json.dumps(audit,indent=2))
    replay=root/"header-replay"
    replay.mkdir(exist_ok=True)
    report=["# 发票工作簿验收实验", "",
            "2 个业务输入，每题每组 5 次。按同一题及轮次配对，格内为次数。", "",
            "| 输入 | 关闭通过 | 自然通过 | 直接通过 | 失败→成功 | 成功→失败 | 都成功 | 都失败 |",
            "|---|---:|---:|---:|---:|---:|---:|---:|"]
    for task,item in read(root/"summary.json").items():
        report.append("| "+" | ".join(map(str,[task,*item["pass"].values(),*item["paired"].values()]))+" |")
    report+=["","## 实际资源用量","","每组 10 个会话。耗时从启动 CLI 到退出，含重试。输入含缓存；缓存列是输入的子集。","","|组|秒，中位数 [范围]|输入 token 合计|其中缓存|输出 token 合计|CLI 成功退出|","|---|---:|---:|---:|---:|---:|"]
    for arm in ("off","auto","direct"):
        subset=[r for r in rows if r["arm"]==arm]
        times=[r["seconds"] for r in subset]
        usage=[r["usage"] for r in subset if r["usage"] is not None]
        sums=[sum(u[k] for u in usage) for k in ("input_tokens","cached_input_tokens","output_tokens")]
        report.append(f"|{arm}|{statistics.median(times):.1f} [{min(times):.1f}, {max(times):.1f}]|"+ "|".join(map(str,sums))+f"|{sum(r['exit']==0 for r in subset)}/10|")
    report+=["","## 配对轨迹","","各格链接到对应会话的原始记录。比较服务端收到的任务调用及其参数、返回内容，略过相同的协议握手和工具枚举。行号按记录写入顺序；同批并发调用的完成顺序不证明模型内部决策顺序。最后一列为直接组产物。","","|题 / 轮|关闭组最早分歧|自然组最早分歧|自然读取列规范|直接组|","|---|---|---|---|---|"]
    counts=Counter()
    replay_results={}
    for task in ("clean","delta"):
        for rep in range(1,6):
            group={r["arm"]:r for r in rows if r["task"]==task and r["rep"]==rep}
            off,auto,direct=[root/group[a]["folder"] for a in ("off","auto","direct")]
            left,right=trace(off),trace(auto)
            first=next((i for i,(a,b) in enumerate(zip(left,right)) if a[2]!=b[2]),min(len(left),len(right)))
            def link(folder,actions,index):
                rel=folder.relative_to(root).as_posix()
                if index>=len(actions):
                    return "结束"
                line,label,_=actions[index]
                return f"[L{line} {label}]({rel}/wire.jsonl#L{line})"
            refs=[i for i,entry in enumerate(right) if "references/columns.md" in entry[1]]
            report.append(f"|{task} / {rep}|{link(off,left,first)}|{link(auto,right,first)}|{link(auto,right,refs[0]) if refs else '无'}|[{'通过' if group['direct']['acceptance']['pass'] else '失败'}]({direct.relative_to(root).as_posix()}/summary.xlsx)|")
            if (off/"summary.xlsx").exists():
                dest=replay/(off.name+".xlsx")
                standard_header(off/"summary.xlsx",dest)
                result=grade(root/"inputs"/task,dest)
                counts[task]+=result["pass"]
                replay_results[off.name]=result
    control=replay/"missed.xlsx"
    standard_header(root/"controls/missed.xlsx",control)
    replay_results["missed"]=grade(root/"inputs/delta",control)
    assert not replay_results["missed"]["pass"]
    (replay/"checks.json").write_text(json.dumps(replay_results,indent=2))
    report+=["","## 只替换表头的产物回放","",
             f"将关闭组已有工作簿第一行的前六格替换成规范字段，其他单元格原样保留。相符题 {counts['clean']}/5、差异题 {counts['delta']}/5 通过原验收器。漏报控制件仍然失败。这项干预只检验当前列序下更换表头的充分性。生产导出器应明确映射字段与列序。 [回放验收明细](header-replay/checks.json)"]
    errors=sum(len(a["client_call_errors"]) for a in audit)
    report+=["","## 完整性与推断范围","",
             f"复核了 30 个不同的会话 ID、相同的工具描述、每题相同的读取结果及全部文件的重新判分。客户端记录 {errors} 次工具调用错误，保留在各自会话的耗时和 token 中。 [会话核查](audit.json) · [原始结果](results.json) · [预算与哈希](manifest.json)",
             "",
             "这两题共享一份两页 PDF，只改变一笔账。配对次数不能当作独立业务样本数。输出格式是本题合同的一部分；若要评价发现 Skills 是否降低错算或漏报率，还需加入不同发票结构及更难的差额题。直接组同时预载正文和列规范，无法分摊这两份材料各自的贡献。"]
    report+=["","## 设计建议","",
             "对于固定的财务导入接口，建议由工作簿导出器维护字段映射、列序和表头，继续用原 PDF 与账本独立验收金额。只替换表头的回放给出了这种改动在现有产物上的效果；它没有测量新导出器上线后的端到端耗时。",
             "",
             "当前通用写表工具下，两种指南交付方式均可交付标准格式。流程入口已知时可直接提供结算指南；若要决定通用入口的路由策略，仍缺少不同适用指南、无适用指南以及较难业务差异的输入。延迟、token 与财务错误代价分别保留。"]
    (root/"REPORT.md").write_text("\n".join(report)+"\n",encoding="utf8")


if __name__=="__main__":
    analyze(Path(sys.argv[1]).resolve())
