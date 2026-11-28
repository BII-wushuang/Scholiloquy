#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
platform=${1:?Choose macos or ios}
case "$platform" in
  macos|ios) ;;
  *) echo 'Choose macos or ios.' >&2; exit 2 ;;
esac
make install
python3 scripts/release-notices.py
# Rust embeds dependency source locations in release-mode diagnostics.
# Encoded flags also support account home directories containing spaces.
export CARGO_ENCODED_RUSTFLAGS="${CARGO_ENCODED_RUSTFLAGS:+${CARGO_ENCODED_RUSTFLAGS}$'\x1f'}--remap-path-prefix=$HOME=/build"
if [[ "$platform" == ios ]]; then
  bash scripts/prepare-kokoro-ios.sh
  pnpm --dir app tauri ios build --target aarch64 --no-sign --archive-only --ci
else
  export MACOSX_DEPLOYMENT_TARGET=$(node -p 'require("./app/src-tauri/tauri.macos.conf.json").bundle.macOS.minimumSystemVersion')
  bash scripts/prepare-kokoro-macos.sh
  pnpm --dir app tauri build --bundles app --config '{"identifier":"com.shuangwu.scholiloquy"}'
  bash scripts/package-macos.sh
fi

version=$(node -p 'require("./app/package.json").version')
destination="../dist/release-candidates/$version"
mkdir -p "$destination"
if [[ "$platform" == ios ]]; then
  archive=app/src-tauri/gen/apple/build/Scholiloquy_iOS.xcarchive
  app="$archive/Products/Applications/Scholiloquy.app"
  python3 scripts/verify-apple-candidate.py "$platform" "$app"
  stage=$(mktemp -d)
  trap 'rm -rf "$stage"' EXIT
  mkdir "$stage/Payload"
  ditto --noextattr --norsrc "$app" "$stage/Payload/Scholiloquy.app"
  ditto -c -k --keepParent --noextattr --norsrc "$stage/Payload" "$stage/unsigned.ipa"
  artifact="Scholiloquy-$version-iPhone-iPad-unsigned.ipa"
  cp "$stage/unsigned.ipa" "$destination/$artifact"
else
  bundle=app/src-tauri/target/release/bundle
  python3 scripts/verify-apple-candidate.py "$platform" "$bundle/macos/Scholiloquy.app"
  case "$(uname -m)" in
    arm64) arch=aarch64 ;;
    x86_64) arch=x64 ;;
  esac
  dmg="$bundle/dmg/Scholiloquy_${version}_${arch}.dmg"
  hdiutil verify "$dmg"
  artifact="Scholiloquy-$version-macOS${MACOSX_DEPLOYMENT_TARGET%%.*}-$(uname -m)-unnotarized.dmg"
  cp "$dmg" "$destination/$artifact"
fi
(cd "$destination" && shasum -a 256 "$artifact" > "$artifact.sha256")
printf 'Candidate saved to %s/%s\n' "$destination" "$artifact"
