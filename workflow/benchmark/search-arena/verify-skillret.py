"""Independently score saved SkillRet rankings and bootstrap paired differences.

Run from the repository root with Python 3.11+ and NumPy:
    .hub-cache/skillret-embed/venv/Scripts/python.exe workflow/benchmark/search-arena/verify-skillret.py

Reads the frozen public test split and the summary/evidence pairs only. Does
not import the Node evaluator, re-run retrieval, or select model parameters.
"""

import argparse
import gzip
import hashlib
import json
import math
from pathlib import Path

import numpy as np


DATASET = {
    "repository": "anonymous-ed-benchmark/SKILLRET",
    "revision": "2952a620e1ed7cd7037934d96ac918f44da03e1e",
    "version": "v1.1-review",
    "split": "test",
    "files": {
        "skills": {"count": 6006, "bytes": 117606037,
                   "sha256": "1960453e422e4ba01977197580934ca3c02b2ac302dfa9c0d074707d961b7c81"},
        "queries": {"count": 4392, "bytes": 6053507,
                    "sha256": "4d07a35f40e597f8468c6dab480c95a1f9b40ecbde80274081ba2e7c643d0f6d"},
        "qrels": {"count": 7187, "bytes": 661204,
                  "sha256": "edbfae0b8109de460d54e27e6235b1b47316f34956744db0571ad1b4ddb860af"},
    },
}
METRICS = ("ndcg10", "ndcg5", "recall10", "completeness10", "hit1", "hit5", "map10", "mrr10")
BASELINES = ("legacy", "dense512", "fusion-long")
SEED, DRAWS = 20261212, 10_000
TOLERANCE = 1e-10


def check(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def split(data, name):
    path = data / f"{name}.jsonl"
    expected = DATASET["files"][name]
    check(path.stat().st_size == expected["bytes"] and sha256(path) == expected["sha256"],
          f"Unexpected test data: {path}")
    with path.open("rb") as stream:
        for count, line in enumerate(stream, 1):
            yield json.loads(line)
    check(count == expected["count"], f"Wrong record count: {path}")


def load_gold(data):
    skills = {row["id"] for row in split(data, "skills")}
    gold = {row["id"]: set(row["skill_ids"]) for row in split(data, "queries")}
    check(len(skills) == DATASET["files"]["skills"]["count"], "Duplicate skill IDs")
    check(len(gold) == DATASET["files"]["queries"]["count"], "Duplicate query IDs")
    labels = {query: set() for query in gold}
    for row in split(data, "qrels"):
        ids, skill = labels[row["query_id"]], row["skill_id"]
        check(row["relevance"] == 1 and skill in skills and skill not in ids, "Invalid qrel")
        ids.add(skill)
    check(gold == labels and all(1 <= len(ids) <= 3 for ids in labels.values()), "Inconsistent labels")
    return skills, labels


def score(ranks, k):
    ideal = sum(1 / math.log2(i + 2) for i in range(k))
    gains = {r: 1 / math.log2(r + 1) for r in ranks}
    first = min(ranks, default=math.inf)
    return (sum(gains.values()) / ideal,
            sum(g for r, g in gains.items() if r <= 5) / ideal,
            len(ranks) / k, len(ranks) == k, first == 1, first <= 5,
            sum(i / rank for i, rank in enumerate(ranks, 1)) / k, 1 / first)


def verify_summary(name, reported, scores, underfilled):
    metrics = dict(zip(METRICS, scores.mean(axis=0).tolist(), strict=True))
    check(reported["queries"] == len(scores) and reported["underfilled10"] == int(underfilled.sum()),
          f"{name}: incorrect counts")
    for key, actual in metrics.items():
        check(abs(actual - reported[key]) <= TOLERANCE, f"{name}: incorrect {key}")
    return metrics


def verify_run(path, skills, labels):
    report = json.loads(path.read_bytes())
    name = path.stem
    check(report["dataset"] == DATASET and report["ranker"]["name"] == name, f"{name}: run identity")
    rows = path.with_suffix(".rows.jsonl.gz")
    evidence = {"file": rows.name, "sha256": sha256(rows)}
    check(report["evidence"] == evidence, f"{name}: incorrect evidence filename or digest")
    scores, short = {}, set()
    with gzip.open(rows, "rb") as stream:
        for line in stream:
            record = json.loads(line)
            query, ranked = record["id"], record["ranking"]
            check(query in labels and query not in scores, f"{name}: unknown or duplicate query {query}")
            check(isinstance(ranked, list) and len(ranked) == len(set(ranked)) <= 10 and set(ranked) <= skills,
                  f"{name}: invalid ranking for {query}")
            if len(ranked) < 10:
                short.add(query)
            gold = labels[query]
            ranks = sorted(ranked.index(skill) + 1 for skill in gold.intersection(ranked))
            check(record["k"] == len(gold) and record["relevantRanks"] == ranks,
                  f"{name}: incorrect derived labels for {query}")
            scores[query] = score(ranks, len(gold))
    check(scores.keys() == labels.keys(), f"{name}: incomplete query coverage")
    # Align runs by query ID even if an evidence file has a different row order.
    values = np.array([scores[q] for q in labels])
    underfilled = np.array([q in short for q in labels])
    groups = np.array([len(ids) for ids in labels.values()])
    metrics = verify_summary(name, report["metrics"], values, underfilled)
    check(set(report["byK"]) == {"1", "2", "3"}, f"{name}: wrong k groups")
    for k in (1, 2, 3):
        subset = groups == k
        verify_summary(f"{name}, k={k}", report["byK"][str(k)], values[subset], underfilled[subset])
    return values, {"queries": len(values), "underfilled10": len(short), "metrics": metrics,
                    "summarySha256": sha256(path), "evidence": evidence}


def bootstrap(runs):
    """Draw identical query indices for every system and metric, in bounded batches."""
    matrix = np.column_stack(list(runs.values()))
    n = len(matrix)
    rng = np.random.default_rng(SEED)
    samples = np.empty((DRAWS, matrix.shape[1]))
    for start in range(0, DRAWS, 100):
        batch = samples[start:start + 100]
        # Counts per query avoid materializing a [draws, queries, systems, metrics] array.
        indices = rng.integers(n, size=(len(batch), n)) + np.arange(len(batch))[:, None] * n
        counts = np.bincount(indices.ravel(), minlength=indices.size).reshape(indices.shape)
        batch[:] = counts @ matrix / n
    resampled = dict(zip(runs, np.hsplit(samples, len(runs)), strict=True))
    comparisons = {}
    for baseline in BASELINES:
        comparisons[baseline] = {}
        for name, values in runs.items():
            if name == baseline:
                continue
            diff = values - runs[baseline]
            interval = np.percentile(resampled[name] - resampled[baseline], [2.5, 97.5], axis=0)
            comparisons[baseline][name] = {
                metric: {"delta": float(diff[:, i].mean()), "ci95": interval[:, i].tolist()}
                for i, metric in enumerate(METRICS)
            }
    return comparisons


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data", type=Path, default=Path(".hub-cache/skillret"))
    parser.add_argument("--results", type=Path, default=Path("results/skillret-20261212"))
    args = parser.parse_args()
    skills, labels = load_gold(args.data)
    output = args.results / "verification.json"
    # Runtime manifests in this directory describe model settings, not rankings.
    paths = []
    for path in sorted(set(args.results.glob("*.json")) - {output}):
        fields = json.loads(path.read_bytes())
        if "evidence" in fields or ("ranker" in fields and "metrics" in fields):
            paths.append(path)
    check({p.with_suffix(".rows.jsonl.gz") for p in paths} == set(args.results.glob("*.rows.jsonl.gz")),
          "Every summary must have a matching evidence file and vice versa")
    runs, summaries = {}, {}
    for path in paths:
        runs[path.stem], summaries[path.stem] = verify_run(path, skills, labels)
        print(f"Verified {path.stem}: {len(labels)} queries, nDCG@10 {runs[path.stem][:, 0].mean():.6f}")
    check(set(BASELINES) <= runs.keys(), f"Required baselines: {BASELINES}")
    result = {
        "dataset": DATASET, "metricTolerance": TOLERANCE, "runs": summaries,
        "bootstrap": {
            "method": "Paired percentile bootstrap over query IDs, sampled with replacement",
            "interpretation": "Each delta is run minus baseline. Intervals are pointwise, assume independent queries "
                              "and do not account for model selection, shared skills or multiple comparisons.",
            "draws": DRAWS, "seed": SEED, "numpy": np.__version__, "against": bootstrap(runs),
        },
    }
    tmp = output.with_suffix(".tmp")
    tmp.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n", encoding="utf8")
    tmp.replace(output)
    print(f"Wrote {output}")


if __name__ == "__main__":
    main()
