#!/usr/bin/env bash
# Prints each path on stdin whose type check, lint or tests the commit hook
# (.githooks/pre-commit) would leave out, so the Quality Gate knows when it can
# leave those checks to the hook.
#
# Usage: <changed paths, one per line> | bash .gaia/scripts/gate-hook-gaps.sh
#
# The hook covers a path only when all of these hold:
#   - git runs the hook: core.hooksPath is .githooks and the hook is executable
#   - the path matches its package's preCommitSource globs
#   - the package is an app. The hook checks only the package it is in, and
#     another member can consume a library.
#   - the package defines the scripts and the lint-staged config the hook looks
#     for, since the hook skips a missing one in silence
#   - it is a .ts, .tsx or .css file, the kinds lint-staged lints. A .css file
#     outside app/, which lint-staged skips, still counts as covered.
#   - it is not a .css file under its package's app/styles/. The Tailwind lint
#     rules read those, so a change there can turn an untouched file red, and
#     lint-staged lints only the staged files.
# The hook runs only the tests a change affects; CI runs the full suite.
#
# Exit: 0 with an answer, where no output means the hook covers every path; 1
# when the registry cannot be read, stdin holds no path, or the loop reading the
# paths fails, which a caller never reads as covered.
#
# Bash 3.2 compatible; BSD and GNU tools.

set -u

root="$(git rev-parse --show-toplevel)" || exit 1

paths="$(cat)"
if [ -z "$paths" ]; then
  echo "gate-hook-gaps: no path on stdin" >&2
  exit 1
fi

if [ "$(git -C "$root" config --get core.hooksPath)" != .githooks ] || [ ! -x "$root/.githooks/pre-commit" ]; then
  echo "gate-hook-gaps: git does not run .githooks/pre-commit in this clone" >&2
  printf '%s\n' "$paths"
  exit 0
fi

# shellcheck source=../../.claude/hooks/lib/gaia-packages.sh
. "$root/.claude/hooks/lib/gaia-packages.sh" || exit 1
if ! gaia_packages_load "$root"; then
  printf '%s\n' "$GAIA_PACKAGES_ERROR" >&2
  exit 1
fi
source_ere="$(gaia_package_globs_ere preCommitSource)"

has_hook_checks() {
  local package_directory="$1" config_file
  jq -e '[.scripts.typecheck, .scripts["test:lint-staged"]] | all((. // "") != "")' \
    "$package_directory/package.json" >/dev/null 2>&1 || return 1
  jq -e 'has("lint-staged")' "$package_directory/package.json" >/dev/null 2>&1 && return 0
  for config_file in "$package_directory"/.lintstagedrc "$package_directory"/.lintstagedrc.* "$package_directory"/lint-staged.config.*; do
    [ -e "$config_file" ] && return 0
  done
  return 1
}

is_covered() {
  local path="$1" owner directory
  case "$path" in
    *.ts | *.tsx | *.css) ;;
    *) return 1 ;;
  esac
  [ -n "$source_ere" ] || return 1
  printf '%s\n' "$path" | grep -Eq -- "$source_ere" || return 1
  owner="$(gaia_package_for_path "$path")"
  [ -n "$owner" ] || return 1
  directory="$(gaia_package_dir "$owner")" || return 1
  case "$directory" in
    apps/*) ;;
    *) return 1 ;;
  esac
  case "$path" in
    "$directory"/app/styles/*.css) return 1 ;;
  esac
  has_hook_checks "$root/$directory"
}

while IFS= read -r path; do
  [ -n "$path" ] || continue
  is_covered "$path" || printf '%s\n' "$path"
done <<<"$paths" || exit 1
exit 0
