#!/usr/bin/env bash
# Build the speech helper's compression dependency against the public Mac deployment target.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -fsSL --retry 2 -o "$work/xz.tar.gz" https://github.com/tukaani-project/xz/releases/download/v5.8.4/xz-5.8.4.tar.gz
(cd "$work" && echo '0014c7886930454fe8bd4228665b51af55eeae560ea135c9c4cd33f55b2591d9  xz.tar.gz' | shasum -a 256 -c -)
tar -xzf "$work/xz.tar.gz" -C "$work"
(
  cd "$work/xz-5.8.4"
  : "${MACOSX_DEPLOYMENT_TARGET:?Set the Mac app deployment target before building liblzma}"
  export CFLAGS="-O2 -ffile-prefix-map=$work=/build/xz"
  ./configure --prefix="$work/install" --disable-static --disable-nls --disable-doc --disable-scripts
  make -j2 -C src/liblzma
  make -C src/liblzma install
)
library="$work/install/lib/liblzma.5.dylib"
install_name_tool -id @rpath/liblzma.5.dylib "$library"
codesign --force --sign - "$library"
cp -L "$library" build/kokoro-macos/MarginaliaKokoro/_internal/liblzma.5.dylib
