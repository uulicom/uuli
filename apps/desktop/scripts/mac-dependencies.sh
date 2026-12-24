#!/bin/bash
# Run from the repository root on a fresh Mac build runner. Only the empty
# project's target directory enters the cache. Uuli builds in its own copy.
set -euo pipefail

if [[ -n "${UULI_TELEMETRY_BUILD_TOKEN:-}" || -n "${SCOPED_TOKEN:-}" ]]; then
  echo "Build credentials must stay out of dependency compilation." >&2
  exit 1
fi

root=$PWD
scratch="${RUNNER_TEMP:?}/mac-dependencies"
shell=apps/desktop/src-tauri
triple=aarch64-apple-darwin
if [[ ! -d "$scratch/src-tauri/target" ]]; then
  mkdir -p "$scratch/src-tauri/src" "$scratch/loading"
  cp "$shell"/{Cargo.toml,Cargo.lock,tauri.conf.json} "$scratch/src-tauri/"
  echo '<html></html>' > "$scratch/loading/index.html"
  echo 'fn main() {}' > "$scratch/src-tauri/src/main.rs"
  echo 'fn main() {}' > "$scratch/src-tauri/build.rs"
  (
    cd "$scratch"
    "$root/node_modules/.bin/tauri" build --no-bundle --target "$triple" -- --locked
    cd src-tauri
    cargo clean --release --target "$triple" --package uuli
  )
fi
test ! -e "$shell/target"
cp -cR "$scratch/src-tauri/target" "$shell/target"
