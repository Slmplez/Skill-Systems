# skills-hub-mcp · 架构决策与实验记录

> 首次使用请看[中文版快速开始](README.zh-CN.md)。本文记录不同时间的实验环境。标为“本地归档”的文件来自开发时的运行目录，公开仓库仅包含[离线复核所需的结果](results)和[精简数据](docs/third-party/README.md)。

[开发规划与验收标准](DEVELOPMENT-PLAN.md)涵盖单步精准选择、多 Skill 编排、自动复盘和受控发布。

## 2026-12-12 可运行版本

用 Node 24 在项目根目录执行下列命令。服务只监听本机。未指定目录时，优先从 `.corpus/skills` 加载历史实验目录，目录不存在时使用 `examples/skills`。`/ranked` 提供无需模型的 BM25F 检索。历史实验仍可通过 `/keyword`、`/tagged` 和 `/native` 复现。

```powershell
npm ci
npm test
npm start
```

### 直接选一个 Skill

在第二个终端运行。默认 7319 示例目录包含 PDF、Excel、Word、PPT 等指南。

```powershell
npm run skills:select -- "填写 PDF 表单"
npm run skills:select -- "把 PDF 做成 PPT" --read 1
```

MCP 宿主连接 `http://127.0.0.1:7319/select`，调用 `select_skill`。参数包括必填的 `query` 和可选的 `context`、`project`、`explain`。每次只描述一个当前任务。优先按唯一名称选取，常用文档转换会检查目标格式。提供技术栈时检查候选是否覆盖该技术栈，有向量模型时自动启用上下文语义重排。

- `selected` 返回一个 `skill`。可通过 `skill.uri` 读取指南。CLI 加 `--read 1` 时才读取并校验正文。
- `ambiguous` 返回 `skill: null` 和备选项。询问用户需要的技术栈、输出格式或来源后重试。若用户明确指定来源，可用 `node client.mjs --mode adaptive --uri "<选定的 URI>"` 读取。
- `no_match` 返回 `skill: null`。跳过指南。后两种状态即使带有 `--read 1` 也不会读取。

在[扩展目录](workflow/benchmark/search-arena/CONTEXT-20261212.md)上可运行 `npm run skills:select -- "如何配置全局状态管理" --port 7321 --context React`。MCP 地址为 `http://127.0.0.1:7321/select`。判断依赖目录描述、技术栈和候选差距，可能漏选或误选。选择及读取均不执行技能内的脚本。

### 查看搜索候选

第一条返回候选，第二条按该次搜索的第一条 URI 读取并校验正文，第三条校验附件。

```powershell
npm run skills:search -- "填写 PDF 表单"
npm run skills:search -- "填写 PDF 表单" --read 1
npm run skills:search -- "填写 PDF 表单" --read 1 --file FORMS.md
```

MCP 宿主连接 `http://127.0.0.1:7319/ranked`，调用只读工具 `search_skills`，参数形如 `{"query":"填写 PDF 表单"}`。最多返回五条名称、说明和 URI。把选择时拿到的 URI 原样交给 `skills/get` 或 `resources/read`。命令行也可用 `node client.mjs --uri "<返回的 URI>" --file FORMS.md`。这些地址接受 MCP 请求，直接用浏览器打开不会展示搜索页面。

### 根据技术栈和验收记录检索

**新版语义重排**可在启用模型的服务上通过 `--rerank semantic` 试用，省略时保留原排序。使用 7321 演示目录时，执行下面的查询，再将 `Python` 改为 `.NET` 观察首位变化。只想按名称或描述查找连续字符串时可用 `--mode literal`。详见[检索原理、188 道新增测试和复现命令](workflow/benchmark/search-arena/RERANK-20261212.md)。

```powershell
$q = "在 Azure AI Search 中创建文档索引，并让程序支持向量检索。"
node client.mjs $q --mode adaptive --port 7321 --context Python --rerank semantic --explain
node client.mjs "azure-search-documents" --mode literal --port 7321
```

新启动的服务可以连接 `/adaptive`。在 `search_skills` 里传入 `query`、可选的 `context`、`project` 和 `explain`。技术栈或领域由调用方提供，服务不会自动扫描工作区。`project` 是本地反馈的隔离标识，不参与关键词匹配。默认目录可直接试用下列命令。

```powershell
node client.mjs "填写 PDF 表单" --mode adaptive --project invoices --context PDF --explain
$receipt = ".hub-cache/$([guid]::NewGuid()).json"
node client.mjs "填写 PDF 表单" --mode adaptive --project invoices --context PDF --read 1 --receipt $receipt
```

确认实际工作结果后，执行 `npm run skills:feedback -- $receipt pass`，验收失败则将 `pass` 换成 `fail`。未验收时无需操作。每次使用单独生成一张回执，重复提交相同结果只计一次，冲突结果会报错。服务与反馈命令默认共用项目根目录下的 `.hub-cache/feedback`，也可为两者指定相同的 `SKILLS_HUB_FEEDBACK` 绝对路径。

在 [3,089 个技能的演示目录](workflow/benchmark/search-arena/CONTEXT-20261212.md)上，试着把相同问题的 `--context React` 改为 `--context Angular`。报告包含启动命令、排序说明、逐题结果以及工作流验收回执的用法。

### 发布与回退

在新终端启动独立的版本库。可将默认监听端口改成 7320，与前面的目录模式共存。

```powershell
$env:SKILLS_HUB_REGISTRY = '.hub-cache/team'
npm run skills:import -- .hub-cache/team internal .corpus/skills/pdf
npm start -- 7320
```

服务运行期间可以在另一个终端再次导入。命令只读源目录。以下示例先保存当前 URI，再搜索并读取原修订。

```powershell
$versions = node registry.mjs list .hub-cache/team | ConvertFrom-Json
$pdf = $versions | Where-Object { $_.source -eq 'internal' -and $_.name -eq 'pdf' -and $_.active }
node client.mjs --port 7320 'PDF'
node client.mjs --port 7320 --uri $pdf.uri --file FORMS.md
```

保存版本号后，若要把当前版本切回该修订，可运行 `npm run skills:activate -- .hub-cache/team $pdf.uri`。用 `npm run skills:list -- .hub-cache/team` 查看全部版本。导入与回退均为本机管理命令，未通过 MCP 开放写权限。

- 来源与名称共同确定一个 Skill。相对路径和各文件的 SHA-256 决定修订。相同内容重复导入不会新增版本，只改附件也会生成新 URI。内容相同的文件共享存储。
- 搜索和枚举只显示当前版本。已发出的 URI 永久指向同一份清单，源目录删除、更新或回退后仍可验证历史正文和附件。注册表中没有自动清理历史版本的任务。普通目录模式只拒绝过期文件，无法恢复历史。
- 导入要求文件夹名称与 `SKILL.md` 声明一致，且符合 SDK 的文件数、大小和格式限制。拒绝嵌套 Skill 和链接。使用 `serve({registry,vocabulary})` 时，词表键为完整 URI 或 `来源/名称`，避免同名冲突。普通目录继续支持按名称的标签。
- `SKILLS_HUB_STORE`、`SKILLS_HUB_REGISTRY`、`SKILLS_HUB_ROOT` 最多选一个。通过 `SKILLS_HUB_ROOT` 加载自定义目录时不会套用内置标签，建议用 `SKILLS_HUB_PREFIX` 为独立目录设置不同的 URI 前缀。默认跟踪文件 `results/wire.jsonl` 可能含请求内容。设置 `$env:SKILLS_HUB_TRACE='0'` 可关闭跟踪。

### 选择检索方案

[第二轮公开集与本地对照](workflow/benchmark/search-arena/CALIBRATION-20261212.md)比较了 Cross-Encoder、全局均值和近邻校正。SkillRet 三路向量的公开集 nDCG@10 达到 82.67%。本地混合检索暂时保留原排序，GPU 用户可通过 `SKILLS_HUB_NEIGHBORS=1` 试用近邻校正。

日常 CPU 环境可启用本地 Edge 和中译英，再访问 `/hybrid`。配有 NVIDIA GPU 的机器也可以使用 SkillRet 0.6B。安装、性能数据、冷启动成本和复现步骤见[新基准报告](workflow/benchmark/search-arena/HUB-20261212.md)。[选择器回放](results/selection-20261212.json)与真实工作流验收（本地归档 `results/hub-workflow-20261212/verified.json`）单独记录。

## 早期版本与对照实验

2026-11-26。**推荐使用 MCP 0728 和官方 Skills 扩展发布文件，以一个只读搜索工具提供最多五条候选，用双语任务标签补足跨语言词汇。万条级且频繁更新时，按来源重扫并更新全局索引。** 真实宿主完成了“任务 → 搜索 → 选择 → 正文 → 附件”。在工作簿案例中，模型即使拿到正确候选也可能直接回答，因此上线指标应以实际成功读取为准。

## 首版检索选型

首版采用 **MiniSearch + 中英双语任务标签**。运行 `npm start` 后，MCP 客户端连接 `http://127.0.0.1:7319/tagged`。只读工具 `search_skills(query)` 检索名称、描述和标签，返回最多五个候选，宿主按选中的 URI 读取指南。[检索插件实测与逐题结果](workflow/benchmark/search-arena/README.md)

## 真实 Agent 宿主与跨 skill 编排

发票原型在每次 SQLite 提交后决定是否加载下一份指南，比较逐工具与代码执行，覆盖缺失、改名与进程恢复。[控制流、接口及命令](workflow/live/README.md) · [配对结果和实际文件](workflow/live/RESULTS.md)

## 持久化 Skill 复盘

后台作业用真实运行证据生成候选版本，按独立验收决定是否可发布。SQLite 保存版本、评审和发布记录。已验证候选拒绝、隔离发布与回滚，以及中断步骤按原摘要恢复。[架构、对照实验和复现命令](workflow/dream/README.md)

## 三千条真实 Skill 基准

固定上游目录，比较关键词、双语标签和已知正确候选。用真实仓库发布检查、仅自然语言任务、条件分支及后台恢复验证 plan 和 run。[基准结果与可运行命令](workflow/benchmark/README.md)

## 实验结论

| Codex CLI 0.166.0 + gpt-6.2-sol | 正例中目标进入实际候选 | 最终选对且读到正文 | 无匹配却读正文 | 每任务累计输入 token 中位数 | 单次目录或搜索处理耗时中位数 |
|---|---:|---:|---:|---:|---:|
| 宿主原生发现 | 3/6（目录枚举） | 3/6 | 0/2 | 77,264.5 | 0.573 ms，3 次枚举 |
| 名称、描述关键词 | 4/6（前五） | 3/6 | 0/2 | 103,100 | 1.875 ms，5 次搜索 |
| 关键词加双语标签 | 5/6（前五） | 5/6 | 0/2 | 119,887.5 | 0.949 ms，5 次搜索 |

每种模式均完成相同的 8 个新会话，6 个正例、2 个无匹配。按用户只给普通任务、没有点名 skill 的条件测试；系统提示要求适用时参考团队材料，未指定搜索工具、文件或目标 URI。禁用本地 skill 发现，使用空工作目录，搜索对照组只改变索引字段。原生组通过普通 `resources/list` 拿到按 URI 排序的 18 个入口，没有相关性排名；3 次目录枚举均包含目标，另外 3 个正例没有请求目录。原生组收到的调用未出现 `skills/list` 或 `skills/get`。SDK 客户端另行验证了扩展链路。两种搜索组都允许回退到资源枚举，表中前五统计本轮真实搜索返回值。

“选对且读取”取最后一次成功返回的 `SKILL.md` URI 与预标目标比较；HTTP 200 中的 JSON-RPC 错误、模型声称读过、只看描述均不计入。两个无匹配分别为潮汐与国际象棋，模型都没有读取 skill。这个分母不足以估计生产误选率。每任务累计输入包含所有模型回合和缓存命中；三组输入总量分别为 719,762、820,119、825,645，其中缓存输入分别为 496,256、618,752、646,016。原生、关键词、标签三组服务端响应 JSON 正文字节总计分别为 94,528、92,664、101,766。延迟来自回环 HTTP 服务端对目录或搜索请求的计时，包含 SDK 和观测包装，不含模型决策；三组完整宿主任务用时中位数分别为 22.93、23.45、24.78 秒。样本不足以用两个毫秒数给索引实现排序。逐任务用量与分母（本地归档 `results/summary.json`） · 真实协议记录（本地归档 `results/trial-wire.jsonl`）

## 分类究竟改善了什么

- **跨语言候选。** 用同一批原始用户措辞直接查询，排除模型改写的影响。名称和描述前五命中 4/6，只有英文标签时仍为 4/6，加入中文任务词后为 6/6。合同“修订痕迹和批注”、月末“电子表格整理”由零候选升至第一。英文国际象棋题两组都给出一个艺术类假候选，宿主试验里均未误读。应用应允许空结果及主动放弃。原始检索（本地归档 `results/retrieval.json`） · 仅英文标签对照（本地归档 `results/english-tags.json`）
- **相近技能排序。** 冻结索引后另写 4 对相近任务，共 8 道英文题。关键词首位正确 7/8，加任务标签后 8/8，前五两组均 8/8。唯一翻转是改善结账页排版，首位从 `skill-creator` 变为 `frontend-design`；同一页面的浏览器回归测试仍首选 `webapp-testing`。这些是离线首位误排，样本由同一研究者标注，尚无独立盲评。[成对任务](pairs.json) · 全部排名（本地归档 `results/pairs.json`）
- **Agent 是否采用候选。** 主实验后对海报和工作簿各追加两次，使用原始问题与同一配置。海报实际读对分别为关键词 2/3、带标签 3/3；工作簿为 0/3 和 1/3。一次关键词重试中，模型主动切换为英文查询，拿到了 `xlsx` 却仍未读正文。标签解决了检索词不重叠，对宿主是否继续读取的作用仍不确定。主表保留初次 24 个会话，追加 8 个会话单独统计。重复试验（本地归档 `results/repeats.json`）
- **有针对性的查询改写。** 确认中文漏检后，才让同一模型只看两个失败问题和一个中文负例，生成英文查询。对原查询与译文的关键词排名做 reciprocal rank fusion（常数 60）。两项均重新进入前五，合同第一、工作簿第二；潮汐从零候选变为四个假候选。三条合批改写耗时 8.09 秒，25,766 个输入 token（含 Codex 指令）。建议先维护有证据支持的别名，在无候选且跨语言的场景按需改写。此次未测试向量索引。改写输入输出与用量（本地归档 `results/translations.json`） · 融合排名（本地归档 `results/hybrid.json`）

## 真实调用轨迹

用户询问现有交互式 PDF 的填表流程需要用哪些脚本识别字段并校验结果。初次标签组的 Codex 会话实际发送了下列请求。HTTP 请求头和 RPC 元数据均为 `2026-07-28`。表内大小为响应 JSON 的 UTF-8 字节。

| 请求 ID | 方法 | 观察结果 | 字节 |
|---:|---|---|---:|
| 0 | `server/discover` | 取得服务能力 | 364 |
| 1 | `tools/list` | 发现只读搜索工具 | 541 |
| 2 | `tools/call(search_skills)` | 查询为 `populate existing interactive fillable PDF identify fields validate result scripts`，PDF 排第二，第一项为 algorithmic-art | 2,357 |
| 3 | `resources/read` | 成功读取 `skill://anthropic/pdf/SKILL.md` | 9,365 |
| 4 | `resources/read` | 成功读取 `skill://anthropic/pdf/FORMS.md` | 13,207 |

这个例子支持把多个候选及其描述交给模型判断，自动激活第一项会读错。原生组同题还尝试过小写 `forms.md`，服务器返回资源不存在；最终通过大写 URI 成功。SDK 探针按清单读取同样的两个文件，分别校验了 8,372 和 12,151 个文件字节。Codex 轨迹证实读取成功，客户端摘要校验由独立 SDK 探针证实。该会话输出（本地归档 `results/trial-tagged-form.json`） · 准确 URI 和校验结果（本地归档 `results/catalog.json`）

## 目录装载与更新

| 条目数 | 启动扫描 + 建一个带标签索引 | 修改一个正文后全扫 + 重建索引 | 进程峰值 RSS | 进程内查询 P95 |
|---:|---:|---:|---:|---:|
| 100 | 99 ms | 85 ms | 91 MiB | 0.12 ms |
| 1,000 | 870 ms | 791 ms | 236 MiB | 0.45 ms |
| 10,000 | 9,369 ms | 8,626 ms | 824 MiB | 4.04 ms |

环境为 Windows 11 企业版 10.0.26200、i5-13600KF（20 个逻辑处理器）、约 32 GiB RAM、Node 24.4.1、Python 3.12.1，Git 的 `core.autocrlf=true`。真实语料固定到 Anthropic skills 的 `e4bb5d9`，发现 19 个目录，SDK 收录 18 个；`claude-api` 因 description 超过 1,024 字符被跳过。宿主试验提供原始附件。规模试验按排序重复 18 个真实正文，在不同来源目录保留原始名称，只给 PDF 条目复制真实 FORMS.md。三档有 105、1,055、10,555 个文件，首次生成分别约 1.15、11.68、116.95 MB。扩增用于测 I/O 与索引成本，语义多样性始终是 18。大量二进制附件需按真实字节规模另测。[固定语料](https://github.com/anthropics/skills/tree/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills)

每个规模起 3 个独立 Node 进程，使用刚生成的磁盘目录，操作系统页缓存可能已热。每个进程执行 80 次混合查询，然后改一个正文并验证只报告一个变更。表取三次运行的中位数，峰值 RSS 涵盖启动、查询、更新；计时排除生成语料。规模翻百后，完整装载从约 0.1 秒到 9.4 秒，修改一个文件也付出了接近启动的成本。服务原型为了做 A/B 同时保留两个索引，表测量部署一个带标签索引的成本。九次原始测量（本地归档 `results/scale.json`）

**更新方案对照。** 在相同的 10,000 个条目上，用 556 个来源目录分别建清单、共用一个全局检索索引，启动耗时 12.17 秒。连续修改同一个 18 条目来源的一条描述，只重扫该来源并替换全局索引中的一条记录，三次为 22.54、19.83、21.05 ms。每次都检查新词唯一指向目标 URI、旧词消失。建议个人小库使用全量原子换代，万条级频繁更新采用来源分区。21 ms 来自已知变更位于 18 条目的来源；一个来源独占万条时需要更细的分区。该实验计量单进程更新，未压测并发发布和故障恢复。增量试验（本地归档 `results/delta.json`）

## 协议与实现边界

| 层 | 采用方式 |
|---|---|
| MCP 基础协议 | 通过 `server/discover` 声明能力。通用宿主可用 `tools/list`、`tools/call`、`resources/list` 与 `resources/read`。以真实请求元数据断言使用 0728。 |
| 官方 Skills 扩展 | 声明 `io.modelcontextprotocol/skills` 与 resources，提供 `skills/list`、`skills/get`。宿主获得清单后直接按 URI 读取所需文件，支持扩展的客户端校验大小、摘要和 frontmatter。可选目录枚举依能力声明使用。 |
| Hub 检索 | 通过标准工具调用暴露自定义 `search_skills(query)`，最多五条，每条只返回 URI、名称、原始描述。MiniSearch 索引名称、描述、可选双语标签。中文用 ICU 分词。搜索语义、字段权重与分类维护均归 Hub。 |
| 存储与发布 | 以来源命名空间和相对路径确定 URI，把清单和检索索引发布为同一代。搜索结果可以跨代存活，读取时应以最新清单重新确认。推荐用不可变来源版本构建再切换指针，使正在读取旧快照的请求也有稳定的文件字节。 |

固定扩展 `c0705f9`、官方 TypeScript SDK `v2.4.0 / 951fe56`、SkillPort `1.1.2 / 21ab194`。直接复用 SDK 的 `loadSkills`、`SkillCatalog.attach`、资源处理器和 `SkillsClient.read`。借鉴 SkillPort 分字段检索、先返回摘要后取正文的顺序。Hub 自行管理来源身份、标签、检索排序、更新范围。当前原型以全局 skill 名作为实验标签键，生产标签应绑定来源与 URI，防止同名条目错用标签。各项目从目录加载到文件读取的源码行和许可证复用判断应以固定版本为准。[逐阶段源码索引](SOURCES.md) · [官方 SDK 示例](https://github.com/modelcontextprotocol/typescript-sdk/blob/951fe5603a7ec0b2dcb6a0b95d92cd86f93ad9e5/examples/skills/server.ts)

**一致性验收。** 在真实 HTTP 服务上创建 north/manual、south/manual 两个同名 skill，验证搜索分别返回自己的 URI，正文和附件能按清单读取。修改 north 的描述和附件后，旧附件读取被拒，发布后新词命中、旧词消失，新清单能读到新内容。删除 north 并更新后，搜索、get 和 read 均失去该条目，south 仍可读取。服务原型通过一次替换同时发布清单与检索状态。原地编辑与发布之间，客户端可能遇到可重试的摘要不匹配。一致性结果（本地归档 `results/consistency.json`） · [协议级回归](verify.mjs)

**宿主适配。** 实验初版的纯扩展服务未注册 tools/list，Codex 的启动探测因 method-not-found 失败；原生对照组最终返回空工具列表。另一次模型已选中搜索，但非交互宿主要求工具批准，调用没有到达服务端。正式搜索组仅对本机只读 `search_skills` 配置许可。真实宿主的发现、检索、成功读取要分别打点，这两类失败均会被纯检索测试遗漏。批准失败事件（本地归档 `results/approval-pilot.json`）

## 复现

需要 Node、npm、Python 3.11+、Git。模型实验需要已登录的 Codex CLI 0.166.0 以及 gpt-6.2-sol 访问权，会产生真实模型用量。离线检索、规模和一致性测试无需模型账号。在项目根目录运行以下 PowerShell 命令。当前工作区已有固定版本语料，克隆部分仅用于新检出。

```powershell
npm ci
git clone --filter=blob:none --no-checkout https://github.com/anthropics/skills.git .corpus
git -C .corpus sparse-checkout set skills
git -C .corpus checkout --detach e4bb5d960d87126ff3b3a8af1a104b7db67560ba
node retrieval.mjs
node pairs.mjs
npm test
npm run scale
```

在第一个终端运行 `npm start`。服务只监听 127.0.0.1:7319。第二个终端运行以下命令。SDK 探针访问同一服务，三个主实验使用独立会话；模型选择可能随重复运行改变。同比较原始结果时，请先复制 results 目录保留一份。

```powershell
codex --version
node probe.mjs
python host.py --jobs 3
python host.py --modes keyword tagged --tasks poster sheet --repeat 2
python host.py --modes keyword tagged --tasks poster sheet --repeat 3
python summarize.py
python rewrite.py
node hybrid.mjs
```

## 开放问题

1. **首发宿主。** 如果以 Codex CLI 为主，保留只读工具、普通资源入口和原生探测兼容性。如果必须支持更多宿主，分别固定版本，验证能否选择候选、读取 URI、校验清单；只有工具接口的宿主需要读取适配。
2. **谁维护分类。** 作者最了解适用边界，Hub 维护者更容易统一中文别名。可以让作者提供用途与限制、Hub 管理跨语言词表；决定权涉及发布权限、维护成本和标签冲突处理。
3. **其他业务是否需要必读指南。** 单次标准发票导出已采用宿主强制读取：结算指南缺失时暂停，用户明确选择普通导出后才能跳过。普通咨询可直接回答。其他业务可逐项决定。[发票导出与验收](workflow/invoice-bench/README.md#指定结算指南为提交条件)
