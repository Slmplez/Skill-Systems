"""Offline SKILLRET embedding retrieval on an NVIDIA GPU (Python 3.12).

From the repository root, with the benchmark's skills.jsonl and queries.jsonl
already in .hub-cache/skillret, use an isolated environment, e.g. PowerShell:

    $dir = '.hub-cache/skillret-embed'
    uv venv --python 3.12 "$dir/venv"
    $py = "$dir/venv/Scripts/python.exe"
    uv pip install --python $py torch==2.7.1 --index-url https://download.pytorch.org/whl/cu128
    uv pip install --python $py transformers==5.5.4 numpy==2.4.6
    & "$dir/venv/Scripts/hf.exe" download anonymous-ed-benchmark/SKILLRET-Embedding-0.6B model.safetensors config.json tokenizer.json --revision 408aa6e2c1db2f89c791000000c70843154ed48b --local-dir "$dir/model"
    $script = 'workflow/benchmark/search-arena/skillret-embed.py'
    & $py $script --max-length 512 --probe
    & $py $script --max-length 512
    & $py $script --max-length 512 --metadata
    & $py $script --max-length 512 --query 'Set up a Python CI pipeline'
    & $py $script --max-length 32768 --output "$dir/full-rankings.json"

512 is a short-context variant for quick experiments. The reference ceiling
is 32768. Only the setup downloads dependencies and weights. Each context
length has separate resumable embeddings. --metadata uses only names and
descriptions, with a separate output and index. A single query reuses the
document index and does not read the benchmark queries.

Reference text and prompt: skillret/eval.py and skillret/config.py in
https://github.com/skillretbenchmark/SKILLRET/tree/9830c5d639147145494868a0a67b69210e213a10
Pooling: 1_Pooling/config.json and modules.json in the pinned checkpoint.
"""

import argparse
import hashlib
import json
import os
import sys
import time
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"

import numpy as np
import torch
from tokenizers import Tokenizer
from transformers import AttentionInterface, AutoModel


CACHE = Path(__file__).resolve().parents[3] / ".hub-cache"
PROMPT = "Instruct: Given a skill search query, retrieve relevant skills that match the query\nQuery: "
WEIGHTS = "f73118cac018ffa7ebb5a1ffbdf82034490dfb7f2559558f1e79277f1e8de172"
FILES = {
    "model.safetensors": WEIGHTS,
    "tokenizer.json": "db74fda9dc5dbe348cb79bda440c969b3ac982a78358d8d884f64ce92098b104",
    "config.json": "b42224d1a94048f9012c52095a907ef30445deb192acf65bd1cea18e6925838c",
}


def log(*parts):
    print(*parts, file=sys.stderr, flush=True)


def read_inputs(path, kind, metadata=False):
    ids, texts = [], []
    fields = ("name", "description") if metadata else ("name", "description", "skill_md")
    with (path / f"{kind}.jsonl").open(encoding="utf8") as stream:
        for line in stream:
            row = json.loads(line)
            ids.append(row["id"])
            if kind == "queries":
                texts.append(PROMPT + row["query"])
            else:
                texts.append(" | ".join((row.get(k) or "").strip() for k in fields))
    if len(set(ids)) != len(ids) or not ids:
        raise ValueError(f"Missing or duplicate {kind} IDs")
    return ids, texts


def causal_attention(module, query, key, value, attention_mask, **kwargs):
    # Windows PyTorch 2.7 has no FlashAttention. Expand grouped KV heads to
    # let SDPA use the memory-efficient kernel instead of quadratic storage.
    key = key.repeat_interleave(module.num_key_value_groups, dim=1)
    value = value.repeat_interleave(module.num_key_value_groups, dim=1)
    result = torch.nn.functional.scaled_dot_product_attention(query, key, value, is_causal=True)
    return result.transpose(1, 2), None


class Encoder:
    def __init__(self, directory, max_length):
        if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
            raise RuntimeError("A CUDA GPU with BF16 and a CUDA-enabled PyTorch build are required")
        for name, digest in FILES.items():
            with (directory / name).open("rb") as f:
                if hashlib.file_digest(f, "sha256").hexdigest() != digest:
                    raise ValueError(f"Unexpected {name}, check the pinned model revision")
        self.max_length = max_length
        self.tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
        self.tokenizer.no_padding()
        self.tokenizer.enable_truncation(max_length=max_length)
        attention = "sdpa"
        if not torch.backends.cuda.is_flash_attention_available():
            attention = "skillret_causal"
            AttentionInterface.register(attention, causal_attention)
        self.model = AutoModel.from_pretrained(
            directory, local_files_only=True, dtype=torch.bfloat16, attn_implementation=attention
        ).eval().to("cuda")
        self.pad = self.tokenizer.token_to_id("<|endoftext|>")
        log(torch.cuda.get_device_name(), f"torch={torch.__version__}", f"max_length={max_length}")

    def tokenize(self, texts):
        return [np.asarray(e.ids, dtype=np.int32) for start in range(0, len(texts), 128)
                for e in self.tokenizer.encode_batch(texts[start:start + 128])]

    @torch.inference_mode()
    def encode(self, batch):
        # Causal attention cannot see right padding. Omit the dense mask so
        # PyTorch can use its memory-efficient causal attention implementation.
        width = max(map(len, batch))
        ids = np.full((len(batch), width), self.pad, dtype=np.int32)
        for row, tokens in enumerate(batch):
            ids[row, :len(tokens)] = tokens
        last = torch.tensor([len(t) - 1 for t in batch], device="cuda")
        hidden = self.model(input_ids=torch.as_tensor(ids, device="cuda"), use_cache=False).last_hidden_state
        pooled = hidden[torch.arange(len(batch), device="cuda"), last].float()
        return torch.nn.functional.normalize(pooled, dim=-1).cpu().numpy()


def batches(tokens, indices, budget):
    current = []
    for i in sorted(indices, key=lambda i: len(tokens[i])):
        if current and (len(current) == 16 or (len(current) + 1) * len(tokens[i]) > budget):
            yield current
            current = []
        current.append(i)
    if current:
        yield current


def probe(encoder, texts, budget):
    tokens = encoder.tokenize(texts)
    groups = {}
    for batch in batches(tokens, range(len(tokens)), budget):
        groups.setdefault((len(tokens[batch[-1]]) - 1).bit_length(), []).append(batch)
    encoder.encode(tokens[:1])
    estimate = 0
    for group in groups.values():
        batch = [tokens[i] for i in group[len(group) // 2]]
        start = time.perf_counter()
        encoder.encode(batch)
        seconds = time.perf_counter() - start
        estimate += len(group) * seconds
        log(f"{len(group)} batches near {len(batch)}x{len(batch[-1])}: {sum(map(len, batch)) / seconds:.0f} tokens/s")
    log(f"{sum(map(len, tokens)):,} tokens, estimated encoding time {estimate:.1f}s")
    longest = max(tokens, key=len)
    if len(longest) > budget and len(longest) > len(batch[-1]):
        torch.cuda.empty_cache()
        encoder.encode([longest])
        log(f"Longest input {len(longest):,} tokens succeeded")
    log(f"Peak allocated GPU memory {torch.cuda.max_memory_allocated() / (1024**2):.0f} MiB")


def vector_path(cache, kind, max_length, ids, texts):
    signature = hashlib.sha256(f"last-bf16-v1:{WEIGHTS}:{max_length}".encode())
    for pair in zip(ids, texts):
        signature.update(json.dumps(pair, ensure_ascii=False).encode())
    return cache / f"{kind}-{max_length}-{signature.hexdigest()[:16]}.npy"


def vectors(encoder, args, kind, ids, texts):
    path = vector_path(args.cache, kind, encoder.max_length, ids, texts)
    memory = np.lib.format.open_memmap(
        path, mode="r+" if path.exists() else "w+", dtype=np.float32,
        shape=(len(ids), encoder.model.config.hidden_size),
    )
    missing = np.flatnonzero(~np.isclose(np.linalg.norm(memory, axis=1), 1, atol=1e-5))
    log(f"{kind}: {len(ids) - len(missing)}/{len(ids)} cached in {path.name}")
    if len(missing):
        tokens = encoder.tokenize(texts)
        start = checkpoint = time.perf_counter()
        count = done = 0
        for batch in batches(tokens, missing, args.batch_tokens):
            # Successively larger singleton inputs leave incompatible cached
            # blocks on small GPUs, causing Windows to spill into shared RAM.
            if len(tokens[batch[-1]]) > args.batch_tokens:
                torch.cuda.empty_cache()
            memory[batch] = encoder.encode([tokens[i] for i in batch])
            done += len(batch)
            count += sum(len(tokens[i]) for i in batch)
            now = time.perf_counter()
            if now - checkpoint > 20 or done == len(missing):
                memory.flush()
                log(f"{kind}: {done}/{len(missing)} new in {now - start:.1f}s ({count / (now - start):.0f} tokens/s)")
                checkpoint = now
        torch.cuda.empty_cache()
        if not np.allclose(np.linalg.norm(memory, axis=1), 1, atol=1e-5):
            raise RuntimeError("Invalid vectors, retry to recompute affected batches")
    return memory


def top10(queries, documents):
    for start in range(0, len(queries), 256):
        scores = queries[start:start + 256] @ documents.T
        for row in scores:
            yield np.argsort(-row, kind="stable")[:10]


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data", type=Path, default=CACHE / "skillret")
    parser.add_argument("--cache", type=Path, default=CACHE / "skillret-embed")
    parser.add_argument("--max-length", type=int, default=32768)
    parser.add_argument("--batch-tokens", type=int, default=8192)
    parser.add_argument("--metadata", action="store_true", help="embed only skill name and description")
    parser.add_argument("--output", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--probe", action="store_true")
    mode.add_argument("--query")
    args = parser.parse_args()
    if not 1 <= args.max_length <= 32768 or args.batch_tokens < 1:
        parser.error("Pass a maximum length in [1, 32768] and a positive token budget")
    encoder = Encoder(args.cache / "model", args.max_length)
    skill_ids, skills = read_inputs(args.data, "skills", args.metadata)
    if args.query is None:
        query_ids, queries = read_inputs(args.data, "queries")
        if args.probe:
            return probe(encoder, skills + queries, args.batch_tokens)
    documents = vectors(encoder, args, "skills", skill_ids, skills)
    if args.query is not None:
        vector = encoder.encode(encoder.tokenize([PROMPT + args.query]))
        print(json.dumps([skill_ids[i] for i in next(top10(vector, documents))]))
        return
    encoded = vectors(encoder, args, "queries", query_ids, queries)
    rankings = [{"id": q, "ranking": [skill_ids[i] for i in row]}
                for q, row in zip(query_ids, top10(encoded, documents), strict=True)]
    output = args.output or args.cache / ("metadata-rankings.json" if args.metadata else "rankings.json")
    tmp = output.with_suffix(".tmp")
    tmp.write_text(json.dumps(rankings, separators=(",", ":")) + "\n", encoding="utf8")
    tmp.replace(output)
    log(f"Wrote {len(rankings)} rankings to {output}")


if __name__ == "__main__":
    main()
