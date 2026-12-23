#!/usr/bin/env bash
# Run the trusted installer beside its matching package. Keep distro signature policies intact.
set -euo pipefail
fail() { printf '%s\n' "$*" >&2; exit 1; }
case "${1:-}" in --check|'') ;; *) fail "Usage: bash install-uuli.sh [--check]" ;; esac
(( $# <= 1 )) || fail "Too many arguments"
[[ $(uname -s) == Linux ]] || fail "Use this installer on Linux."
cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")"
case "$(uname -m)" in
  x86_64) deb=amd64; rpm=x86_64 ;;
  aarch64|arm64) deb=arm64; rpm=aarch64 ;;
  *) fail "No matching Uuli build for this processor." ;;
esac
version='@VERSION@'
if [[ -e /etc/debian_version ]]; then
  file="Uuli_${version}_${deb}.deb"
  package=(apt install --no-install-recommends --no-remove)
  preview=(apt-get --simulate --no-install-recommends --no-remove install)
elif [[ -e /etc/fedora-release || -e /etc/redhat-release ]]; then
  file="Uuli-${version}-1.${rpm}.rpm"
  package=(dnf install)
  preview=(rpm -qp --requires)
else
  fail "No supported package manager for this distribution."
fi
[[ -O "$file" && -f "$file" && ! -L "$file" ]] || fail "Place your own copy of $file beside this installer."
case "$file" in
@DIGESTS@
  *) fail "This installer was built for a different architecture or package." ;;
esac
printf '%s  %s\n' "$expected" "$file" | sha256sum --check -
if [[ $file == *.deb ]]; then
  [[ $(dpkg-deb --field "$file" Package) == uuli && $(dpkg-deb --field "$file" Architecture) == "$deb" ]] || fail "Unexpected Debian package."
else
  [[ $(rpm -qp --qf '%{NAME} %{ARCH}' "$file") == "uuli $rpm" ]] || fail "Unexpected RPM."
fi
if [[ ${1:-} == --check ]]; then
  if [[ $file == *.rpm ]]; then
    deps=$("${preview[@]}" "./$file")
    while IFS= read -r dep; do
      [[ $dep == rpmlib* || -z $dep ]] && continue
      rpm -q --whatprovides "$dep" >/dev/null || fail "Install with DNF to resolve $dep."
    done <<< "$deps"
  else
    "${preview[@]}" "./$file"
  fi
  exit
fi
(( EUID != 0 )) || fail "Run as your desktop user. The package manager will ask for approval."
if pgrep -u "$(id -u)" -x uuli >/dev/null; then fail "Quit Uuli before updating."; fi
printf 'Install Uuli %s with %s? [y/N] ' "$version" "${package[0]}"
read -r answer
[[ $answer == y || $answer == Y ]] || exit 0
sudo -- "${package[@]}" "./$file"
printf 'Open Uuli from Applications.\n'
