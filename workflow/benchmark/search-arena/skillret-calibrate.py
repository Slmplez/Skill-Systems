"""Unsupervised corpus corrections for the pinned three-view SkillRet baseline."""
import hashlib
import json
import runpy
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
CACHE = HERE.parents[2] / ".hub-cache"


def matrices():
    helpers = runpy.run_path(str(HERE / "skillret-fusion.py"))
    embed = runpy.run_path(str(HERE / "skillret-embed.py"))
    data = CACHE / "skillret"
    directory = CACHE / "skillret-embed"
    for name, expected in helpers["SOURCES"].items():
        with (data / (name + ".jsonl")).open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != expected:
                raise ValueError("Wrong data file: " + name)
    load = helpers["load_vectors"]
    ids, meta = load(embed, data, directory, "skills", metadata=True)
    short_ids, short = load(embed, data, directory, "skills")
    long_ids, long = load(embed, data, directory, "skills", limit=32768)
    queries, q = load(embed, data, directory, "queries", limit=32768)
    if ids != short_ids or ids != long_ids:
        raise ValueError("Mismatched document views")
    return ids, helpers["fuse"](short, meta, long), queries, q


def rankings(scores, queries, ids):
    indices = np.argsort(-scores, axis=1, kind="stable")[:, :10]
    return [dict(id=key, ranking=[ids[j] for j in row]) for key, row in zip(queries, indices, strict=True)]


def main():
    ids, docs, queries, q = matrices()
    scores = q @ docs.T
    base = CACHE / "skillret-embed/fusion-long.json"
    if rankings(scores, queries, ids) != json.loads(base.read_bytes()):
        raise ValueError("Cached scores differ from the original fusion-long run")
    offsets = runpy.run_path(str(HERE.parents[2] / "neighbors.py"))["offsets"]
    start = time.perf_counter()
    global_bias = docs @ docs.mean(axis=0)
    local_bias = offsets(docs)
    print("Built both corpus corrections in", time.perf_counter() - start, "s")
    for name, bias in [("centroid", 0.25*global_bias), ("neighbors", local_bias)]:
        rows = rankings(scores - bias[None, :], queries, ids)
        (CACHE / (name + ".json")).write_text(json.dumps(rows), encoding="utf8")
        print(name, len(rows))


if __name__ == "__main__":
    main()
