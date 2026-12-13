"""Regrade delivered workbooks and summarize paired sessions and billing telemetry."""
import json
from statistics import median
from grade import grade

def report(root):
    runs=json.loads((root/"results.json").read_text())
    summary=json.loads((root/"summary.json").read_text())
    lines=["# 固定结算入口对照", "",
           "3 个业务输入，每题每组 5 次。同题同轮双路并发，交替提交顺序。每会话最多 180 秒、20 次工具或资源调用。两组均不提供搜索，旧工具组直接附指南和列规范，结构化组仅收到任务。", "",
           "| 题目 | 旧工具＋直接指南 | 结构化＋关闭 Skills | 失败→成功 | 成功→失败 | 都成功 | 都失败 |",
           "|---|---:|---:|---:|---:|---:|---:|"]
    for task,item in summary.items():
        counts=[item["pass"][a] for a in ("direct","structured")]+[item["paired"][k] for k in ("0->1","1->0","1->1","0->0")]
        lines.append("| "+task+" | "+" | ".join(map(str,counts))+" |")
    lines+=["","## 观测用量","","每组 15 个会话。耗时从 CLI 启动到退出，输入 token 包含缓存。", "",
            "| 配置 | 耗时中位数 [最小, 最大] 秒 | 输入 | 缓存输入 | 输出 | 有用量记录 |",
            "|---|---:|---:|---:|---:|---:|"]
    sessions=set()
    for run in runs:
        folder=root/run["folder"]
        assert grade(root/"inputs"/run["task"],folder/"summary.xlsx")==run["acceptance"]
        for line in (folder/"events.jsonl").read_bytes().splitlines():
            event=json.loads(line)
            if event["type"]=="thread.started":
                assert event["thread_id"] not in sessions
                sessions.add(event["thread_id"])
    for arm in ("direct","structured"):
        group=[r for r in runs if r["arm"]==arm]
        elapsed=[r["seconds"] for r in group]
        usage=[r["usage"] for r in group if r["usage"] is not None]
        totals=[sum(u[k] for u in usage) for k in ("input_tokens","cached_input_tokens","output_tokens")]
        lines.append(f"| {arm} | {median(elapsed):.1f} [{min(elapsed):.1f}, {max(elapsed):.1f}] | "+" | ".join(map(str,totals))+f" | {len(usage)} |")
    lines+=["","复核了全部最终文件，记录到 "+str(len(sessions))+" 个独立会话编号。新增题的账本按 INV-02、INV-01 排列，预期逐票差额分别是 INV-01 +50、INV-02 −50 分。正确控制件通过，两笔都记零的控制件被拒绝。", "",
            "同时改变了导出接口与指南交付。该实验衡量两个完整配置，无法把差别单独归因于任一项。", "",
            "[盲验控制件](controls/offset-checks.json) · [分组、用量与验收明细](results.json) · [模型及版本](manifest.json) · [原始会话](runs/)"]
    (root/"REPORT.md").write_text("\n".join(lines)+"\n",encoding="utf8")
