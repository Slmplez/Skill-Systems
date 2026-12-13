# 真实 Agent 驱动的跨 skill 工作流

2026-12-12 起，默认选择器依据当前步骤和每份指南声明的能力选择候选。尚未触发的后续交付要求不会进入本步选用条件。`--summary-only`、`--step-only` 和 `--capability-aware` 可分别复跑旧对照。见[五个真实选择案例](../../results/selection-20261212.json)和单次完整执行（本地归档 `results/hub-workflow-20261212/verified.json`）。

这个宿主用 Codex CLI 0.166.0、模型 `gpt-6.2-sol` 和 MCP `2026-07-28` 实际处理发票 PDF 与账目 JSON。它接收自然语言任务和两个输入文件，生成工作簿，并在账目有差异时生成 Word 说明函。当前适配器支持发票业务的四种逻辑产物。文件类型、工具签名和每个步骤的输入权限由宿主声明；检索词、选哪份指南、要不要读附件、工具参数和代码均由模型产生。

配对实验、失败回放和默认模式选择见[实测报告](RESULTS.md)。

## 一次有差异的运行

```mermaid
flowchart TD
  U["用户任务 + PDF + 账目"] --> N["模型声明当前目标、读取范围、预期产物"]
  N --> S["Hub 搜索 → 模型选择 URI 或放弃"]
  S --> G["SDK 获取清单、校验 SKILL.md 和选中的附件"]
  G --> P["SQLite 固定指南、附件，以及 Code Mode 的程序"]
  P --> T["逐工具：模型发出一个 read 或 emit，观察返回后继续"]
  P --> C["Code Mode：QuickJS 运行生成的代码，调用相同的 read 和 emit"]
  T --> K["SQLite 原子提交产物字节、摘要与修订号"]
  C --> K
  K --> F["宿主从已提交文件取得事实"]
  F --> D{"模型判断下个需求"}
  D -->|"差异清单有记录，尚无说明函"| S
  D -->|"尚待核对"| S
  D -->|"交付齐全"| E["交付工作簿及条件性说明函"]
```

两条执行支路每次选用一种。第一个步骤从 PDF 产生带完整摘要与一基页码的 `lines.json`；第二个读取该明细与原始账目，提交 `summary.xlsx` 和 `differences.json`。模型接着看到已提交的差异行数。若要写函，最后一步只接收差异清单。工作簿字节和整份 PDF 均无需再次进入模型回合。真实决定、工具输入输出及生成代码（本地归档 `results/live/code-delta/run/events.jsonl`） · 真实 MCP 请求及读取 URI（本地归档 `results/live/code-delta/run/wire.jsonl`）

## 四个接口

| 接口 | 输入 → 输出 | 状态、决定和恢复 |
|---|---|---|
| `decideNeed(task, view)` | 用户要求、可用文件名、产物契约、已提交 JSON 的行数 → `{goal,inputs,expected}` 或结束 | 模型提出目标。宿主从文件读取行数，检查输入存在、输出名可用。第一次决定与输入摘要写进 request.json；之后的路由按 revision 持久化在 SQLite 的 routes 表 |
| `ports.bind(need)` | 目标 → 搜索候选 → 选中 URI 或空选择 → 验证后的指南和附件 | Hub 拥有目录；模型选 URI，并从清单决定还要读哪些 Markdown。宿主只接受返回列表中的 URI，使用 SkillsClient 校验实际字节。无匹配时保留已提交产物与当前需求，恢复后可重新搜索。网络或校验错误单独报错 |
| `prepare / execute(binding, need, read)` | 指南、附件、工具签名及授权输入 → 程序或逐个工具动作 → 暂存产物 | Code Mode 在 bind 阶段让模型生成同步 JS 函数体，先把代码与指南版本保存，再交给 QuickJS。逐工具模式每个模型回合发出一个结构化调用，宿主校验并执行，结果作为下一回合的观察。逐工具步骤在提交前中断时会重新产生调用；两组对外可见的文件均在提交后发布 |
| `advance / routeAfterCommit` | 暂存字节、输入引用、已固定绑定 → 已提交文件、revision、待决策标记 | engine 以同一 SQLite 事务写入产物和步骤结束状态。下一次 advance 打开已提交视图后才让模型决定后继。并发返回的提议只有一个生效。重复旧 revision 不会推动后继。已固定的代码在进程恢复后复用，其运行环境从头创建 |

两种模式的 API 都为同步 `read(key)` 与 `emit(key,value)`。read 返回声明过的 PDF 文本页与摘要、账目或已提交 JSON。emit 只暂存本步骤获准的 JSON、XLSX 行数组及 DOCX 段落。宿主负责读写实际文档格式。在逐工具模式中，Codex 输出 JSON 工具动作，由本适配器派发；Code Mode 中，QuickJS 用同一权限检查函数派发。工具调用未经过 Codex 内置的文件编辑器。模型每次决策使用新的受限 Codex 会话，因此 CLI 的上下文开销会随模型回合数累积。[宿主与决策](host.mjs) · [模型调用](model.py) · [两种模式的文件能力](io.mjs) · [提交与恢复](../engine.mjs)

## 证据与实验边界

- 两组均从本地固定语料复制普通 `pdf`、`docx` 和 `canvas-design` 指南及原始附件，另有一份团队结算指南和列规范。团队指南是自然语言，列规范要求精确的 `matching_evidence_page` 表头。所用上游提交为 `e4bb5d960d87126ff3b3a8af1a104b7db67560ba`。[原始语料](https://github.com/anthropics/skills/tree/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills) · [团队指南](settlement/SKILL.md) · [附件](settlement/references/columns.md)
- 排名干预只在评测开关下生效。宿主记录搜索的原始顺序，将实际返回的 PDF 候选放在第二位，再由模型选取。生产入口默认使用原始排序。该实验验证模型能跳过首项，检索器自然产生第二名的频率需另测。
- 有差异组在第二步提交后撤下文档指南。一次空选择应产生 noMatch，恢复时将原指南以 quill 重新发布，仅改目录与 frontmatter 的 name。服务端口可随进程重启变化，固定前缀保证来自同一实验目录的 URI 保持一致。
- Code Mode 的差异组在生成第一个代码段且 SQLite 已固定它之后退出进程。验收检查恢复前后的程序摘要相同，恢复执行前没有新模型调用。最终验收器独立重读原 PDF 和账目，再打开 XLSX 和 DOCX 核对金额、表头、页码与源摘要。[实验驱动](experiment.mjs) · [独立验收](fixtures.mjs)
- `events.jsonl` 保存模型选择、代码或工具动作、必要的实际业务值、用量和提交引用；`wire.jsonl` 保存 MCP 方法、请求与成功读取的 URI；`verified.json` 保存独立验收结果。模型可访问的目录和写入权限是显式配置，此实验只使用合成发票。真实业务日志需要另定保留策略。

## 复现与使用

需要 Node 24.4.1、Python 3.11+、已认证的 Codex CLI 0.166.0 和 `gpt-6.2-sol` 访问权。文档库版本写在 `workflow/documents.py` 的脚本元数据中，可使用 uv；若本地已有这些库，设置 `WORKFLOW_PYTHON` 指向对应的 Python。公共语料的取得方式见[项目复现说明](../../README.md)。从项目根目录运行：

```powershell
npm ci
npm test
npm run workflow:live -- --task "核对发票与账目，生成团队结算工作簿；有差异时附 Word 说明函，列出差额、页码和来源摘要。" --pdf invoices.pdf --ledger ledger.json
```

默认执行模式为 tools，默认目录包含上文四份指南。可用 `--mode code` 强制代码执行，或用 `--mode auto --step-only` 复现按步骤选执行器的实验，`--catalog PATH` 使用现有目录，`--out PATH` 指定运行记录位置。ledger.json 为“发票号 → 整数分”的对象。重启时提供同一运行目录、任务和文件，宿主核验输入摘要后继续。运行到 done 后，同名交付文件出现在输出目录；若已有内容不同的文件则报错并保留原文件。业务用输出契约见 host.mjs，当前文件能力面向文本型发票 PDF。

在一个新的结果目录中运行完整实验：

```powershell
node workflow/live/experiment.mjs tools clean results/reproduction
node workflow/live/experiment.mjs code clean results/reproduction
node workflow/live/experiment.mjs tools delta results/reproduction
node workflow/live/experiment.mjs code delta results/reproduction
node workflow/live/single.mjs tools results/reproduction
node workflow/live/single.mjs code results/reproduction
node workflow/live/experiment.mjs auto delta results/reproduction --step-only
node workflow/live/guard-replay.mjs
```

`single.mjs` 只比较已绑定指南后的一次文件写入，打开 DOCX 核对唯一段落与用户给定内容逐字相同。完整实验每条主流程有多次真实模型调用，会产生实际用量。

## 需要产品决定的行为

| 决定 | 可选行为与实际影响 |
|---|---|
| 无匹配时怎么办 | 保留当前需求并暂停，可确保每份交付物都遵循已发布指南；允许通用执行能提高完成率，但应记录缺少团队指南，并重新验收。实验采用前者以检验撤下与恢复 |
| 哪些写入可自动执行 | 本次只允许向本地运行发布事先声明的文件。允许覆盖用户原文件、发送邮件或向外部系统写入，需要分别定义授权、撤销和去重。SQLite 的本地提交只保证本地文件发布语义 |
