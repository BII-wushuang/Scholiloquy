"""Stage only verified Kokoro runtime inputs from the upstream multilingual pack."""
import hashlib
from pathlib import Path
import shutil
import sys
import tempfile

source, destination = map(Path, sys.argv[1:])
manifest = Path(__file__).with_name("model-v1.0.sha256")
destination.parent.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(dir=destination.parent) as temporary:
    staged = Path(temporary) / "model"
    for line in manifest.read_text().splitlines():
        expected, name = line.split("  ", 1)
        output = staged / name
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source / name, output)
        with output.open("rb") as data:
            digest = hashlib.file_digest(data, "sha256").hexdigest()
        if digest != expected:
            sys.exit(f"Kokoro checksum mismatch for {name}")
    previous = Path(temporary) / "previous"
    if destination.exists():
        destination.rename(previous)
    try:
        staged.rename(destination)
    except OSError:
        if previous.exists() and not destination.exists():
            previous.rename(destination)
        raise
