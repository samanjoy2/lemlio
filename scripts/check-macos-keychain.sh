#!/usr/bin/env bash
# Checks on a real Mac that a new Lemlio release can use and replace the Dropbox
# sign-in saved by the previous one, without a password prompt. Meant for CI: it
# writes and removes Lemlio's own Keychain items.
# With the app and a picture path it also opens the real app on such a Mac.
# Usage: check-macos-keychain.sh <Rust test binary> [<Lemlio.app> <picture.png>]
set -euo pipefail
if [ -z "${CI:-}" ]; then
  echo 'This would remove the Dropbox sign-in saved on this Mac. Run it in CI only.' >&2; exit 1
fi
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp "$1" "$work/first"
cp "$1" "$work/second"
codesign --force --sign - --identifier lemlio.check.first "$work/first"
codesign --force --sign - --identifier lemlio.check.second "$work/second"
# A password prompt would wait forever, so each step has a time limit.
limited() { perl -e 'alarm shift; exec @ARGV' "$@"; }
step() { limited 60 "$work/$1" --ignored --exact "mac_keychain::tests::$2" --nocapture | tee "$work/log"; grep -q '1 passed' "$work/log"; }
step first keychain_first_release
if [ -n "${2:-}" ]; then
  # The app reads the sign-in at start only when a Dropbox connection is set up.
  settings="$HOME/Library/Application Support/Lemlio"
  mkdir -p "$settings"
  printf '%s' '{"provider":"dropbox","dropbox":{"id":"check","name":"Check","email":"check@example.com"}}' > "$settings/backup-folder.json"
  open "$2"
  sleep 25
  screencapture -x "$3"
  pkill -x prismpro-desktop || true
  rm -f "$settings/backup-folder.json"
  if security find-generic-password -s Lemlio.Dropbox -a oauth-tokens >/dev/null 2>&1; then
    echo 'The app did not remove the old sign-in.' >&2; exit 1
  fi
  echo 'The app removed the old sign-in by itself.'
  step first keychain_first_release
fi
if limited 15 "$work/second" --ignored --exact mac_keychain::tests::keychain_old_way_after_update >/dev/null 2>&1; then
  echo 'Note: this Mac let an updated app read the old item.'
else
  echo 'As expected, an updated app cannot read an item saved the old way.'
fi
pkill -x SecurityAgent || true
step second keychain_after_update
echo 'The Dropbox sign-in survives an update.'
