#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
make help
runtime_dir="$HOME/Library/Application Support/MarginaliaKokoro"
mkdir -p "$runtime_dir"
python3 -m venv "$runtime_dir/venv"
"$runtime_dir/venv/bin/python" -m pip install -r scripts/kokoro/requirements.txt
if [[ ! -f "$runtime_dir/kokoro-multi-lang-v1_0/model.onnx" ]]; then
  archive="$runtime_dir/model-download.tar.bz2"
  if [[ -f build/kokoro-v1_0-download/model.tar.bz2 ]]; then
    cp build/kokoro-v1_0-download/model.tar.bz2 "$archive"
  else
    curl -fL --retry 2 -o "$archive" https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2
  fi
  "$runtime_dir/venv/bin/python" - "$archive" "$runtime_dir" <<'PY'
import sys, tarfile
with tarfile.open(sys.argv[1], 'r:bz2') as archive:
    archive.extractall(sys.argv[2], filter='data')
PY
fi
cp scripts/kokoro/server.py "$runtime_dir/server.py"
printf '\nKokoro is installed. Choose Local Kokoro in Scholiloquy, then Start Kokoro.\n'
