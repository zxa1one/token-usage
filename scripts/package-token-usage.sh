#!/bin/bash
set -euo pipefail

if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
  printf 'Usage: %s <original TokenTracker.app> <new Token usage.app> [native executable]\n' "$0" >&2
  exit 2
fi

repo=$(cd "$(dirname "$0")/.." && pwd)
original=$1
output=$2
assets="$repo/dashboard/dist"
original_node="$original/Contents/Resources/EmbeddedServer/node"
original_plist="$original/Contents/Info.plist"
if [ ! -x "$original_node" ] || [ ! -f "$original_plist" ]; then
  printf 'The base app must be an upstream macOS TokenTracker bundle with its embedded runtime.\n' >&2
  exit 1
fi
if [ ! -f "$assets/.personal-dashboard" ]; then
  printf 'Build the dashboard with VITE_TOKENTRACKER_PERSONAL=1 first.\n' >&2
  exit 1
fi
if [ -e "$output" ]; then
  printf 'Choose a new output path. The existing app will not be overwritten.\n' >&2
  exit 1
fi

expected_version=$("$original_node" -p 'require(process.argv[1]).version' "$repo/package.json")
actual_version=$(plutil -extract CFBundleShortVersionString raw "$original_plist")
if [ "$actual_version" != "$expected_version" ]; then
  printf 'Expected upstream TokenTracker %s, found %s.\n' "$expected_version" "$actual_version" >&2
  exit 1
fi

stage=$(mktemp -d "$(dirname "$output")/.token-usage.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
app="$stage/Token usage.app"
ditto "$original" "$app"
executable=$(plutil -extract CFBundleExecutable raw "$original_plist")
if [ "$#" -eq 3 ]; then
  cp "$3" "$app/Contents/MacOS/$executable"
else
  bash "$repo/scripts/build-token-usage-native.sh" "$app/Contents/MacOS/$executable"
fi
resources="$app/Contents/Resources"
embedded="$resources/EmbeddedServer/tokentracker"
mv "$embedded/dashboard/dist" "$stage/original-dashboard"
ditto "$assets" "$embedded/dashboard/dist"
find "$embedded/dashboard/dist" -maxdepth 1 -type f -name '*.html' ! -name 'index.html' -delete
for source in bin/tracker.js src/commands/serve.js src/commands/sync.js src/lib/local-api.js src/lib/rollout.js src/lib/route-balances.js src/lib/route-ledger.js src/lib/route-reconcile.js src/lib/route-service.js src/lib/live-tasks.js src/lib/route-worker.js src/lib/codex-model-attribution.js src/lib/local-usage-transfer.js src/lib/session-analytics.js src/lib/zxacode-session.js; do
  cp -p "$repo/$source" "$embedded/$source"
done

iconset="$stage/TokenUsage.iconset"
icon="$repo/dashboard/public/token-usage-icon.png"
cp "$repo/assets/token-usage-tray-icon.png" "$resources/TokenUsageIcon.png"
mkdir "$iconset"
for size in 16 32 128 256 512; do
  pixels=$((size * 2))
  sips -z "$size" "$size" "$icon" --out "$iconset/icon_${size}x${size}.png" >/dev/null
  sips -z "$pixels" "$pixels" "$icon" --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
# Change the resource name when the artwork changes so Launch Services refreshes cached icons.
icon_name="TokenUsage-$(shasum -a 256 "$icon" | cut -c1-12).icns"
iconutil -c icns "$iconset" -o "$resources/$icon_name"
rm -f "$resources/TokenUsage.icns"

plist="$app/Contents/Info.plist"
plutil -replace CFBundleDisplayName -string 'Token usage' "$plist"
plutil -replace CFBundleName -string 'Token usage' "$plist"
plutil -replace TokenUsagePersonalEdition -bool YES "$plist"
personal_build=$("$original_node" -p 'require(process.argv[1]).personalBuild' "$repo/package.json")
plutil -replace CFBundleVersion -string "$personal_build" "$plist"
plutil -replace LSMinimumSystemVersionByArchitecture -xml '<dict><key>arm64</key><string>12.0</string><key>x86_64</key><string>13.0</string></dict>' "$plist"
# Resolve the personal ICNS instead of the upstream app icon in Assets.car.
if plutil -extract CFBundleIconName raw "$plist" >/dev/null 2>&1; then plutil -remove CFBundleIconName "$plist"; fi
plutil -replace CFBundleIconFile -string "$icon_name" "$plist"
touch "$app"
codesign -d --entitlements :- "$original" > "$stage/app-entitlements.plist" 2>/dev/null
codesign --force --sign - --entitlements "$stage/app-entitlements.plist" "$app"
codesign --verify --deep --strict "$app"
mv "$app" "$output"
