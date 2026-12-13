# Doge Code Dreaming、Claude Memory 和 Skill 自进化

2026-11-27。Doge Code 固定在 [`2086e17ec5b05c7c2327ad55f9e18668e742a031`](https://github.com/HELPMEEADICE/doge-code/tree/2086e17ec5b05c7c2327ad55f9e18668e742a031)。这里的 A 公司按 Anthropic 理解。Doge Code 的结论来自该 fork 的源码、无额外标志的 Bun 原语探针及对本项目回归测试的复跑。Anthropic 产品行为以官方文档为准。

**建议把三者放进同一个反馈闭环，给记忆和 Skill 不同的写入边界。** Doge Code 提供了一种低成本收集与整理经验的方式。Anthropic Managed Agents Dreams 提供了独立候选存储及后续挂载的发布方式。Skill Systems 已有把候选 Skill 绑定到证据、跑独立验收并以版本发布的原型。三者组合后的最小闭环是「收集观察 → 后台归并 → 按证据路由 → 有范围地采用」。

## Doge Code 的两条链路

### Dreaming 整理跨会话记忆

```text
REPL 启动 → BackgroundHousekeeping 初始化 → 主线程回合结束
   → 开关和模式 → 时间阈值 → 会话数阈值 → 文件锁
   → 后台 fork → 搜历史、纠正和合并主题 → 写本地记忆 → 回显
```

| 环节 | 该提交中可见的行为 |
|---|---|
| 注册与触发 | 后台初始化注册 `initAutoDream`，主线程 Stop Hook 异步调用 `executeAutoDream`。Bare 模式、子 Agent、远程模式、Kairos 模式或关闭 Auto Memory 时跳过。显式设置 `autoDreamEnabled` 优先于远程功能配置。 |
| 档位与范围 | 默认距离上次整理至少 **24 小时**，且当前工作目录对应的转录索引中至少 **5 个**其他会话在上次之后被触碰。扫描节流 **10 分钟**。凭时间和条数过滤，具体整理内容由模型读取文件判断。 |
| 输入 | 现有 `MEMORY.md`、主题笔记、存在时的日记或会话摘要，以及按需检索的历史 JSONL 会话，运行时向后台 Agent 提供近期会话 ID。 |
| 执行权限 | `runForkedAgent` 复用父会话上下文和工具集。回调允许 `Read`、`Grep` 和 `Glob`，Shell 必须通过只读判定，`Edit` 和 `Write` 在该回调中只放行记忆目录。读取规则本身未把这些读工具限定在会话和记忆目录。 |
| 写入 | 后台 Agent 就地合并主题文件、纠正过期事实、规范化相对日期、整理短索引。源码为 `MEMORY.md` 界定 200 行和 25,000 字节的预算。可选的相关主题预取另有功能开关与读取预算。 |
| 失败与竞争 | `.consolidate-lock` 同时存 PID，并用文件 mtime 记上次触发。并发认领由普通写入和回读确认组成，存在竞争窗口。取消或 fork 报错时尝试回拨 mtime，已写进记忆目录的内容没有按事务恢复。进程硬退出留下 mtime，下一次会先过时间门槛。 |

[回合入口](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/query/stopHooks.ts#L133) · [初始化](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/utils/backgroundHousekeeping.ts#L31) · [任务触发、权限与进度](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/services/autoDream/autoDream.ts#L95) · [整理提示](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/services/autoDream/consolidationPrompt.ts#L10) · [文件锁](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/services/autoDream/consolidationLock.ts#L29) · [权限回调](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/services/extractMemories/extractMemories.ts#L171)

源码另有逐回合的 `extractMemories` 路径，作为主 Agent 写入记忆的补充。它跟踪上次处理的消息位置，看到主 Agent 已写记忆时跳过区间。它受编译标志和运行时开关控制。无显式标志的本地 Bun 探针中，`EXTRACT_MEMORIES`、`SKILL_IMPROVEMENT` 和 `KAIROS` 均为 `false`。手动 `/dream` 的捆绑 Skill 注册在该提交中是空函数。Auto Dream 的本地回合入口存在，实际触发取决于设置、功能配置和会话条件，若无已启用的运行配置，仅凭源码无法证明它触发过。[逐回合提取](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/services/extractMemories/extractMemories.ts#L296) · [运行时开关](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/services/autoDream/config.ts#L13) · [手动注册](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/skills/bundled/dream.ts#L1) · [启动命令](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/package.json#L16)

### Skill Improvement 捕捉对现有流程的纠正

这是另一个 Hook。主 REPL 已调用项目级 Skill 后，每积累 **5 条用户消息**做一次增量分析，从用户偏好、纠正和重复流程改动中生成 `section / change / reason`。提案阶段没有工具。UI 分支支持同意或关闭。确认后，由侧路模型重写整份 `SKILL.md`，再直接写回项目的 `.claude/skills/<name>/SKILL.md`。要求保留 frontmatter 的规则来自提示文字。该写回路径中，源码显示的动作是解析输出标签再写文件，测试、版本发布和回滚可由外层另行提供。该提交的 REPL 界面还有固定为假的内部构建判断，因此这个流程适合作为源码设计参考。[建议提取与写回](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/utils/hooks/skillImprovement.ts#L58) · [确认回调](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/hooks/useSkillImprovementSurvey.ts#L56) · [当前 UI 条件](https://github.com/HELPMEEADICE/doge-code/blob/2086e17ec5b05c7c2327ad55f9e18668e742a031/src/screens/REPL.tsx#L4956)

## 横向比较

| 系统 | 处理什么 | 怎么启动与读取 | 写到哪里，如何生效 |
|---|---|---|---|
| Doge Auto Dream | 本地项目知识、历史经验和失效事实 | 回合结束检查门槛。读本地笔记，按需查历史转录 | 原记忆文件就地更新；下一次加载短索引和所需主题 |
| Claude Code Auto Memory | 个人偏好、纠正、项目背景与经验 | 会话中积累，按仓库保存在本机。启动加载 `MEMORY.md` 的前 200 行或 25 KB，主题按需读 | 本地笔记可由用户或 Claude 调整，用 `/memory` 审阅 |
| Anthropic Managed Agents Dreams | 既有记忆库中的重复、矛盾和遗漏 | 显式发起后台作业，输入记忆库及 **1–100 个历史会话**，可按作业 ID 查状态 | 生成另一个记忆库。审阅后挂载至未来会话，原输入不变。失败或取消可留下部分输出供查看 |
| Doge Skill Improvement | 对某次已调用 Skill 的用户反馈 | 按用户消息批量检测，交互确认 | 确认后整文件改写项目 Skill。当前快照受构建功能开关和 UI 条件约束 |
| Skill Systems 自进化 | 检索、选择、规划、执行与业务验收中的可复现失败 | 目前由后台命令从指定的真实运行证据启动，对候选和父版本做留出评估 | 提案和结果都持久化，独立验收合格且显式批准后才切换发布指针，可回滚 |

[Claude Code Auto Memory](https://code.claude.com/docs/en/memory#auto-memory) · [Managed Agents Dreams](https://platform.claude.com/docs/en/managed-agents/dreams) · [Anthropic 的记忆分层研究](https://www.anthropic.com/research/components-of-agent-memory) · [Skill Systems 复盘](README.md)

Anthropic 的 Cookbook 还展示了按会话并行分析、最后统一整理的动态工作流。这适合参考批处理结构。该示例的夜间脚本原地更新同一记忆库，而 Managed Dreams API 的产品流程生成单独的库，适合先审阅再挂载。[动态工作流 Cookbook](https://platform.claude.com/cookbook/managed-agents-cma-dreaming-with-a-dynamic-workflow)

## 对 Skill Systems 的设计取舍

```mermaid
flowchart TD
    R[任务完成或失败] --> E[记录用户纠正与可回放运行证据]
    E --> D[后台归并，按作用范围与成因判断]
    D -->|偏好和项目事实| M[生成有来源和适用范围的记忆]
    D -->|可复现的 Skill 缺陷| S[生成基于父版本的 Skill 补丁]
    D -->|排序、顺序或执行故障| F[转成对应模块的回归用例]
    M --> C[后续会话按需读取]
    S --> B[独立验收与审阅]
    B --> P[发布新目录版本或保留当前版本]
```

1. **收集 Doge 擅长的及时反馈。** Skill 使用结束后收集明确纠正、已验证成功和失败的交付，默认只保留证据引用、作用范围、Skill URI 和实际读取的版本摘要。按需取经过授权的原文。用户关于语气、个人偏好的反馈首先沉淀到个人或项目记忆。跨会话归并去重后，再决定是否值得进入共享 Skill。
2. **采用 Anthropic 的候选隔离。** 后台作业固定输入批次和父版本，不覆盖当前目录。我们的 SQLite 版本库已有候选、验收、父版本冲突检查和显式批准发布。下一步若引入自动触发，使用已完成运行的持久游标和作业租约分别处理成功进度与并发认领。只根据日志条数和静默间隔决定何时复盘，发布门单独判定何时生效。
3. **Skill 输入来自真实执行证据。** 先分清错误环节再生成受控补丁。候选版本至少验证真实读取、独立交付、相邻任务和无匹配任务。涉及权限或工具动作的变化进入不同审阅范围。当前原型只支持 PDF 描述候选，记忆存储、按会话自动提取和广泛改写 Skill 都属于方案层。
4. **用现有反例做首批路由验收。** 一次 PDF 描述改动把实际正确读取从 **3/4** 提升到 **4/4**，但完整交付只有 **2/4**，发布被拒。误选结算 Skill 导致空明细的案例属于选择或校验，原脚本重放已在修订号 0 拦截。后台测试完成后返回同一产物被误提取成额外摘要步骤，应该进入计划和工具契约的回归集。三个案例分别验证版本发布门、提交校验和编排缺陷归类。发布判定（本地归档 `results/dream/store-status.json`） · 空产物回放（本地归档 `results/live-fix/guard-replay.json`） · 异步顺序误判（本地归档 `results/benchmark-auto-v0/async-replay-proof.json`）

复跑 `node --test workflow/dream/store.test.mjs` 已通过，覆盖持久候选、拒绝发布、版本切换和回滚。首发产品上仍由你决定是否允许私人记忆自动生效、谁可批准团队 Skill 发布，以及哪些运行证据可供后台访问。
