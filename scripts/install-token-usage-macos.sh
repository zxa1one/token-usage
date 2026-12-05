#!/bin/bash
set -euo pipefail

repo="zxa1one/token-usage"
asset="Token-usage-macOS-universal.dmg"
download=$(mktemp -d)
stage=""
mount="$download/volume"
mounted=false
cleanup() {
  if $mounted; then hdiutil detach "$mount" >/dev/null || true; fi
  if [ -n "$stage" ] && [ ! -e "$stage/previous.app" ]; then rm -rf "$stage"; fi
  rm -rf "$download"
}
trap cleanup EXIT

if [ "$(uname -s)" != Darwin ] || [ "$#" -gt 1 ]; then
  printf 'Usage on macOS: bash %s [release tag]\n' "$0" >&2
  exit 2
fi
tag="${1:-}"
if [ -z "$tag" ]; then
  curl -fsSL --proto '=https' "https://api.github.com/repos/$repo/releases/latest" -o "$download/release.json"
  tag=$(plutil -extract tag_name raw "$download/release.json")
fi
if [[ ! "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+-personal\.[0-9]+$ ]]; then
  printf 'Unrecognized release tag: %s\n' "$tag" >&2
  exit 1
fi

release="https://github.com/$repo/releases/download/$tag"
printf 'Downloading Token usage %s…\n' "$tag"
curl -fsSL --proto '=https' "$release/SHA256SUMS" -o "$download/checksums"
curl -fsSL --proto '=https' "$release/$asset" -o "$download/$asset"
expected=$(awk -v name="$asset" '$2 == name { print $1; exit }' "$download/checksums")
actual=$(shasum -a 256 "$download/$asset" | awk '{print $1}')
if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
  printf 'The disk image did not match the published SHA-256 checksum.\n' >&2
  exit 1
fi

mkdir "$mount"
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$download/$asset" >/dev/null
mounted=true
source="$mount/Token usage.app"
codesign --verify --deep --strict "$source"
plist="$source/Contents/Info.plist"
if [ "$(plutil -extract CFBundleIdentifier raw "$plist")" != "com.tokentracker.bar" ] ||
   [ "$(plutil -extract TokenUsagePersonalEdition raw "$plist")" != "true" ]; then
  printf 'The disk image did not contain the expected Token usage app.\n' >&2
  exit 1
fi

apps=/Applications
if [ ! -w "$apps" ]; then
  apps="$HOME/Applications"
  mkdir -p "$apps"
fi
target="$apps/Token usage.app"
if [ -e "$target" ] && [ ! -f "$target/Contents/Resources/EmbeddedServer/tokentracker/dashboard/dist/.personal-dashboard" ]; then
  printf 'An unrelated item already exists at %s\n' "$target" >&2
  exit 1
fi

stage=$(mktemp -d "$apps/.token-usage.XXXXXXXX")
# Only the app from the verified release is copied without download metadata.
ditto --noqtn "$source" "$stage/Token usage.app"
codesign --verify --deep --strict "$stage/Token usage.app"

running=$(osascript -l JavaScript <<'JS'
ObjC.import("AppKit");
const all = $.NSRunningApplication.runningApplicationsWithBundleIdentifier("com.tokentracker.bar");
const pids = [];
for (let i = 0; i < all.count; i++) {
  const app = all.objectAtIndex(i);
  const bundle = $.NSBundle.bundleWithURL(app.bundleURL);
  if (ObjC.unwrap(bundle.objectForInfoDictionaryKey("TokenUsagePersonalEdition")) !== true) continue;
  if (!app.terminate) throw new Error("Token usage could not quit for installation.");
  pids.push(app.processIdentifier);
}
pids.join("\n");
JS
)
while IFS= read -r pid; do
  [[ "$pid" =~ ^[0-9]+$ ]] || continue
  for attempt in {1..40}; do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 0.2
  done
  if kill -0 "$pid" 2>/dev/null; then
    printf 'Token usage is still running.\n' >&2
    exit 1
  fi
done <<< "$running"

if [ -e "$target" ]; then mv "$target" "$stage/previous.app"; fi
if ! mv "$stage/Token usage.app" "$target"; then
  if [ -e "$stage/previous.app" ]; then mv "$stage/previous.app" "$target"; fi
  exit 1
fi
# Refresh this app's Launch Services entry so the Dock loads the new icon.
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
if touch "$target" && [ -x "$lsregister" ]; then
  "$lsregister" -f "$target" || true
fi
if ! open -a "$target"; then
  mv "$target" "$stage/failed.app"
  if [ -e "$stage/previous.app" ]; then mv "$stage/previous.app" "$target"; fi
  exit 1
fi
if [ -d "$stage/previous.app" ]; then rm -rf "$stage/previous.app"; fi
printf 'Installed and opened %s\n' "$target"
