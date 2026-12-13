"""Run from the Skills-hub-mcp repo root with pinned ONNX weights and tokenizer."""
import argparse
import hashlib
import itertools
import json
import os
import platform
import subprocess
import time
from pathlib import Path

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
import numpy as np
import onnxruntime as ort
import tokenizers
from tokenizers import Tokenizer

def digest_file(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()

def measure(rows):
    result = {}
    for language in ("all", "zh", "en"):
        group = [r for r in rows if language == "all" or r["language"] == language]
        positive = [r for r in group if r["gold"]]
        negative = [r for r in group if not r["gold"]]
        result[language] = {
            "positive": len(positive), "hit1": sum(r["rank"] == 1 for r in positive),
            "hit5": sum(r["rank"] is not None for r in positive),
            "negative": len(negative), "negativeNonempty": sum(bool(r["top5"]) for r in negative)
        }
    return result

def fused(first, second):
    scores = {}
    for ranking in [first, second]:
        for rank, uri in enumerate(ranking, 1):
            scores[uri] = scores.get(uri, 0.0) + 1 / (60 + rank)
    # Stable tie order reproduces the project's hybrid.mjs (lexical first).
    return sorted(scores, key=scores.get, reverse=True)[:5]

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, type=Path)
    parser.add_argument("--tokenizer", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--threads", type=int, default=6)
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    weight_hash = digest_file(args.model)
    tokenizer_hash = digest_file(args.tokenizer)
    if weight_hash != "f3d37b38cb8d799cd3ff931dcb93282d7a1eedff216a6e88eb0ee95bab5533eb":
        raise ValueError("Unexpected model SHA-256")
    if tokenizer_hash != "6710678b12670bc442b99edc952c4d996ae309a7020c1fa0096dd245c2faf790":
        raise ValueError("Unexpected tokenizer SHA-256")
    start = time.perf_counter()
    source = json.loads(subprocess.check_output(["node", Path(__file__).with_name("export-retrieval.mjs")]))
    docs, questions = source["documents"], source["questions"]
    uris = [d["uri"] for d in docs]
    plain = [d["name"]+"\n"+d["description"] for d in docs]
    tagged = [p+"\n"+d["tags"] if d["tags"] else p for p,d in zip(plain,docs)]
    texts = list(dict.fromkeys(itertools.chain(plain, tagged)))
    text_index = {text: i for i,text in enumerate(texts)}
    options = ort.SessionOptions()
    options.intra_op_num_threads = args.threads
    options.inter_op_num_threads = 1
    options.log_severity_level = 3
    session = ort.InferenceSession(str(args.model), sess_options=options, providers=["CPUExecutionProvider"])
    tokenizer = Tokenizer.from_file(str(args.tokenizer))
    # The corpus consists of short metadata and queries; cap to ensure predictable CPU costs.
    tokenizer.enable_truncation(max_length=512)
    tokenizer.no_padding()
    inputs = {i.name for i in session.get_inputs()}
    outputs = session.get_outputs()
    print("ONNX inputs", inputs, "outputs", [(o.name,o.shape) for o in outputs], flush=True)
    output = next(o.name for o in outputs if len(o.shape)==2)
    assert {"input_ids", "attention_mask"} <= inputs
    assert inputs <= {"input_ids", "attention_mask", "token_type_ids"}
    pad = tokenizer.token_to_id("<pad>")
    assert pad is not None
    def embed(batch):
        size = max(map(len,batch))
        ids = np.full((len(batch),size),pad,dtype=np.int64)
        mask = np.zeros_like(ids)
        for i,tokens in enumerate(batch):
            ids[i,:len(tokens)] = tokens
            mask[i,:len(tokens)] = 1
        feeds = {"input_ids":ids, "attention_mask":mask}
        if "token_type_ids" in inputs:
            feeds["token_type_ids"] = np.zeros_like(ids)
        vectors = np.asarray(session.run([output],feeds)[0],dtype=np.float32)
        assert vectors.shape == (len(batch),1024)
        norm = np.linalg.norm(vectors, axis=1, keepdims=True)
        assert np.isfinite(norm).all() and (norm>0).all()
        return vectors/norm
    loaded = time.perf_counter()
    ids = [e.ids for e in tokenizer.encode_batch(texts)]
    order = sorted(range(len(ids)), key=lambda i:len(ids[i]))
    matrix = np.empty((len(ids),1024),dtype=np.float32)
    for offset in range(0,len(order),16):
        chunk = order[offset:offset+16]
        matrix[chunk] = embed([ids[i] for i in chunk])
        if offset%512==0: print(f"Encoded {offset+len(chunk)}/{len(order)}", flush=True)
    masks = {key:matrix[[text_index[t] for t in rows]] for key, rows in [("plain",plain),("tagged",tagged)]}
    indexed = time.perf_counter()
    timings = []
    cases = {f"{method}-{mode}":[] for method in ["dense","hybrid"] for mode in masks}
    for q,probe in enumerate(questions):
        start_query = time.perf_counter()
        vector = embed([tokenizer.encode(probe["query"]).ids])[0]
        timing = {"query":probe["query"], "encodeMs": (time.perf_counter()-start_query)*1000}
        for mode,doc_matrix in masks.items():
            before = time.perf_counter()
            scores = doc_matrix @ vector
            ranking = np.argsort(-scores,kind="stable")[:5]
            hits = [uris[i] for i in ranking]
            timing[f"{mode}ScanMs"] = (time.perf_counter()-before)*1000
            combined = fused(source["lexical"][mode][q],hits)
            for key,top5 in [("dense",hits),("hybrid",combined)]:
                cases[f"{key}-{mode}"].append({
                    **probe, "language":"zh" if any("\u4e00"<=c<="\u9fff" for c in probe["query"]) else "en",
                    "top5":top5, "rank":next((r for r,x in enumerate(top5,1) if x in probe["gold"]), None)
                })
        timings.append(timing)
    summary = {
        suite: {key:measure([r for r in rows if r["suite"] == suite]) for key,rows in cases.items()}
        for suite in ("original", "transfer")
    }
    report = {
        "model":"Xenova/bge-m3", "modelRevision":"4de13258303883538bd53b696b452bf8099f0858",
        "modelFile":"onnx/sentence_transformers_quantized.onnx", "weightSha256":weight_hash,
        "tokenizerSha256":tokenizer_hash, "outputTensor":output, "corpusSha256":source["corpusHash"],
        "documents":len(docs),"distinctTexts":len(texts),"maxTokensEncoded":max(map(len,ids)),
        "atTruncationLimit":sum(len(x)==512 for x in ids),"threads":args.threads,
        "environment":{"python":platform.python_version(),"onnxruntime":ort.__version__,"tokenizers":tokenizers.__version__,
                       "numpy":np.__version__,"platform":platform.platform()},
        "prepareSec":loaded-start,"buildBothSec":indexed-loaded,
        "encodeQueryMedianMs":float(np.median([t["encodeMs"] for t in timings])),
        "encodeQueryP95Ms":float(np.percentile([t["encodeMs"] for t in timings],95)),
        "queryTimings":timings,"summary":summary,"results":cases
    }
    args.output.write_text(json.dumps(report,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
    print(json.dumps(summary),flush=True)

if __name__ == "__main__":
    main()
