# Skills Hub MCP

**Give your agent one relevant skill, a choice to clarify, or a clear “no match.”**

[简体中文](README.zh-CN.md) · [Quick start](#quick-start) · [Connect an agent](#connect-an-agent) · [Benchmarks](#benchmarks) · [Roadmap](DEVELOPMENT-PLAN.md)

![Skills Hub routes the same request to ambiguous, selected or no_match depending on the framework and available guides.](docs/skills-hub.svg)

Skills Hub is a local MCP server for teams with a growing collection of `SKILL.md` files. Your agent describes the current task, gets a decision and reads the chosen guide on demand. The rest of the catalog stays out of its prompt.

- **Choose by intent.** “Convert this PDF to PowerPoint” selects the slide guide. Asking for both formats returns options.
- **Make uncertainty useful.** When React and Angular guides both fit, the agent can ask which framework you use. An unsupported stack can return `no_match`.
- **Check what you read.** The bundled client verifies guide and attachment contents against the skill manifest before returning them.

## Quick start

Use Node.js 24 and npm. The six [example guides](examples/skills) run locally without API keys, Python or model downloads.

```sh
git clone https://github.com/Slmplez/Skill-Systems.git
cd Skill-Systems
npm ci
npm start
```

In a second terminal, run these from the same directory. Change only the framework and watch the decision change.

```sh
npm run skills:select -- "Set up global state management"
npm run skills:select -- "Set up global state management" --context React
npm run skills:select -- "Set up global state management" --context Vue
```

| Context | Decision | What the agent can do next |
| --- | --- | --- |
| Omitted | `ambiguous` · `needs_context` | Ask which framework to use |
| React | `selected` · `react-state-management` | Read the selected guide |
| Vue | `no_match` · `context_mismatch` | Report that the demo has no Vue guide |

Read the selected guide or a specific attachment. The first command returns `skill://demo/pptx/SKILL.md` with `verified: true`. The second reads the PDF form checklist.

```sh
npm run skills:select -- "Convert this PDF to PowerPoint" --read 1
npm run skills:search -- "PDF" --read 1 --file FORMS.md
```

These commands return instructions. Your agent decides whether to act on them. File verification checks integrity, so review the source before trusting a guide.

## Connect an agent

Use **Streamable HTTP**. Start with just the first endpoint for a single decision per task. The bundled client pins MCP `2026-07-28`.

| Server URL | Tool | Response |
| --- | --- | --- |
| `http://127.0.0.1:7319/select` | `select_skill` | One decision, a reason and at most one selected skill |
| `http://127.0.0.1:7319/adaptive` | `search_skills` | Up to five candidates with optional context and ranking details |
| `http://127.0.0.1:7319/ranked` | `search_skills` | Model-free BM25F ranking |

For hosts that accept an `mcpServers` URL map, add this entry to the host configuration.

```json
{
  "mcpServers": {
    "skills-hub": { "url": "http://127.0.0.1:7319/select" }
  }
}
```

Call `select_skill` with `{"query":"Set up global state management","context":"React"}`. Only `query` is required. Supply the stack explicitly, add `explain: true` for available ranking details, or use `project` to scope previously recorded feedback. The server does not inspect your workspace.

On `selected`, use `skill.uri` with the MCP Skills extension to fetch the manifest and read the file. Hosts need Skills support for that step. The [CLI](client.mjs) demonstrates the complete read path. On `ambiguous`, inspect `options` and clarify. On `no_match`, stop or reformulate the task.

## Bring your own skills

Point the server at a parent directory containing one folder per skill. For example, save this as `my-skills/release-notes/SKILL.md`.

```md
---
name: release-notes
description: Draft release notes from merged pull requests and flag breaking changes.
---

Group changes by user impact. Include a migration step for every breaking change.
```

Stop the demo and restart from the repository root. Pick a stable URI prefix for your collection.

**macOS / Linux**

```sh
SKILLS_HUB_ROOT=./my-skills SKILLS_HUB_PREFIX=team SKILLS_HUB_TRACE=0 npm start
```

**PowerShell**

```powershell
$env:SKILLS_HUB_ROOT = './my-skills'
$env:SKILLS_HUB_PREFIX = 'team'
$env:SKILLS_HUB_TRACE = '0'
npm start
```

Try `npm run skills:select -- "release-notes" --read 1`. Restart after editing a folder-based catalog. For versioned imports and rollback, see the [local registry guide](RESEARCH.md#发布与回退).

**Local data.** The server binds to loopback. By default it writes a trace to `results/wire.jsonl`. The select and adaptive endpoints omit query text, while other routes may log it. Set `SKILLS_HUB_TRACE=0` to disable tracing. Project labels separate feedback histories and provide no access control.

## Benchmarks

**44 of 56** English and Chinese queries ranked the target skill first with optional semantic reranking, up from **24 of 56** with the previous reranker. The frozen evaluation used 3,089 guides, 14 intents, two languages and two stack contexts per intent.

| Candidate ranking | Hit@1 | Hit@5 | MRR@5 |
| --- | ---: | ---: | ---: |
| Classic reranking | 24/56 | 33/56 | 0.4917 |
| Append the stack to the query | 34/56 | 42/56 | 0.6622 |
| Semantic reranking | **44/56** | **49/56** | **0.8274** |

The semantic run missed seven targets in the top five and returned a candidate on one of 16 negative controls. All four exact names ranked first. These figures measure **candidate retrieval** with the optional Edge model and translation. They do not measure the six-guide demo, single-skill decisions or task completion.

```sh
npm test
npm run benchmark:check
```

The offline check validates archived rankings, metrics and recorded decisions. It makes no new model calls. [Inspect the questions](workflow/benchmark/search-arena/context-confirm.json) · [Review the results](results/context-20261212/v2/confirm.json) · [Run the model evaluation](workflow/benchmark/search-arena/RERANK-20261212.md) · [Data sources](docs/third-party/README.md)

## Explore and contribute

- [Retrieval experiments](RESEARCH.md) cover lexical search, hybrid models, project feedback and versioning. The detailed engineering notes are in Chinese.
- [Multi-skill workflows](workflow/live/README.md) and [post-task review](workflow/dream/README.md) are separate prototypes. The default server serves guides without running those workflows.
- **Found a wrong match?** [Open an issue](https://github.com/Slmplez/Skill-Systems/issues/new) with a sanitized query, context, candidate names and descriptions, expected decision and actual result. Ambiguous cases and missing skills are especially useful.

[Apache License 2.0](LICENSE)
