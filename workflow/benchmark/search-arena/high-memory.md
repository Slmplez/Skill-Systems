# SkillRet 8B retrieval and top-20 reranking

This is a **future GPU run**. The CLI and file formats were checked against [upstream 0cc508e](https://github.com/ThakiCloud/SKILLRET/tree/0cc508e6bfcfff1fe6352d90ff5957ba38a64bba). The checkpoints were not downloaded or run here. The [paper, §5](https://arxiv.org/html/2605.05726v3#S5) reports nDCG@10 of 0.8644 for retrieval and 0.8774 after reranking on the corrected split. These are external references.

Use a Linux host with Bash, `flock`, Git, uv, Node 24 with this project's dependencies, and a dedicated NVIDIA GPU 0. The paper used a B200. The [project](https://github.com/ThakiCloud/SKILLRET/blob/0cc508e6bfcfff1fe6352d90ff5957ba38a64bba/pyproject.toml) targets SM 100 and Python 3.13. Use a CUDA 12.8 build environment. The [lockfile](https://github.com/ThakiCloud/SKILLRET/blob/0cc508e6bfcfff1fe6352d90ff5957ba38a64bba/uv.lock) selects Torch 2.11.0+cu128, Transformers 5.3.0 and FlashAttention 2.8.3. The reranker requires FlashAttention 2. On another GPU, check the architecture and batch sizes before running.

## Prepare a clean run

Start at the Skills Hub root and keep the same Bash session. This uses our hash-checked 6,006 documents, 4,392 queries and 7,187 binary labels, independent of the current Hub dataset revision. Use a fresh directory because upstream skips existing JSON files and caches indexes.

```bash
set -euo pipefail
hub=$PWD
arena=workflow/benchmark/search-arena
node "$arena/skillret-download.mjs"
run=$(mktemp -d "$hub/.hub-cache/skillret-8b.XXXXXXXX")
echo "$run"
export SKILLRET_DATA_DIR="$run/data" SKILLRET_INDEX_DIR="$run/index"
export MODEL_BASE_DIR="$run/models" NUM_GPUS=1
for part in skills queries qrels; do
  mkdir -p "$SKILLRET_DATA_DIR/$part"
  ln -s "$hub/.hub-cache/skillret/$part.jsonl" "$SKILLRET_DATA_DIR/$part/test.jsonl"
done
git init -q "$run/upstream"
cd "$run/upstream"
git fetch --depth=1 https://github.com/ThakiCloud/SKILLRET.git 0cc508e6bfcfff1fe6352d90ff5957ba38a64bba
git checkout --detach FETCH_HEAD
uv sync --frozen --python 3.13
source .venv/bin/activate
python - <<'PY'
import os
from pathlib import Path
from huggingface_hub import snapshot_download
for name, revision in [
    ("ThakiCloud/SKILLRET-Embedding-8B", "2d4e641bd6c59076c190c6197db55f250f30807f"),
    ("ThakiCloud/SKILLRET-Reranker-0.6B", "8ccfa4b99fe23b48540adbb78fc36932bcf07eb2"),
]:
    snapshot_download(name, revision=revision, local_dir=Path(os.environ["MODEL_BASE_DIR"]) / name)
PY
```

## Run the two stages

The [embedding script](https://github.com/ThakiCloud/SKILLRET/blob/0cc508e6bfcfff1fe6352d90ff5957ba38a64bba/scripts/run_eval_embedding.sh) also runs its CPU BM25 baseline. The [reranker](https://github.com/ThakiCloud/SKILLRET/blob/0cc508e6bfcfff1fe6352d90ff5957ba38a64bba/scripts/run_eval_rerank.sh) uses those 20 embedding candidates without oracle insertion. Both models use a 32,768-token cap. Preserve the model directory names so [configuration lookup](https://github.com/ThakiCloud/SKILLRET/blob/0cc508e6bfcfff1fe6352d90ff5957ba38a64bba/skillret/config.py) applies the intended prompts and lengths.

```bash
export HF_HUB_OFFLINE=1
tier=ThakiCloud_SKILLRET-Embedding-8B
TOP_K=20 MODELS_FILTER=SKILLRET-Embedding-8B OUTPUT_DIR="$run/embed" \
  bash scripts/run_eval_embedding.sh
export first="$run/embed/$tier.json"
test -s "$first"
FIRST_STAGE_DIR="$run/embed" FIRST_STAGE_FILTER="$tier" RERANK_TOP_K=20 \
  MODELS_FILTER=SKILLRET-Reranker-0.6B OUTPUT_DIR="$run/rerank" \
  bash scripts/run_eval_rerank.sh
export second="$run/rerank/rerank_ThakiCloud_SKILLRET-Reranker-0.6B_${tier}_k20.json"
test -s "$second"
cd "$hub"
```

## Import and cross-check

[Upstream](https://github.com/ThakiCloud/SKILLRET/blob/0cc508e6bfcfff1fe6352d90ff5957ba38a64bba/skillret/eval.py) writes score maps in `retrieval.test`. Sort by score then descending skill ID for [TREC ties](https://github.com/usnistgov/trec_eval/blob/master/form_res_rels.c). Keep the raw files and logs under `$run`. The import stages both runs there and checks the upstream metrics rounded to five decimals before copying to the results directory.

```bash
python - <<'PY'
import json, math, os, subprocess
from pathlib import Path
pool = {}
for stage, name in [("first", "dense8b"), ("second", "rerank8b")]:
    source = Path(os.environ[stage])
    report = json.loads(source.read_bytes())
    scores = report["retrieval"]["test"]
    groups = {q: set(items) for q, items in scores.items()}
    if len(groups) != 4392 or any(len(items) != 20 for items in groups.values()) or (pool and pool != groups):
        raise ValueError("Expected the same 20 candidates per query in both stages")
    pool = groups
    rows = []
    for q, items in scores.items():
        if not all(map(math.isfinite, items.values())):
            raise ValueError(q)
        ranked = sorted(items, key=lambda sid: (items[sid], sid), reverse=True)
        rows.append({"id": q, "ranking": ranked[:10]})
    out = source.parents[1] / "imported"
    out.mkdir(exist_ok=True)
    raw = out.parent / (name + ".json")
    raw.write_text(json.dumps(rows), encoding="utf8")
    subprocess.run(["node", "workflow/benchmark/search-arena/skillret.mjs", "--ranker", name,
                    "--input", raw, "--results", out], check=True)
    measured = json.loads((out / (name + ".json")).read_bytes())["metrics"]
    for metric in ("NDCG@5", "NDCG@10", "Recall@10", "Completeness@10", "MAP@10"):
        if abs(measured[metric.lower().replace("@", "")] - report["metrics"]["test"][metric]) > 0.0000051:
            raise ValueError(f"{name} disagrees with upstream on {metric}")
PY
results=results/skillret-20261212
mkdir -p "$results"
cp "$run/imported/"{dense8b,rerank8b}.{json,rows.jsonl.gz} "$results/"
python "$arena/verify-skillret.py" --results "$results"
```

The final paired verification requires the existing `legacy` and `dense512` evidence pairs. Compare against paper aggregates descriptively. Report the two measured scores separately from those references.
