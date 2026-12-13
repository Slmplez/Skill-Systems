# 双语留出集 v1

2026-12-12。出题者只查看冻结目录里的名称、说明、标签和旧题目标，在查看任何本轮检索结果前锁定题集。题集检验 Hub 能否根据中英文任务描述，把尚无双语标签的合适指南排进前五。

## 数据与选题

- 数据源是 [fixtures.mjs](fixtures.mjs) 校验的 3,089 条目录记录。解压后的语料清单 SHA-256 为 `afee4d08dabd1f1e76e6bdcb78d94fc218167719197fe79530480893fc45da5f`。
- [holdout.json](holdout.json) 原始文件使用 UTF-8 和 LF。SHA-256 为 `be26611fe27697b8632c890629b5cae3422130143fbfbd8eb02ee65521656d78`。评分前应先校验此摘要。后续更正另存新版本。
- 32 个正例意图各写一条中文请求和一条英文请求，覆盖团队运营、财务、采购物流、文档编辑、网站维护、设计、数据处理、移动端、基础设施及开发工具。每对保持目标、输入和限制一致。既包含日常措辞，也保留用户实际会提供的产品名、协议或文件格式。
- 先排除有标签的条目以及既有组、迁移组用过的目标，再根据任务需要的交付物区分相近条目。共 34 个目标 URI。30 对各指定一个目标，2 对各接受两个同样适用的目标。每位候选都与其余目录条目竞争。
- 6 对负例中，4 对要求现场操作或无法远程获取的感官信息，2 对是可以直接作答的简单问题。共 12 题。这些题应允许不选任何指南。检索返回候选和宿主实际误选应分别统计。

## 如何计分

对每个查询取第一次命中任一指定 URI 的名次。按正例分别计算首位命中、前五命中和前五截断倒数排名，未命中的倒数排名记零。按语言分别报告 32 题的结果，并统计两种语言都命中的意图数，分母为 32。单独报告负例中至少返回一项的数量，分母为 12。比较两套系统时按意图配对，同一意图的两种语言共享抽样单位。

这是根据目录说明人工编写的任务，缺少真实流量权重和第二位独立评审。未标注但同样可用的指南可能被计为漏检。多数负例涉及现场操作，无法据此估计所有拒答场景。正例衡量候选发现，交付质量还需要独立执行检查。调参只用既有组和迁移组。如果根据本版错题调整算法，需要再冻结一组新题检验泛化。

## 冻结校验

本次对原文件运行了下列检查，核实 76 个 ID 和问题均唯一，38 对语言与目标一致，目标均在语料中、无标签且与旧题不重叠。可在项目根目录用 PowerShell 复核。

```powershell
@'
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {documents, cases, hash, corpusSha256} from './workflow/benchmark/search-arena/fixtures.mjs';
const bytes = readFileSync('workflow/benchmark/search-arena/holdout.json');
assert.equal(hash(bytes), 'be26611fe27697b8632c890629b5cae3422130143fbfbd8eb02ee65521656d78');
const rows = JSON.parse(bytes);
const unseen = new Set(documents.filter(d => !d.tags).map(d => d.uri));
for (const q of cases) for (const uri of q.gold) unseen.delete(uri);
const pairs = Map.groupBy(rows, q => q.pair);
assert.equal(new Set(rows.map(q => q.id)).size, rows.length);
assert.equal(new Set([...rows,...cases].map(q => q.query)).size, rows.length + new Set(cases.map(q => q.query)).size);
for (const [pair, queries] of pairs) {
  assert.deepEqual(queries.map(q => q.language).sort(), ['en','zh']);
  assert.deepEqual(queries[0].gold, queries[1].gold);
  for (const q of queries) {
    assert.equal(q.id, pair+'-'+q.language);
    assert.equal(/\p{Script=Han}/u.test(q.query), q.language==='zh');
    assert.ok(q.query.trim());
    assert.equal(new Set(q.gold).size, q.gold.length);
    for (const uri of q.gold) assert.ok(unseen.has(uri), uri);
  }
}
const targets = new Set(rows.flatMap(q => q.gold));
const negative = rows.filter(q => !q.gold.length).length;
assert.ok(targets.size >= 24 && negative >= 8 && rows.length-negative >= 48);
console.log({corpusSha256, sha256:hash(bytes), rows:rows.length, pairs:pairs.size, targets:targets.size, positive:rows.length-negative, negative, multi:rows.filter(q=>q.gold.length>1).length});
'@ | node --input-type=module
```
