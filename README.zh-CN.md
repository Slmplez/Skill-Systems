<h1 align="center"><img src="docs/mark.svg" width="42" height="42" align="absmiddle" alt=""> Skills Hub MCP</h1>

<p align="center">用一个本地 MCP 服务，从你的技能库里选出当前任务需要的 <code>SKILL.md</code>。</p>
<p align="center">
  <img src="docs/badges.svg" width="388" alt="Node.js 24 · MCP 2026-07-28 · Apache 2.0">
</p>
<p align="center"><a href="README.md">English</a> · <a href="#在本机运行">快速开始</a> · <a href="#接入-mcp-客户端">MCP 配置</a> · <a href="#检索效果">评测</a></p>

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/select.png">
  <img src="docs/select.gif" width="100%" alt="同一句状态管理请求，未指定框架时列出两个选项，指定 React 后选中对应指南，指定 Vue 时没有匹配。">
</picture>

## 在本机运行

需要 Node.js 24 和 npm。默认检索不需要下载模型或配置 API Key。

```sh
git clone https://github.com/Slmplez/Skill-Systems.git
cd Skill-Systems
npm ci
npm start
```

另开一个终端，进入仓库目录。动图里的三条命令只改了框架参数。

```sh
node client.mjs --mode select "Set up global state management"
node client.mjs --mode select "Set up global state management" --context React
node client.mjs --mode select "Set up global state management" --context Vue
```

[示例库](examples/skills)里有 Angular 和 React 两份状态管理指南。第一条返回 `ambiguous`，列出两个选项。指定 React 后会选中 `react-state-management`。库里没有 Vue 指南，所以第三条返回 `no_match`。

也可以直接用中文。下面的请求按输出格式选中 `pptx`。加上 `--read 1`，[客户端](client.mjs)会读取并校验指南正文，实际制作幻灯片的工作由 Agent 完成。

```sh
node client.mjs --mode select "把 PDF 做成 PPT" --read 1
```

## 换成自己的技能库

假设有一份指南放在 `my-skills/release-notes/SKILL.md`，把 `SKILLS_HUB_ROOT` 指向 `my-skills` 这一层。文件开头的 `name` 和 `description` 可以参照[这份示例](examples/skills/pptx/SKILL.md)。

先停掉示例服务。用 PowerShell 的话，执行下面三行。

```powershell
$env:SKILLS_HUB_ROOT = './my-skills'
$env:SKILLS_HUB_PREFIX = 'team'
npm start
```

macOS 或 Linux 下可以写成一行。

```sh
SKILLS_HUB_ROOT=./my-skills SKILLS_HUB_PREFIX=team npm start
```

这里的 `team` 是 URI 前缀，这份指南的地址就是 `skill://team/release-notes/SKILL.md`。直接修改目录里的文件后，需要重启服务。

## 接入 MCP 客户端

服务只监听本机，使用 Streamable HTTP。客户端如果支持 `mcpServers`，可以把下面的配置合并进去。

```json
{
  "mcpServers": {
    "skills-hub": { "url": "http://127.0.0.1:7319/select" }
  }
}
```

调用 `select_skill` 时传入 `{"query":"把 PDF 做成 PPT"}` 即可。技术栈等信息可以放在 `context` 里，服务不会自己扫描项目目录。

拿到 `skill.uri` 后，用 `skills/get` 获取清单，再用 `resources/read` 读取文件。这一步需要客户端支持 MCP Skills 扩展。仓库自带的客户端使用 MCP `2026-07-28`。

如果想让 Agent 自己比较几份指南，把地址末尾的 `/select` 换成 `/adaptive`，调用 `search_skills`，最多返回五个候选。只用 BM25F 做关键词检索可以接 `/ranked`。

服务默认把请求记录写入 `results/wire.jsonl`。`/select` 和 `/adaptive` 会省略查询正文，其他入口可能记录原文。启动前设置 `SKILLS_HUB_TRACE=0` 可以关闭记录。

## 检索效果

我们用同一个包含 3,089 份指南的目录，比较了两种利用技术栈信息的办法。[测试集](workflow/benchmark/search-arena/context-confirm.json)里有 14 个任务，每个任务用中英文各写一遍，再分别指定两种技术栈，共 56 条查询。

![中文首位命中从 13/28 提升到 23/28，英文两种方法均为 21/28。](docs/hit1-zh.svg)

直接把技术栈拼到查询末尾，56 次查询里有 34 次把目标指南排在第一位。启用 Edge 模型、翻译和语义重排后，首位命中 44 次，多出的 10 次都来自中文查询。

语义重排仍有 7 次没能把目标排进前五。这组实验测的是候选排序，不能用来判断 `select_skill` 的选择准确率。详见[实验记录](workflow/benchmark/search-arena/RERANK-20261212.md)和[逐条结果](results/context-20261212/v2/confirm.json)。

```sh
npm test
npm run benchmark:check
```

第二条命令用仓库里的存档离线复核结果，不会重新跑模型。

[研究笔记](RESEARCH.md) · [开发计划](DEVELOPMENT-PLAN.md) · [Apache 2.0 许可证](LICENSE)
