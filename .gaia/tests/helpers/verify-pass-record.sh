# shellcheck shell=bash
#
# Read-only access to the verification pass record that
# `bash .gaia/tests/verify-harness.sh branch` or `... delta` writes when a run
# ends with no new failure. The audit-loop dispatch gate sources this file to
# decide whether the branch was verified at its current HEAD.
#
# Read-only by design: nothing here writes or removes a record. The only
# writer is private to .gaia/tests/verify-harness.sh, so no sourceable
# function exists that could stamp a record without running the checks.
#
# Record path: <main-root>/.gaia/local/protected/verify-pass/<branch-key>.json,
# where <main-root> is gaia_resolve_main_root (.gaia/scripts/main-root-lib.sh)
# and <branch-key> is gaia_loop_key (.gaia/scripts/audit-loop-state-lib.sh).
# The key may contain `/`, so a record can sit in a subdirectory.
#
# Record shape (schema 2):
#   {"schema":2,"branch":"<key>","head":"<full sha>","mode":"branch"|"delta",
#    "extends":null|"<full sha>","merge_base":"<full sha>"|"",
#    "written_at":"<UTC>","skipped":["<label>: <reason>",...],
#    "preexisting":["<label>",...],"flaky":[...]}
# A schema 1 record is a branch record without mode, extends or merge_base;
# it still satisfies the gate, and a delta run falls back to branch mode on it.
#
# A delta record extends the pass recorded for an earlier head of the branch.
# Before writing it, the runner copies that earlier record to
# <record path minus .json>.chain/<extends>.json, so a chain is the delta
# record plus one link file per earlier head, ending at a branch record.
#
# Sourcing defines functions only and runs no command. Bash 3.2 compatible;
# jq (probed with `command -v`) and git are the external tools.
# Maintainer-only: .gaia/tests is release-excluded wholesale.

# gaia_verify_pass_record_path <main-root> <branch-key>: print the record path.
gaia_verify_pass_record_path() {
  printf '%s/.gaia/local/protected/verify-pass/%s.json\n' "${1-}" "${2-}"
}

# gaia_verify_pass_record_fields <record-path>: print head, branch, mode,
# extends and merge_base as one tab-separated line, `-` standing for an absent
# extends or merge_base. Exit 5 when the file is not one record object of a
# known schema.
# The single-quoted jq program is jq text, not a shell expansion.
# shellcheck disable=SC2016
gaia_verify_pass_record_fields() {
  [ -f "${1-}" ] && [ -r "${1-}" ] || return 5
  jq -r -s '
    def sha: type == "string" and test("^([0-9a-f]{40}|[0-9a-f]{64})$");
    if length == 1 and (.[0] | type) == "object" and (.[0].head | sha)
       and (.[0].branch | type) == "string"
       and (.[0].schema == 1
            or (.[0].schema == 2 and (.[0].mode == "branch" or .[0].mode == "delta")
                and (.[0].merge_base | type) == "string"
                and (if .[0].mode == "delta" then (.[0].extends | sha) and (.[0].merge_base | sha)
                     else .[0].extends == null end)))
    then .[0] | [.head, .branch, (.mode // "branch"), (.extends // "-"),
                 (if (.merge_base // "") == "" then "-" else .merge_base end)] | join("\t")
    else error("malformed verify pass record")
    end' "$1" 2>/dev/null || return 5
}

# gaia_verify_pass_record_check <main-root> <branch-key> <head-sha> [<root>]
#   0  the record exists, parses, names <branch-key>, its chain holds, and its
#      head equals <head-sha>
#   1  no record
#   2  a valid record for another head; the recorded head is printed on stdout
#   5  the record is unreadable or malformed (not one JSON object, an unknown
#      schema, or a head that is not a hex object id)
#   6  jq is not installed
#   7  the record is refused, the reason printed on stdout: it names another
#      branch, or it is a delta record whose chain is broken (a link with no
#      record, a link for another branch, head or merge base, or a link head
#      that is not an ancestor, in <root>, of the head it was extended to)
# A delta record needs <root>, the checkout its ancestry is read from; without
# one it is refused.
gaia_verify_pass_record_check() {
  local main_root="${1-}" branch_key="${2-}" expected_head="${3-}" checkout_root="${4-}"
  local record_path fields tab recorded_head recorded_branch recorded_mode recorded_extends recorded_merge_base
  local link_path link_fields link_head link_branch link_mode link_extends link_merge_base
  local current_head current_extends current_mode link_count=0
  record_path="$(gaia_verify_pass_record_path "$main_root" "$branch_key")"
  [ -e "$record_path" ] || [ -L "$record_path" ] || return 1
  command -v jq >/dev/null 2>&1 || return 6
  fields="$(gaia_verify_pass_record_fields "$record_path")" || return 5
  tab="$(printf '\t')"
  IFS="$tab" read -r recorded_head recorded_branch recorded_mode recorded_extends recorded_merge_base <<<"$fields"
  [ -n "$recorded_head" ] || return 5
  if [ "$recorded_branch" != "$branch_key" ]; then
    printf 'the record names branch %s, not %s\n' "$recorded_branch" "$branch_key"
    return 7
  fi
  current_head="$recorded_head"
  current_extends="$recorded_extends"
  current_mode="$recorded_mode"
  while [ "$current_mode" = delta ]; do
    if [ -z "$checkout_root" ]; then
      printf 'a delta record needs a checkout to read its ancestry from\n'
      return 7
    fi
    link_count=$((link_count + 1))
    # Far past any branch's commits between a pass and its first dispatch:
    # a chain this long is a loop, not a history.
    if [ "$link_count" -gt 100 ]; then
      printf 'the chain is longer than 100 links\n'
      return 7
    fi
    link_path="${record_path%.json}.chain/$current_extends.json"
    if [ ! -e "$link_path" ]; then
      printf 'the chain link for %s has no record\n' "$current_extends"
      return 7
    fi
    link_fields="$(gaia_verify_pass_record_fields "$link_path")" || {
      printf 'the chain link for %s is unreadable or malformed\n' "$current_extends"
      return 7
    }
    IFS="$tab" read -r link_head link_branch link_mode link_extends link_merge_base <<<"$link_fields"
    if [ "$link_branch" != "$branch_key" ] || [ "$link_head" != "$current_extends" ] \
      || [ "$link_merge_base" != "$recorded_merge_base" ]; then
      printf 'the chain link for %s names another branch, head or merge base\n' "$current_extends"
      return 7
    fi
    if ! git -C "$checkout_root" merge-base --is-ancestor "$link_head" "$current_head" 2>/dev/null; then
      printf 'the chain link %s is not an ancestor of %s\n' "$link_head" "$current_head"
      return 7
    fi
    current_head="$link_head"
    current_extends="$link_extends"
    current_mode="$link_mode"
  done
  if [ "$recorded_head" = "$expected_head" ]; then
    return 0
  fi
  printf '%s\n' "$recorded_head"
  return 2
}
