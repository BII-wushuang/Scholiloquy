#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode.app/Contents/Developer ]]; then
  export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi
if ! xcrun --sdk iphoneos --show-sdk-path >/dev/null 2>&1; then
  echo "Install Xcode from the Mac App Store, open it, and install iOS platform support. Then run this installer again."
  exit 1
fi
rustup target add aarch64-apple-ios
if [[ "$(xcodebuild -version | awk '/^Xcode / {print int($2)}')" -ge 27 ]]; then
  rustup component add llvm-tools
fi
make install
bash scripts/prepare-kokoro-ios.sh
cd app
if [[ ! -d src-tauri/gen/apple/Scholiloquy.xcodeproj ]]; then
  pnpm tauri ios init --config src-tauri/tauri.ios.conf.json
fi
exec pnpm tauri ios run --release --no-watch "$@"
