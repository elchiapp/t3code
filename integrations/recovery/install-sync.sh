#!/bin/bash
set -euo pipefail
umask 077
base="$HOME/Library/Application Support/T3 Attested Recovery"
label=net.marco.t3-conversation-recovery
job="$HOME/Library/LaunchAgents/$label.sync.plist"
domain="gui/$(id -u)"
cp replica.mjs "$base/replica.mjs.next"
mv "$base/replica.mjs.next" "$base/replica.mjs"
cp run.sh "$base/run.sh.next"
mv "$base/run.sh.next" "$base/run.sh"
cp "$base/job.plist" "$base/sync.plist"
plutil -replace Label -string "$label.sync" "$base/sync.plist"
plutil -replace RunAtLoad -bool NO "$base/sync.plist"
plutil -remove StartInterval "$base/sync.plist"
plutil -insert EnvironmentVariables -json '{"T3_RECOVERY_SYNC":"1"}' "$base/sync.plist"
if [ -e "$job" ]; then cmp "$base/sync.plist" "$job"; else cp "$base/sync.plist" "$job"; fi
if ! launchctl print "$domain/$label.sync" >/dev/null 2>&1; then launchctl bootstrap "$domain" "$job"; fi
launchctl kickstart "$domain/$label"
