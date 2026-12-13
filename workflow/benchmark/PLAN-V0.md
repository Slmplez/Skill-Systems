# 从原始任务检索 Skill 与校验执行顺序

`plan` 把用户原始任务和宿主可用操作交给独立的分析回合。分析回合产生搜索词和用户明示的执行顺序。当用户要求一项工作先于另一项工作时，保存原文片段和前后操作。审阅计划的模型接收真实 MCP 候选和这些顺序约束。模型给出所选 URI、步骤依赖和加载条件。

`run` 在打开 MCP 连接、创建步骤库或启动后台任务之前，校验审阅计划的依赖图是否满足顺序约束，传递依赖也有效。顺序记录按原始任务 SHA-256 绑定，新计划另存顺序记录摘要。历史计划首次用新执行器回放时，由独立回合按原始任务恢复顺序记录。原始文本的逐字证据由代码检查，模型对自然语言约束的解释仍需要回归用例覆盖。无顺序约束的独立步骤可照常并行。

## 实验设计和结果

使用原 benchmark 的七条任务，各重复两次。两组固定同一双语索引、MCP `2026-07-28`、Codex CLI `0.166.0`、模型 `gpt-6.2-sol`、候选上限和执行器。每对任务使用同一份请求分析与顺序记录。预写查询组忽略该分析的查询词，只使用历史固定查询。自动查询组使用模型从原始任务生成的查询。两个计划回合独立调用模型。共 14 次共享分析、28 份执行计划。

| 指标 | 预写查询 | 模型生成查询 |
|---|---:|---:|
| 必要 Skill 出现在任一查询的前五 | 22/22 | 22/22 |
| 中文任务的必要 Skill 出现在任一前五 | 10/10 | 10/10 |
| 正例全部实际读对 | 11/12 | 10/12 |
| 有意无匹配时误选 | 0/2 | 0/2 |
| 汇合与按产物分支 | 4/4 | 4/4 |
| 用户明确要求的串行顺序 | 2/2 | 2/2 |
| 独立仓库步骤实际重叠，汇合通过 | 2/2 | 2/2 |
| 异步中断恢复 | 1/2 | 0/2 |
| 正例最终通过 | 11/12 | 10/12 |
| 平均查询数 | 1.86 | 2.00 |
| 平均输入 token，含共享分析 | 52,859 | 52,884 |
| 平均总时间，含共享分析 | 19.73 秒 | 19.71 秒 |

必要 Skill 的覆盖按每个任务的所有查询结果取并集，与原 benchmark 按单查询计的 Recall@5 分母不同。成本为每组按任务计的实测均值，包含相同的分析回合以及独立规划与执行。三个规划失败未进入后台作业恢复，恢复率以两条原定异步运行作分母。对照、实际查询和逐次结果（本地归档 `results/benchmark-auto-v0/auto-summary.json`）

## 三条可以重放的证据

- **旧计划在执行前被拦截。** 使用历史计划原始字节，测试步骤的 `after` 为空。新执行器独立找出「先核对依赖清单和锁文件，再运行现有的 Node 回归测试」，返回 `USER_ORDER_VIOLATION`。没有调度波次、Skill 读取、步骤库或测试作业。拦截凭证（本地归档 `results/benchmark-auto-v0/guard-proof.json`）
- **允许并行的仓库任务真实重叠。** 第一轮自动查询同时启动依赖检查和 Node 测试。两步运行区间重叠 47 毫秒，随后按已提交产物生成发布就绪报告。两组各两次的四个运行区间均有重叠。实际步骤时间和提交记录（本地归档 `results/benchmark-auto-v0/runs/1/release-clean/generated/execute.jsonl`） · 仓库交付（本地归档 `results/benchmark-auto-v0/runs/1/release-clean/generated/readiness.json`）
- **自动查询没有新增检索漏项，新增的交付差异出在异步规划。** 第一轮自动查询明明找到了测试 Skill，规划模型仍认为还缺一个等待结果的能力。第二轮两组都添加了仓库任务用不上的状态摘要步骤，被执行范围检查拦下。错误的放弃理由（本地归档 `results/benchmark-auto-v0/runs/1/async-restart/generated/plan.json`） · 不必要的额外步骤（本地归档 `results/benchmark-auto-v0/runs/2/async-restart/generated/plan.json`）

### 异步定向复测

对上述三个失败计划固定原任务、候选和顺序，只改变规划器是否收到一句关于异步生命周期的说明。说明明确了宿主会等待后台任务结束，并提交工具签名里声明的产物。只安排所需的测试步骤，从 **0/3 变为 2/3**。两次修复均来自自动查询组，另一次预写查询仍添加了多余步骤。原对照数字保留，定向复测属于单独实验。逐次诊断（本地归档 `results/benchmark-auto-v0/async-diagnostic.json`）

将两个修复计划交给同一个 `run` 后，**1/2 完成后台恢复，1/2 在启动前被顺序校验拦截**。第二轮的原始分析把「作业结束后返回已记录结果」错误地解释为还要执行 `summarizeStatus`。即使修复后的计划只安排了正确的测试步骤，独立记录中仍然包含这条额外边。建议在工具契约中声明异步步骤何时完成及会返回的产物，并为约束提取器增加「等待并返回同一作业结果」的负例。执行复测（本地归档 `results/benchmark-auto-v0/async-replay-proof.json`） · 第二轮的原始约束（本地归档 `results/benchmark-auto-v0/runs/2/async-restart/generated/request-order.json`）

## 命令

从仓库根目录运行，使用新输出目录跑新的对照。先准备现有 benchmark 的固定语料，详见[基准复现](README.md#命令)。以下命令会产生真实 Codex 模型调用。

```powershell
npm test
npm run benchmark:corpus -- results/auto-repro
npm run benchmark:plan -- results/auto-repro 2 auto
npm run benchmark:run -- results/auto-repro
npm run benchmark:compare -- results/auto-repro
npm run benchmark:guard -- results/auto-repro
node workflow/benchmark/async-diagnostic.mjs results/auto-repro
node workflow/benchmark/async-diagnostic.mjs results/auto-repro replay
```
