"""Average the two unit document embeddings from skillret-embed.py at 512 tokens.

Run both --max-length 512 passes (with and without --metadata) first.
From the repository root in PowerShell:

    $cache = '.hub-cache/skillret-embed'
    $arena = 'workflow/benchmark/search-arena'
    & "$cache/venv/Scripts/python.exe" "$arena/skillret-fusion.py"
    node "$arena/skillret.mjs" --ranker fusion --input "$cache/fusion.json" --results results/skillret-20261212

The optional --long run adds the 32768-token document view with equal weight,
and uses the matching 32768-token queries. Its output is fusion-long.json.
No relevance judgments, fitted weights, or query-specific choices are used.
"""

import argparse
import hashlib
import json
import runpy
from pathlib import Path

import numpy as np


# Same pinned SkillRet v1.1-review input files as skillret-download.mjs.
SOURCES = {
    "skills": "1960453e422e4ba01977197580934ca3c02b2ac302dfa9c0d074707d961b7c81",
    "queries": "4d07a35f40e597f8468c6dab480c95a1f9b40ecbde80274081ba2e7c643d0f6d",
}
LIMIT = 512
DIMENSIONS = 1024


def load_vectors(embed, data, cache, kind, metadata=False, limit=LIMIT):
    ids, texts = embed["read_inputs"](data, kind, metadata)
    # Includes model digest, context limit, ordered IDs and exact input text.
    path = embed["vector_path"](cache, kind, limit, ids, texts)
    matrix = np.load(path, mmap_mode="r", allow_pickle=False)
    if matrix.shape != (len(ids), DIMENSIONS) or matrix.dtype != np.float32:
        raise ValueError(f"Unexpected embedding shape or dtype in {path}")
    if not np.allclose(np.linalg.norm(matrix, axis=1), 1, rtol=0, atol=2e-5):
        raise ValueError(f"Incomplete or invalid embeddings in {path}")
    return ids, matrix


def fuse(*views):
    mean = np.mean(views, axis=0)
    norms = np.linalg.norm(mean, axis=1, keepdims=True)
    if not np.all(np.isfinite(norms) & (norms > 0)):
        raise ValueError("Invalid or opposing document vectors")
    return mean / norms


def main():
    embed = runpy.run_path(str(Path(__file__).with_name("skillret-embed.py")))
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data", type=Path, default=embed["CACHE"] / "skillret")
    parser.add_argument("--cache", type=Path, default=embed["CACHE"] / "skillret-embed")
    parser.add_argument("--long", action="store_true")
    args = parser.parse_args()
    for kind, digest in SOURCES.items():
        source = args.data / f"{kind}.jsonl"
        with source.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                raise ValueError(f"Unexpected input file {source}")

    skills, full = load_vectors(embed, args.data, args.cache, "skills")
    other_ids, metadata = load_vectors(embed, args.data, args.cache, "skills", metadata=True)
    if skills != other_ids:
        raise ValueError("Document IDs or order differ between views")
    queries, encoded = load_vectors(embed, args.data, args.cache, "queries")

    def rank(documents):
        indices = embed["top10"](encoded, documents)
        return [{"id": q, "ranking": [skills[i] for i in row]}
                for q, row in zip(queries, indices, strict=True)]

    # Reject stale rankings from other context lengths before comparing the views.
    for filename, matrix in [("rankings.json", full), ("metadata-rankings.json", metadata)]:
        if json.loads((args.cache / filename).read_text(encoding="utf8")) != rank(matrix):
            raise ValueError(f"{filename} does not match the cached 512-token embeddings")
    views = [full, metadata]
    if args.long:
        long_ids, long_docs = load_vectors(embed, args.data, args.cache, "skills", limit=32768)
        long_queries, encoded = load_vectors(embed, args.data, args.cache, "queries", limit=32768)
        if long_ids != skills or long_queries != queries:
            raise ValueError("Long-context IDs or ordering differ")
        if json.loads((args.cache / "full-rankings.json").read_text(encoding="utf8")) != rank(long_docs):
            raise ValueError("Long-context rankings do not match the cached embeddings")
        views.append(long_docs)
    rankings = rank(fuse(*views))
    output = args.cache / ("fusion-long.json" if args.long else "fusion.json")
    tmp = output.with_suffix(".tmp")
    tmp.write_text(json.dumps(rankings, separators=(",", ":")) + "\n", encoding="utf8")
    tmp.replace(output)
    print(f"Wrote {len(rankings)} rankings to {output}")


if __name__ == "__main__":
    main()
