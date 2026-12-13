# Skills Hub 精排与近邻校正

2026-12-12 · [前轮基线及模型安装](HUB-20261212.md) · [公开集独立复算](../../../results/skillret-20261212/verification.json) · [本地对照记录](../../../results/rerank-20261212/)

**建议保留当前默认排序。** 如果使用 SkillRet GPU 模型且更看重前五候选覆盖，可以试用近邻校正。首位自动选择和混合检索在本地测试中未获益。通用 Cross-Encoder 仅用于离线实验。现有 7319 和 7321 服务均未切换模型。

## 公开集

依照[固定版本的 SkillRet](https://huggingface.co/datasets/anonymous-ed-benchmark/SKILLRET/tree/2952a620e1ed7cd7037934d96ac918f44da03e1e)，使用 6,006 个技能、4,392 条英文查询和 7,187 个相关性标注。复用元数据、短正文、长正文三路单位向量，求均值后归一化。标注只进入评分器。已多次使用这份公开测试集，以下结果属于探索性比较。

| 方法 | nDCG@10 | Recall@10 | Hit@1 | Hit@5 |
|---|---:|---:|---:|---:|
| [三路基线](../../../results/skillret-20261212/fusion-long.json) | 82.40% | 88.78% | 81.74% | 93.21% |
| [Cross-Encoder 单独精排](../../../results/skillret-20261212/cross-only.json) | 61.57% | 88.78% | 43.03% | 81.51% |
| [Cross-Encoder 融合](../../../results/skillret-20261212/cross-blend.json) | 82.35% | 88.78% | 81.74% | 93.17% |
| [全局均值校正](../../../results/skillret-20261212/centroid.json) | 82.10% | 88.66% | 81.26% | 93.01% |
| [近邻校正](../../../results/skillret-20261212/neighbors.json) | **82.67%** | **88.94%** | **81.99%** | **93.31%** |

近邻校正的 nDCG@10 增加 0.2675 个百分点。按查询做 10,000 次配对自助抽样，95% 区间为 +0.056 至 +0.478 个百分点。Recall@10、Hit@1 和 Hit@5 的差值区间均包含零。该分析假设查询独立，未校正多重比较和方案选择。

## 算法与成本

- [近邻校正](../../../neighbors.py)对每个文档向量计算与其余文档的余弦相似度，排除自身，取最相近 10 个文档的平均值。查询时从原始余弦分数中减去该值的 0.15 倍，降低密集区域内候选的分数。全局对照减去文档与全库均值向量点积的 0.25 倍。两项系数为实验设定。
- 近邻校正按 256 行分块，计算量随目录规模平方增长。10 个或更少的条目不启用。每次目录更新都重算校正项，文档向量继续复用原缓存。6,006 个文档的两项校正合计计算约 0.31 秒，未含向量加载、检索和进程启动。
- [Cross-Encoder](cross-eval.py)使用[固定版本的 MS MARCO MiniLM-L6-v2](https://huggingface.co/cross-encoder/ms-marco-MiniLM-L6-v2/tree/233902d25c440f23af6f7d6e94d2946bac0bee0a)，输入为查询与候选名称、说明。只重排三路基线的前 10 名，候选集合不变。按原始排名和模型排名加权求和，每路使用 `1/(4+从零开始的排名)`。
- [本地开发记录](../../../results/rerank-20261212/cross-dev.json)使用已归档的英文候选，61 题选择融合权重，另外 28 题复核。0.2 是非零权重中开发集 MRR 最高的一项，与原排序持平，两者在复核题中均首位命中 21/28。单条非空候选列表的模型预热后附加耗时中位数 6.06 毫秒，P95 为 9.00 毫秒。该实验仅覆盖英文，不能推断中文收益。
- [公开集批处理](../../../results/rerank-20261212/cross-run.json)在 RTX 4060 Ti 上使用 FP16、长度上限 320 和批量 64，43,920 对输入耗时 33.33 秒，未含模型启动。批处理吞吐量不能推算单次 MCP 请求延迟。

## 本机 MCP 验收

3,089 条目录，SkillRet 0.6B 元数据向量，64 道中英文正例与 12 道负例。启用磁盘向量缓存，关闭查询缓存。两个配置各跑五轮，每轮包含 76 道题。时间取各轮分位数的中位数。

| 配置 | 首位 /64 | 前五 /64 | 负例有候选 /12 | P50 毫秒 | P95 毫秒 |
|---|---:|---:|---:|---:|---:|
| [纯向量基线](../../../results/rerank-20261212/local-base.json) | 58 | 63 | 12 | 74.70 | 84.78 |
| [纯向量加校正](../../../results/rerank-20261212/local-neighbors.json) | 56 | 64 | 12 | 66.67 | 75.59 |
| 混合基线 | 51 | 62 | 4 | 74.88 | 83.35 |
| 混合加校正 | 51 | 61 | 4 | 65.97 | 75.42 |

本地测试只用了元数据，公开集使用三路文档向量。两次本地运行先后执行，期间显卡还有其他负载。不能将延迟差异归因于校正。启用开关后，所有使用该服务向量分数的路径都会受到影响，包括混合与自适应检索。

## 复现

先按[原实验说明](HUB-20261212.md)准备目录、GPU 环境、SkillRet 三路向量缓存和基线排名。只复核已存档结果可直接在仓库根目录运行 `npm test` 和 `npm run benchmark:check`。

```powershell
$a = 'workflow/benchmark/search-arena'
$py = '.hub-cache/skillret-embed/venv/Scripts/python.exe'
$out = 'results/skillret-20261212'
& '.hub-cache/skillret-embed/venv/Scripts/hf.exe' download cross-encoder/ms-marco-MiniLM-L6-v2 model.safetensors config.json tokenizer.json --revision 233902d25c440f23af6f7d6e94d2946bac0bee0a --local-dir .hub-cache/cross-encoder
& $py -I "$a/cross-eval.py" --public
& $py -I "$a/skillret-calibrate.py"
foreach ($id in 'cross-only','cross-blend','centroid','neighbors') {
  node "$a/skillret.mjs" --ranker $id --input ".hub-cache/$id.json" --results $out
}
& $py -I "$a/verify-skillret.py" --results $out
npm run benchmark:hub -- --model skillret --vector-cache .hub-cache/vectors --output .hub-cache/base.json
npm run benchmark:hub -- --model skillret --vector-cache .hub-cache/vectors --neighbors --output .hub-cache/neighbors-hub.json
```

公开集命令会更新相应存档。试用服务时可在新的 PowerShell 终端运行以下命令。将开关改为 `0` 并重启即可恢复。

```powershell
$env:SKILLS_HUB_ROOT = '.corpus/benchmark-aas/skills'
$env:SKILLS_HUB_PREFIX = 'bench'
$env:SKILLS_HUB_MODEL = 'skillret'
$env:SKILLS_HUB_VECTOR_CACHE = '.hub-cache/vectors'
$env:SKILLS_HUB_NEIGHBORS = '1'
$env:SKILLS_HUB_TRACE = '0'
node serve.mjs 7322
```
