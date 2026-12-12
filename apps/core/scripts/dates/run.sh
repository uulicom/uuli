#!/bin/bash
# Builds one persona and reads the app's numbers in one zone, on the instant matrix.ts gives for
# that persona and zone (22:00 local on its eval day). Sandbox only: every folder is under <work>.
# Usage: run.sh <persona> <zone> <instant> <work folder>
# Prints the zone and the instant first, so a run's log names both.
set -u
persona=$1 zone=$2 instant=$3 work=$4
core=$(cd "$(dirname "$0")/../.." && pwd)
root=$(cd "$core/../.." && pwd)
out="$work/$persona-${zone//\//_}"
echo "run: persona=$persona TZ=$zone UULI_CLOCK=$instant out=$out"
export TZ=$zone UULI_CLOCK=$instant
node --import "$core/src/lib/server/evals/clock-preload.ts" "$root/tools/persona-env/build.ts" \
  "$root/tools/persona-env/personas/$persona.json" "$out" || exit $?
cd "$core" || exit 1
node --import "$core/src/lib/server/evals/clock-preload.ts" "$core/scripts/dates/app-numbers.ts" \
  "$out" "$work/app-$persona-${zone//\//_}.json"
