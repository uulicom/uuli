#!/bin/bash
# Import the organisation's identity into a temporary keychain on a hosted release runner.
set -euo pipefail
if [[ -z "${APPLE_CERTIFICATE_BASE64:-}${APPLE_CERTIFICATE_PASSWORD:-}${APPLE_SIGNING_IDENTITY:-}" ]]; then
  exit 0
fi
: "${APPLE_CERTIFICATE_BASE64:?}" "${APPLE_CERTIFICATE_PASSWORD:?}" "${APPLE_SIGNING_IDENTITY:?}" "${APPLE_TEAM_ID:?}"
if [[ "$APPLE_SIGNING_IDENTITY" != "Developer ID Application: "*" ($APPLE_TEAM_ID)" ]]; then
  echo "APPLE_SIGNING_IDENTITY must be the Developer ID Application identity for APPLE_TEAM_ID." >&2
  exit 1
fi
umask 077
cert=$(mktemp "$RUNNER_TEMP/uuli-cert.XXXXXX")
trap 'rm -f "$cert"' EXIT
keychain="$RUNNER_TEMP/uuli-signing.keychain-db"
password=$(openssl rand -hex 32)
printf '%s' "$APPLE_CERTIFICATE_BASE64" | base64 -D > "$cert"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 7200 "$keychain"
security unlock-keychain -p "$password" "$keychain"
# mktemp gives the archive no .p12 extension, so security cannot infer its format.
security import "$cert" -f pkcs12 -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" > /dev/null
security list-keychains -d user -s "$keychain" "$HOME/Library/Keychains/login.keychain-db"
security find-identity -v -p codesigning "$keychain" | grep -F "\"$APPLE_SIGNING_IDENTITY\""
