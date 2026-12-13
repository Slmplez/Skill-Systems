# 三条经验的去向

研究版本以链接中的完整 Git SHA 固定。以下每行追一条链路，最后一列给出本项目的替换点。

| 项目 | 历史 → 写入 → 未来消费者 | 运行证据与复用选择 |
|---|---|---|
| Doge Code `2086e17` | 会话数、时间和设置满足时启动后台 fork。归并提示要求按需查历史 JSONL，将经验写入主题文件并修订短 `MEMORY.md`。下次启用自动记忆时加载索引，Agent 再选主题。[后台入口](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/services/autoDream/autoDream.ts#L222) · [归并提示](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/services/autoDream/consolidationPrompt.ts#L30) · [加载入口](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/utils/claudemd.ts#L982) | 实跑 Bun 默认构建标志探针，两个标志均为 false。后台 fork、写入与未来会话读取按源码确认。借短索引取代向复盘模型整段注入历史，在项目 SQLite 中存摘要和来源。 |
| Microsoft SkillOpt / Sleep `dc0b5e6` | 根据项目筛选 Codex 归档会话，把回放任务按稳定 ID 分配给提案与评估。Sleep 比较候选、暂存 `proposed_SKILL.md`，显式 adopt 写宿主目标路径，后续宿主才可加载。最终 test 比例默认是零，需显式留出。[提取](https://github.com/microsoft/SkillOpt/blob/dc0b5e654cafa1073a2819086151c1e0d13012f0/skillopt_sleep/harvest_codex.py#L227) · [划分](https://github.com/microsoft/SkillOpt/blob/dc0b5e654cafa1073a2819086151c1e0d13012f0/skillopt_sleep/mine.py#L275) · [回放循环](https://github.com/microsoft/SkillOpt/blob/dc0b5e654cafa1073a2819086151c1e0d13012f0/skillopt_sleep/cycle.py#L1043) · [暂存](https://github.com/microsoft/SkillOpt/blob/dc0b5e654cafa1073a2819086151c1e0d13012f0/skillopt_sleep/staging.py#L1131) · [采用](https://github.com/microsoft/SkillOpt/blob/dc0b5e654cafa1073a2819086151c1e0d13012f0/skillopt_sleep/staging.py#L3054) | 实跑上游 8 项测试，包括临时归档筛选、门槛接受／拒绝及实际写回，使用测试后端和种子。真实模型效果、本机宿主下次激活均未测。借固定的证据用途替代仅凭目录名区分提案素材和最终留出。 |
| sentient-agi/EvoSkill `36f6f04` | 从训练失败和已有反馈构造提案，子分支改写 `.claude/skills/<name>/SKILL.md`，验证分数用于维护候选集合。接受或拒绝理由写进 `.evoskill/feedback_history.md`，下一次生成提案时读回。成为后续迭代父版本由选择策略决定。[提案与文件修改](https://github.com/sentient-agi/EvoSkill/blob/36f6f04952293d7054145550c2b9f0b0411bff1c/src/loop/runner.py#L499) · [评估和记录](https://github.com/sentient-agi/EvoSkill/blob/36f6f04952293d7054145550c2b9f0b0411bff1c/src/loop/runner.py#L349) · [再次读取](https://github.com/sentient-agi/EvoSkill/blob/36f6f04952293d7054145550c2b9f0b0411bff1c/src/loop/helpers.py#L99) | 临时文件探针实跑写入、读回和构造下次提示，断言当前失败和被拒建议共同出现。生成、打分与选择父分支按源码确认。借用拒绝历史作为下次提案输入，替代当前 PDF 提案器只接收固定案例的输入设计；可直接读已有版本库的 review。 |

在各仓库固定提交的根目录可以分别检查 Doge 构建标志和 Sleep 的测试。

```powershell
bun -e "import {feature} from 'bun:bundle'; console.log(!!feature('EXTRACT_MEMORIES'), !!feature('KAIROS'))"
python -m unittest -v tests.test_harvest_codex_replay tests.test_sleep_engine.TestVerifierDiscipline tests.test_sleep_engine.TestFullCycleAndAdopt.test_cycle_stage_then_adopt_with_backup
```

EvoSkill 的局部探针在其固定提交的根目录运行。它直接执行两个上游源码模块，避开模型 SDK 初始化，仅为输入构造一个失败轨迹。

```powershell
@'
from pathlib import Path
import runpy, sys, tempfile, types
name = "src.harness.opencode.skill_utils"
leaf = types.ModuleType(name)
leaf.__dict__.update(runpy.run_path("src/harness/opencode/skill_utils.py"))
sys.modules[name] = leaf
api = runpy.run_path("src/loop/helpers.py")
with tempfile.TemporaryDirectory() as tmp:
    history = Path(tmp) / "feedback_history.md"
    api["append_feedback"](history, "iter-1", "embed headers", "held-out gate", outcome="discarded")
    trace = types.SimpleNamespace(summarize=lambda **_: "observed missing header")
    prompt = api["build_proposer_query"]([(trace, "A", "B", "format")],
        api["read_feedback_history"](history), project_root=tmp)
    assert all(s in prompt for s in ("DISCARDED", "embed headers", "observed missing header"))
'@ | uv run --no-project --with pyyaml python -
```
