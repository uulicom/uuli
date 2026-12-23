#!/usr/bin/env bash
# Run as the signed-in user. The coordinator verifies the incoming snapshot and
# switches src only after prepare succeeds and the previous Dev instance exits.
set -euo pipefail
umask 077

fail() { echo "Uuli Dev: $*" >&2; exit 1; }
id=${1:-}
action=${2:-}
change=${3:-native}
deps=${4:-install}
[[ $id =~ ^[0-9a-f]+(-[0-9a-f]+)*$ ]] || fail "Invalid snapshot ID"
[[ $change == native || $change == core ]] || fail "Invalid change"
[[ $deps == install || $deps == reuse ]] || fail "Invalid dependency action"
[[ $EUID != 0 && $(uname -sm) == 'Linux aarch64' ]] || fail "Sign in to the ARM64 Linux desktop"
root="$HOME/.uuli-dev-all"
tools="$root/tools"
incoming="$root/incoming/$id"
bin="$root/bin/$id"
if [[ $action == bootstrap ]]; then mkdir -p "$root"; fi
[[ ! -L $root && -O $root ]] || fail "Expected a private $root directory"
if ! systemctl --user is-active --quiet graphical-session.target ||
   ! systemctl --user show-environment | grep -E '^(DISPLAY|WAYLAND_DISPLAY)=.+' >/dev/null; then
  fail "Sign in to the graphical desktop"
fi

check_space() {
  local available
  available=$(df -Pm "$root" | awk 'NR == 2 {print $4}')
  (( available >= $1 )) || fail "Need $1 MiB free in $root, found $available MiB"
}

# The preview VM has WebKit and GCC, but no development packages. Extract
# headers and linker symlinks locally. Keep using the desktop's runtime libraries.
ubuntu_headers() (
  local sysroot="$tools/sysroot" lib="$tools/sysroot/usr/lib/aarch64-linux-gnu"
  local deb link target
  mkdir -p "$tools/debs"
  cd "$tools/debs"
  LC_ALL=C apt-get -s --no-install-recommends install pkg-config libwebkit2gtk-4.1-dev \
    libssl-dev libayatana-appindicator3-dev |
    awk '/^Inst / && ($2 ~ /-dev$/ || $2 ~ /^(libpkgconf|pkgconf|pkg-config|wayland-prot)/) {print $2}' > packages
  xargs -r apt-get -qq -o Acquire::Retries=2 download < packages
  for deb in *.deb; do dpkg-deb -x "$deb" "$sysroot"; done
  for link in "$lib"/*.so; do
    if [[ -L $link && ! -e $link ]]; then
      target=$(basename "$(readlink "$link")")
      if [[ -e /usr/lib/aarch64-linux-gnu/$target ]]; then
        ln -sfn "/usr/lib/aarch64-linux-gnu/$target" "$link"
      fi
    fi
  done
)

# Only the explicit bootstrap downloads tools, all under the signed-in user's Dev directory.
bootstrap() (
  mkdir -p "$tools"
  cd "$tools"
  if [[ ! -x node/bin/node ]]; then
    wget -q -O node.tar.xz https://nodejs.org/dist/v24.22.2/node-v24.22.2-linux-arm64.tar.xz
    echo 'eb187837a2230d4047161ac0be008584e16b46f726e9c9490ee35dc6b17d9ba8  node.tar.xz' | sha256sum -c -
    tar -xf node.tar.xz
    mv -T node-v24.22.2-linux-arm64 node
    rm node.tar.xz
  fi
  if [[ ! -x cargo/bin/cargo && $(rustc -V 2>/dev/null) != 'rustc 1.99.1 '* ]]; then
    wget -q -O rustup-init https://static.rust-lang.org/rustup/archive/1.29.4/aarch64-unknown-linux-gnu/rustup-init
    echo '62688ed6e38d7331725d3d7d6029811188350be85d74f07f6edf22929a8a9125  rustup-init' | sha256sum -c -
    chmod 700 rustup-init
    CARGO_HOME="$tools/cargo" RUSTUP_HOME="$tools/rustup" \
      ./rustup-init -y --no-modify-path --profile minimal --default-toolchain 1.99.1
  fi
  if grep -qx 'ID=ubuntu' /etc/os-release && [[ ! -d sysroot ]] &&
      ! pkg-config --exists webkit2gtk-4.1 gtk+-3.0 openssl 2>/dev/null; then
    ubuntu_headers
  fi
)

check_node() {
  [[ $("$tools/node/bin/node" -v) == v24.22.2 && $(npm -v) == 11.19.1 ]] ||
    fail "Run the Linux bootstrap for Node 24.22.2 and npm 11.19.1"
}

native_tools() {
  if [[ -x $tools/cargo/bin/cargo ]]; then
    export CARGO_HOME="$tools/cargo" RUSTUP_HOME="$tools/rustup"
    export PATH="$CARGO_HOME/bin:$PATH"
  fi
  if [[ -d $tools/sysroot/usr ]]; then
    local lib="$tools/sysroot/usr/lib/aarch64-linux-gnu"
    export PATH="$tools/sysroot/usr/bin:$PATH" LD_LIBRARY_PATH="$lib"
    export PKG_CONFIG_SYSROOT_DIR="$tools/sysroot"
    export PKG_CONFIG_PATH="$lib/pkgconfig:$tools/sysroot/usr/share/pkgconfig"
  fi
  [[ $(rustc -V) == 'rustc 1.99.1 '* && $(cargo -V) == 'cargo 1.99.1 '* ]] ||
    fail "Run the Linux bootstrap for Rust 1.99.1"
  cc -dumpmachine | grep '^aarch64-' >/dev/null || fail "Need a native C compiler"
  pkg-config --print-errors --exists 'webkit2gtk-4.1 >= 2.40' gtk+-3.0 openssl ||
    fail "Need the Linux development headers"
}

prepare() {
  local needed=512
  if [[ $deps == install ]]; then needed=$((needed + 1536)); fi
  if [[ $change == native && ! -d $root/target/debug/deps ]]; then needed=$((needed + 2048)); fi
  check_space "$needed"
  check_node
  cd "$incoming"
  [[ $(pwd -P) == "$incoming" && -f package-lock.json ]] || fail "Missing incoming checkout"
  if [[ $deps == install ]]; then
    npm ci --ignore-scripts --no-audit --no-fund --prefer-offline
  fi
  if [[ $change == core ]]; then return; fi
  native_tools
  cd apps/desktop/src-tauri
  export CARGO_TARGET_DIR="$root/target" CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0
  export TAURI_CONFIG='{"identifier":"ai.uuli.desktop.dev","productName":"Uuli Dev"}'
  # Archive timestamps may predate a cached shell from another snapshot.
  touch build.rs
  cargo build --locked --quiet
  local exe="$CARGO_TARGET_DIR/debug/uuli"
  env -u LD_LIBRARY_PATH ldd "$exe" > "$root/target/linkage.txt"
  if grep -F 'not found' "$root/target/linkage.txt" >&2; then fail "Missing shared libraries"; fi
  mkdir -p "$root/bin"
  if [[ -d $bin ]]; then
    (cd "$bin" && sha256sum --quiet -c SHA256SUMS)
    return
  fi
  local stage
  stage=$(mktemp -d "$root/bin/.$id.XXXXXX")
  install -m 700 "$exe" "$tools/node/bin/node" "$stage/"
  (cd "$stage" && sha256sum uuli node > SHA256SUMS)
  mv -T "$stage" "$bin"
}

export PATH="$tools/node/bin:$HOME/.cargo/bin:$PATH"
case "$action" in
  bootstrap|preflight)
    check_space 512
    if [[ $action == bootstrap ]]; then bootstrap; fi
    check_node
    native_tools
    echo "Linux arm64, Node $(node -v), $(rustc -V), WebKit headers $(pkg-config --modversion webkit2gtk-4.1)"
    ;;
  prepare)
    # A transport retry must wait for the original compiler or install.
    exec 9>"$root/prepare.lock"
    flock -w 900 9
    prepare
    ;;
  launch)
    cd "$bin"
    [[ $(pwd -P) == "$bin" && -f $root/src/apps/desktop/scripts/dev-server.mjs ]] ||
      fail "Missing Dev installation"
    sha256sum --quiet -c SHA256SUMS
    # Use the desktop manager's display and bus. Parallels runs in a background session.
    # Native Wayland has no global window coordinates. Prefer XWayland for
    # this Dev launch when available. Keep the native backend as fallback.
    systemd-run --user --collect --quiet --setenv=GDK_BACKEND=x11,wayland --property=Type=exec \
      --working-directory="$root/src" "$bin/uuli"
    ;;
  *) fail "Unknown action" ;;
esac
