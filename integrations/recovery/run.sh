#!/bin/bash
set -euo pipefail
umask 077
root="$HOME/Library/Application Support/T3 Attested Recovery"
dest="$HOME/Library/Mobile Documents/com~apple~CloudDocs/Backups/T3 Recovery"
cd "$root"
IFS= read -r node < node.path
status=0
if [ -f "$root/air" ]; then
  hosts=(macbook-air turing-cloud)
else
  hosts=(macbook-pro)
fi
if [ "${T3_RECOVERY_SYNC:-}" = 1 ]; then
  test -d "$HOME/Library/Mobile Documents/com~apple~CloudDocs"
  for host in "${hosts[@]}"; do
    src="$root/out/$host"
    [ -s "$src/Conversations.age" ] || continue
    mkdir -p "$dest/$host/attachments"
    /usr/bin/rsync -rt --ignore-existing "$src/attachments/" "$dest/$host/attachments/"
    for file in Previous.age Conversations.age; do
      [ -s "$src/$file" ] || continue
      if [ -e "$dest/$host/$file" ] && [ ! "$src/$file" -nt "$dest/$host/$file" ]; then continue; fi
      cp -p "$src/$file" "$dest/$host/.$file.next"
      mv -f "$dest/$host/.$file.next" "$dest/$host/$file"
    done
    echo "$host iCloud copy checked $(date -u '+%FT%TZ')"
  done
  exit 0
fi
if [ -f "$root/air" ]; then
  "$node" backup.mjs "$HOME/.t3-attested/userdata" "$root" "$root/out" macbook-air || status=$?
  /bin/bash pull.sh "$root/out" || status=$?
else
  "$node" backup.mjs "$HOME/src/t3/t3-local-proxy/server/userdata" "$root" "$root/out" macbook-pro || status=$?
fi
launchctl kickstart "gui/$(id -u)/net.marco.t3-conversation-recovery.sync" || status=1
exit "$status"
