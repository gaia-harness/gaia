#!/usr/bin/env bash
# audit-light-route-lib.sh: the git and glob helpers behind the light-review
# router (.gaia/scripts/audit-light-route.sh). Sourced, never executed; does no
# work at source time.
#
# A global rule, not merely shared machinery: these functions decide what the
# router counts as the delta and which paths force Full, so a change here
# changes which branches the audit routes light.
#
# Bash 3.2 compatible (macOS default), BWK awk safe. Never `cd`.

# The built-in hard-Full floor. Roster edits can add to it (light_hard_full)
# but never remove from it. `**/x` already matches a root-level `x`, so the
# root-level forms below are redundancy kept for the reader. The root paths
# this repository retired (`test/`, `.playwright/`, a root Dockerfile) carry
# only their `**/` form, which covers them the same way, because the
# retired-path gate refuses a harness file citing them at the root.
LIGHT_ROUTE_FLOOR_GLOBS="$(cat <<'EOF'
**/tests/**
**/test/**
tests/**
**/__tests__/**
**/*.test.*
**/*.spec.*
*.test.*
*.spec.*
**/*.bats
*.bats
**/.playwright/**
**/*.stories.*
package.json
**/package.json
**/gaia.package.json
pnpm-lock.yaml
**/pnpm-lock.yaml
pnpm-workspace.yaml
**/pnpm-workspace.yaml
package-lock.json
**/package-lock.json
yarn.lock
**/yarn.lock
*.config.*
**/*.config.*
tsconfig*.json
**/tsconfig*.json
.npmrc
**/.npmrc
.nvmrc
.node-version
**/.env*
.env*
**/Dockerfile*
**/.lintstagedrc*
**/.prettierignore
.prettierignore
**/components.json
.github/**
.claude/**
**/.claude/**
CLAUDE.md
**/CLAUDE.md
EOF
)"

# light_route_main_reference <root>: the fully qualified local base reference
# the merge base is taken from, from the same resolver every other local caller
# uses, so the router and the changed set agree on one base. Non-zero when it
# does not resolve; there is no local-branch fallback.
light_route_main_reference() {
  audit_local_base_reference "$1"
}

# light_route_diff <root> <diff-args...>: `git diff` with every option that
# config could use to change what it reports pinned: literal pathspecs (a file
# name is never a pathspec glob), no renames, no external diff or textconv,
# and submodule changes always shown.
light_route_diff() {
  local root="$1"
  shift
  git --literal-pathspecs -C "$root" -c core.quotepath=false diff --no-renames --no-ext-diff \
    --no-textconv --no-color --ignore-submodules=none "$@"
}

# light_route_read_delta <root> <from-tree-ish> <head> <scratch-directory>
# <paths-file>: the raw and numstat rows of <from-tree-ish>..<head> restricted
# to the NUL-delimited paths in <paths-file>, aligned by index into
# LIGHT_DELTA_PATH, LIGHT_DELTA_SOURCE_MODE, LIGHT_DELTA_TARGET_MODE,
# LIGHT_DELTA_ADDED and LIGHT_DELTA_DELETED, with LIGHT_DELTA_COUNT rows. Two
# batched diffs; the diff command has no pathspec-file option, so the paths are
# arguments, and an argument list the OS refuses fails the diff (the caller
# routes that Full). An empty <paths-file> yields zero rows without running the
# diff, because an empty pathspec means every path. Returns 1 on a diff failure
# or when the two listings disagree on count or path. NUL-delimited reads keep
# any path byte intact; a path holding a newline is the caller's to refuse. The
# arrays are this function's output, read only by its caller.
# shellcheck disable=SC2034
light_route_read_delta() {
  local root="$1" from="$2" head="$3" scratch="$4" paths_file="$5" tab meta path record rest index=0 pathspecs=()
  tab="$(printf '\t')"
  LIGHT_DELTA_COUNT=0
  LIGHT_DELTA_PATH=()
  LIGHT_DELTA_SOURCE_MODE=()
  LIGHT_DELTA_TARGET_MODE=()
  LIGHT_DELTA_ADDED=()
  LIGHT_DELTA_DELETED=()
  while IFS= read -r -d '' path; do
    pathspecs[${#pathspecs[@]}]="$path"
  done <"$paths_file"
  [ "${#pathspecs[@]}" -gt 0 ] || return 0
  light_route_diff "$root" --raw -z --no-abbrev "$from" "$head" -- ${pathspecs[@]+"${pathspecs[@]}"} >"$scratch/raw" 2>/dev/null || return 1
  light_route_diff "$root" --numstat -z "$from" "$head" -- ${pathspecs[@]+"${pathspecs[@]}"} >"$scratch/numstat" 2>/dev/null || return 1
  while IFS= read -r -d '' meta && IFS= read -r -d '' path; do
    meta="${meta#:}"
    LIGHT_DELTA_SOURCE_MODE[LIGHT_DELTA_COUNT]="${meta%% *}"
    rest="${meta#* }"
    LIGHT_DELTA_TARGET_MODE[LIGHT_DELTA_COUNT]="${rest%% *}"
    LIGHT_DELTA_PATH[LIGHT_DELTA_COUNT]="$path"
    LIGHT_DELTA_COUNT=$((LIGHT_DELTA_COUNT + 1))
  done <"$scratch/raw"
  while IFS= read -r -d '' record; do
    [ "$index" -lt "$LIGHT_DELTA_COUNT" ] || return 1
    rest="${record#*"$tab"}"
    [ "${rest#*"$tab"}" = "${LIGHT_DELTA_PATH[$index]}" ] || return 1
    LIGHT_DELTA_ADDED[index]="${record%%"$tab"*}"
    LIGHT_DELTA_DELETED[index]="${rest%%"$tab"*}"
    index=$((index + 1))
  done <"$scratch/numstat"
  [ "$index" -eq "$LIGHT_DELTA_COUNT" ]
}

# light_route_replay_failure_reason <root>: why the branch's replay left no tree.
# Git prints its usage for `-h` and exits 129, so the option list is the probe:
# one with no merge-base option is a git below the floor, and anything else, a
# real conflict included, stays the unclassifiable-path reason. The bare word is the
# match because git also spells the option `--[no-]merge-base`.
light_route_replay_failure_reason() {
  local usage
  usage="$(git -C "$1" merge-tree -h 2>&1)"
  case "$usage" in
    *merge-base*) printf 'unclassifiable-path\n' ;;
    *) printf 'git-too-old\n' ;;
  esac
}

# light_route_hard_full_rule <path> <member-globs>: prints the first floor glob,
# then the first newline-separated member glob, that <path> matches, and
# returns 0; returns 1 when none matches and 2 when the shared matcher errors.
# Every test goes through audit_glob_matches, so the floor reads the roster's
# own glob dialect.
light_route_hard_full_rule() {
  local path="$1" glob status
  command -v audit_glob_matches >/dev/null 2>&1 || return 2
  while IFS= read -r glob; do
    [ -n "$glob" ] || continue
    status=0
    audit_glob_matches "$glob" "$path" || status=$?
    case "$status" in
      0) printf '%s\n' "$glob"; return 0 ;;
      1) ;;
      *) return 2 ;;
    esac
  done <<EOF
$LIGHT_ROUTE_FLOOR_GLOBS
$2
EOF
  return 1
}

# light_route_hard_full_rule_except <path> <member-globs> <exempt-globs>: the
# same walk as light_route_hard_full_rule, except a glob that equals a line of
# <exempt-globs> (newline-separated, exact string match) is skipped. Only the
# router's own-story carve-out passes a non-empty list; every other glob, an
# adopter-added one included, still fires.
light_route_hard_full_rule_except() {
  local path="$1" glob status exempt_globs="$3"
  command -v audit_glob_matches >/dev/null 2>&1 || return 2
  while IFS= read -r glob; do
    [ -n "$glob" ] || continue
    case "
$exempt_globs
" in *"
$glob
"*) continue ;; esac
    status=0
    audit_glob_matches "$glob" "$path" || status=$?
    case "$status" in
      0) printf '%s\n' "$glob"; return 0 ;;
      1) ;;
      *) return 2 ;;
    esac
  done <<EOF
$LIGHT_ROUTE_FLOOR_GLOBS
$2
EOF
  return 1
}
