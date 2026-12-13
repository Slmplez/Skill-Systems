"""Local vector worker. Input is JSON, output is base64 float32."""
import base64
from hashlib import file_digest
import json
from pathlib import Path
import runpy
import sys

import numpy as np

root = Path(sys.argv[1])
kind = sys.argv[2]
edge = kind == "edge"
if kind == "skillret":
    offsets = runpy.run_path(str(Path(__file__).with_name("neighbors.py")))["offsets"]
    module = runpy.run_path(str(Path(__file__).parent / "workflow/benchmark/search-arena/skillret-embed.py"))
    gpu = module["Encoder"](root / "model", 512)
else:
    import onnxruntime as ort
    from tokenizers import Tokenizer

    config = runpy.run_path(str(Path(__file__).with_name("setup-embeddings.py")))["MODELS"][kind]
    for name, expected in config["files"].items():
        with (root / Path(name).name).open("rb") as file:
            if file_digest(file, "sha256").hexdigest() != expected:
                raise ValueError(f"Unexpected {kind} checksum for {name}")
    tokenizer = Tokenizer.from_file(str(root / "tokenizer.json"))
    tokenizer.no_padding()
    tokenizer.enable_truncation(max_length=256 if edge else 512)
    pad = tokenizer.token_to_id("[PAD]" if edge else "<pad>")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    model = ort.InferenceSession(str(root / ("model.onnx" if edge else "model_quantized.onnx")),
                                 options, providers=["CPUExecutionProvider"])


def embed(texts, length=512):
    if kind == "skillret":
        gpu.tokenizer.enable_truncation(max_length=length)
        tokens = gpu.tokenize(texts)
        vectors = np.empty((len(texts), 1024), dtype="<f4")
        for batch in module["batches"](tokens, range(len(tokens)), 8192):
            if len(tokens[batch[-1]]) > 8192:
                module["torch"].cuda.empty_cache()
            vectors[batch] = gpu.encode([tokens[i] for i in batch])
        if length > 512 and any(len(row) > 8192 for row in tokens):
            module["torch"].cuda.empty_cache()
        return vectors
    tokens = [tokenizer.encode(text).ids for text in texts]
    vectors = np.empty((len(texts), 384), dtype="<f4")
    order = sorted(range(len(tokens)), key=lambda i: len(tokens[i]))
    for start in range(0, len(order), 16):
        batch = order[start:start + 16]
        width = len(tokens[batch[-1]])
        ids = np.full((len(batch), width), pad, dtype=np.int64)
        mask = np.zeros_like(ids)
        for row, index in enumerate(batch):
            size = len(tokens[index])
            ids[row, :size] = tokens[index]
            mask[row, :size] = 1
        hidden, = model.run(["last_hidden_state"], {
            "input_ids": ids, "attention_mask": mask, "token_type_ids": np.zeros_like(ids)
        })
        pooled = hidden[:, 0] if edge else (hidden * mask[:, :, None].astype(np.float32)).sum(axis=1)
        vectors[batch] = pooled / np.linalg.norm(pooled, axis=1, keepdims=True)
    return vectors


sys.stdin.reconfigure(encoding="utf-8")
for line in sys.stdin:
    request = json.loads(line)
    if kind == "skillret" and isinstance(request, dict) and "vectors" in request:
        vectors = np.frombuffer(base64.b64decode(request["vectors"], validate=True), dtype="<f4")
        result = offsets(vectors.reshape(-1, 1024))
        del vectors
    else:
        result = embed(request["texts"], 32768) if isinstance(request, dict) else embed(request)
    if not np.isfinite(result).all():
        raise ValueError("Nonfinite embedding")
    print(base64.b64encode(result).decode("ascii"), flush=True)
    del request, line, result
