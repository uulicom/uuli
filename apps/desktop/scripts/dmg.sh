#!/bin/bash
# Wrap an already verified Uuli.app in its Finder installer.
set -euo pipefail
app=${1:?Usage: dmg.sh /path/to/Uuli.app /path/to/Uuli.dmg}
output=${2:?Missing output path}
installer="$(cd "$(dirname "$0")/../installer" && pwd)"
art=$(mktemp -d)
mount="$art/mounted"
mounted=false
cleanup() {
  if "$mounted"; then hdiutil detach "$mount" || return 1; fi
  rm -rf "$art"
}
trap cleanup EXIT
rsvg-convert --width 660 --height 400 "$installer/background.svg" > "$art/background.png"
rsvg-convert --width 1320 --height 800 "$installer/background.svg" > "$art/background@2x.png"
dmgbuild -s "$installer/layout.py" -D "app=$app" -D "background=$art/background.png" "Uuli Installer" "$output"
if [[ -n "${APPLE_SIGNING_IDENTITY:-}" && "$APPLE_SIGNING_IDENTITY" != "-" ]]; then
  codesign --timestamp --sign "$APPLE_SIGNING_IDENTITY" "$output"
  codesign --verify --strict "$output"
  xcrun notarytool submit "$output" --key "${APPLE_API_KEY_PATH:?}" --key-id "${APPLE_API_KEY:?}" \
    --issuer "${APPLE_API_ISSUER:?}" --wait --output-format json > "$art/notary.json"
  jq -e '.status == "Accepted"' "$art/notary.json" >/dev/null || { cat "$art/notary.json"; exit 1; }
  xcrun stapler staple "$output"
  xcrun stapler validate "$output"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$output"
fi
hdiutil verify "$output"
mkdir "$mount"
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$output"
mounted=true
test "$(readlink "$mount/Applications")" = /Applications
# The extension belongs to Finder. Its hide_extensions attribute breaks strict signing.
test "$(plutil -extract CFBundleDisplayName raw "$mount/Uuli.app/Contents/Info.plist")" = Uuli
test -s "$mount/.DS_Store"
test -s "$mount/.background.tiff"
codesign --verify --deep --strict "$mount/Uuli.app"
