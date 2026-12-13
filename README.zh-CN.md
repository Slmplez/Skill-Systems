# Skills Hub MCP

**让 Agent 每次只读当前任务需要的 Skill。有歧义时追问，找不到时明确返回无匹配。**

[English](README.md) · [快速开始](#快速开始) · [接入-agent](#接入-agent) · [评测结果](#评测结果) · [开发路线](DEVELOPMENT-PLAN.md)

![同一个状态管理需求，未指定框架时需要澄清，指定 React 时选中指南，指定 Vue 时示例库无匹配。](docs/skills-hub.svg)

团队积累了几十份甚至几千份 `SKILL.md`，Agent 该读哪一份？Skills Hub 在本机提供一个 MCP 服务。Agent 先描述当前任务，拿到选择结果后再按 URI 读取指南和附件，无需把整个技能库塞进提示词。

- **识别输出目标。** “把 PDF 做成 PPT”会选演示文稿指南。要求同时交付两种格式时，会列出选项供确认。
- **区分相似技能。** React 和 Angular 都有状态管理指南。用户没说框架时，Agent 可以先问一句。
- **按需校验文件。** 内置客户端读取正文或附件时，先对照清单验证文件完整性。文件内容是否可信仍需自行判断。

## 快速开始

准备 Node.js 24 和 npm。仓库自带[六份示例指南](examples/skills)，无需 API Key、Python 或模型下载。

```sh
git clone https://github.com/Slmplez/Skill-Systems.git
cd Skill-Systems
npm ci
npm start
```

在第二个终端进入同一目录。保持任务不变，只调整框架参数。

```sh
npm run skills:select -- "Set up global state management"
npm run skills:select -- "Set up global state management" --context React
npm run skills:select -- "Set up global state management" --context Vue
```

| 框架 | 实际返回 | Agent 下一步 |
| --- | --- | --- |
| 未提供 | `ambiguous` · `needs_context` | 询问使用哪个框架 |
| React | `selected` · `react-state-management` | 读取 React 指南 |
| Vue | `no_match` · `context_mismatch` | 说明示例库里没有 Vue 指南 |

再试试中文指令。第一条返回 `skill://demo/pptx/SKILL.md` 的正文和 `verified: true`。第二条读取 PDF 指南里的表单检查单。

```sh
npm run skills:select -- "把 PDF 做成 PPT" --read 1
npm run skills:search -- "PDF" --read 1 --file FORMS.md
```

这两条命令只返回操作指南。实际制作幻灯片、填写表单等步骤由宿主 Agent 决定是否执行。

## 接入 Agent

使用 Streamable HTTP。只需要精准选择时，接入第一行的地址即可。内置客户端固定使用 MCP `2026-07-28`。

| 服务地址 | 工具 | 用途 |
| --- | --- | --- |
| `http://127.0.0.1:7319/select` | `select_skill` | 返回一个决策及原因，最多选中一个 Skill |
| `http://127.0.0.1:7319/adaptive` | `search_skills` | 结合上下文检索，最多返回五个候选，可查看排序依据 |
| `http://127.0.0.1:7319/ranked` | `search_skills` | 无需模型的 BM25F 检索 |

如果宿主支持 `mcpServers` 和 `url` 字段，可将以下条目合并到配置中。

```json
{
  "mcpServers": {
    "skills-hub": { "url": "http://127.0.0.1:7319/select" }
  }
}
```

调用 `select_skill` 时可传入 `{"query":"Set up global state management","context":"React"}`。只有 `query` 必填。通过 `context` 显式提供技术栈，服务不会扫描工作区。可用 `explain: true` 查看可用的排序信息，用 `project` 区分项目的历史反馈。

收到 `selected` 后，支持 MCP Skills 扩展的宿主可用 `skill.uri` 获取清单并读取文件，完整流程见[客户端代码](client.mjs)。收到 `ambiguous` 时按 `options` 追问，收到 `no_match` 时停止选取或改写需求。

## 接入自己的技能库

每个 Skill 放在独立子目录中。比如新建 `my-skills/release-notes/SKILL.md`，写入以下内容。

```md
---
name: release-notes
description: 根据合并的拉取请求整理发布说明，标记不兼容变更。
---

按用户受到的影响分组。每项不兼容变更都要给出迁移步骤。
```

停止示例服务，在仓库根目录重新启动。为自己的技能库设置固定的 URI 前缀。

**PowerShell**

```powershell
$env:SKILLS_HUB_ROOT = './my-skills'
$env:SKILLS_HUB_PREFIX = 'team'
$env:SKILLS_HUB_TRACE = '0'
npm start
```

**macOS / Linux**

```sh
SKILLS_HUB_ROOT=./my-skills SKILLS_HUB_PREFIX=team SKILLS_HUB_TRACE=0 npm start
```

执行 `npm run skills:select -- "release-notes" --read 1` 检查结果。直接修改目录后请重启服务。需要维护多个修订版时，参见[导入与回退](RESEARCH.md#发布与回退)。

**本地数据。** 服务只监听回环地址。默认跟踪文件为 `results/wire.jsonl`。`/select` 和 `/adaptive` 省略查询正文，其他入口可能记录原文。设置 `SKILLS_HUB_TRACE=0` 可以关闭跟踪。`project` 只对反馈记录分组，不提供访问控制。

## 评测结果

在 **3,089 份指南**组成的目录中，启用语义重排后，目标 Skill 排在第一位的次数从 **24/56 提升到 44/56**。这组冻结测试包含 14 个任务意图，每个意图分别用中英文和两种技术栈组合测试。

| 候选排序方法 | 首位命中 | 前五命中 | MRR@5 |
| --- | ---: | ---: | ---: |
| 旧版重排 | 24/56 | 33/56 | 0.4917 |
| 直接在查询后追加技术栈 | 34/56 | 42/56 | 0.6622 |
| 语义重排 | **44/56** | **49/56** | **0.8274** |

语义重排仍有 7 道题未进入前五。另测的 16 道负例中有 1 道误返候选，4 道精确名称题全部首位命中。这里评估的是启用 Edge 模型和翻译后的**候选排序**，不能用来推断默认示例库的表现、单个 Skill 的选择准确率或最终任务成功率。

```sh
npm test
npm run benchmark:check
```

离线检查会复核归档排名、指标和已有的选择记录，不会重新调用模型。[查看验收题](workflow/benchmark/search-arena/context-confirm.json) · [逐题结果](results/context-20261212/v2/confirm.json) · [模型评测说明](workflow/benchmark/search-arena/RERANK-20261212.md) · [数据来源](docs/third-party/README.md)

## 深入使用与参与开发

- [研究记录](RESEARCH.md)介绍混合检索、项目反馈和版本管理。
- [多 Skill 编排](workflow/live/README.md)和[任务复盘](workflow/dream/README.md)是独立原型。默认 MCP 服务只提供检索和读取，不会自动执行这两套流程。
- **遇到误选？** 欢迎[提交一个最小案例](https://github.com/Slmplez/Skill-Systems/issues/new)，附上脱敏后的任务、上下文、候选名称与描述、预期决策和实际结果。特别欢迎容易混淆或本应返回无匹配的案例。

[Apache License 2.0](LICENSE)
