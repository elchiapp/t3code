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
  # Keep other machines' ciphertext even when files disappear from iCloud.
  # The Air already pulls turing-cloud directly into its private out directory.
  dataless() {
    /bin/ls -ldO "$1" 2>/dev/null | /usr/bin/grep -q 'dataless'
  }
  download() {
    if dataless "$1"; then
      /usr/bin/brctl download "$1"
    fi
  }
  wait_for_download() {
    local attempt
    for attempt in {1..30}; do
      if ! dataless "$1"; then return 0; fi
      sleep 2
    done
    echo "iCloud download pending. The next sync will retry." >&2
    return 1
  }
  if [ -f "$root/air" ]; then
    peers=(macbook-pro)
  else
    peers=(macbook-air turing-cloud)
  fi
  for peer in "${peers[@]}"; do
    src="$dest/$peer"
    mirror="$root/replicas/$peer"
    [ -d "$src" ] && [ ! -L "$src" ] || continue
    download "$src"
    wait_for_download "$src"
    [ -d "$src/attachments" ] && [ ! -L "$src/attachments" ] || continue
    download "$src/attachments"
    wait_for_download "$src/attachments"
    "$node" replica.mjs "$src" "$mirror"
    echo "$peer local replica checked $(date -u '+%FT%TZ')"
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
