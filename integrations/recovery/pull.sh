#!/bin/bash
set -euo pipefail
umask 077
base="$HOME/Library/Application Support/T3 Attested Recovery"
dest="$1/turing-cloud"
mkdir -p "$dest/attachments" "$base/incoming"
remote=turing@turing-cloud.taild955ba.ts.net
# An isolated SSH identity, never the login agent. The server enforces rrsync -ro.
shell="/usr/bin/ssh -F /dev/null -o IdentityAgent=none -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -i '$HOME/.ssh/t3-recovery-cloud'"
sync_file() {
  /usr/bin/rsync -rt --timeout=180 -e "$shell" "$@"
}
# Capture the index first. A published index only refers to immutable objects already on the sender.
sync_file "$remote:./Conversations.age" "$base/incoming/"
sync_file "$remote:./attachments/" "$dest/attachments/"
candidate="$base/incoming/Conversations.age"
test -f "$candidate" && test ! -L "$candidate"
test "$(head -c 21 "$candidate")" = "age-encryption.org/v1"
if ! cmp -s "$candidate" "$dest/Conversations.age"; then
  if [ -s "$dest/Conversations.age" ]; then
    cp -p "$dest/Conversations.age" "$dest/.previous.tmp"
    mv -f "$dest/.previous.tmp" "$dest/Previous.age"
  fi
  cp -p "$candidate" "$dest/.next.tmp"
  mv -f "$dest/.next.tmp" "$dest/Conversations.age"
fi
echo "Cloud replica checked $(date -u '+%FT%TZ')"
