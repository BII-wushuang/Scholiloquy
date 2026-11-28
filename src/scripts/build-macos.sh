#!/usr/bin/env bash
set -euo pipefail
if [[ "$(uname -s)" != Darwin ]]; then
  echo 'A macOS host with Xcode Command Line Tools is required to build Scholiloquy.app.' >&2
  exit 1
fi
cd "$(dirname "$0")/.."
make help
for dependency in node pnpm cargo; do
  command -v "$dependency" >/dev/null || { echo "Missing prerequisite: $dependency" >&2; exit 1; }
done
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || (major === 22 && minor < 19)) { console.error("Node.js 22.19+ is required by the current model SDK."); process.exit(1); }'
xcode-select -p >/dev/null
make install
pnpm --filter @scholiloquy/app exec vitest run src/__tests__/reading
make lint/frontend
bash scripts/prepare-kokoro-macos.sh
(cd app && pnpm tauri build --bundles app)
bash scripts/package-macos.sh
printf '\nBuild complete. The app and DMG are under app/src-tauri/target/release/bundle/.\n'
printf 'Your reading library and conversations were not modified by this build.\n'
