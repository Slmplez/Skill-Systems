# 发票工作簿的系统级 benchmark

在仓库根目录运行以下命令。需要 Node、此仓库的 npm 依赖、已登录的 Codex CLI 0.166.0 和 Python。脚本可使用本机 Codex 配套 Python；没有配套环境时使用 uv 安装文档依赖。主实验固定请求 gpt-6.2-sol，需能访问模型服务。

```powershell
python workflow/invoice-bench/experiment.py
```

默认创建新的时间戳目录。命令先派生两题的期望行、保存控制件、执行正反例断言，再启动真实 Codex 会话。主实验完成后生成逐题报告和只替换表头的回放。文件读取、模型调用、工作簿序列化均实际执行。在线模型的输出、缓存和延迟会波动。

## 业务合同与盲验

使用已有 live 工作流的两套原始输入。每套含同一份两页 PDF 和一份 JSON 账本。最小任务仅交付 summary.xlsx。用户提示明示要交付财务标准表、逐张发票、金额与有符号差额（分）、页码和完整 PDF 指纹。内部精确列名仅见团队规范。

| 发票 | 页 | 发票分 | 相符账本分 | 相符差额 | 差异账本分 | 差异额 |
|---|---:|---:|---:|---:|---:|---:|
| INV-01 | 1 | 1234 | 1234 | 0 | 1234 | 0 |
| INV-02 | 2 | 7650 | 7650 | 0 | 7600 | +50 |

grade.py 的入口只有输入目录和工作簿路径。它逐页提取发票文本，以发票号联结账本，计算原 PDF 的 SHA-256，再读取活动工作表的实际单元格。第一行必须逐列匹配团队规范。每张发票必须恰有一行，金额与页码须是数值，数据行允许换序，多行、少行和多列均拒绝。缺失或无法读取的交付物失败。比较范围是财务导入的活动表；样式、其他页签和聊天回复不计分。正反例在差异题上仅改变 D3 的值。模型只能通过 read_inputs 看见任务数据，通过 save_workbook 写出工作簿；期待值、控制件和验收结果不进入模型上下文。

## 分组与预算

每组可见同一组工具签名，同题的 PDF、账本和写表能力相同。关闭组使用空 Skill 目录，仍可发起返回空候选的查询。自然组提供已有四项目录和仓库的关键词检索，模型自行决定是否查找、选哪个、是否读附件。直接组在相同可搜索目录上额外预载 settlement 正文及其引用的列规范。共同的宿主指令允许参考适用的团队资料。直接组用于衡量交付指南的效果，不能假定每次都读懂或应用。

每个题、轮和条件都新建空工作目录和临时 Codex 会话，忽略用户配置，关闭本机 Skill 发现、shell 和网页搜索。固定低推理档、每会话 180 秒、最多 20 次业务调用或资源发现/读取请求，超限返回 HTTP 429。模型沿用相同的 CLI 默认上下文与输出设置，token 是实际消耗指标。每题每轮并发启动三个独立会话，轮换条件的提交顺序，交替题序。服务端口、主机和在线模型缓存可共享。时间为三路并发下从进程启动到退出的墙钟时间，含网络和重试。没有对单用户串行部署的延迟作外推。

每题 5 次配对，2 个业务输入，合计 30 个会话。主表按同题同轮的关闭、自然两个二元结果计四格。直接组只作诊断。results.json 保留进程退出状态与 token 用量，验收器的 pass 单独依据文件计算。manifest.json 记录 CLI 参数、模型名、环境版本及源文件 SHA-256。plan.json 的随机端点标识隔离并发调用。各会话目录保存用户提示、CLI 原始 JSONL、stderr、服务端请求与响应、工作簿和验收读回。模型服务的内部版本不在 CLI 遥测中。

本次逐题结果与证据（本地归档 `results/invoice-system/REPORT.md`） · 版本与预算（本地归档 `results/invoice-system/manifest.json`） · 控制件（本地归档 `results/invoice-system/controls/checks.json`）

## 固定发票入口与结构化导出

在仓库根目录执行以下命令可重跑本轮对照，结果存入新的时间戳目录。

```powershell
python workflow/invoice-bench/run.py --settlement
```

同题同轮各启一个新会话，固定入口只暴露 read_inputs 与 save_workbook。对照组使用原写表工具，任务提示直接附上冻结版本的 settlement 指南及列规范。实验组关闭 Skills；写表接口接受逐票的五个具名字段，由工具计算有符号差额、设置六个导入列。每题每组五次，交替题序和两组启动顺序。沿用同一模型、推理档、时间和调用预算。原三组自然发现实验仍使用 experiment.py。

第三题沿用原始 PDF，将 JSON 账本顺序改为 INV-02、INV-01，分别记 7,700 和 1,184 分。按发票顺序计算得 +50、−50 分，合计为零。开跑前核对前两题的输入字节，复用历史正确和漏报工作簿，再验证第三题的正确件和故意将两笔差额写成零的漏报件。盲验收器沿用 grade.py。

单独交付一份工作簿时，给出 PDF、账本及新的输出目录即可启动标准导出。宿主默认从 workflow/live 的技能目录提供结算指南，模型读取后使用具名导出工具，最后从源文件独立验收。以下示例采用本轮抵消题的输入。支持现有工作流的输入格式，每页一条 “INV-编号 金额 cents”，账本 JSON 以发票号为键、整数分为值。

```powershell
python workflow/invoice-bench/run.py --pdf results/invoice-structured/inputs/offset/invoices.pdf --ledger results/invoice-structured/inputs/offset/ledger.json results/settlement-example
```

工作簿、调用记录与验收读回保存在同一输出目录。接口拒绝调用方提供差额、重复发票号、小数分，以及超出 Excel 数值精度的金额或差额。逐票金额及其原始来源由独立验收器复核。

本轮逐题结果及用量（本地归档 `results/invoice-structured/REPORT.md`） · 抵消题负例（本地归档 `results/invoice-structured/controls/offset-checks.json`）

可用 `--model` 指定传给 Codex CLI 的模型 ID。以下命令复现 Luna 的固定入口对照。

```powershell
python workflow/invoice-bench/run.py --settlement --model gpt-6-luna
```

Luna 逐题验收与用量（本地归档 `results/invoice-structured-luna/REPORT.md`）

## 指定结算指南为提交条件

单次发票导出默认要求读取结算指南，已有的 `--require-settlement-guide` 参数仍可使用。宿主为本次导出固定结算正文的 URI 和目录清单摘要。同一运行的 `resources/read` 成功返回匹配的正文字节后，写表工具才可提交。重启服务需重新读取。列规范附件由指南指引读取，工作簿由 `grade.py` 从 PDF、账本及实际单元格独立验收。

若目录中缺少结算指南，命令在调用模型前暂停，将原因写入 `result.json`，以退出码 3 结束。可以恢复指南后用新输出目录重试。用户明确同意普通导出时，在相同输入的命令末尾加 `--ordinary-export` 并指定新输出目录。该模式直接使用具名导出工具，仍核对金额和来源。可用 `--catalog` 指定实际技能目录。

以下命令在仓库根目录执行，两个输出目录需为新目录。回放使用安装了 pypdf、openpyxl、reportlab、python-docx 的 Python。在线运行沿用已认证的 Codex CLI 0.166.0，也可以用环境变量 `INVOICE_CODEX_BIN` 指定该版本可执行文件。

```powershell
python workflow/invoice-bench/required_guide.py results/guide-replay-new
python workflow/invoice-bench/run.py results/guide-export-new --pdf results/invoice-system/inputs/clean/invoices.pdf --ledger results/invoice-system/inputs/clean/ledger.json
```

在第一条命令末尾加 `--live-consult` 可另起真实 Codex 会话，在同一服务完成普通咨询。回放复用历史 Codex 会话的写表请求，保持输入、列值、工具和评分器相同；撤下指南时只从目录移除 settlement。每种情况分别启用和关闭提交约束。历史请求（本地归档 `results/invoice-system/runs/clean-2-auto/wire.jsonl`） · 配对结果（本地归档 `results/required-guide-proof/matrix.json`）

| 提交前状态 | 可选 | 必读 |
|---|---|---|
| 成功读取结算正文与列规范 | 写出并通过验收 | 写出并通过验收 |
| 搜索返回结算候选，尚未读取 | 写出并通过验收 | 拒绝保存，无工作簿 |
| 搜索后成功读取 PDF 指南 | 写出并通过验收 | 拒绝保存，无工作簿 |
| 撤下结算指南，按原 URI 读取失败 | 写出并通过验收 | 报指南不可用，无工作簿 |

普通咨询的真实会话回答了国际象棋规则，协议轨迹只有能力发现与工具枚举。真实导出会话完成了查找、正文及附件读取、保存和独立验收。四种状态的配对结果检验提交条件，模型采用率需另行测量。咨询协议记录（本地归档 `results/required-guide-proof/full/consult/wire.jsonl`） · 真实导出（本地归档 `results/required-guide-export/result.json`）

在回放命令末尾加 `--live-fallback` 可验收用户明确选择普通导出的流程。脚本先在移除结算指南的目录上运行默认导出，检查退出码、暂停原因及输出目录，再用同一输入明确选择普通导出，重新打开工作簿验收。

该约束覆盖一个运行专用端点上的发票写表，读取状态保存在当前服务进程中。固定预载对照实验与跨技能 SQLite 宿主各有自己的执行路径。
