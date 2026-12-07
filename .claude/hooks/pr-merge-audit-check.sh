#!/bin/bash
# PreToolUse Bash hook: BLOCK `gh pr merge` until the audit driver has cleared
# the pull request's current head.
#
# The audit is one command, `gaia audit run --pr <n>` (wiki/concepts/Audit
# Driver.md). It ends by writing a verdict record for the head it audited,
# <main checkout>/.gaia/local/protected/audit/record-<head>.json, a path
# Claude's own tool writes cannot reach (block-audit-loop-write.sh); any process
# Claude launches, including the branch's own CLI bundle, can still write it.
# This gate allows a merge of pull request <n> only
# when the record for <n>'s current head, as `gh pr view <n>` reports it,
# exists, parses, says `clean`, names <n> and that head, and was audited from a
# merge base on <n>'s current base branch. Every read error denies. A push
# after the audit moves the head and so needs a new audit; an `--auto` merge
# must name the audited head with `--match-head-commit`
# (pr-merge-audit-check-binding.sh).
#
# Checked in this order, the first that decides wins. Ahead of all four, while
# the autonomy switch is live, may_merge not true denies every merge
# (pr-merge-audit-check-unattended.sh).
#
#   1. Fork refusal. A cross-repository pull request is denied outright, before
#      anything the acting tree carries is read or run: once a fork head is
#      checked out, that tree is the fork's. When gh cannot say whether the
#      pull request is a fork, the gate denies as well
#      (.claude/hooks/lib/cross-repo-refusal.sh).
#
#   2. Out-of-scope bypass: the diff dispatches no Code Audit Team member
#      (.gaia/scripts/resolve-audit-members.sh) and every file the pull request
#      changes lives outside audit scope (wiki, instruction files under
#      .claude, .gaia metadata, prose docs, root-level markdown), evaluated
#      fail-closed by the shared classifier. Nothing to audit, so no record is
#      needed. A member-owned path under an allowlisted folder (a hook, a
#      .gaia script) dispatches its member, so it never reaches this bypass.
#
#   3. chore(deps) bypass: the diff dispatches no member but
#      code-audit-frontend, the title matches `^chore\(deps(-dev)?\):` and the
#      recorded file list is confined to a dependency manifest
#      (.gaia/scripts/chore-deps-skip.sh). /update-deps runs the full quality
#      gate before pushing.
#
#   A member resolver that cannot answer turns both bypasses off: an unknown
#   member set is not an empty one. The record check still decides.
#
#   Either bypass denies when the driver's record for local HEAD exists and is
#   not clean, when the pull request's review record is incomplete
#   (pr-merge-audit-check-review.sh), and when the merge's `--match-head-commit`
#   names a head other than local HEAD or it runs `--auto` without that flag,
#   before it posts any stamp.
#
#   4. The record check above.
#
# Both bypasses bind to the pull request the command names, and on their allow
# this gate posts the GAIA-Audit status branch protection waits on
# (.claude/hooks/lib/audit-bypass-stamp.sh), since no audit run posts one. An
# audited pull request gets its status from the driver.
#
# The merge must name its pull request in a form this gate reads exactly: a
# bare number, or no positional for the current branch's pull request, as the
# first and only command in its tool call. Anything else denies
# (pr-merge-audit-check-binding.sh).

# -e is intentionally omitted: we must not abort before writing the deny JSON.
# All error-prone commands are individually guarded (|| true, 2>/dev/null).
set -uo pipefail

input=$(cat)

# jq-availability arm: refuse loudly rather than fail open when the interpreter
# this hook reads its payload with is absent. What that buys, and the contract
# the literal below satisfies, live in .claude/hooks/lib/jq-availability.sh.
# No errexit bracket around the source, unlike the armed hooks that run under
# `set -e`: this one deliberately does not, per the header above.
#
# This gate is the sharpest instance of the class: it denies `gh pr merge` until
# the audit has cleared the pull request, so standing down on a missing
# interpreter cleared the merge silently.
#
# The literal is `gh`, read off this gate's own arming predicate
# (`gate_verb_fragment` below, `gh[[:space:]]+pr[[:space:]]+merge`): every call this
# gate binds invokes `gh`, so the ABSENCE of `gh` from the command proves the
# call sits outside the remit and it is allowed, exactly as a parsed non-merge
# is. Presence is not proof of membership -- an ordinary command carrying `gh`
# inside a word satisfies it too -- and that over-deny is the safe direction.
# What it cannot reach is a spelling the shell assembles (`g\h pr merge`), which
# the arm's own header already names as the accepted residual.
_jq_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)" || _jq_library_directory=''
# shellcheck source=lib/jq-availability.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/jq-availability.sh" ] && . "$_jq_library_directory/jq-availability.sh" 2>/dev/null
if ! type gaia_require_jq >/dev/null 2>&1; then
  printf 'BLOCKED: pr-merge-audit-check.sh cannot load lib/jq-availability.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_require_jq 'the PR merge audit gate' "$input" tool_input 'gh'

# shellcheck source=lib/hook-payload.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/hook-payload.sh" ] && . "$_jq_library_directory/hook-payload.sh" 2>/dev/null
if ! type gaia_hook_payload_read >/dev/null 2>&1; then
  printf 'BLOCKED: pr-merge-audit-check.sh cannot load lib/hook-payload.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_hook_payload_read "$input" || exit 0

tool_name=$GAIA_HOOK_TOOL_NAME
[ "$tool_name" = "Bash" ] || exit 0

# Note: avoid naming this `command`, it would shadow bash's `command` builtin
# and make any later `command -v ...` calls in this script silently misbehave.
command_line=$GAIA_HOOK_COMMAND

# Arm the gate when this tool call carries a `gh pr merge`, through the shared
# arming decision (.claude/hooks/lib/verb-arming.sh): the same raw start/sep
# match this gate always paid, re-tested against a same-length view that masks
# a heredoc body proven to be data, plus the first-command tokenizer arm. See
# that library's own header for the full three-pass contract and what it does
# not close; residual 1 still applies at this site: a quoted string carrying a
# separator before the verb still arms the gate, fail-closed, with no safe
# narrowing.
#
# Loaded from this hook's OWN on-disk location, never cwd: the bats suites run
# this hook by absolute path from a sandbox cwd with no .claude/, so a
# cwd-relative source would miss the lib and flip the arming answer.
#
# This runs BEFORE arming, ahead of even knowing whether the tool call is a
# merge, so an unloadable library denies every Bash tool call here, not merge
# attempts alone, unlike the library deny further down which only ever denies
# a merge once armed.
_hook_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)"
_verb_arming_ok=0
if [ -n "$_hook_library_directory" ] && [ -f "$_hook_library_directory/verb-arming.sh" ]; then
  # shellcheck source=/dev/null
  if . "$_hook_library_directory/verb-arming.sh" && type gaia_verb_armed >/dev/null 2>&1; then
    _verb_arming_ok=1
  fi
fi
if [ "$_verb_arming_ok" -ne 1 ]; then
  jq -n --arg reason "PR merge gate: cannot load the shared verb-arming decision (.claude/hooks/lib/verb-arming.sh must exist, be readable, and define gaia_verb_armed). This check runs before the gate knows whether the tool call is a gh pr merge at all, so it denies every Bash tool call rather than merge attempts alone. Restore .claude/hooks/lib/verb-arming.sh (it ships with the framework; a missing or corrupted checkout is the usual cause) and retry." '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: $reason
    }
  }'
  exit 0
fi

gate_verb_fragment='gh[[:space:]]+pr[[:space:]]+merge([[:space:]]|$)'
if gaia_verb_armed "$gate_verb_fragment" 'gh pr merge' "$command_line"; then
  : # armed
else
  exit 0
fi

# Appended to every deny below. Only a start or first-command arm is the call's
# own invocation; a separator or opener arm is also what a merge cited inside a
# body or a commit message produces, so the deny must not claim one was run.
gate_arm_note=""
if [ "$GAIA_VERB_ARM_KIND" = sep ]; then
  gate_arm_note="

This gate armed on a \`gh pr merge\` that follows a separator or a substitution opener inside the command, not on the command's own first word, and it cannot tell a merge the shell runs from one only cited in text the command carries (a pull-request or issue body, a commit message). If this call runs no merge, pass that text from a file instead (\`--body-file\`, \`git commit -F\`), which the gate does not read; if it does run one, the steps above apply."
fi

# Unattended merge: the autonomy switch's may_merge, in its own sibling with
# its own header. It must load and define its trap function, or the gate denies:
# without it an unattended run could merge with no human and no log.
_gate_unattended_file="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)/pr-merge-audit-check-unattended.sh"
_gate_unattended_failure=''
if [ ! -f "$_gate_unattended_file" ]; then
  _gate_unattended_failure='it is missing'
else
  # shellcheck source=/dev/null
  . "$_gate_unattended_file"
  type _gate_log_unattended_merge >/dev/null 2>&1 || _gate_unattended_failure='it did not define _gate_log_unattended_merge'
fi
if [ -n "$_gate_unattended_failure" ]; then
  jq -n --arg reason "PR merge gate: cannot load the gate sibling '$_gate_unattended_file': $_gate_unattended_failure. Without it the gate cannot tell whether an unattended run is merging, so it denies. Restore it (it ships with the framework) and retry.${gate_arm_note}" '{
    hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $reason}
  }'
  exit 0
fi

# Repo-scope: this gate enforces the home repo's audit contract only. A
# `gh pr merge` aimed at a different repo (e.g. a sibling project merged via
# `cd ../other && gh pr merge` or `gh pr merge -R owner/other`) has no bearing
# on this repo's audit records, allow it. Rooted at this hook's own on-disk
# location, reusing the value resolved for the arming load above, for exactly
# the reason the library load below states: a cwd-relative source misses the
# lib from any directory that has no `.claude/`, and the `type` check that
# follows reads that as a library the checkout does not carry.
[ -n "$_hook_library_directory" ] && [ -f "$_hook_library_directory/repo-scope.sh" ] && . "$_hook_library_directory/repo-scope.sh"
if type command_targets_foreign_repo >/dev/null 2>&1 \
   && command_targets_foreign_repo "$command_line"; then
  exit 0
fi

# Load the libraries the gate decides with, from this hook's OWN on-disk
# location (never cwd): the bats suites run this hook by absolute path from a
# sandbox cwd that has no .claude/. Loaded here, after the early exits above,
# because this hook fires on every Bash tool call. An absent one denies: the
# gate cannot classify a bypass, read the command, refuse a fork or find the
# main checkout's records without it.
_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)"
_repository_root_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd)"
_gate_libraries="audit-scope.sh audit-base-provenance.sh repo-scope.sh repo-scope-segment.sh repo-scope-scan.sh repo-scope-home.sh cross-repo-refusal.sh audit-bypass-stamp.sh"
_gate_missing_library=''
if [ -z "$_library_directory" ]; then
  _gate_missing_library='.claude/hooks/lib'
else
  for _gate_library in $_gate_libraries; do
    [ -f "$_library_directory/$_gate_library" ] || { _gate_missing_library=".claude/hooks/lib/$_gate_library"; break; }
  done
fi
if [ -z "$_gate_missing_library" ] && [ ! -f "$_repository_root_directory/.gaia/scripts/main-root-lib.sh" ]; then
  _gate_missing_library='.gaia/scripts/main-root-lib.sh'
fi
if [ -n "$_gate_missing_library" ]; then
  jq -n --arg reason "PR merge gate: cannot load ${_gate_missing_library}, so it cannot decide this merge, and it denies. Restore it (it ships with the framework; a missing or corrupted checkout is the usual cause) and retry.${gate_arm_note}" '{
    hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $reason}
  }'
  exit 0
fi
for _gate_library in audit-scope.sh audit-base-provenance.sh repo-scope.sh cross-repo-refusal.sh audit-bypass-stamp.sh; do
  # shellcheck source=/dev/null
  . "$_library_directory/$_gate_library"
done
# shellcheck source=/dev/null
. "$_repository_root_directory/.gaia/scripts/main-root-lib.sh"

# Every gh call from here on, the sourced libraries' included, runs under the
# per-call bound of the runner in audit-base-provenance.sh: through this
# function, or through the runner directly (_audit_github_query). gh has no
# request timeout of its own, and the harness lets a hook that times out pass
# its merge, so one hung call would fail this gate open. A call past the bound
# answers as a failed call, which every caller already reads as no answer. The
# hook's registered timeout in .claude/settings.json sits above the sum of the
# calls one run can make.
# shellcheck disable=SC2329  # invoked by name: every later `gh` call in this hook and its sourced files resolves here
gh() {
  local output_file error_file run_status
  output_file="$(mktemp "${TMPDIR:-/tmp}/pr-merge-gate-gh.XXXXXX")" || return 1
  error_file="$(mktemp "${TMPDIR:-/tmp}/pr-merge-gate-gh.XXXXXX")" || { rm -f "$output_file"; return 1; }
  _audit_github_run "$output_file" "$error_file" "$@"
  run_status=$?
  cat "$output_file" 2>/dev/null
  cat "$error_file" >&2 2>/dev/null
  rm -f "$output_file" "$error_file"
  return "$run_status"
}

# gate_emit_deny <reason>: print the deny decision for <reason> and exit.
gate_emit_deny() {
  jq -n --arg reason "$1$gate_arm_note" '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: $reason
    }
  }'
  exit 0
}

# The gate's remaining checks live in three more siblings beside this file:
#   pr-merge-audit-check-binding.sh  which pull request the merge names, and its audit record
#   pr-merge-audit-check-bypass.sh   the pull-request record, both bypasses, the bypass stamp
#   pr-merge-audit-check-review.sh   the PR review a bypassed pull request owes
# A gate missing one would decide a merge without the check it holds, so each
# must exist and define its last function once sourced (bash 3.2 can stop part
# way through a file it cannot parse and carry on), or the gate denies.
_gate_sibling_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)" || _gate_sibling_directory=''
_gate_sibling_spans='
  binding:gate_deny_unclean_bypass_record
  bypass:gate_post_bypass_stamp
  review:gate_require_pr_review
'
for _gate_sibling_span in $_gate_sibling_spans; do
  _gate_sibling_file="${_gate_sibling_directory}/pr-merge-audit-check-${_gate_sibling_span%%:*}.sh"
  _gate_sibling_failure=''
  if [ -z "$_gate_sibling_directory" ] || [ ! -f "$_gate_sibling_file" ]; then
    _gate_sibling_failure='it is missing'
  else
    # shellcheck source=/dev/null
    . "$_gate_sibling_file"
    command -v "${_gate_sibling_span#*:}" >/dev/null 2>&1 || _gate_sibling_failure="it did not define ${_gate_sibling_span#*:}"
  fi
  [ -z "$_gate_sibling_failure" ] || gate_emit_deny "PR merge gate: cannot load the gate sibling '$_gate_sibling_file': $_gate_sibling_failure. It denies rather than decide a merge without the checks that file holds. Restore it (it ships with the framework) and retry."
done

# 1. Fork refusal, ahead of every read of the acting tree below. The pull
# request asked about is the one the merge names when it names a bare number,
# and otherwise the current branch's.
_fork_check_reference=''
if gaia_scan_gh_merge "$command_line"; then
  case "${GAIA_GH_MERGE_REFERENCE:-}" in
    '' | *[!0-9]*) ;;
    *) _fork_check_reference="$GAIA_GH_MERGE_REFERENCE" ;;
  esac
fi
if _fork_deny_reason=$(gaia_cross_repo_deny_reason "$_fork_check_reference" '' \
  'PR merge gate: ' \
  "PR merge gate: cannot tell whether pull request ${_fork_check_reference:-for the current branch}" \
  "so it denies rather than risk merging one. Check gh (\`gh auth status\`, the network) and retry." \
  "$gate_arm_note"); then
  jq -n --arg reason "$_fork_deny_reason" '{
    hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $reason}
  }'
  exit 0
fi

# Two roots. $root, the main checkout, is WHERE the records live: the driver
# writes them there from every worktree. $tree_root, the acting tree, is WHAT
# the bypasses classify. $sha is the acting tree's HEAD, which a bypass stamp
# may only mark when it is the pull request's recorded head.
sha=$(git rev-parse HEAD 2>/dev/null || true)
root="$(gaia_resolve_main_root 2>/dev/null)" || root=""
[ -n "$root" ] || root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
tree_root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"

# 2 and 3. The bypasses need a checkout to classify, a parsed roster and an
# answer from the member resolver; without all three they do not fire, and the
# record check decides.
if [ -n "$sha" ] && audit_scope_init "$tree_root" 2>/dev/null && gate_resolve_members; then
  if [ -z "$gate_members" ] && check_out_of_scope_pr; then
    gate_deny_unclean_bypass_record
    gate_require_pr_review
    # The bypass clears local HEAD only, so an --auto merge must be bound to it
    # exactly as the record path binds the audited head.
    resolve_pr_record
    # shellcheck disable=SC2154  # set in pr-merge-audit-check-bypass.sh
    gate_merge_flags_bind_head "$pr_record_number" "$sha" 'the head this bypass cleared'
    github_status_cleared || gate_post_bypass_stamp 'skipped: out of scope'
    exit 0
  fi
  if { [ -z "$gate_members" ] || [ "$gate_members" = code-audit-frontend ]; } && check_chore_deps_pr; then
    gate_deny_unclean_bypass_record
    gate_require_pr_review
    resolve_pr_record
    gate_merge_flags_bind_head "$pr_record_number" "$sha" 'the head this bypass cleared'
    gate_post_bypass_stamp 'skipped: chore(deps) manifest-only'
    exit 0
  fi
  # A bypass that qualified but did not bind says nothing about the pull
  # request the merge names, which may hold a clean record of its own (another
  # pull request merged from this checkout, or this one's moved head). The
  # record check decides first, in a subshell so its deny does not end the
  # hook: no output is its allow. A deny for a record that ended parked or
  # interrupted stands as it is, since pulling or respelling would not clear
  # it; any other deny is replaced by the more specific unbound or stale-head
  # one.
  # shellcheck disable=SC2154  # set in pr-merge-audit-check-bypass.sh
  if [ "$out_of_scope_unbound" -eq 1 ] || [ "$chore_deps_unbound" -eq 1 ] || [ "$bypass_head_unbound" -eq 1 ]; then
    _gate_record_decision_exit=0
    _gate_record_decision="$(gate_require_clean_record)" || _gate_record_decision_exit=$?
    if [ "$_gate_record_decision_exit" -eq 0 ] && [ -z "$_gate_record_decision" ]; then
      exit 0
    fi
    case "$_gate_record_decision" in
      *', not clean: '*) printf '%s\n' "$_gate_record_decision"; exit 0 ;;
    esac
    if [ "$out_of_scope_unbound" -eq 1 ]; then
      gate_deny_unbound_bypass 'every path it changes is outside audit scope'
    fi
    if [ "$chore_deps_unbound" -eq 1 ]; then
      gate_deny_unbound_bypass 'a chore(deps) pull request confined to dependency manifests'
    fi
    gate_deny_stale_head_bypass 'it is out of audit scope or a manifest-only chore(deps) bump'
  fi
fi

# 4. The record check: allows, or prints the deny and exits.
gate_require_clean_record
exit 0
