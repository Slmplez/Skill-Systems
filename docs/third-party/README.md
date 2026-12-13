# Data sources

The six [demo guides](../../examples/skills) are original examples. The larger evaluation catalogs, model weights and historical run directories are separate downloads or local artifacts.

- [Catalog identities](../../workflow/benchmark/search-arena/catalog-ids.json) contain the URI and name of each loaded guide from [agentic-awesome-skills at 65fcb12](https://github.com/sickn33/agentic-awesome-skills/tree/65fcb128b1539cd95349a0bd31c1fb348f69f782). See the [MIT notice](agentic-awesome-skills-LICENSE.txt) and [corpus lock](../../workflow/benchmark/corpus.json).
- [Selection fixtures](../../workflow/live/selection-cases.json) and their [saved decisions](../../results/selection-20261212.json) include candidate descriptions from [Anthropic Skills at e4bb5d9](https://github.com/anthropics/skills/tree/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills) for PDF, DOCX and canvas design. See the license in each upstream skill directory and [Apache-2.0](../../LICENSE).
- [SkillRet rankings](../../results/skillret-20261212) record evaluation outputs against the [SKILLRET public benchmark](https://huggingface.co/datasets/anonymous-ed-benchmark/SKILLRET). Recomputing judgments requires the source split. See the [independent evaluator](../../workflow/benchmark/search-arena/verify-skillret.py).
