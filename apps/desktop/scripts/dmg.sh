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
started=$SECONDS
rsvg-convert --width 660 --height 400 "$installer/background.svg" > "$art/background.png"
rsvg-convert --width 1320 --height 800 "$installer/background.svg" > "$art/background@2x.png"
dmgbuild -s "$installer/layout.py" -D "app=$app" -D "background=$art/background.png" "Uuli Installer" "$output"
echo "Disk image creation took $((SECONDS - started))s"
if [[ -n "${APPLE_SIGNING_IDENTITY:-}" && "$APPLE_SIGNING_IDENTITY" != "-" ]]; then
  started=$SECONDS
  codesign --timestamp --sign "$APPLE_SIGNING_IDENTITY" "$output"
  codesign --verify --strict "$output"
  echo "Disk image signing took $((SECONDS - started))s"
  started=$SECONDS
  xcrun notarytool submit "$output" --key "${APPLE_API_KEY_PATH:?}" --key-id "${APPLE_API_KEY:?}" \
    --issuer "${APPLE_API_ISSUER:?}" --wait --output-format json > "$art/notary.json"
  echo "Disk image upload and Apple notarization took $((SECONDS - started))s"
  jq -e '.status == "Accepted"' "$art/notary.json" >/dev/null || { cat "$art/notary.json"; exit 1; }
  started=$SECONDS
  xcrun stapler staple "$output"
  xcrun stapler validate "$output"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$output"
  echo "Stapling and Gatekeeper assessment took $((SECONDS - started))s"
fi
started_verify=$SECONDS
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
echo "Disk image verification took $((SECONDS - started_verify))s"
