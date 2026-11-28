#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
make help
python_runtime="$HOME/Library/Application Support/MarginaliaKokoro/venv/bin/python"
if [[ ! -x "$python_runtime" ]]; then bash scripts/setup-kokoro.sh; fi
model_target='build/kokoro-macos-models-v1_0'
model_source="$HOME/Library/Application Support/MarginaliaKokoro/kokoro-multi-lang-v1_0"
if [[ ! -f "$model_source/model.onnx" ]]; then bash scripts/setup-kokoro.sh; fi
python3 scripts/kokoro/stage-model.py "$model_source" "$model_target"

export MACOSX_DEPLOYMENT_TARGET=$(node -p 'require("./app/src-tauri/tauri.macos.conf.json").bundle.macOS.minimumSystemVersion')
work_dir="$(pwd)/build/kokoro-macos-freeze"
helper=build/kokoro-macos/MarginaliaKokoro/MarginaliaKokoro
stamp="$work_dir/deployment-target"
if [[ ! -x "$helper" || scripts/kokoro/server.py -nt "$helper" || ! -f "$stamp" ]] ||
   [[ "$(cat "$stamp")" != "$MACOSX_DEPLOYMENT_TARGET" ]]; then
  runtime_source=$(mktemp -d)
  trap 'rm -rf "$runtime_source"' EXIT
  curl -fsSL --retry 2 -o "$runtime_source/pyinstaller.tar.gz" https://files.pythonhosted.org/packages/source/p/pyinstaller/pyinstaller-6.16.0.tar.gz
  (cd "$runtime_source" && echo '53559fe1e041a234f2b4dcc3288ea8bdd57f7cad8a6644e422c27bb407f3edef  pyinstaller.tar.gz' | shasum -a 256 -c -)
  tar -xzf "$runtime_source/pyinstaller.tar.gz" -C "$runtime_source"
  pyinstaller_source="$runtime_source/pyinstaller-6.16.0"
  (cd "$pyinstaller_source/bootloader" && "$python_runtime" ./waf --no-universal2 all)
  "$python_runtime" -m pip install 'pyinstaller==6.16.0'
  mkdir -p "$work_dir"
  PYTHONPATH="$pyinstaller_source" "$python_runtime" -m PyInstaller --clean --noconfirm --onedir --name MarginaliaKokoro \
    --collect-all sherpa_onnx --collect-all numpy --distpath build/kokoro-macos \
    --workpath "$work_dir/work" --specpath "$work_dir" scripts/kokoro/server.py
  bash scripts/prepare-release-liblzma.sh
  echo "$MACOSX_DEPLOYMENT_TARGET" > "$stamp"
fi
