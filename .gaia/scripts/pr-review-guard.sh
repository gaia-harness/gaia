#!/usr/bin/env bash
# shellcheck shell=bash
#
# pr-review-guard.sh: the before/after check around the read-only pull request
# reviewer. The reviewer holds Bash and Write, so it is read-only by its prompt
# and kept out of audit state by the read guard hook;
# this script is the backstop that proves it changed nothing.
#
#   pr-review-guard.sh snapshot --root <R> --run-folder <D> --pr <N> --out <file> [--exempt <path>]...
#   pr-review-guard.sh compare  --before <file> --after <file> [--output-file <path>]
#
# snapshot refuses a dirty tree (untracked files count), otherwise writes one
# JSON file holding the tree listing, HEAD, a path and content-hash listing of the
# audit driver's record directory and of the run folder (minus the main
# session's notes, `run_folder_listing` owns which), and HEAD's GAIA-Audit
# commit statuses (another integration's status landing during the review is
# not the reviewer's write). The record listing leaves out the run history and
# records provably another pull request's, since every worktree shares that
# directory (`audit_listing` owns the rule).
# compare captures the same state again into --after, from the root, run
# folder and head the snapshot recorded, and reports the first difference
# in this order: the tree, HEAD, the audit state and run folder, the
# GAIA-Audit statuses. --output-file names the one file the tree listing
# ignores: the reviewer's own output.
#
# Exit 0 clean, 1 the first difference (one line on stdout), 2 usage or an
# environment that cannot answer (no jq, no hash tool, a `gh` that fails: a
# status list that cannot be read is never an empty list).
#
# Order per attempt: record attempt-open, snapshot, dispatch, compare, record
# attempt-close. No record-script call runs between snapshot and compare, so
# the record's own writes fall outside the window. The snapshot file and the
# reviewer's output belong in the session scratchpad: a file under the local
# state root would read as a change to the audit state it sits in.
#
# Limit: hashes are of file content, so a rewrite with identical bytes reads
# as no change, which is the safe direction for a guard against edits.
set -euo pipefail

_script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=main-root-lib.sh
. "$_script_directory/main-root-lib.sh"

usage_error() {
  printf 'pr-review-guard.sh: %s\n' "$1" >&2
  exit 2
}

command -v jq >/dev/null 2>&1 || usage_error 'jq is required'
# Checked here because hash_file runs in a command substitution, where an exit
# ends only that subshell and the listing would record empty hashes.
command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 ||
  usage_error 'no sha256sum or shasum on PATH'

# hash_file <path>: the content hash of one file, on macOS and Linux alike.
hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -- "$1" | cut -d' ' -f1
  else
    shasum -a 256 -- "$1" | cut -d' ' -f1
  fi
}

# dirty_paths <root> <output-file>: the sorted porcelain paths of <root>, one
# per line, untracked files included, minus the output file.
dirty_paths() {
  local root="$1" output_file="$2" line path relative_output=''
  if [ -n "$output_file" ]; then
    case "$output_file" in
      "$root"/*) relative_output="${output_file#"$root"/}" ;;
      /*) ;;
      *) relative_output="$output_file" ;;
    esac
  fi
  git -C "$root" status --porcelain --untracked-files=all | while IFS= read -r line; do
    path="${line:3}"
    case "$path" in
      *' -> '*) path="${path##* -> }" ;;
    esac
    [ -n "$relative_output" ] && [ "$path" = "$relative_output" ] && continue
    printf '%s\n' "$path"
  done | LC_ALL=C sort
}

# folder_listing <main-root> <folder>: a JSON object mapping each file under
# <folder> to its content hash, keyed by the path relative to <main-root> when
# inside it. An absent folder is an empty object.
folder_listing() {
  local main_root="$1" folder="$2"
  [ -d "$folder" ] || {
    printf '{}'
    return 0
  }
  find "$folder" -type f | LC_ALL=C sort | listing_of_files "$main_root"
}

# run_folder_listing <main-root> <run-folder>: folder_listing's JSON for the run
# folder minus the STATE.md and log.md at its top level, the notes the main
# session keeps writing while the reviewer runs. The cost: a reviewer write to
# either passes here, and block-pr-reviewer-audit-read.sh, which denies the
# reviewer the run folder, is heuristic, so STATE.md, which a resuming session
# acts on, loses its write backstop.
#
# <exempt>, newline-separated absolute paths, are left out too: the files the
# audit driver and the calls beside this review write during its model call,
# which land between snapshot and compare. Only the named files go; a reviewer write to
# one of them passes.
run_folder_listing() {
  local main_root="$1" run_folder="$2" exempt="${3:-}"
  local -a excluded=(-e "$run_folder/STATE.md" -e "$run_folder/log.md")
  local path
  [ -d "$run_folder" ] || {
    printf '{}'
    return 0
  }
  while IFS= read -r path; do
    [ -z "$path" ] || excluded+=(-e "$path")
  done <<<"$exempt"
  find "$run_folder" -type f | { grep -vxF ${excluded[@]+"${excluded[@]}"} || true; } | LC_ALL=C sort | listing_of_files "$main_root"
}

# listing_of_files <main-root>: folder_listing's JSON for the file paths on
# stdin, one per line.
listing_of_files() {
  local main_root="$1" file key
  while IFS= read -r file; do
    case "$file" in
      "$main_root"/*) key="${file#"$main_root"/}" ;;
      *) key="$file" ;;
    esac
    jq -n --arg key "$key" --arg hash "$(hash_file "$file")" '{($key): $hash}'
  done | jq -s 'add // {}'
}

# Every scratch folder this run made, removed on any exit, errexit and
# usage_error included. A command substitution's subshell does not inherit
# the EXIT trap, so each folder re-arms it in the shell that made it.
scratch_directories=()
track_scratch_directory() {
  scratch_directories+=("$1")
  trap 'rm -rf ${scratch_directories[@]+"${scratch_directories[@]}"}' EXIT
}

# audit_listing <root> <main-root> <head> <pr>: folder_listing's JSON for the
# audit driver's record directory, minus the run history and the files provably
# another pull request's, since every worktree writes to that one directory. A
# file is dropped only when it is one of:
#   - a head-keyed file (record-<sha>.json, accept-<sha>.json) whose sha is
#     absent from <head>'s last 500 commits;
#   - a pull-request-keyed file (stopping-<n>.json, security-<n>.json,
#     security-<n>.<time>.json, security-preexisting-<n>-<time>-<random>.json,
#     security-seen-<n>, suite-owed-<n>, threads-<n>.json) of another pull request;
#   - runs.jsonl, the history every pull request's audit appends to. It feeds
#     the shown costs and the stop on repeated parks: nothing that decides a
#     verdict, an accept or a merge may read it, since a reviewer write to it
#     passes here;
#   - an atomic-write temp file (<name>.tmp.<hex>), an in-flight write no
#     reader opens; its rename lands as a real file the check sees.
# Everything else stays, including any file that cannot be attributed. A
# head-keyed file is kept across the branch's history, not only at <head>,
# because the driver reads accepts recorded at the branch's earlier heads.
# When <head>'s history cannot be read, no head-keyed file is dropped.
audit_listing() {
  local root="$1" main_root="$2" head="$3" pr="$4"
  local record_directory="$main_root/.gaia/local/protected/audit"
  local scratch recent file name listing
  [ -d "$record_directory" ] || {
    printf '{}'
    return 0
  }
  scratch=$(mktemp -d "${TMPDIR:-/tmp}/pr-review-guard.XXXXXX") || usage_error 'cannot create a scratch directory'
  track_scratch_directory "$scratch"
  find "$record_directory" -type f | LC_ALL=C sort >"$scratch/files"
  : >"$scratch/dropped"
  recent=$(git -C "$root" rev-list -n 500 "$head" 2>/dev/null || true)

  while IFS= read -r file; do
    name="${file#"$record_directory"/}"
    if [ "$name" = runs.jsonl ] || [[ "$name" =~ ^[^/]+\.tmp\.[0-9a-f]+$ ]]; then
      printf '%s\n' "$file" >>"$scratch/dropped"
    elif [[ "$name" =~ ^(stopping|security|security-preexisting|security-seen|suite-owed|threads)-([0-9]+)([-.][^/]*)?$ ]]; then
      [ "${BASH_REMATCH[2]}" = "$pr" ] || printf '%s\n' "$file" >>"$scratch/dropped"
    elif [ -n "$recent" ] && [[ "$name" =~ ^(record|accept)-([0-9a-f]{40})\.json$ ]]; then
      grep -qx -- "${BASH_REMATCH[2]}" <<<"$recent" || printf '%s\n' "$file" >>"$scratch/dropped"
    fi
  done <"$scratch/files"

  grep -vxFf "$scratch/dropped" "$scratch/files" >"$scratch/kept" || true
  listing=$(listing_of_files "$main_root" <"$scratch/kept")
  rm -rf "$scratch"
  printf '%s' "$listing"
}

# capture_state <root> <run-folder> <pr> <output-file> <exempt> [<scope-head>]:
# print the state JSON. <scope-head> is the snapshot's head, handed back at
# compare so a reviewer that moves HEAD does not move which records are this
# branch's.
#
# The listings go to jq through files, never as --argjson values: Linux caps
# one exec argument at 128 KiB, and a run folder holding the audit's machinery
# copy lists past that, so the jq call would fail with E2BIG.
capture_state() {
  local root="$1" run_folder="$2" pr="$3" output_file="$4" exempt="${5:-}" scope_head="${6:-}"
  local main_root head statuses values status=0
  main_root=$(gaia_resolve_main_root "$root") || usage_error "cannot resolve the main checkout root from $root"
  head=$(git -C "$root" rev-parse HEAD) || usage_error "cannot read HEAD in $root"
  [ -n "$scope_head" ] || scope_head="$head"
  values=$(mktemp -d "${TMPDIR:-/tmp}/pr-review-guard-values.XXXXXX") || usage_error 'cannot create a scratch directory'
  track_scratch_directory "$values"
  dirty_paths "$root" "$output_file" | jq -R . | jq -s . >"$values/dirty"
  jq -R . <<<"$exempt" | jq -s 'map(select(. != ""))' >"$values/exempt"
  audit_listing "$root" "$main_root" "$scope_head" "$pr" >"$values/audit"
  run_folder_listing "$main_root" "$run_folder" "$exempt" >"$values/runs"
  # The audit posts its progress on the same head, so GitHub's default page of
  # 30 could lose an older GAIA-Audit status while the review runs.
  statuses=$( (cd "$root" && gh api "repos/{owner}/{repo}/commits/$head/statuses?per_page=100") 2>/dev/null | jq -S -c 'map(select(.context == "GAIA-Audit"))') || {
    rm -rf "$values"
    usage_error "gh could not read the commit statuses for $head"
  }
  [ -n "$statuses" ] || {
    rm -rf "$values"
    usage_error "gh returned no commit statuses document for $head"
  }
  printf '%s' "$statuses" >"$values/statuses"
  jq -n --arg root "$root" --arg run "$run_folder" --arg pr "$pr" --arg head "$head" \
    --slurpfile dirty "$values/dirty" --slurpfile audit "$values/audit" --slurpfile runs "$values/runs" \
    --slurpfile statuses "$values/statuses" --slurpfile exempt "$values/exempt" \
    '{root: $root, run_folder: $run, pr: $pr, head: $head, dirty: $dirty[0], state: ($audit[0] + $runs[0]), statuses: $statuses[0], exempt: $exempt[0]}' || status=$?
  rm -rf "$values"
  return "$status"
}

# first_state_difference <before-file> <after-file>: the first added, removed
# or changed path of the audit state, or nothing.
first_state_difference() {
  jq -r -n --slurpfile before "$1" --slurpfile after "$2" '
    ($before[0].state) as $b | ($after[0].state) as $a |
    ( [($a | keys[]) | select($b[.] == null)]
      + [($b | keys[]) | select($a[.] == null)]
      + [($b | keys[]) | select($a[.] != null and $a[.] != $b[.])] ) | first // empty'
}

run_snapshot() {
  local root='' run_folder='' pr='' out='' exempt='' dirty state
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --exempt) exempt="$exempt${2:-}"$'\n'; shift 2 ;;
      --root) root="${2:-}"; shift 2 ;;
      --run-folder) run_folder="${2:-}"; shift 2 ;;
      --pr) pr="${2:-}"; shift 2 ;;
      --out) out="${2:-}"; shift 2 ;;
      *) usage_error "snapshot: unknown argument $1" ;;
    esac
  done
  [ -n "$root" ] && [ -n "$run_folder" ] && [ -n "$pr" ] && [ -n "$out" ] ||
    usage_error 'snapshot needs --root, --run-folder, --pr and --out'
  [ -d "$root" ] || usage_error "snapshot: no such root $root"

  dirty=$(dirty_paths "$root" "$out" | paste -sd, -)
  if [ -n "$dirty" ]; then
    printf 'PR review: tree dirty before dispatch: %s\n' "$dirty"
    exit 1
  fi
  state=$(capture_state "$root" "$run_folder" "$pr" "$out" "$exempt") || exit "$?"
  printf '%s\n' "$state" >"$out"
}

run_compare() {
  local before='' after='' output_file='' root run_folder pr
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --before) before="${2:-}"; shift 2 ;;
      --after) after="${2:-}"; shift 2 ;;
      --output-file) output_file="${2:-}"; shift 2 ;;
      *) usage_error "compare: unknown argument $1" ;;
    esac
  done
  [ -n "$before" ] && [ -n "$after" ] || usage_error 'compare needs --before and --after'
  [ -f "$before" ] || usage_error "compare: no snapshot at $before"

  root=$(jq -r '.root' "$before")
  run_folder=$(jq -r '.run_folder' "$before")
  pr=$(jq -r '.pr' "$before")
  capture_state "$root" "$run_folder" "$pr" "$output_file" "$(jq -r '.exempt // [] | .[]' "$before")" "$(jq -r '.head' "$before")" >"$after"

  local dirty difference before_head after_head
  dirty=$(jq -r '.dirty | join(",")' "$after")
  if [ -n "$dirty" ]; then
    printf 'PR review left the tree dirty: %s\n' "$dirty"
    exit 1
  fi
  before_head=$(jq -r '.head' "$before")
  after_head=$(jq -r '.head' "$after")
  if [ "$before_head" != "$after_head" ]; then
    printf 'PR review moved HEAD: %s to %s\n' "${before_head:0:7}" "${after_head:0:7}"
    exit 1
  fi
  difference=$(first_state_difference "$before" "$after")
  if [ -n "$difference" ]; then
    printf 'PR review changed audit state: %s\n' "$difference"
    exit 1
  fi
  if [ "$(jq -c '.statuses' "$before")" != "$(jq -c '.statuses' "$after")" ]; then
    printf 'PR review changed commit statuses on %s\n' "${before_head:0:7}"
    exit 1
  fi
}

subcommand="${1:-}"
[ "$#" -gt 0 ] && shift
case "$subcommand" in
  snapshot) run_snapshot "$@" ;;
  compare) run_compare "$@" ;;
  *) usage_error 'usage: pr-review-guard.sh snapshot|compare ...' ;;
esac
