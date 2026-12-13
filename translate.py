"""Local Chinese to English query translation with a persistent CPU worker.

Run `python translate.py --setup` once with Python 3.12 and uv on PATH.
Then `node translation.mjs` measures the four Chinese development queries.
Only setup downloads files. The worker never connects to a network.
"""
from argparse import ArgumentParser
import hashlib
import json
from pathlib import Path
import sys


MODEL = "manancode/opus-mt-zh-en-ctranslate2-android"
REVISION = "24621513485fbbf1328d3b7dc35ebfc5a6dac98f"
FILES = {
    "config.json": "8f6496adfc930cbfecbe8281112197705c488fab47d34b4829b06d7f478909af",
    "model.bin": "e4955858cae9542bef37424a9b79720e3db2f32501fe62264c0cd3eac6319777",
    "shared_vocabulary.json": "acbf13516c56af2bb78ebdb770c2e4648fd8232ddd17af75298119cbfa7ee33d",
    "source.spm": "e27a3a1b539f4959ec72ea60e453f49156289f95d4e6000b29332efc45616203",
    "target.spm": "6a881f4717cd7265f53fea54fd3dc689c767c05338fac7a4590f3088cb2d7855",
}


def verified(path):
    if not path.is_file():
        return False
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == FILES[path.name]


def setup(directory):
    from concurrent.futures import ThreadPoolExecutor
    from http.client import HTTPException
    from shutil import copyfileobj
    from subprocess import run
    from tempfile import TemporaryDirectory
    from urllib.request import urlopen

    python = directory / "venv" / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    if not python.is_file():
        run(["uv", "venv", directory / "venv", "--python", "3.12"], check=True)
    run(["uv", "pip", "install", "--python", python, "--index-url", "https://pypi.tuna.tsinghua.edu.cn/simple",
         "ctranslate2==4.9.2", "sentencepiece==0.2.3"], check=True)
    model = directory / "model"
    model.mkdir(parents=True, exist_ok=True)

    def fetch(name):
        path = model / name
        if verified(path):
            return
        with TemporaryDirectory(dir=directory) as folder:
            temporary = Path(folder) / name
            for host in ("hf-mirror.com", "huggingface.co"):
                url = f"https://{host}/{MODEL}/resolve/{REVISION}/{name}"
                try:
                    with urlopen(url, timeout=120) as response, temporary.open("wb") as stream:
                        copyfileobj(response, stream)
                    if not verified(temporary):
                        raise OSError("SHA-256 mismatch")
                    temporary.replace(path)
                    return
                except (OSError, HTTPException) as error:
                    print(f"Could not fetch {name} from {host}: {error}", file=sys.stderr)
            raise RuntimeError(f"Could not install {name}")

    with ThreadPoolExecutor(max_workers=len(FILES)) as workers:
        list(workers.map(fetch, FILES))
    print(f"Verified {MODEL}@{REVISION} in {model}")


def serve(directory):
    import ctranslate2
    import sentencepiece

    model = directory / "model"
    if not all(verified(model / name) for name in FILES):
        raise RuntimeError("Missing or damaged model. Run python translate.py --setup")
    source = sentencepiece.SentencePieceProcessor(model_file=str(model / "source.spm"))
    target = sentencepiece.SentencePieceProcessor(model_file=str(model / "target.spm"))
    engine = ctranslate2.Translator(str(model), device="cpu", compute_type="int8", intra_threads=2)
    for request in sys.stdin:
        try:
            query = json.loads(request)["query"]
            tokens = source.encode(query, out_type=str)
            if len(tokens) > 511:
                raise ValueError("Query exceeds the 511-token translation limit")
            result = engine.translate_batch([tokens + ["</s>"]], beam_size=4, max_decoding_length=256)[0]
            response = {"text": target.decode(result.hypotheses[0])}
        except (KeyError, ValueError, RuntimeError, TypeError) as error:
            response = {"error": str(error)}
        print(json.dumps(response), flush=True)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--setup", action="store_true")
    parser.add_argument("directory", type=Path, nargs="?", default=Path(".hub-cache/translate"))
    arguments = parser.parse_args()
    if arguments.setup:
        setup(arguments.directory)
    else:
        serve(arguments.directory)
