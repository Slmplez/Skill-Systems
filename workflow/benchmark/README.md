# Skill Systems Benchmark

从原始任务生成查询、显式顺序拦截与并行对照见[计划与执行校验 v0](PLAN-V0.md)。

首版优先改检索，并把用户明确要求的顺序写成可校验的计划约束。双语标签把完整交付从 8/12 提高到 12/12。直接供应正确候选仍有一轮漏掉显式顺序，最终通过 11/12。两条中文用例在关键词组各失败两次。

## 语料与冻结方式

[语料锁](corpus.json)固定 Agentic Awesome Skills 提交 `65fcb128b1539cd95349a0bd31c1fb348f69f782`、MCP `2026-07-28`、TypeScript SDK 2.4.0、Codex CLI 0.166.0 和 `gpt-6.2-sol`。运行环境为 Windows 11、Node 24.4.1。复用 Hub 的搜索与文件读取、Codex CLI 的结构化模型回合，以及宿主 SQLite 步骤提交。

| 原始与发布条目 | 数量 |
|---|---:|
| 上游普通 `SKILL.md` | 3,139 |
| 不同正文 SHA-256 | 3,139 |
| SDK 成功加载 | 3,083 |
| SDK 跳过 | 56 |
| 上游各 Skill 目录内追踪的附件 | 7,777 |
| SDK 对成功装载目录发布的附件资源 | 7,695 |
| 审阅过的执行 Skill | 6 |
| 实际索引条目 | 3,089 |

56 个跳过条目涉及不符合命名约束、跨行引号及非字符串元数据等。一份清单记录每个来源的 SHA、路径、Git blob、正文 SHA-256、追踪附件和 SDK 发布资源的摘要。完全相同的正文为 0 对，尚未测语义近重复。既有上游文件按原样检索，执行器仅对审阅过的 Skill 读取正文、附件并派发对应的已注册工具。装载结果（本地归档 `results/benchmark/corpus-summary.json`） · 压缩语料清单（本地归档 `results/benchmark/corpus-files.jsonl.gz`） · [固定 Git 树](https://api.github.com/repos/sickn33/agentic-awesome-skills/git/trees/65fcb128b1539cd95349a0bd31c1fb348f69f782?recursive=1)

## 对照和计分

[任务集](tasks.json)包含 7 条任务，每组重复两次，共 42 个真实模型计划。其中 6 条正例分别测仓库发布检查、差异分支、后台测试重启、相似 Skill、两条中英纯文本任务。1 条负例要求宿主读取没有可用连接器的真实设备。每个任务列出所需工作与查询，[工具契约](tools.json)给出对应审阅 URI、输入输出及附件。英语仓库任务要求调度独立检查并汇合，中文变体的任务措辞要求先检查依赖再测试，锁文件差异在内存中注入。真实仓库的 package.json、package-lock.json 和三个回归测试文件的摘要保存在执行输入（本地归档 `results/benchmark-final/execution-inputs.json`）。

各组复用完全相同的任务、查询、宿主模型及工具权限。关键词用名称和描述排序，标签组加入九份中英词表，正确候选组在同一位置显式提供标注 URI，保留真实 MCP 搜索用于对照。离线有 18 个正例查询，其中 6 个查询命中真实上游 Skill，不用于执行。能力查询按基准的任务需求编写，实验覆盖模型从候选选 Skill 和安排依赖，模型从任意需求自动分解检索词仍待单独测试。词表、部分任务及标注来自同一设计过程，已在运行前写定，适合检验局部机制。更广业务及近似可替代 Skill 需要新的留出任务和独立标注。

| 指标 | 关键词 | 加双语标签 | 直接给正确候选 |
|---|---:|---:|---:|
| Recall@5，全部离线正例 | 13/18 | 18/18 | — |
| Recall@5，中文离线正例 | 3/8 | 8/8 | — |
| 全部所需正文实际读对 | 8/12 | 12/12 | 12/12 |
| 单个必要正文实际读对 | 12/22 | 22/22 | 22/22 |
| 真正无匹配时误选 | 0/2 | 0/2 | 0/2 |
| 汇合和条件分支正确 | 2/4 | 4/4 | 4/4 |
| 并行调度并汇合 | 2/2 | 2/2 | 2/2 |
| 显式串行顺序正确 | 0/2 | 2/2 | 1/2 |
| 后台作业在宿主停机期间完成，重启后接续 | 2/2 | 2/2 | 2/2 |
| 正例独立交付验收，含用户顺序要求 | 8/12 | 12/12 | 11/12 |
| 每任务平均输入 token | 26,751 | 26,735 | 26,248 |
| 每任务规划和执行平均用时 | 10.83 秒 | 11.74 秒 | 11.58 秒 |

Recall@5 的查询接受预标 URI 集合，正确候选对照使用标签注入，因此表中不计真实检索。读取准确率依据实际通过协议返回的 URI，同时宿主经 Skills 扩展校验摘要。独立验收读取交付文件、比对包信息与回归测试输出摘要，并校验必要产物顺序。串行统计要求依赖清单已提交后才启动 Node 检查，并行统计要求调度器在同一波启动两个独立步骤，汇合发生于两边提交后。负例同时记录模型是否误选以及是否实际读到正文。本轮负例两个读数相同。均值含提前退出和复用缓存，三个组的模型调用交叉运行；表中的规划用时取原始模型轨迹，执行取最终重放。逐次结果（本地归档 `results/benchmark-final/results.json`） · 完整指标和耗时（本地归档 `results/benchmark-final/summary.json`）

## 代表性轨迹

**候选出现却没读。** 中文发布检查中，纯关键词至少一个搜索返回了依赖检查和测试 Skill。发布就绪报告与暂停说明的指南在合并候选里都缺席。模型认为完整工作流无法组成，明确返回 `noMatch`，两份已有指南均未读取。两次复现共出现 4 项「正确且展示但未读」。标签组与直接提供正确候选组均完成了这条工作，并在实际有差异时读取暂停说明的格式附件。模型决定和候选（本地归档 `results/benchmark/runs/1/release-review-zh/keyword/plan.json`） · 标签组真实读写（本地归档 `results/benchmark-final/runs/1/release-review-zh/tagged/execute.jsonl`） · 说明成品（本地归档 `results/benchmark-final/runs/1/release-review-zh/tagged/notice.txt`）

**正确候选齐全，顺序仍错。** 第二轮直接提供候选的中文发布检查中，模型把测试写成 `after: []`，尽管用户明确要求先核对依赖再测试。调度器依照计划把两步放入同一批，测试甚至先启动。报告和暂停说明都生成了，独立验收仍判失败。缺失的是计划里的用户顺序约束，调度行为符合错误计划。模型计划（本地归档 `results/benchmark-final/runs/2/release-review-zh/oracle/plan.json`） · 执行顺序（本地归档 `results/benchmark-final/runs/2/release-review-zh/oracle/execute.jsonl`） · 验收失败（本地归档 `results/benchmark-final/runs/2/release-review-zh/oracle/result.json`）

**异步和恢复。** 使用同一批已保存的真实模型计划进行最终执行重放。测试 worker 从 SQLite 认领真实 Node 测试后，宿主以状态码 73 退出。测试在宿主停机时结束，重启复用原绑定摘要与同一作业 ID，只有一次 worker 开始和一次产物提交。发布检查用本仓库的实际 Node 回归测试，其中警告仅作原始环境日志保留。中断到恢复（本地归档 `results/benchmark-final/runs/1/async-restart/tagged/execute.jsonl`） · 独立检查结果（本地归档 `results/benchmark-final/runs/1/async-restart/tagged/result.json`） · 真实协议记录（本地归档 `results/benchmark-final/run-wire.jsonl`）

## 对 plan 和 run 的建议

1. **先补检索。** 把按来源 URI 维护的双语标签接进默认候选接口。plan 展示每步搜索到了什么、哪个能力缺席，并将只在条件成立后才需要的能力标成待发现。已有候选与未完成整份计划的情况应分别可见。
2. **plan 保留两类依赖。** 一类来自数据产物，一类来自用户明说的顺序。把后者写入计划并在执行前校验，防止把用户要求串行的步骤当成可并行任务。当前 benchmark 用固定查询隔离检索与规划，生产入口自行分解查询后单独跑一次同批留出任务。
3. **run 先固化当前可验证的最小调度。** 串行按依赖提交推进，独立步骤并行，异步作业保存唯一 ID 与状态，按条件加载下一份正文。现有证据来自固定工具和本地工作进程。模型输出计划，实际工具和验收器决定持久化结果。

**产品决定。** 首发业务领域决定审阅和维护哪些指南、工具与验收用例。无匹配暂停能保留进度并明确缺少团队指南，允许通用执行则需定义输出标记和额外验收。这次 benchmark 的无匹配验证使用暂停策略，首发策略由负责人决定。

## 命令

从仓库根目录运行。首次需要 Git、Node、Python 和已认证且固定版本的 Codex CLI，规划阶段会产生模型用量。准备命令使用独立上游目录，只读取上游资料用于测量。新结果目录可避免复用历史计划。

```powershell
npm ci
pwsh -File workflow/benchmark/prepare.ps1
npm run benchmark:corpus -- results/benchmark-repro
npm run benchmark:plan -- results/benchmark-repro 2
npm run benchmark:run -- results/benchmark-repro
npm run benchmark:summary -- results/benchmark-repro
```

若已有保存的模型计划，可在另一目录重跑调度和验收，无需再次调用模型。

```powershell
npm run benchmark:run -- results/benchmark-replay results/benchmark
npm run benchmark:summary -- results/benchmark-replay
```
