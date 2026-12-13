"""MS MARCO cross-encoder over a fixed shortlist. No public qrels enter scoring."""
import argparse
import gzip
import hashlib
import json
import os
import time
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"

import numpy as np
import torch
from tokenizers import Tokenizer
from transformers import AutoModelForSequenceClassification

ROOT = Path(__file__).resolve().parents[3]
CACHE = ROOT / ".hub-cache"
MODEL = CACHE / "cross-encoder"
REVISION = "233902d25c440f23af6f7d6e94d2946bac0bee0a"
FILES = {
    "model.safetensors": "821d1aa69520101d6e0737f78a042ae25b19e5cb9160701909d10434f4aeb0ae",
    "config.json": "380e02c93f431831be65d99a4e7e5f67c133985bf2e77d9d4eba46847190bacc",
    "tokenizer.json": "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
}
RESULTS = ROOT / "results" / "rerank-20261212"


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data, allow_nan=False, ensure_ascii=False) + "\n", encoding="utf8")
    temp.replace(path)


class CrossEncoder:
    def __init__(self):
        for name, expected in FILES.items():
            if digest(MODEL / name) != expected:
                raise ValueError("Model digest mismatch: " + name)
        self.tokenizer = Tokenizer.from_file(str(MODEL / "tokenizer.json"))
        self.tokenizer.enable_truncation(max_length=320, strategy="longest_first")
        self.tokenizer.enable_padding(pad_to_multiple_of=8)
        self.model = AutoModelForSequenceClassification.from_pretrained(
            MODEL, local_files_only=True, use_safetensors=True, dtype=torch.float16
        ).to("cuda").eval()

    @torch.inference_mode()
    def predict(self, pairs):
        enc = self.tokenizer.encode_batch(pairs)
        inputs = {key: torch.tensor([getattr(t, field) for t in enc], device="cuda")
                  for key, field in [("input_ids", "ids"), ("attention_mask", "attention_mask"),
                                     ("token_type_ids", "type_ids")]}
        scores = self.model(**inputs).logits.flatten().float().cpu().numpy()
        if len(scores) != len(pairs) or not np.all(np.isfinite(scores)):
            raise ValueError("Invalid cross-encoder response")
        return scores


def rerank(candidates, logits, weight):
    if len(candidates) != len(logits) or len(candidates) != len(set(candidates)):
        raise ValueError("Inconsistent shortlist")
    order = np.argsort(-np.asarray(logits), kind="stable")
    positions = np.argsort(order)
    scores = (1 - weight) / (4 + np.arange(len(candidates))) + weight / (4 + positions)
    return [candidates[i] for i in np.argsort(-scores, kind="stable")]


def development(encoder):
    with gzip.open(ROOT / "results/benchmark/corpus-files.jsonl.gz", "rt", encoding="utf8") as f:
        docs = {r["uri"]: r["frontmatter"] for r in map(json.loads, f) if r["sdkLoaded"]}
    source = ROOT / "results/context-20261212/v2"
    rows = []
    for split in ("dev", "replay", "confirm"):
        for row in json.loads((source / (split + ".json")).read_bytes())["results"]:
            if row.get("language") != "en":
                continue
            if row["kind"] != "task":
                continue
            query = row["query"] + " " + row["context"]
            pairs = [(query, docs[key]["name"] + " | " + docs[key]["description"]) for key in row["semantic"]]
            start = time.perf_counter()
            logits = encoder.predict(pairs).tolist() if pairs else []
            elapsed = (time.perf_counter() - start) * 1000
            rows.append(dict(split=split, query=query, candidates=row["semantic"], logits=logits,
                             gold=row["gold"], ms=elapsed))
    def metrics(group, weight):
        ranks = []
        for row in group:
            ranked = rerank(row["candidates"], row["logits"], weight)
            ranks.append(1 + ranked.index(row["gold"]) if row["gold"] in ranked else 0)
        return dict(hit1=ranks.count(1), mrr=sum(1/r for r in ranks if r)/len(group))
    train = [row for row in rows if row["split"] != "confirm"]
    test = [row for row in rows if row["split"] == "confirm"]
    if (len(train), len(test)) != (61, 28):
        raise ValueError("Unexpected split")
    scores = {w: metrics(train, w) for w in (0, 0.2, 0.4, 0.6, 1)}
    selected = max((w for w in scores if w > 0), key=lambda w: scores[w]["mrr"])
    stats = dict(revision=REVISION, development=scores, selected=selected, baseline=metrics(test, 0),
                 validation=metrics(test, selected), gpu=torch.cuda.get_device_name(),
                 p50p95ms=np.percentile([r["ms"] for r in rows[1:] if r["candidates"]], [50, 95]).tolist())
    print(stats, flush=True)
    save(RESULTS / "cross-dev.json", dict(**stats, rows=rows))
    return selected


def public(encoder, weight):
    source = CACHE / "skillret"
    for name, expected in {
        "skills.jsonl": "1960453e422e4ba01977197580934ca3c02b2ac302dfa9c0d074707d961b7c81",
        "queries.jsonl": "4d07a35f40e597f8468c6dab480c95a1f9b40ecbde80274081ba2e7c643d0f6d",
    }.items():
        if digest(source / name) != expected:
            raise ValueError("Public input digest mismatch: " + name)
    docs = {}
    with (source / "skills.jsonl").open(encoding="utf8") as f:
        for row in map(json.loads, f):
            docs[row["id"]] = row["name"] + " | " + row["description"]
    with (source / "queries.jsonl").open(encoding="utf8") as f:
        queries = {row["id"]: row["query"] for row in map(json.loads, f)}
    base = CACHE / "skillret-embed/fusion-long.json"
    if digest(base) != "99c48e0587ed1d61979f7abca642a87ad996afb5aadc8946c311ae78284c9717":
        raise ValueError("Expected the pinned fusion-long candidate order")
    rank = json.loads(base.read_bytes())
    if [row["id"] for row in rank] != list(queries) or len(rank) != 4392 or len(docs) != 6006:
        raise ValueError("Mismatched public IDs")
    pairs = [(queries[row["id"]], docs[skill]) for row in rank for skill in row["ranking"]]
    if len(pairs) != 43920:
        raise ValueError("Unexpected pair count")
    start = time.perf_counter()
    logits = []
    for offset in range(0, len(pairs), 64):
        logits.extend(encoder.predict(pairs[offset:offset+64]).tolist())
        if offset % 6400 == 0:
            print(len(logits), "of", len(pairs), round(time.perf_counter()-start, 2), "s", flush=True)
    elapsed = time.perf_counter() - start
    scores = np.asarray(logits).reshape(-1, 10)
    for name, w in [("cross-only", 1), ("cross-blend", weight)]:
        rows = [dict(id=row["id"], ranking=rerank(row["ranking"], values, w))
                for row, values in zip(rank, scores, strict=True)]
        save(CACHE / (name + ".json"), rows)
    save(RESULTS / "cross-run.json", dict(revision=REVISION, weight=weight, baseSha256=digest(base),
         pairs=len(pairs), seconds=elapsed, batch=64, maxLength=320, gpu=torch.cuda.get_device_name()))
    print("Public inference", elapsed, "s", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--public", action="store_true")
    args = parser.parse_args()
    encoder = CrossEncoder()
    encoder.predict([("rank a skill", "document search")])
    weight = development(encoder)
    if args.public:
        public(encoder, weight)
