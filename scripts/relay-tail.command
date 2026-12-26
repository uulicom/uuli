#!/bin/bash
# Daily Dev alone writes staging event labels to this private, non-persistent pipe.
set -eu
PATH=/usr/bin:/bin
umask 077
cd "$HOME/Library/Logs/Uuli Dev/Diagnostics" 2>/dev/null || {
  echo "Open Uuli Dev on this Mac first." >&2
  exit 1
}
if [[ ${1:-} == --actions ]]; then
  echo 'Uuli Dev  ·  All phone connections  ·  Last five actions, then live  ·  Control-C to stop'
  # Read the cursor and rows in one snapshot so a write between polls is never skipped.
  selection='ORDER BY seq DESC LIMIT 5'
  cursor=0
  while true; do
    rows=$(sqlite3 -batch -readonly -init /dev/null -cmd '.timeout 1000' history.sqlite "
      BEGIN;
      SELECT coalesce(max(seq),0) FROM history;
      SELECT strftime('%H:%M:%f', stamp/1000.0, 'unixepoch', 'localtime') || '   ' ||
             operation || '   ' || outcome FROM (
        SELECT seq, stamp, json_extract(body,'$.data.operation') AS operation,
               json_extract(body,'$.data.outcome') AS outcome
        FROM history WHERE seq > $cursor AND json_valid(body)
          AND json_extract(body,'$.event')='phone.action'
          AND operation IN ('start','pause','pair','revoke','session','account','blob','push',
                            'frame','request','approval','chat')
          AND outcome IN ('ok','blocked','failed') $selection
      ) ORDER BY seq;
      COMMIT;")
    cursor=${rows%%$'\n'*}
    [[ $cursor =~ ^[0-9]+$ ]] || exit 1
    if [[ $rows != "$cursor" ]]; then printf '%s\n' "${rows#*$'\n'}"; fi
    selection='ORDER BY seq'
    sleep 1
  done
elif [[ $# != 0 ]]; then
  echo 'Usage  relay-tail.command [--actions]' >&2
  exit 1
fi
pipe=relay-tail.pipe
if ! /usr/bin/mkfifo -m 600 "$pipe"; then
  echo "Could not start the relay tail. Close any other relay tail first." >&2
  exit 1
fi
cleanup() {
  if [[ -p "$pipe" && ! -L "$pipe" && -O "$pipe" ]]; then unlink "$pipe"; fi
}
trap cleanup EXIT
trap 'exit 0' INT TERM HUP
exec 3<>"$pipe"
echo 'Uuli Dev  ·  Tailscale + staging relay  ·  Live only  ·  Control-C to stop'
echo '← into Mac    → out of Mac    B = payload bytes    ms = local request time'
echo 'Open Uuli Stage or Uuli Dev. Phone numbers are temporary labels for this connection.'
echo
while IFS= read -r line <&3; do
  printf '%s\n' "$line"
done
