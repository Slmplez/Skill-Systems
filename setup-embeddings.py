"""Download and verify the optional CPU encoder weights. Use HF_ENDPOINT for a mirror."""
import argparse
from hashlib import file_digest
import os
from pathlib import Path
import shutil
from tempfile import NamedTemporaryFile
from urllib.request import urlopen

MODELS = {
    "edge": {
        "repo": "ThakiCloud/SKILLRET-Edge-22M/resolve/f9199106e614b5a86b99be37dbaa36e1f62ae43a",
        "files": {
            "onnx/model.onnx": "54f1e4ccfc4c19ba548d6cc813f4797d6da3d0f127b56d5652219009b124cb61",
            "tokenizer.json": "851ca67100d372ca3ae031a6abd168f53489eebfd7d89523f35c5c9b4d372c3c",
        },
    },
    "e5": {
        "repo": "Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78",
        "files": {
            "onnx/model_quantized.onnx": "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193",
            "tokenizer.json": "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
        },
    },
}


def install(kind):
    config = MODELS[kind]
    root = Path(".hub-cache") / kind
    root.mkdir(exist_ok=True, parents=True)
    host = os.getenv("HF_ENDPOINT", "https://huggingface.co").rstrip("/")
    for name, expected in config["files"].items():
        target = root / Path(name).name
        temp = None
        try:
            if not target.exists():
                with NamedTemporaryFile(dir=root, delete=False) as stream:
                    temp = Path(stream.name)
                    with urlopen(f"{host}/{config['repo']}/{name}", timeout=120) as response:
                        shutil.copyfileobj(response, stream)
            with (temp or target).open("rb") as stream:
                if file_digest(stream, "sha256").hexdigest() != expected:
                    raise ValueError(f"Unexpected checksum for {target}")
            if temp:
                temp.replace(target)
            print("Verified", target)
        finally:
            if temp:
                temp.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=MODELS.keys())
    install(parser.parse_args().kind)
