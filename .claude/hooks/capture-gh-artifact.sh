#!/usr/bin/env bash
# PostToolUse Bash hook on `gh pr create`. Records the PR-to-branch edge in the
# usage ledger (`usage.sh link --pr`), and drops a breadcrumb (the PR number,
# repo, branch, and session) that only block-main-destructive-git.sh's
# session-ownership check reads, as proof that a session owns the branch it
# holds the main checkout on. GAIA_USAGE_HOOKS_DISABLE=1 skips the edge; it is
# a test seam for suites that run this real hook. Every cost-recording surface
# (the prose maintenance commands and the /gaia-wiki chain) binds its
# artifact by direct pass-through instead and reads no breadcrumb; see
# .gaia/scripts/gh-artifact-lib.sh for the full rationale.
#
# Degrade silently, never emit a permission decision, never write to stdout, always
# exit 0.

set -euo pipefail
trap 'exit 0' ERR

command -v jq >/dev/null 2>&1 || exit 0

payload=$(cat)

_hook_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)"
# shellcheck source=/dev/null
[ -n "${_hook_library_directory:-}" ] && . "$_hook_library_directory/hook-payload.sh" 2>/dev/null || true
type gaia_hook_payload_read >/dev/null 2>&1 || exit 0
gaia_hook_payload_read "$payload" || exit 0
[ "$GAIA_HOOK_TOOL_NAME" = "Bash" ] || exit 0

command=$GAIA_HOOK_COMMAND

# Uses the shared arming decision, the same one pr-merge-cost.sh uses
# (.claude/hooks/lib/verb-arming.sh). Deliberately does NOT match `gh issue
# create`: the breadcrumb and the ledger edge both record a pull request. A
# quoted verb inside prose still arms here; the top-level read past the gate
# drops it when another gh command holds it.
#
# This load runs before the arming gate, on every `gh` Bash call, so whatever
# guards it is paid on every call. Measured on this machine rather than assumed:
# `bash -n` on the real verb-arming.sh costs ~3.1ms on bash 3.2.57 and ~5.7ms
# on 5.3.15, over 200 forks, against a ~16-21ms hook process. A surcharge, not
# a doubling, and worth paying. That per-fork figure is the one to size a fifth
# parse-checked hook off: no end-to-end per-hook delta is quoted here because
# it could not be measured on this machine, and the header of
# verb-arming-cost.bats records why.
#
# The cheaper `{ . lib || true; }` arm was the first spelling here and is not
# enough. It closes the bash 5 half only: under `set -e` an unparseable
# verb-arming.sh still abandons the shell ahead of the arm on a stock 3.2 at
# exit 2, and it suppresses the syntax error that would name the broken file,
# so what survives is a denial with no stated reason. The parse check removes
# both, which is why the cost above is spent here.
#
# The check does not recurse into the two libs verb-arming.sh lazily sources
# (verb-arming-walk.sh, repo-scope.sh), because `bash -n` does not follow a
# sourced file. verb-arming.sh brackets each load with set +e and a type check,
# so an unparseable copy degrades rather than aborting the shell.
# shellcheck source=/dev/null
[ -n "${_hook_library_directory:-}" ] && "${BASH:-bash}" -n "$_hook_library_directory/verb-arming.sh" 2>/dev/null && . "$_hook_library_directory/verb-arming.sh" 2>/dev/null || true
type gaia_verb_armed >/dev/null 2>&1 || exit 0

verb_pattern='gh[[:space:]]+pr[[:space:]]+create([[:space:]]|$)'
if gaia_verb_armed "$verb_pattern" 'gh pr create' "$command"; then
  :
else
  exit 0
fi
_gh_create_in_substitution=0
# shellcheck disable=SC2016  # the literal opener text, never expanded
case "$GAIA_VERB_ARM_KIND:${GAIA_VERB_ARM_MATCH[1]:-}" in
  'sep:$(' | $'sep:\140') _gh_create_in_substitution=1 ;;
esac

# Past the arming gate, so this load parse-checks: `bash -n` answers both
# "does it open" and "does it parse" in one call and subsumes the existence
# test the trailing `|| exit 0` could not deliver. Under `set -e` a failed `.`
# abandons the shell ahead of that arm: a file bash cannot open exits 1, losing
# the breadcrumb, and one it cannot parse exits 2. Both halves are 3.2-only
# here, because the arm this replaced was `|| exit 0` and bash 5 reaches it for
# an unparseable lib exactly as for a missing one; measured 2 and 0 on 3.2.57
# and 5.3.15. Only a bare `.` with no arm dies on both shells, which is the
# shape the verb-arming load above carried and this one did not. That is why
# the conflict-marker case for this load is pinned to /bin/bash and ships no
# unpinned counterpart. This is PostToolUse, so neither exit refuses the
# `gh pr create` that already ran; both contradict the "degrade silently,
# always exit 0" contract in this file's header. What degrades in the arm's
# place is the `type` check.
#
# Rooted through the location resolved for the arming load above rather than
# the process working directory: the parse check answers false for a library it
# cannot see, and the `type` degrade below reads that as an unusable lib.
# Three levels up, not two: $_hook_library_directory is the `lib` DIRECTORY
# (<root>/.claude/hooks/lib), so the repository root is ../../.. from it.
# Empty when the rooting above failed, and guarded rather than defaulted to a
# bare `.claude/hooks/lib`: that default resolves against the process working
# directory, so the one branch where the rooting fails would revert to exactly
# the resolution this rooting exists to remove, indistinguishably from an
# absent library. Same shape as the arming load above.
_gh_artifact_library="${_hook_library_directory:+$_hook_library_directory/../../../.gaia/scripts/gh-artifact-lib.sh}"
# shellcheck source=/dev/null
[ -n "$_gh_artifact_library" ] && "${BASH:-bash}" -n "$_gh_artifact_library" 2>/dev/null && . "$_gh_artifact_library" 2>/dev/null || true
type gaia_gh_artifact_parse_url >/dev/null 2>&1 || exit 0
_gh_repository_library="${_hook_library_directory:+$_hook_library_directory/../../../.gaia/scripts/gh-repository-lib.sh}"
# shellcheck source=/dev/null
[ -n "$_gh_repository_library" ] && "${BASH:-bash}" -n "$_gh_repository_library" 2>/dev/null && . "$_gh_repository_library" 2>/dev/null || true
type gaia_gh_repository_names_origin >/dev/null 2>&1 || exit 0

stdout_text=$(jq -r '.tool_response.stdout // ""' <<<"$payload")
parsed="$(gaia_gh_artifact_parse_url "$stdout_text")"
[ -n "$parsed" ] || exit 0

number="$(jq -r '.number' <<<"$parsed" 2>/dev/null)"
repo="$(jq -r '.repo' <<<"$parsed" 2>/dev/null)"
session_id=$GAIA_HOOK_SESSION_ID
branch="$(git branch --show-current 2>/dev/null || true)"

# The PR-to-branch edge is written before the cache and breadcrumb exits below,
# so a cache that cannot be written never costs the merge hook its way back to
# the branch. No network call.
# The registration runs this on every `gh` call, so quoted text in another gh
# command (`gh pr edit --body` holding a `gh pr create` line) can arm it, and the
# pull request URL that command prints names no create. The top-level commands
# are read to tell the two apart. A create in a shape this read does not enter
# (a substitution, a prefix assignment) records only when no top-level gh
# command could have printed the URL instead. A heredoc the arming walk proves
# is data is masked.
_gh_create_seen=0 _gh_other_seen=0 _gh_prefix_repository=""
_gh_read_statements() {
  local text="$1" offset=0 guard=0 next_offset rest after_newline newline=$'\n'
  # The scanner reports byte offsets, so the slices below must count bytes.
  local LC_ALL=C
  while [ "$guard" -lt 64 ] && [ "$offset" -lt "${#text}" ]; do
    guard=$((guard + 1))
    GAIA_FIRST_COMMAND_WORDS=()
    gaia_scan_first_command "$text" "$offset" || true
    next_offset="$GAIA_FIRST_COMMAND_END"
    if [ "${#GAIA_FIRST_COMMAND_WORDS[@]}" -ge 1 ] && [ "${GAIA_FIRST_COMMAND_WORDS[0]}" = gh ]; then
      if gaia_gh_subcommand_index &&
        [ "${GAIA_FIRST_COMMAND_WORDS[$GAIA_GH_SUBCOMMAND_INDEX]:-}" = pr ] &&
        [ "${GAIA_FIRST_COMMAND_WORDS[$((GAIA_GH_SUBCOMMAND_INDEX + 1))]:-}" = create ]; then
        _gh_create_seen=1
        [ "$GAIA_GH_PREFIX_REPOSITORY_GIVEN" = 0 ] || _gh_prefix_repository="$GAIA_GH_PREFIX_REPOSITORY"
      else
        _gh_other_seen=1
      fi
    fi
    # A comment closed the command: skip to the end of its line.
    if [ "$next_offset" -gt 0 ] && [ "${text:$((next_offset - 1)):1}" = '#' ]; then
      rest="${text:$next_offset}"
      after_newline="${rest#*"$newline"}"
      [ "$after_newline" != "$rest" ] || break
      next_offset=$((next_offset + ${#rest} - ${#after_newline}))
    fi
    [ "$next_offset" -gt "$offset" ] || break
    offset="$next_offset"
  done
}
# verb-arming.sh loads the scanner only when its own decision needed it.
if ! type gaia_scan_first_command >/dev/null 2>&1; then
  # shellcheck source=/dev/null
  "${BASH:-bash}" -n "$_hook_library_directory/repo-scope.sh" 2>/dev/null && . "$_hook_library_directory/repo-scope.sh" 2>/dev/null || true
fi
if type gaia_scan_first_command >/dev/null 2>&1; then
  _gh_read_statements "${GAIA_VERB_ARM_VIEW:-$command}"
fi
_gh_write_breadcrumb() {
  local cache_directory breadcrumb_path
  cache_directory="$(gaia_gh_artifact_cache_directory)"
  [ -n "$cache_directory" ] || return 0
  breadcrumb_path="$(gaia_gh_artifact_path "$cache_directory" "$branch")"
  [ -n "$breadcrumb_path" ] || return 0
  gaia_gh_artifact_write "$breadcrumb_path" "$number" "$repo" "$branch" "$session_id" >/dev/null 2>&1 || true
}
if [ "$_gh_other_seen" = 1 ] && [ "$_gh_create_seen" = 0 ]; then
  # A create run in a substitution still opened a pull request from this branch,
  # so the ownership proof stands; only the edge is dropped, since the URL may
  # name another pull request.
  [ "$_gh_create_in_substitution" = 0 ] || _gh_write_breadcrumb
  exit 0
fi

# Beside another gh command, the first URL may be that command's. 1 when stdout
# names a different pull request.
_gh_one_pull_request_url() {
  local rest="$stdout_text" next="$parsed" stripped
  while [ -n "$next" ]; do
    [ "$next" = "$parsed" ] || return 1
    stripped="${rest#*"https://github.com/$repo/pull/$number"}"
    [ "$stripped" != "$rest" ] || return 1
    rest="$stripped"
    next="$(gaia_gh_artifact_parse_url "$rest")"
  done
}
_gh_url_unsure=0
if [ "$_gh_other_seen" = 1 ] && ! _gh_one_pull_request_url; then _gh_url_unsure=1; fi

# A repo flag naming a repository other than origin means the PR lives there, so
# its number names nothing on the local branch and no edge is written. Read for
# it: the create's prefix flag, which the read above saw, and the statement
# starting at every `gh pr create` in the command. The created URL is not
# compared with origin, because a fork workflow creates a PR in the upstream
# repository from the local branch.
_gh_fragment='gh[[:space:]]+pr[[:space:]]+create([[:space:]]|$)'
gaia_verb_arm_mask "$command"
_gh_foreign=0
if [ -n "$_gh_prefix_repository" ] && ! gaia_gh_repository_names_origin "$_gh_prefix_repository" .; then
  _gh_foreign=1
fi
if [[ $GAIA_VERB_ARM_MASKED =~ $_gh_fragment ]]; then
  if gaia_gh_statements_name_other_repository "$command" "$_gh_fragment" .; then _gh_foreign=1; fi
else
  # A verb spelled so the fragment misses it (`gh pr "create"`).
  gaia_gh_first_statement "$command"
  if gaia_gh_text_names_other_repository "$GAIA_GH_STATEMENT" .; then _gh_foreign=1; fi
fi
if [ "${GAIA_USAGE_HOOKS_DISABLE:-}" != 1 ] && [ -n "$branch" ] && [ "$_gh_foreign" = 0 ] && [ "$_gh_url_unsure" = 0 ]; then
  _usage_sh="${_hook_library_directory:+$_hook_library_directory/../../../.gaia/scripts/usage.sh}"
  if [ -n "$_usage_sh" ] && [ -f "$_usage_sh" ]; then
    bash "$_usage_sh" link --pr "$number" --branch "$branch" --source gh-pr-create --session "$session_id" >/dev/null 2>&1 || true
  fi
fi

_gh_write_breadcrumb

exit 0
