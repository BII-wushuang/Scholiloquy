#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
make help
framework_dir='app/src-tauri/mobile-account/ios/Frameworks'
model_dir='app/src-tauri/gen/apple/assets/KokoroModels'
mkdir -p "$framework_dir" "$model_dir"
work_dir=$(mktemp -d /private/tmp/marginalia-kokoro-assets.XXXXXX)
trap 'rm -rf "$work_dir"' EXIT
if [[ ! -f "$framework_dir/sherpa-onnx.xcframework/ios-arm64/libsherpa-onnx.a" ]]; then
  curl -fL --retry 2 -o "$work_dir/ios.tar.bz2" https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.12.26/sherpa-onnx-v1.12.26-ios.tar.bz2
  python3 - "$work_dir/ios.tar.bz2" "$work_dir" <<'PY'
import sys, tarfile
with tarfile.open(sys.argv[1]) as archive: archive.extractall(sys.argv[2], filter='data')
PY
  ditto "$work_dir/build-ios/sherpa-onnx.xcframework" "$framework_dir/sherpa-onnx.xcframework"
  ditto "$work_dir/build-ios/ios-onnxruntime/1.17.1/onnxruntime.xcframework" "$framework_dir/onnxruntime.xcframework"
fi
model_source="$HOME/Library/Application Support/MarginaliaKokoro/kokoro-multi-lang-v1_0"
if [[ ! -f "$model_source/model.onnx" ]]; then
  curl -fL --retry 2 -o "$work_dir/model.tar.bz2" https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2
  python3 - "$work_dir/model.tar.bz2" "$work_dir" <<'PY'
import sys, tarfile
with tarfile.open(sys.argv[1]) as archive: archive.extractall(sys.argv[2], filter='data')
PY
  model_source="$work_dir/kokoro-multi-lang-v1_0"
fi
python3 scripts/kokoro/stage-model.py "$model_source" "$model_dir"
printf '\nNative Kokoro libraries and offline voice pack are ready for iPhone/iPad builds.\n'
