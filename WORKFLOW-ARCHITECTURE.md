# 跨 skill 动态编排

后续实现已完成受控宿主的跨 skill 分支、指南改名、版本固定和进程恢复实验。[Arena 实现与验收记录](workflow/ARENA.md)

**决策：第一版由宿主持有运行，Hub 发布 skill，Code Mode 按段执行。** 一个步骤产出的事实可以引出新的能力需求。下一步的 skill 在这个需求出现后才绑定。这里的“宿主”指能调用模型、接收工具结果并推进下一回合的进程。本文是实现契约，现有原型已跑通的范围见[实验报告](README.md)。

## 两种形状

| 问题 | A · 宿主持有运行 | B · Hub 托管运行 |
|---|---|---|
| 调用面 | 用户发起任务，宿主适配器调用 `start(request, inputs)` 和 `advance(runId)`。Hub 继续发布搜索与资源。 | Hub 增加自定义 MCP 工具 `start_workflow(goal, inputRefs)`、`advance_workflow(runId, revision, decision)`，返回等待决策、等待执行或完成。 |
| 状态所有者 | 本地协调器写步骤日志，运行记录引用本地产物。模型和执行器只提出决策或输出。 | 服务端协调器写步骤日志，产物上传至服务可访问的存储。外部 Agent 负责对等待项作答。 |
| 恢复点 | 同一宿主读取已提交步骤，重建模型上下文。 | 具备该运行访问权的另一个宿主也可以接力，需要定义跨客户端身份、授权和产物传输。 |
| 接入成本 | 需要可逐回合驱动的 Agent 适配器；可直接复用现有 Hub 协议。 | 可向只支持 MCP 工具的宿主暴露工作流，但需要新增协议表面、执行服务和数据生命周期。 |

目前的需求是一次本地任务内串联多个 skill。A 将模型决策、运行身份和本地文件放在同一宿主边界，Hub 无需理解发票或步骤状态。若首发要求多台机器接续同一任务，重新评估 B。

## 现有代码接在哪里

- [hub.mjs](hub.mjs) 持有目录、清单和检索索引。[serve.mjs](serve.mjs) 将快照暴露为 MCP HTTP 服务，URL 中的 run 字段用于实验日志。该日志不是可恢复的运行记录。
- [probe.mjs](probe.mjs) 展示如何用固定 0728 的客户端获取清单、验证正文和附件。宿主在 `skills-client` 模块内复用这条路径。候选 URI 与已成功读取的指南是两种不同的状态。
- [host.py](host.py) 从临时目录启动一次性 Codex 会话，并关闭 shell。保留作原生宿主对照。新的宿主适配器必须能把选中的指南送给一个模型回合，接收代码段，再把执行结果交给下一回合。
- [verify.mjs](verify.mjs) 已覆盖源内文件变化和旧清单拒读。新增编排验收需要打开产物检查内容，并在提交边界中断进程。

## 模块与最小接口

| 模块 | 唯一拥有的状态 | 给调用者的能力 |
|---|---|---|
| hub | 当前可发现的 skill 及文件清单 | 查候选、取条目、读文件，保持现有 MCP 0728 接口 |
| host/skills-client | MCP 连接和文件校验过程 | 按目标检索，由 Agent 选择，加载已验证指南；返回无匹配或受阻原因 |
| host/run | 用户目标、当前需求、步骤 ID、版本号、已绑定指南、执行尝试和已发布的产物引用 | 开始或推进运行；这是唯一能发布步骤结果的模块 |
| host/artifacts | 输入、暂存文件和不可变产物的字节 | 按授权引用打开文件、暂存输出、校验摘要。引用的可见性由 run 提交控制 |
| host/executor | 单次代码段的临时环境 | 读取指定输入，调用授权能力，产生暂存输出与下一步意图 |

以下是宿主内部 TypeScript 契约草图。传输层仍使用既有 MCP 方法。

```ts
type ArtifactRef = { id: string; mediaType: string; sha256: string };
type FilePin = { uri: string; sha256: string };
type Guide = { serverId: string; entryUri: string; filesRead: FilePin[] };
type Need = { goal: string; inputs: ArtifactRef[]; expected: string[] };
type Resolution = { kind: "selected"; guide: Guide }
                | { kind: "noMatch" } | { kind: "unavailable"; reason: string };

type StepResult =
  | { kind: "need"; next: Need }
  | { kind: "done"; deliverables: ArtifactRef[] };
type BoundStep = { runId: string; stepId: string; guide: Guide;
                   inputs: ArtifactRef[]; code: string; expected: string[] };
type Staged = { outputs: ArtifactRef[]; result: StepResult };

interface SkillsClientPort { resolve(need: Need): Promise<Resolution> }
interface Executor { execute(step: BoundStep): Promise<Staged> }
interface RunStore {
  commit(runId: string, revision: number, stepId: string,
         staged: Staged): Promise<StepResult>;
}
```

一次 `advance` 消费当前需求。适配器把用户目标、已有产物摘要、已读取的 skill 正文和需要的附件交给模型。协调器先持久化选定的指南版本、代码和输入引用，再调用执行器。附件按使用时机加入版本记录。读取失败要区分“查无此项”和“服务不可用”，后者可重试；缺少必要能力时返回当前需求、已有产物和停止原因。

代码段只能引用已授权输入和本段创建的暂存输出。执行结束后，宿主按约定的输出类型、摘要及业务校验器检查产物，再把产物引用、直接输入、所用指南和 `need | done` 一次提交。累计工作簿等已产生的交付物保存在 run 中，下一步只接收需要的输入。恢复靠已提交数据与下一项目标，不保存 JS 栈、局部变量或 Promise。

**重试语义。** 已提交的同一 stepId 重试时返回原提交结果，内容冲突则报错。两个不同步骤争抢同一 revision 时只有一个可以推进。代码段在提交前崩溃，可用已记录的输入、程序和指南重跑，只会产生不可见的暂存输出。原指南或附件已变更时使用已验证的缓存字节，缓存缺失则要求重新绑定并记录版本变化。首版只承诺对本地文件产物去重；外部写操作需要工具自身的幂等键或人工核对后恢复。

## 用发票分支验证“动态”

以发票 PDF 和用于核对的账目作为初始输入，给两次运行同一句用户指令：“生成核对汇总表，有差异时附说明函。”两组输入仅一笔金额不同。

1. 提取步骤产出结构化明细，每行带原 PDF 摘要、页码和金额。其后续需求为“与账目核对并生成工作簿”，携带明细和账目引用。模型此时发现表格 skill。
2. 核对步骤用最小货币单位的整数计算差额，产出工作簿和差异行。零行提交 `done([工作簿])`；非零提交 `need(起草差异说明函, [差异行], [文档])`。分支依据来自已生成的数据。此处的 skill 名称、URI 和候选顺序均由运行时决定。
3. 非零分支在差异提交后搜索文档能力并读取指南。说明函从差异行取金额与来源页码；最终交付先前的工作簿和本步的说明函。

| 反例或干预 | 可独立检查的通过条件 |
|---|---|
| 账目一致 / 错一笔 | 两份工作簿的数值均正确；只有错账运行请求文档能力、读相应指南并生成说明函；函中金额与页码能追到输入 PDF |
| 重命名文档 skill 并更新索引 | 原 URI 不再可用，模型以任务检索到新 URI；结果仍通过同一产物校验 |
| 文档 skill 不可用 | 错账运行保留已完成工作簿与差异行，记录未满足的需求；不会报告已生成说明函 |
| 暂存后崩溃 / 提交后丢失响应 | 恢复后只发布一组产物；已提交的核对步骤不重复执行 |
| skill 在断点期间发生更新 | 能指出恢复实际使用的摘要；不会把旧正文与新附件拼作同一版本 |

**实现顺序。** 先用一个受控宿主适配器跑两条分支、重命名和崩溃用例，验证状态契约。再在同一模型、宿主、语料和输入上比较逐工具调用与代码分段执行。前者和后者使用相同的业务校验器；分别记录正确交付率、实际 skill 读取顺序、模型回合、累计输入 token、产物传递字节和端到端时延。原型已有的 5/6 只计正确正文读取。这里的成功要同时满足工作簿正确、条件分支正确、说明函可追源。

**设计复核。** 两份独立评审均选 A。采用其中一份的既有宿主接口核查，以及另一份对“暂存输出、业务校验、原子提交”的拆分。两种形状都能表达动态分支；B 的优势集中在跨宿主接力。当前工具没有配置所列的 Claude/Grok 评审模型，因此使用同模型独立评审，跨厂商复核未执行。上述分支和恢复条件是实施验收项，尚无工作流运行结果。
