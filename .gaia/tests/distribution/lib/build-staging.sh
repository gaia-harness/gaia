#!/usr/bin/env bash
# SC2016 is intentional file-wide: printf text with literal backticks, not a
# shell expansion.
# shellcheck disable=SC2016
# Build a release-staging tree from the source repo into <output-dir>.
# Replicates `.github/workflows/release.yml`; each phase block below says what
# it replicates, and a list of them here would go stale the next time a phase
# is added. Read-only on the source repo.
#
# Usage: build-staging.sh <output-dir>
#
# Exit codes:
#   0; staged tree clean (scrub passed, runtime-deps passed)
#   anything else; a failure. Some are this script's own refusals, which
#     each print a diagnostic naming the cause; the rest are propagated by
#     the `set -e` below and carry whatever status the failing command
#     spends, in some cases silently, a filter that selects no lines among
#     them. The only boundary a caller can rely on is zero versus non-zero,
#     so branch on that and read stderr: no particular value is this
#     script's to promise, and any list of them here would go short.
set -euo pipefail

if [ "$#" -ne 1 ]; then
  printf 'Usage: %s <output-dir>\n' "$0" >&2
  exit 1
fi
OUTPUT_DIRECTORY="$1"
PROJECT_ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"

# Sanity: <output-dir> must exist and be empty.
if [ ! -d "$OUTPUT_DIRECTORY" ]; then
  printf 'Output dir does not exist: %s\n' "$OUTPUT_DIRECTORY" >&2
  exit 1
fi
if [ -n "$(ls -A "$OUTPUT_DIRECTORY" 2>/dev/null)" ]; then
  printf 'Output dir not empty: %s\n' "$OUTPUT_DIRECTORY" >&2
  exit 1
fi

# Sanity: maintainer CLI binary must exist. The release subcommands the
# staging pipeline calls (scrub, runtime-deps) live only in
# the maintainer binary; the adopter `gaia` binary intentionally has no
# `release` namespace. Maintainer runs `pnpm -C .gaia/cli bundle` if
# stale; we don't rebuild here.
if [ ! -x "$PROJECT_ROOT/.gaia/cli/gaia-maintainer" ]; then
  printf 'Maintainer CLI binary missing or not executable: %s/.gaia/cli/gaia-maintainer\n' "$PROJECT_ROOT" >&2
  printf 'Run `pnpm -C .gaia/cli bundle` first.\n' >&2
  exit 1
fi

# Phase 1; Stage. Mirrors release.yml's "Stage release tree" step. Named rather
# than cited by line, because a line range into another file goes stale the
# first time that file gains a line and nothing recounts it.
SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/gaia-dist-stage.XXXXXX")"
trap 'rm -rf "$SCRATCH"' EXIT
ALL_TRACKED="$SCRATCH/all-tracked.txt"
EXCLUDE_REGEX="$SCRATCH/exclude-regex.txt"
INCLUDE="$SCRATCH/include.txt"

# Same discovery release.yml stages through.
if ! (set -o pipefail; git -C "$PROJECT_ROOT" -c core.quotepath=false ls-files -z | tr '\0' '\n' > "$ALL_TRACKED"); then
  printf 'tracked-path discovery failed\n' >&2
  exit 1
fi

# The maintainer CLI is the single compiler of .gaia/release-exclude into
# anchored regexes; this harness invokes it rather than re-deriving the pattern
# set inline. Fail-closed: a nonzero exit aborts staging instead of degrading to
# an empty exclude that copies (leaks) every tracked file.
if ! "$PROJECT_ROOT/.gaia/cli/gaia-maintainer" release exclude-regex \
    --exclude-file "$PROJECT_ROOT/.gaia/release-exclude" > "$EXCLUDE_REGEX"; then
  printf 'release exclude-regex compile failed\n' >&2
  exit 1
fi

if [ -s "$EXCLUDE_REGEX" ]; then
  grep -vE -f "$EXCLUDE_REGEX" "$ALL_TRACKED" > "$INCLUDE"
else
  cp "$ALL_TRACKED" "$INCLUDE"
fi

rsync -a --files-from="$INCLUDE" "$PROJECT_ROOT/" "$OUTPUT_DIRECTORY/"

# Phase 2; Scrub. Same invocation as release.yml's "Bundle-time scrub
# (marker-strip + leak-check)" step.
"$PROJECT_ROOT/.gaia/cli/gaia-maintainer" release scrub "$OUTPUT_DIRECTORY"

# Phase 3; Runtime-deps. Same invocation as release.yml's "Verify runtime
# dependencies" step.
"$PROJECT_ROOT/.gaia/cli/gaia-maintainer" release runtime-deps --staging "$OUTPUT_DIRECTORY"
