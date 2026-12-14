#!/usr/bin/env bash
# 02-marker-strip.sh
#
# Asserts the marker-strip transform fired correctly:
#   1. No marker fragments (`gaia:maintainer-only:start/end`) survive in
#      the staged tree.
#   2. Every source file containing a marker block has a smaller staged
#      counterpart (file-size delta > 0).
#   3. No staged counterpart shrunk to zero bytes (would indicate the
#      whole file was inside a marker block; almost certainly wrong).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
source "$HERE/lib/lib.sh"

STAGING="$(mktemp -d "${TMPDIR:-/tmp}/gaia-dist-marker.XXXXXX")"
trap 'rm -rf "$STAGING"' EXIT

"$HERE/lib/build-staging.sh" "$STAGING" \
  || { fail "build-staging failed"; exit 1; }

# 1. No marker fragments survive in staging tree.
SURVIVING=$(grep -rlnE 'gaia:maintainer-only:(start|end)' "$STAGING" 2>/dev/null || true)
if [ -n "$SURVIVING" ]; then
  log "Marker fragments survived strip in staging:"
  printf '%s\n' "$SURVIVING" >&2
  fail "marker fragments present in staging"
  exit 1
fi

# 2. Every source file with a marker block must have a smaller staged
# counterpart. Walk the source tree (only release-shipped paths; i.e.
# files NOT in release-exclude). Use the same exclude mechanism as
# build-staging.sh so we don't grep maintainer-only files.

# Build the include list the same way build-staging.sh does, then
# filter to files that contained a start marker.
ALL_TRACKED="$(mktemp "${TMPDIR:-/tmp}/gaia-dist-marker.XXXXXX")"
EXCLUDE_REGEX="$(mktemp "${TMPDIR:-/tmp}/gaia-dist-marker.XXXXXX")"
INCLUDE="$(mktemp "${TMPDIR:-/tmp}/gaia-dist-marker.XXXXXX")"
trap 'rm -rf "$STAGING" "$ALL_TRACKED" "$EXCLUDE_REGEX" "$INCLUDE"' EXIT

# Same discovery build-staging.sh uses, so this second walk reads the same
# tracked set.
if ! (set -o pipefail; git -C "$PROJECT_ROOT" -c core.quotepath=false ls-files -z | tr '\0' '\n' > "$ALL_TRACKED"); then
  fail "tracked-path discovery failed"
  exit 1
fi
# Same single-compiler invocation build-staging.sh uses, so this second walk
# filters source files through the identical exclude set. Fail-closed.
if ! "$PROJECT_ROOT/.gaia/cli/gaia-maintainer" release exclude-regex \
    --exclude-file "$PROJECT_ROOT/.gaia/release-exclude" > "$EXCLUDE_REGEX"; then
  fail "release exclude-regex compile failed"
  exit 1
fi
if [ -s "$EXCLUDE_REGEX" ]; then
  grep -vE -f "$EXCLUDE_REGEX" "$ALL_TRACKED" > "$INCLUDE"
else
  cp "$ALL_TRACKED" "$INCLUDE"
fi

# One grep over every included file finds the marker-bearing ones, rather than
# one grep per file. It runs from PROJECT_ROOT on the repo-relative names, so
# it prints the same names back. An empty list never reaches xargs, which runs
# grep once on empty input and grep would then read stdin; grep exits 1 when no
# file matches, which here is a clean result, so only xargs' own failures stop
# the walk.
EXISTING="$(mktemp "${TMPDIR:-/tmp}/gaia-dist-marker.XXXXXX")"
MARKED="$(mktemp "${TMPDIR:-/tmp}/gaia-dist-marker.XXXXXX")"
trap 'rm -rf "$STAGING" "$ALL_TRACKED" "$EXCLUDE_REGEX" "$INCLUDE" "$EXISTING" "$MARKED"' EXIT
while IFS= read -r relative_path; do
  if [ -f "$PROJECT_ROOT/$relative_path" ]; then
    printf '%s\0' "$relative_path"
  fi
done < "$INCLUDE" > "$EXISTING"
if [ -s "$EXISTING" ]; then
  marker_status=0
  (cd "$PROJECT_ROOT" && xargs -0 grep -l -F -- 'gaia:maintainer-only:start' 2>/dev/null) \
    < "$EXISTING" > "$MARKED" || marker_status=$?
  if [ "$marker_status" -ne 0 ] && [ "$marker_status" -ne 123 ]; then
    fail "marker scan failed (xargs status $marker_status)"
    exit 1
  fi
fi

MISSING_DELTA=()
ZERO_BYTE=()
while IFS= read -r relative_path; do
  source_path="$PROJECT_ROOT/$relative_path"
  staged="$STAGING/$relative_path"

  # Source had a marker block; staged counterpart must exist and be smaller.
  if [ ! -f "$staged" ]; then
    log "Source has marker block but staged counterpart missing: $relative_path"
    MISSING_DELTA+=("$relative_path:missing")
    continue
  fi
  source_size=$(wc -c < "$source_path")
  staged_size=$(wc -c < "$staged")
  if [ "$staged_size" -ge "$source_size" ]; then
    MISSING_DELTA+=("$relative_path: src=$source_size staged=$staged_size (no shrink)")
    continue
  fi
  if [ "$staged_size" -eq 0 ]; then
    ZERO_BYTE+=("$relative_path")
    continue
  fi
done < "$MARKED"

if [ "${#MISSING_DELTA[@]}" -gt 0 ]; then
  log "Files with marker blocks that did not shrink in staging:"
  for entry in ${MISSING_DELTA[@]+"${MISSING_DELTA[@]}"}; do log "  $entry"; done
  fail "${#MISSING_DELTA[@]} marker-bearing file(s) not stripped"
  exit 1
fi

if [ "${#ZERO_BYTE[@]}" -gt 0 ]; then
  log "Files reduced to zero bytes by marker strip; likely whole-file blocks:"
  for entry in ${ZERO_BYTE[@]+"${ZERO_BYTE[@]}"}; do log "  $entry"; done
  fail "${#ZERO_BYTE[@]} file(s) became empty after strip"
  exit 1
fi

pass "marker-strip transform verified; all marker-bearing files shrunk"
