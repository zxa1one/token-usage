#!/bin/bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
  printf 'Usage: %s <output executable>\n' "$0" >&2
  exit 2
fi

repo=$(cd "$(dirname "$0")/.." && pwd)
output=$1
sdk=${TOKEN_USAGE_MACOS_SDK:-$(xcrun --sdk macosx --show-sdk-path)}
# The macOS 27 SDK expands SwiftUI State as a macro. The standalone Command
# Line Tools omit that plugin, so prefer their co-installed macOS 26 SDK.
if [ -z "${TOKEN_USAGE_MACOS_SDK:-}" ] && [ -d "${sdk%/*}/MacOSX26.sdk" ]; then
  sdk="${sdk%/*}/MacOSX26.sdk"
fi
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

vortex="$stage/vortex"
git init -q "$vortex"
revision=$(awk '/^  Vortex:/ { vortex = 1 } vortex && /revision:/ { print $2; exit }' "$repo/TokenTrackerBar/project.yml")
git -C "$vortex" fetch --depth 1 https://github.com/zats/Vortex.git "$revision"
git -C "$vortex" checkout -q --detach FETCH_HEAD
cat > "$stage/BundleModule.swift" <<'SWIFT'
import Foundation

extension Bundle {
    static let module = Bundle.main.url(forResource: "Vortex_Vortex", withExtension: "bundle")
        .flatMap(Bundle.init(url:)) ?? .main
}
SWIFT

vortex_sources=()
while IFS= read -r -d '' source; do
  vortex_sources+=("$source")
done < <(find "$vortex/Sources/Vortex" -name '*.swift' -print0)
native_sources=()
while IFS= read -r -d '' source; do
  native_sources+=("$source")
done < <(find "$repo/TokenTrackerBar/TokenTrackerBar" "$repo/TokenTrackerBar/Shared" -name '*.swift' -print0)

for arch in arm64 x86_64; do
  products="$stage/$arch"
  mkdir "$products"
  min_version=12.0
  # The current standalone toolchain ships Swift 5.6 back-deployment glue
  # only for Apple silicon. macOS 13 links without those libraries on Intel.
  if [ "$arch" = x86_64 ]; then min_version=13.0; fi
  flags=(-sdk "$sdk" -target "$arch-apple-macos$min_version" -swift-version 5 -O -whole-module-optimization -num-threads 4)
  swiftc "${flags[@]}" -module-name Vortex -emit-library -static -emit-module \
    -emit-module-path "$products/Vortex.swiftmodule" -o "$products/libVortex.a" \
    "${vortex_sources[@]}" "$stage/BundleModule.swift"
  swiftc "${flags[@]}" -D TOKEN_USAGE_PERSONAL_EDITION -module-name TokenTrackerBar \
    -I "$products" -L "$products" -lVortex -o "$products/TokenTracker" "${native_sources[@]}"
done
lipo -create "$stage/arm64/TokenTracker" "$stage/x86_64/TokenTracker" -output "$output"
