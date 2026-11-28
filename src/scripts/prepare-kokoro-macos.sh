#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
make help
python_runtime="$HOME/Library/Application Support/MarginaliaKokoro/venv/bin/python"
if [[ ! -x "$python_runtime" ]]; then bash scripts/setup-kokoro.sh; fi
model_target='build/kokoro-macos-models-v1_0'
model_source="$HOME/Library/Application Support/MarginaliaKokoro/kokoro-multi-lang-v1_0"
if [[ ! -f "$model_source/model.onnx" ]]; then bash scripts/setup-kokoro.sh; fi
if [[ ! -f "$model_target/model.onnx" ]]; then
  mkdir -p "$model_target"
  ditto "$model_source" "$model_target"
fi
python3 - <<'MODEL_INFO'
from pathlib import Path
import hashlib, json
root = Path('build/kokoro-macos-models-v1_0')
digest = hashlib.sha256((root / 'model.onnx').read_bytes()).hexdigest()
if digest != 'b40f62b166ac8164b0627ef48a0b358eda0985e272fb03ef5252e7206305da11':
    raise SystemExit('The Kokoro v1.0 model does not match the verified full-precision release.')
(root / 'model-info.json').write_text(json.dumps({
    'model': 'Kokoro-82M-v1.0', 'precision': 'float32', 'voices': 36,
    'source': 'https://huggingface.co/hexgrad/Kokoro-82M',
    'onnx_source': 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2',
    'sha256': digest,
}, indent=2) + '\n')
MODEL_INFO

if [[ ! -x build/kokoro-macos/MarginaliaKokoro/MarginaliaKokoro || scripts/kokoro/server.py -nt build/kokoro-macos/MarginaliaKokoro/MarginaliaKokoro ]]; then
  "$python_runtime" -m pip install 'pyinstaller==6.16.0'
  work_dir="$(pwd)/build/kokoro-macos-freeze"
  mkdir -p "$work_dir"
  "$python_runtime" -m PyInstaller --noconfirm --onedir --name MarginaliaKokoro \
    --collect-all sherpa_onnx --collect-all numpy --distpath build/kokoro-macos \
    --workpath "$work_dir/work" --specpath "$work_dir" scripts/kokoro/server.py
fi
