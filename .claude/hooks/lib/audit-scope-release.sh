#!/usr/bin/env bash
# The release-change skip of the path classifier. Sourced by audit-scope.sh
# from its own directory, never on its own; does no work at source time. It
# decides labels exactly as audit-scope.sh does, so the two always ship and
# change together.
#
# An `audited` glob that is also in path-classes.json's `releaseSkip`, a glob
# audit-scope.sh reads from the protected set or ENFORCEMENT_PATHS, and a wiki
# page it derives from the instruction files do not claim a file GAIA itself
# ships (class `owned` in .gaia/manifest.json) on a branch that applies a GAIA
# release. Such a file is reviewed in GAIA's own repository; what an adopter
# wrote around it is still audited. The glob dialect cannot exclude a path,
# which is why this is a class the classifier reads rather than a glob.
#
# The release signal is a change to .gaia/VERSION between the branch's merge
# base and its head. The updater writes that file last and no ordinary branch
# touches it; measuring from the merge base rather than the base tip keeps a
# feature branch cut before the base took an update from reading as one. On an
# ordinary branch nothing is dropped, so an adopter's own edit to a shipped file
# (the updater three-way merges an edited owned file and keeps the edit) is
# still audited.
#
# Accepted, not defended: a branch that both bumps .gaia/VERSION and edits the
# manifest can mark its own script `owned` and exempt it. Doing that takes a pull
# request author who already controls the repository's merges.
#
# Every failure direction is over-review, never under-review:
#   - No jq, a manifest that is absent or does not parse on either side, a
#     .gaia/VERSION absent on either side, and an unresolvable merge base each
#     leave the context disarmed, so nothing is dropped.
#
# The release-bookkeeping arm is the same context call answering a second,
# independent question for GAIA's own repository: is the branch's whole change
# release bookkeeping (version strings, the CHANGELOG graduation, the wiki
# scrub), by the maintainer-only release-bookkeeping predicate the CI fast path
# and verify-harness read too? When it is, each path of that change that is in
# the fixed bookkeeping set is out of scope (any other changed path keeps its
# label, and a branch that edits the predicate itself disarms the arm): there
# is no code to read, the resolver prints no label, and the merge gate's
# out-of-scope bypass clears the merge. It needs no `releaseSkip` glob. The release scrub
# strips the arm, so an adopter clone never arms it, and every failure (no
# script, no merge base, an unchanged .gaia/VERSION, a predicate that says no
# or cannot answer) leaves it disarmed, which is over-review.
#
# Bash 3.2 compatible (macOS default): no associative arrays, no `mapfile`.
# Never `cd`. Membership of a path in the owned set is a quoted `case` test on a
# newline-framed string, so classifying a path spawns no process.

# _audit_scope_release_disarm <reason>: drops any armed owned set.
_audit_scope_release_disarm() {
  _AUDIT_SCOPE_RELEASE_ARMED=0
  _AUDIT_SCOPE_RELEASE_REASON="$1"
  _AUDIT_SCOPE_RELEASE_OWNED=""
  _AUDIT_SCOPE_RELEASE_OWNED_COUNT=0
}

# _audit_scope_release_reset <skip-enabled>: called by audit_scope_init with 1
# when any `audited` glob is skippable: one in `releaseSkip`, one read from an
# owner, or a derived wiki page. Disarms whatever an earlier
# init or context call left, so a re-init never inherits another tree's owned
# set.
_audit_scope_release_reset() {
  _AUDIT_SCOPE_RELEASE_SKIP_ENABLED="${1:-0}"
  _AUDIT_SCOPE_BOOKKEEPING_PATHS=""
  if [ "$_AUDIT_SCOPE_RELEASE_SKIP_ENABLED" = 1 ]; then
    _audit_scope_release_disarm not-requested
  else
    _audit_scope_release_disarm no-release-skip
  fi
}

# _audit_scope_release_owned_keys <root> <tree-ish>: prints the manifest keys
# whose class is `owned` at <tree-ish>; non-zero when the manifest is absent or
# does not parse. The blob is read into a variable first because an absent blob
# piped into jq reads as an empty, successfully parsed input.
_audit_scope_release_owned_keys() {
  local manifest
  manifest="$(git -C "$1" show "$2:.gaia/manifest.json" 2>/dev/null)" || return 1
  [ -n "$manifest" ] || return 1
  printf '%s\n' "$manifest" | jq -r '.files | to_entries[] | select(.value == "owned") | .key' 2>/dev/null
}

# The shipped copy keeps only this no-op: the release scrub strips the
# maintainer-only arm below, so an adopter tree never names or runs the
# predicate, which the release withholds.
# shellcheck disable=SC2329 # the shipped copy's one definition; the block below overrides it here
_audit_scope_release_bookkeeping_arm() { _AUDIT_SCOPE_BOOKKEEPING_PATHS=""; }
# gaia:maintainer-only:start
# _audit_scope_release_bookkeeping_arm <root> <base-ref> <head-tree-ish> <merge-base>:
# arms the bookkeeping path set when the predicate says the merge-base-to-head
# change is release bookkeeping; otherwise leaves it empty. A tree whose
# .gaia/VERSION did not move pays two rev-parses and never runs the predicate.
_audit_scope_release_bookkeeping_arm() {
  local root="$1" base_reference="$2" head="$3" merge_base="$4" predicate predicate_blob paths
  _AUDIT_SCOPE_BOOKKEEPING_PATHS=""
  [ -n "$root" ] || return 0
  predicate="$root/.gaia/scripts/release-bookkeeping-check.sh"
  [ -f "$predicate" ] || return 0
  if [ -z "$merge_base" ] && [ -n "$base_reference" ]; then
    merge_base="$(git -C "$root" merge-base "$base_reference" "$head" 2>/dev/null)" || return 0
  fi
  [ -n "$merge_base" ] || return 0
  [ "$(git -C "$root" rev-parse --verify --quiet "${merge_base}:.gaia/VERSION" 2>/dev/null)" \
    != "$(git -C "$root" rev-parse --verify --quiet "${head}:.gaia/VERSION" 2>/dev/null)" ] || return 0
  # The predicate judges the change, so a branch must not be able to loosen the
  # judge: an edit to it, committed or in the working tree, disarms the arm.
  predicate_blob="$(git -C "$root" rev-parse --verify --quiet "${head}:.gaia/scripts/release-bookkeeping-check.sh" 2>/dev/null)" || predicate_blob=""
  [ "$predicate_blob" = "$(git -C "$root" rev-parse --verify --quiet "${merge_base}:.gaia/scripts/release-bookkeeping-check.sh" 2>/dev/null)" ] || return 0
  # An untracked predicate is in no diff, so only a tracked one is compared to the working tree.
  [ -z "$predicate_blob" ] || [ "$predicate_blob" = "$(git -C "$root" hash-object -- "$predicate" 2>/dev/null)" ] || return 0
  bash "$predicate" diff --root "$root" --base "$merge_base" --head "$head" >/dev/null 2>&1 || return 0
  # Only the fixed bookkeeping set is allowlisted, so any other changed path
  # stays in scope even if the predicate answered yes.
  paths="$(git -C "$root" -c core.quotepath=false diff --name-only --no-renames -z "$merge_base" "$head" 2>/dev/null | tr '\0' '\n' | awk '
    $0 == ".gaia/VERSION" || $0 == ".gaia/manifest.json" || $0 == "package.json" || $0 == "apps/web/package.json" || $0 == "CHANGELOG.md" || $0 == "wiki/.state.json"')" || return 0
  [ -n "$paths" ] || return 0
  _AUDIT_SCOPE_BOOKKEEPING_PATHS=$'\n'"${paths}"$'\n'
  return 0
}
# gaia:maintainer-only:end

# _audit_scope_release_bookkeeping_path <path>: exit 0 when the bookkeeping arm
# is armed and <path> is one of that change's paths. In-process, no fork.
_audit_scope_release_bookkeeping_path() {
  case "${_AUDIT_SCOPE_BOOKKEEPING_PATHS:-}" in
    *$'\n'"$1"$'\n'*) return 0 ;;
  esac
  return 1
}

# audit_scope_release_context <root> <base-ref> [<head-tree-ish> [<merge-base>]]
#
# Arms the release context when every condition holds; otherwise leaves it
# disarmed with a reason. Always returns 0 and never writes stdout, so a
# consumer under errexit can call it bare. <head-tree-ish> may be a bare tree
# id (the fix verifier digests a tree it has not committed yet), which has no
# merge base of its own: the caller passes the merge base it already resolved,
# and that value is used as is.
audit_scope_release_context() {
  local root="${1:-}" base_reference="${2:-}" head="${3:-HEAD}" merge_base="${4:-}"
  local base_version head_version base_owned head_owned owned

  _audit_scope_release_bookkeeping_arm "$root" "$base_reference" "$head" "$merge_base"

  if [ "${_AUDIT_SCOPE_RELEASE_SKIP_ENABLED:-0}" != 1 ]; then
    _audit_scope_release_disarm no-release-skip
    return 0
  fi
  _audit_scope_release_disarm not-requested

  if [ -z "$merge_base" ] && [ -n "$root" ] && [ -n "$base_reference" ]; then
    merge_base="$(git -C "$root" merge-base "$base_reference" "$head" 2>/dev/null)" || merge_base=""
  fi
  if [ -z "$root" ] || [ -z "$merge_base" ]; then
    _audit_scope_release_disarm no-merge-base
    return 0
  fi

  base_version="$(git -C "$root" rev-parse --verify --quiet "${merge_base}:.gaia/VERSION" 2>/dev/null)" || base_version=""
  head_version="$(git -C "$root" rev-parse --verify --quiet "${head}:.gaia/VERSION" 2>/dev/null)" || head_version=""
  if [ -z "$base_version" ] || [ -z "$head_version" ] || [ "$base_version" = "$head_version" ]; then
    _audit_scope_release_disarm no-version-change
    return 0
  fi

  if ! command -v jq >/dev/null 2>&1; then
    _audit_scope_release_disarm no-jq
    return 0
  fi
  if ! base_owned="$(_audit_scope_release_owned_keys "$root" "$merge_base")" \
    || ! head_owned="$(_audit_scope_release_owned_keys "$root" "$head")"; then
    _audit_scope_release_disarm manifest-unreadable
    return 0
  fi

  owned="$(printf '%s\n%s\n' "$base_owned" "$head_owned" | awk 'NF && !seen[$0]++')"
  _AUDIT_SCOPE_RELEASE_ARMED=1
  _AUDIT_SCOPE_RELEASE_REASON=""
  _AUDIT_SCOPE_RELEASE_OWNED=$'\n'"${owned}"$'\n'
  _AUDIT_SCOPE_RELEASE_OWNED_COUNT=0
  [ -z "$owned" ] || _AUDIT_SCOPE_RELEASE_OWNED_COUNT="$(printf '%s\n' "$owned" | awk 'END { print NR }')"
  return 0
}

# audit_scope_release_context_state: `armed <owned-path-count>` or
# `disarmed <reason>`. For tests and diagnostics only; no consumer branches on
# it. `not-requested` means the release skip is enabled and no context call has
# run since the last init.
audit_scope_release_context_state() {
  if [ "${_AUDIT_SCOPE_RELEASE_ARMED:-0}" = 1 ]; then
    printf 'armed %s\n' "${_AUDIT_SCOPE_RELEASE_OWNED_COUNT:-0}"
  else
    printf 'disarmed %s\n' "${_AUDIT_SCOPE_RELEASE_REASON:-no-release-skip}"
  fi
}

# _audit_scope_release_path_owned <path>: exit 0 when the context is armed and
# <path> is in the owned set. In-process; the quoted expansion makes any glob
# character in the path literal.
_audit_scope_release_path_owned() {
  [ "${_AUDIT_SCOPE_RELEASE_ARMED:-0}" = 1 ] || return 1
  case "$_AUDIT_SCOPE_RELEASE_OWNED" in
    *$'\n'"$1"$'\n'*) return 0 ;;
  esac
  return 1
}
