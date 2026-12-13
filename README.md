<h1 align="center"><img src="docs/mark.svg" width="42" height="42" align="absmiddle" alt=""> Skills Hub MCP</h1>

<p align="center">A local MCP server that finds the right <code>SKILL.md</code> for a task.</p>
<p align="center">
  <img src="docs/badges.svg" width="388" alt="Node.js 24 · MCP 2026-07-28 · Apache 2.0">
</p>
<p align="center"><a href="README.zh-CN.md">简体中文</a> · <a href="#run-locally">Quick start</a> · <a href="#mcp-configuration">MCP configuration</a> · <a href="#retrieval-tests">Benchmarks</a></p>

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/select.png">
  <img src="docs/select.gif" width="100%" alt="The same request returns two options without context, selects the React guide with React, and returns no match for Vue.">
</picture>

## Run locally

You'll need Node.js 24 and npm. The default search runs without a model or API key.

```sh
git clone https://github.com/Slmplez/Skill-Systems.git
cd Skill-Systems
npm ci
npm start
```

Open a second terminal in the same directory to try the three calls from the demo.

```sh
node client.mjs --mode select "Set up global state management"
node client.mjs --mode select "Set up global state management" --context React
node client.mjs --mode select "Set up global state management" --context Vue
```

The [sample directory](examples/skills) has guides for Angular and React. The first call returns `ambiguous` and lists both options. The second selects `react-state-management`. There's no Vue guide, so the last call returns `no_match`.

Add `--read 1` to fetch the selected file. The [client](client.mjs) checks the file against its manifest before printing it. Skills Hub doesn't run the instructions.

## Use your own directory

Set `SKILLS_HUB_ROOT` to the directory that contains your skill folders. For a file at `my-skills/release-notes/SKILL.md`, start the server with the following settings.

```sh
SKILLS_HUB_ROOT=./my-skills SKILLS_HUB_PREFIX=team npm start
```

The equivalent in PowerShell is

```powershell
$env:SKILLS_HUB_ROOT = './my-skills'
$env:SKILLS_HUB_PREFIX = 'team'
npm start
```

The prefix gives this guide the URI `skill://team/release-notes/SKILL.md`. Restart the server after editing files. See [an example file](examples/skills/pptx/SKILL.md) for the required `name` and `description` fields.

## MCP configuration

The server listens on loopback over Streamable HTTP. For clients that accept an `mcpServers` map, add this entry.

```json
{
  "mcpServers": {
    "skills-hub": { "url": "http://127.0.0.1:7319/select" }
  }
}
```

Call `select_skill` with `{"query":"Set up global state management","context":"React"}`. Only `query` is required. The caller supplies the context. Skills Hub doesn't scan your project.

To read the selected guide, pass `skill.uri` to `skills/get` and fetch the file with `resources/read`. This requires a client with MCP Skills support. The bundled client uses MCP `2026-07-28`.

If your agent needs a shortlist, change the URL path to `/adaptive` and call `search_skills` for up to five results. Use `/ranked` for plain BM25F search.

By default the server writes request traces to `results/wire.jsonl`. The `/select` and `/adaptive` routes omit query text. Other routes can log it. Set `SKILLS_HUB_TRACE=0` before starting the server to disable tracing.

## Retrieval tests

We tested how often the right guide came first among 3,089 skills. The [56 queries](workflow/benchmark/search-arena/context-confirm.json) cover 14 tasks, each in English and Chinese with two different technology stacks.

![First-place hits rose from 13 to 23 out of 28 in Chinese. Both methods scored 21 out of 28 in English.](docs/hit1.svg)

Appending the stack to the query put the right guide first 34 times. With the optional Edge model, translation and semantic reranking, that rose to 44. All ten additional hits came from Chinese queries.

Even with reranking, seven queries missed the target in the top five. The test measures retrieval. It doesn’t score the final `select_skill` decision. See the [evaluation notes](workflow/benchmark/search-arena/RERANK-20261212.md) and [per-query results](results/context-20261212/v2/confirm.json).

```sh
npm test
npm run benchmark:check
```

The second command checks saved results offline. It doesn't rerun the models.

[Research notes](RESEARCH.md) · [Roadmap](DEVELOPMENT-PLAN.md) · [Apache 2.0](LICENSE)
