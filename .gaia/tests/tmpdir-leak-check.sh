#!/usr/bin/env bash
# tmpdir-leak-check.sh: run a test command with a fresh, empty TMPDIR and fail
# when the command leaves anything in it.
#
# A temp directory a test makes and never removes stays in the user's $TMPDIR
# until macOS purges it at boot, and a large pile stalls that boot. Counting
# what is left after a run catches the leak whatever made it: a bare
# `mktemp -d`, a `mkdtempSync` with no `rmSync`, a missing teardown.
#
# Usage:
#   bash .gaia/tests/tmpdir-leak-check.sh <command> [<argument>...]
#
# Run it on Linux, as CI does. macOS `mktemp` puts a bare `mktemp -d` or a
# `-t` prefix in the per-user temp dir it reads from confstr, ignoring TMPDIR,
# so on a Mac those leaks land outside the root and go unseen.
#
# The temp root is removed on exit, so a local run leaves nothing either.
# Entries that tools keep as caches between runs are not leaks and are not
# counted: Node's `node-compile-cache` and tsx's `tsx-<uid>`.
#
# Exit codes:
#   0  the command passed and left nothing
#   1  the command passed but left entries; each is named on stderr
#   2  usage error, or no temp root could be made
#   *  the command's own non-zero status (leftovers are still named)
#
# Maintainer-only: `.gaia/tests` is release-excluded.

set -uo pipefail

PROGRAM_NAME="tmpdir-leak-check"

if [ "$#" -eq 0 ]; then
  printf 'usage: bash .gaia/tests/tmpdir-leak-check.sh <command> [<argument>...]\n' >&2
  exit 2
fi

temporary_root="$(mktemp -d "${TMPDIR:-/tmp}/tmpdir-leak-check.XXXXXX")" || {
  printf '%s: cannot create a temporary root\n' "$PROGRAM_NAME" >&2
  exit 2
}
trap 'rm -rf "$temporary_root"' EXIT

TMPDIR="$temporary_root/" "$@"
command_status=$?

leftovers="$(find "$temporary_root" -mindepth 1 -maxdepth 1 ! -name node-compile-cache ! -name 'tsx-*' -exec basename {} \; | LC_ALL=C sort)"

if [ -n "$leftovers" ]; then
  # shellcheck disable=SC2016 # the backticks are literal quoting in the message, not command substitution
  printf '%s: `%s` left these entries in TMPDIR:\n' "$PROGRAM_NAME" "$*" >&2
  printf '%s\n' "$leftovers" | sed 's/^/  /' >&2
  # shellcheck disable=SC2016 # $BATS_TEST_TMPDIR is named literally in the message, not expanded
  printf '%s: remove what a test creates: build in $BATS_TEST_TMPDIR, add a trap or teardown, or rmSync in afterEach/afterAll.\n' "$PROGRAM_NAME" >&2
fi

[ "$command_status" -eq 0 ] || exit "$command_status"
[ -z "$leftovers" ] || exit 1
exit 0
