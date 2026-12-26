#!/usr/bin/env bash
# Checks on a real Mac that a new Lemlio release can use and replace the Dropbox
# sign-in saved by the previous one, without a password prompt. Meant for CI: it
# writes and removes Lemlio's own Keychain items.
# Usage: check-macos-keychain.sh <Rust test binary>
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
if limited 15 "$work/second" --ignored --exact mac_keychain::tests::keychain_old_way_after_update >/dev/null 2>&1; then
  echo 'Note: this Mac let an updated app read the old item.'
else
  echo 'As expected, an updated app cannot read an item saved the old way.'
fi
pkill -x SecurityAgent || true
step second keychain_after_update
echo 'The Dropbox sign-in survives an update.'
