#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
app_bundle='app/src-tauri/target/release/bundle/macos/Scholiloquy.app'
version=$(node -p 'require("./app/package.json").version')
case "$(uname -m)" in
  arm64) architecture=aarch64 ;;
  x86_64) architecture=x64 ;;
  *) echo 'Unsupported Mac architecture.' >&2; exit 1 ;;
esac
# Complete the bundle's local signature after Tauri has assembled resources.
codesign --force --deep --sign - "$app_bundle"
codesign --verify --deep --strict "$app_bundle"
staging_dir=$(mktemp -d /private/tmp/marginalia-macos-package.XXXXXX)
trap 'rm -rf "$staging_dir"' EXIT
ditto "$app_bundle" "$staging_dir/Scholiloquy.app"
ln -s /Applications "$staging_dir/Applications"
ditto app/out/notices "$staging_dir/Third-Party-Licenses"
cp ../LICENSE "$staging_dir/Scholiloquy-LICENSE"
mkdir -p app/src-tauri/target/release/bundle/dmg
hdiutil create -volname Scholiloquy -srcfolder "$staging_dir" -ov -format UDZO \
  "app/src-tauri/target/release/bundle/dmg/Scholiloquy_${version}_${architecture}.dmg"
