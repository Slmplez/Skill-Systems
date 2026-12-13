# Skills Hub 检索插件实测

2026-12-12 的版本库、双语留出题、SkillRet 公开评测、MCP 延迟及复现命令见[新报告](HUB-20261212.md)。下文保留早期对照。

2026-11-27。建议默认使用 MiniSearch 与双语标签。需要持久化索引时可开发 SQLite FTS5 插件。CPU 上运行的量化 BGE-M3 在未标注的中文场景多找回一道题，值得作为可选召回通道继续评测。

## 检索质量

在同一份 3,089 条发布记录中检索，包括 3,083 条上游 Skill 和 6 条项目补充 Skill。既有组为 18 个正例和 1 个负例，9 个不同正例目标均有人工双语标签。新增组为 4 个无人工标签的上游 Skill，各有中英文任务一条。题目和目标 URI 在执行新增组检索前固定。每条按指定目标 URI 计分，语义相近的替代项未获人工复评。新增题由本次实验编写，未采集生产流量。

表中各对数字依次表示目标排第一和进入前五的题数。最后一列为 1 道无设备连接器的任务是否返回候选，模型是否误用需要另行观测。

| 方案 | 既有组无标签 /18 | 既有组带标签 /18 | 新增组带标签 /8 | 新增中文带标签前五 /4 | 负例非空 |
|---|---:|---:|---:|---:|---:|
| MiniSearch | 10、13 | 17、18 | 3、4 | 0 | 是 |
| SQLite FTS5 | 10、13 | 17、18 | 4、4 | 0 | 是 |
| Meilisearch，last | 8、8 | 12、12 | 0、0 | 0 | 是 |
| Meilisearch，frequency | 7、8 | 13、14 | 3、4 | 0 | 否 |
| BGE-M3 稠密向量 | 18、18 | 18、18 | 5、5 | 1 | 是 |
| MiniSearch + BGE-M3，RRF | 12、18 | 17、18 | 4、5 | 1 | 是 |

- **标签覆盖决定了词法检索能解决哪些问题。** 同样的 18 题，两种词法引擎加标签后均多找回 5 题。新增题全部指向无标签的 Skill，四条英文全部进入前五，四条中文均未进入。原有无标签组总数相等，但 MiniSearch 找回了中文 npm 锁文件核对，FTS5 找回了中文 Git 工作树。
- **向量检索有具体收益，也有具体失败。** 中文无障碍审查题中，BGE-M3 把指定 Skill 排第一。中文微软云题首选通用 terraform-infrastructure，时序图题首选 time-tracking，CSV 模板题首选 markdown-rendering，三个指定目标都未进前五。新增中英文题的显式产品名和措辞也不同，因此这组不能单独估计语言本身的影响。
- **融合方式会影响首位。** 固定两路各取前五，用 1/(60+排名) 累加，同分先取词法结果。该配置取得与纯向量相同的前五命中数，但既有带标签组和新增组各少一次首位命中。本次没有搜索最优融合参数。
- **长句查询对 Meilisearch 的匹配策略敏感。** 两份索引都通过真实服务按精确名称查询的自检。看到 last 对新增组零命中后，在同一索引上只改为 frequency，4 条英文全部找回。该比较是事后诊断，没有独立题集验证改配置的泛化效果。

## 开销与更新

Windows、i5-13600KF，Node 24.4.1、SQLite 3.50.2；向量组 Python 3.12、ONNX Runtime 1.23.2、tokenizers 0.22.1、NumPy 2.5.3，6 个 CPU 推理线程。以下为带标签配置。查询计时边界随部署形态列出。

| 方案 | 构建或恢复 | 查询 P50 / P95 |
|---|---|---|
| MiniSearch | 元数据已装载后建索引 89.86 ms | 进程内 0.080 / 0.197 ms |
| SQLite FTS5 | 建库 107.25 ms，文件 1,327,104 字节；热文件缓存下只读重开并完成首查 1.42 ms | 进程内 0.171 / 0.314 ms |
| Meilisearch 1.58.0 | 服务就绪后建索引及等待提交 328.17 ms，两种策略共用索引 | 本机 HTTP，last 1.55 / 2.66 ms，frequency 1.64 / 2.52 ms |
| BGE-M3 量化稠密向量 | 两套文本共用缓存，3,098 种文本编码并构建两套矩阵共 49.76 s | 在线编码 14.18 / 17.78 ms；已编码查询的全库带标签扫描含排序中位 0.60 ms |

MiniSearch 和 FTS5 四种配置轮换建索引，各建四次，每种记录 1,080 次热查询。FTS5 使用与 Hub 相同的 ICU 词元、停用词、OR 查询和相应字段权重，词元编码后写入 FTS，防止重复分词。Meilisearch 使用原生分词和排序，显式限定可检索字段。每种 Meili 配置记录 324 次本机 HTTP 查询。BGE-M3 检索名称、描述以及该组启用的标签，使用归一化 1,024 维向量精确扫描，最长 123 个词元，27 条查询各自在线编码一次。语料读取、模型加载、离线建向量与在线编码分别计量；没有测并发吞吐。

单条更新另外计时。在同一个 Skill 的描述里更换唯一词，预热 5 次后计时 100 次。MiniSearch 内存替换 P50/P95 为 0.025/0.048 ms，FTS5 的 WAL + FULL 事务提交为 1.808/2.343 ms。每次检查新词唯一命中、旧词消失和无关查询前五不变，SQLite 还验证了重开后的最终状态。数据不含目录扫描和整代发布。

## 复现

在项目根目录执行。词法组与结果核验使用仓库依赖和冻结的 corpus-files.jsonl.gz。Meili 脚本检查 Windows x64 二进制摘要，分配回环端口并在运行结束时关闭服务。语义脚本检查模型与 tokenizer 的 SHA-256。下载件分别取自 [Meilisearch v1.58.0](https://github.com/meilisearch/meilisearch/releases/tag/v1.58.0) 和 [BGE-M3 固定 ONNX 版本](https://huggingface.co/Xenova/bge-m3/tree/4de13258303883538bd53b696b452bf8099f0858)，后者使用 onnx/sentence_transformers_quantized.onnx 和 tokenizer.json。

```powershell
node workflow/benchmark/search-arena/lexical.mjs
node workflow/benchmark/search-arena/update.mjs

# 将三个路径换成本机下载件的位置
$meiliExe = 'C:/models/meilisearch-windows-amd64.exe'
$modelPath = 'C:/models/bge-m3/onnx/sentence_transformers_quantized.onnx'
$tokenizerPath = 'C:/models/bge-m3/tokenizer.json'
node workflow/benchmark/search-arena/meili.mjs $meiliExe results/search-arena/meili-runs
# 把本次命令最后打印的 meili.json 文件复制到 results/search-arena/meili.json，再运行统一核验
python -m pip install onnxruntime==1.23.2 tokenizers==0.22.1 numpy==2.5.3
$env:OPENBLAS_NUM_THREADS = '1'
python workflow/benchmark/search-arena/compare-semantic.py --model $modelPath --tokenizer $tokenizerPath --output results/search-arena/semantic.json --threads 6
node workflow/benchmark/search-arena/verify.mjs
```

逐题候选与原始计时见 MiniSearch 与 FTS5（本地归档 `results/search-arena/lexical.json`）、Meilisearch（本地归档 `results/search-arena/meili.json`）、纯向量与混合（本地归档 `results/search-arena/semantic.json`） 和 单条更新（本地归档 `results/search-arena/update.json`）。

## Arena 合成记录

两名同模型候选独立实现词法对照，均得到相同的首位与前五命中数。按可复现性、对照公平性、逐题证据和可维护性四项各 5 分，主评 A 为 4/4/5/4，B 为 5/5/4/4。采用 B 的四轮轮换建库与跨轮排序断言，合入 A 的逐次 URI 校验、无内容 FTS 表以及重开加首查指标。最终各检索方案共用一份冻结输入。未采用 trigram 和事后阈值调优，以保持词法对照的分词条件并避免在唯一负例上校准。

本会话的子代理席位未提供配置中的 Claude 和 Grok。另用无工具的 CLI 评审，返回 A 17、B 18，同样选 B；该 CLI 报告模型路由为 deepseek-flash，配置指定的 Opus 身份未确认，Grok CLI 未登录。两名候选均完成。最终脚本重跑了四条路径。统一核验按实际 URI 重算 12 个配置 × 27 条查询的排名，并独立重建全部 54 个 RRF 前五列表；Meilisearch 和语义组重跑的前五顺序一致。
