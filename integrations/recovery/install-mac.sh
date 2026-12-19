#!/bin/bash
set -euo pipefail
umask 077
base="$HOME/Library/Application Support/T3 Attested Recovery"
test -s "$base/recipient.pub"
test -s "$base/backup.mjs"
test -x "$2"
"$2" -e 'require("node:sqlite")'
case "$1" in
  air) touch "$base/air"; test -s "$HOME/.ssh/t3-recovery-cloud";;
  pro) test ! -e "$base/air";;
  *) exit 2;;
esac
printf '%s\n' "$2" > "$base/node.path"
bin="$base/T3 Conversation Recovery"
cp run.sh pull.sh replica.mjs "$base/"
clang -Wall -Os launcher.c -o "$bin.next"
codesign --force --sign - --identifier net.marco.t3-conversation-recovery "$bin.next"
clang -fobjc-arc -framework AppKit icon.m -o "$base/set-icon"
for app in "/Applications/T3 Attested.app" "$HOME/Applications/T3 Attested.app"; do
  if [ -f "$app/Contents/Resources/icon.icns" ]; then
    "$base/set-icon" "$app/Contents/Resources/icon.icns" "$bin.next"
    break
  fi
done
mv "$bin.next" "$bin"
label=net.marco.t3-conversation-recovery
plist="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs/t3-attested"
plutil -create xml1 "$base/job.plist"
plutil -insert Label -string "$label" "$base/job.plist"
plutil -insert Program -string "$bin" "$base/job.plist"
plutil -insert StartInterval -integer 900 "$base/job.plist"
plutil -insert RunAtLoad -bool YES "$base/job.plist"
plutil -insert LowPriorityIO -bool YES "$base/job.plist"
plutil -insert ProcessType -string Background "$base/job.plist"
for key in StandardOutPath StandardErrorPath; do
  plutil -insert "$key" -string "$HOME/Library/Logs/t3-attested/conversation-recovery.log" "$base/job.plist"
done
domain="gui/$(id -u)"
if [ -e "$plist" ]; then
  cmp -s "$base/job.plist" "$plist" || { echo "Conflicting launch agent"; exit 1; }
  if launchctl print "$domain/$label" >/dev/null 2>&1; then
    exec /bin/bash install-sync.sh
  fi
fi
cp "$base/job.plist" "$plist"
launchctl bootstrap "$domain" "$plist"
/bin/bash install-sync.sh
