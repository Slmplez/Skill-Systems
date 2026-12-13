# Skill Systems 经验基座

**决策。** 保留只读 Hub、执行宿主和本地离线复盘。项目索引只保存可查询的观察、适用主题和证据摘要。候选生成器按主题找记录，再打开原始证据。只有已发布的指南进入普通任务的发现路径。首版使用两个已审阅案例的确定性提取器，适合逐条解释归因。

```mermaid
flowchart LR
    U[自然语言任务] --> H[宿主]
    H -->|search_skills| S[四张候选卡]
    S -->|resources/read| G[settlement/SKILL.md]
    G -->|按引用读取| A[references/columns.md]
    A --> T[业务工具提交工作簿]
    T --> V[独立验收]
    V --> E[项目 SQLite 经验索引]
    E -->|主题命中后打开带摘要的原证据| R[离线复盘]
    R -->|指南问题| P[候选补丁与留出试验]
    R -->|计划问题| X[执行器回归用例]
    P -->|达到发布条件并获准| B[现有版本库]
    B -->|发布快照| S
```

| 内容与范围 | 权威来源、写入者 | 实际消费者与读取时机 |
|---|---|---|
| 可分发指南与附件 | Plugin 作者维护普通 Markdown。已发布的版本清单和文件摘要确定可用字节。列规范仅在一个文件维护 | 宿主先看候选摘要，选中才读正文，由正文定位附件。发票试验复用现有业务工具写出文件 |
| 本项目的观察与复盘决定 | 离线采集器写项目目录的 `experience.sqlite`。观察带证据内容摘要，以内容 ID 去重。项目笔记引用指南，避免再抄列规范 | 候选构造器搜索 workbook headers；异步回归命令搜索 async resume。先返回短记录，打开时逐个校验源文件摘要 |
| 某次执行的事实 | 宿主和 MCP 写 JSONL，业务验收器读输入和工作簿。工作流引擎的 SQLite 事务保存步骤绑定、摘要和已提交产物 | 复盘只查命中案例的历史。恢复步骤读运行时绑定。本次工作簿对照由现有发票 harness 直写文件，步骤恢复另用真实 SQLite 引擎验证 |
| 发布状态 | 现有版本库保管父子清单、补丁评审和活动指针。本地发布操作修改指针 | 新 Hub 实例检索发布快照。已绑定步骤继续使用原字节。当前原型对长驻 Hub 的热切换尚无验证 |

**发票对照。** 同一导出任务一定用到列规范，把其原始字节移入正文，能否保持独立验收结果并减少一次成功资源读取和累计输入？选用历史表头替换回放作为开发证据。对照只移动附件内容并删除失效引用，四张候选按历史顺序固定。两份留出输入使用新 PDF、新编号和金额，分别为账目相符与单笔负差异。规则、近邻、模型、工具、权限、请求与验收器相同，每题五次配对。每个会话自行决定是否搜索、读哪些 URI。冻结候选限定了结论适用于选择后的文档设计。

| 固定候选结果 | 正文链接附件 | 规则移入正文 |
|---|---:|---:|
| 相符题／单笔差异题通过 | 5/5、5/5 | 5/5、5/5 |
| 实际搜索／读正文／读列规范附件 | 10/10、10/10、10/10 | 10/10、10/10、0/10 |
| 累计输入 token 中位数 [范围] | 187,247 [186,583–213,817] | 159,225.5 [159,113–186,103] |
| 10 次输入合计／其中缓存 | 1,898,626／1,752,064 | 1,646,510／1,547,392 |
| 端到端秒数中位数 [范围] | 31.6 [29.1–35.4] | 28.3 [27.6–34.3] |

20 个不同 Codex 会话，20 份工作簿均经单元格回读，MCP 错误为零。每对输入 token 都下降，减少 1,425 至 28,644。每次都需要列规范的专用导出指南适合内联；通用指南仍保留附件。这两题共享格式，尚未衡量偶尔才导出工作簿的任务加载多余正文的代价。耗时包含模型和缓存波动，两组区间重叠。先导自然发现另跑 20 次，有 4 对候选列表不同，未并入主表。逐次结果（本地归档 `results/experience-fixed/layout.json`） · 自然发现对照（本地归档 `results/experience-v1/layout.json`）

**可重放的决定。** 旧工作簿明细正确、表头错误，单换表头通过验收。按主题取回该证据后，候选构造器把原规则字节移入正文；留出题在候选冻结后生成。实际留出会话读 `skill://library/settlement/SKILL.md` 和 `skill://library/settlement/references/columns.md`，再调用写表工具。补丁、两组实际读取摘要、每对 token 差异和采用理由均可回查。本轮保留正式版本。提案及父摘要（本地归档 `results/experience-fixed/proposal.json`） · 补丁（本地归档 `results/experience-fixed/inline.patch`） · 调用记录（本地归档 `results/experience-fixed/runs/held-clean-1-linked/wire.jsonl`） · 决策轨迹（本地归档 `results/experience-fixed/decision-trace.json`）

**失败归因。** 异步任务的正确测试指南进入候选并被选中。第一次重放在多余的汇总步骤上失败。修正计划后的第二次重放被历史顺序记录挡下。两次都在加载正文和启动作业前返回，执行器日志均只有一条失败事件。回归材料归入宿主，拒绝修改测试指南。可复验的两个计划（本地归档 `results/experience-fixed/host-replay.json`）

**发布边界。** 复用已有 PDF 描述评审，在隔离版本库切换指针。搜索和 URI 读取实际使用 MCP 0728。原步骤在绑定后中断，目录切换后使用原正文和附件恢复并提交 revision 1，回滚后新实例读回父版本。该试验中附件内容相同，恢复时额外断言重新绑定会立即失败。正式门槛拒绝这项历史候选，切换发生在预览库。版本与恢复记录（本地归档 `results/experience-fixed/release/publication-proof.json`）

**交给产品决定。** 只采集显式选入的会话，证据容易核对但覆盖窄；允许项目会话默认参与，可发现反复发生的问题，需要定义保留期限、可读范围和退出方式。经验保留在项目内，适用人群清楚；提升为团队 Skill 可跨项目复用，需要在其他项目上证明适用。作者批准周转快，独立维护者批准可分离提案与发布权限，自动上线则需先定义可自动修改的类别和回滚责任。

### 复现

从已有固定语料与历史结果的仓库根目录运行，使用新目录。需要 Node 及本项目 npm 依赖、已登录的 Codex CLI 0.166.0、可访问的 gpt-6.2-sol。Python 驱动沿用 benchmark 的文档依赖发现方式。20 次新会话产生真实 token 用量。

```powershell
$run = 'results/experience-repro'
python workflow/invoice-bench/run.py --layout $run
python workflow/dream/experience.py $run capture
python workflow/dream/experience.py $run search 'workbook headers'
python workflow/dream/experience.py $run replay
node workflow/dream/demo.mjs results/dream "$run/release"
python workflow/dream/experience.py $run layout-review
```

只重放已有证据无需模型账户。使用 `python workflow/dream/experience.py results/experience-fixed replay`。把 `replay` 换为 `search 'workbook headers'` 得到项目观察 ID，再用 `open <ID>` 核查来源。源日志若丢失或字节改变，打开会报错。上游实跑与源码边界见[三条项目路径](EXPERIENCE-SOURCES.md)。
