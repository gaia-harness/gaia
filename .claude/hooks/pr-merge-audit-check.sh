#!/bin/bash
# PreToolUse Bash hook: BLOCK `gh pr merge` until the audit driver has cleared
# the pull request's current head.
#
# The audit is one command, `gaia audit run --pr <n>` (wiki/concepts/Audit
# Driver.md). It ends by writing a verdict record for the head it audited,
# <main checkout>/.gaia/local/protected/audit/record-<head>.json, a path
# Claude's own tool writes cannot reach (block-audit-loop-write.sh), though a
# process Claude launches can still write one, naming any driver. This gate
# allows a merge of pull request <n> only when the record for <n>'s current
# head, as `gh pr view <n>` reports it, exists, parses, says `clean`, names <n>
# and that head, was written by the main checkout's own driver, and was audited
# from a merge base on <n>'s current base branch. Every read error denies. A push
# after the audit moves the head and so needs a new audit; an `--auto` merge
# must name the audited head with `--match-head-commit`
# (pr-merge-audit-check-binding.sh).
#
# Checked in this order, the first that decides wins. Ahead of all four, while
# the autonomy switch is live, may_merge not true denies every merge
# (pr-merge-audit-check-unattended.sh).
#
#   1. Fork refusal. A cross-repository pull request is denied outright, before
#      the checks below: once a fork head is checked out, the acting tree is the
#      fork's. This hook and the libraries it loads have already run by then.
#      When gh cannot say whether the pull request is a fork, the gate denies as
#      well (.claude/hooks/lib/cross-repo-refusal.sh).
#
#   2. Out-of-scope bypass: the label resolver
#      (.gaia/scripts/resolve-audit-members.sh) gives the diff no label, and
#      the gate's own fail-closed re-classification of the pull request's diff
#      agrees, by the merge base's .gaia/audit/path-classes.json and its copies
#      of the protected set and ENFORCEMENT_PATHS. Nothing to
#      audit, so no record is needed. An audited path under an out-of-scope
#      folder (a hook, a .gaia script) carries a label, so it never reaches
#      this bypass.
#
#   3. chore(deps) bypass: the diff's labels are none or exactly `app`, the
#      title matches `^chore\(deps(-dev)?\):` and the recorded file list is
#      confined to a dependency manifest (.gaia/scripts/chore-deps-skip.sh).
#      /update-deps runs the full quality gate before pushing.
#
#   A label resolver that cannot answer turns both bypasses off: an unknown
#   label set is not an empty one. The record check still decides.
#
#   Either bypass denies when the driver's record for local HEAD exists and is
#   not clean, when the pull request's review record is incomplete
#   (pr-merge-audit-check-review.sh), and when the merge's `--match-head-commit`
#   names a head other than local HEAD or it runs `--auto` without that flag,
#   before it posts any stamp. A clean record for local HEAD sends it to the
#   record check (4), with no review and no stamp.
#
#   4. The record check above. It also denies when the pull request's own copy
#      of .gaia/audit/path-classes.json does not read.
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
# the arm's own header already names as its known gap.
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
gaia_hook_payload_read_or_refuse "$input" pr-merge-audit-check.sh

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
  jq -n --arg reason "PR merge gate: cannot load the shared verb-arming decision (.claude/hooks/lib/verb-arming.sh must exist, be readable, and define gaia_verb_armed). This check runs before the gate knows whether the call is a gh pr merge, so it denies every Bash tool call. Restore .claude/hooks/lib/verb-arming.sh (it ships with the framework; a missing or corrupted checkout is the usual cause) and retry." '{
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
_gate_libraries="audit-scope.sh audit-scope-wiki.sh audit-scope-owners.sh audit-base-provenance.sh repo-scope.sh repo-scope-segment.sh repo-scope-scan.sh repo-scope-home.sh safe-read.sh cross-repo-refusal.sh audit-bypass-stamp.sh"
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

# Every gh call from here on, the sourced libraries' included, runs through
# this function; none reaches the shared runner's direct entry points. The
# harness lets a hook that times out pass its merge, so a hung call would fail
# this gate open. Both bounds are wall-clock ($SECONDS, from process start),
# not the shared runner's `sleep 0.1` tick count, which oversleeps under load.
# A call is cut just past _audit_github_deadline_seconds (at most 15 s), and no
# call starts after gate_gh_budget_seconds, so gh calls end by about 216 s,
# leaving the rest of the 240 s registered timeout for local work. A cut or
# unstarted call answers 124, which every caller reads as no answer.
gate_gh_budget_seconds=200
# shellcheck disable=SC2329  # invoked by name: every later `gh` call in this hook and its sourced files resolves here
gh() {
  local output_file error_file run_status
  if [ "$SECONDS" -ge "$gate_gh_budget_seconds" ]; then
    printf 'PR merge gate: gh not run: this hook has used its %ss time budget\n' "$gate_gh_budget_seconds" >&2
    return 124
  fi
  type -P gh >/dev/null 2>&1 || return 127
  output_file="$(mktemp "${TMPDIR:-/tmp}/pr-merge-gate-gh.XXXXXX")" || return 1
  error_file="$(mktemp "${TMPDIR:-/tmp}/pr-merge-gate-gh.XXXXXX")" || { rm -f "$output_file"; return 1; }
  # Job control in the subshell only gives gh its own process group (bash 3.2 too).
  (
    set -m
    local deadline started gh_pid
    deadline=$(_audit_github_deadline_seconds)
    started=$SECONDS
    GH_PROMPT_DISABLED=1 GIT_TERMINAL_PROMPT=0 command gh "$@" >"$output_file" 2>"$error_file" </dev/null &
    gh_pid=$!
    while kill -0 "$gh_pid" 2>/dev/null; do
      if [ $((SECONDS - started)) -gt "$deadline" ]; then
        kill -TERM -- "-$gh_pid" 2>/dev/null; sleep 0.2; kill -KILL -- "-$gh_pid" 2>/dev/null
        wait "$gh_pid" 2>/dev/null; exit 124
      fi
      sleep 0.1
    done
    wait "$gh_pid"
  ) 2>/dev/null
  run_status=$?
  cat "$output_file" 2>/dev/null
  cat "$error_file" >&2 2>/dev/null
  rm -f "$output_file" "$error_file"
  return "$run_status"
}

# gate_emit_deny <reason>: print the deny decision for <reason> and exit.
gate_scope_note=""
gate_emit_deny() {
  jq -n --arg reason "$1${gate_scope_note:-}$gate_arm_note" '{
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
  "so it denies rather than risk merging one. $(gate_gh_failure_hint) Retry." \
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

# 2 and 3. The bypasses need a checkout to classify, readable path classes and
# an answer from the label resolver; without all three they do not fire, and
# the record check decides.
# An unreadable classes file turns both bypasses off in silence, so its reason
# (a misspelled key, say) rides on whichever deny follows. The second init runs
# in a subshell only to read that message: the first one's state is what counts.
scope_ready=0
if [ -n "$sha" ]; then
  if audit_scope_init "$tree_root" 2>/dev/null; then
    scope_ready=1
  else
    gate_scope_note="$(audit_scope_init "$tree_root" 2>&1 >/dev/null | head -n 1)"
    [ -z "$gate_scope_note" ] || gate_scope_note="

The bypasses did not run: ${gate_scope_note}"
  fi
fi
if [ "$scope_ready" -eq 1 ] && gate_resolve_labels; then
  if [ -z "$gate_labels" ] && check_out_of_scope_pr; then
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
  if { [ -z "$gate_labels" ] || [ "$gate_labels" = app ]; } && check_chore_deps_pr; then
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
  # hook: no output is its allow. The unbound or stale-head deny replaces only
  # the no-record deny (its remedy, an audit, is not owed) and the unreadable-
  # target denies (the binding failure itself). Any other record deny (parked,
  # --auto naming no head, unfetched base) names its own fix, so it stands.
  # shellcheck disable=SC2154  # set in pr-merge-audit-check-bypass.sh
  if [ "$out_of_scope_unbound" -eq 1 ] || [ "$chore_deps_unbound" -eq 1 ] || [ "$bypass_head_unbound" -eq 1 ]; then
    _gate_record_decision_exit=0
    _gate_record_decision="$(gate_require_clean_record)" || _gate_record_decision_exit=$?
    if [ "$_gate_record_decision_exit" -eq 0 ] && [ -z "$_gate_record_decision" ]; then
      exit 0
    fi
    case "$_gate_record_decision" in
      *' has no audit record for its head '* \
        | *'cannot read the merge command well enough to tell which pull request it targets'* \
        | *'not a pull request number, and this gate checks a record only'*) ;;
      *) gate_relay_record_decision "$_gate_record_decision" "$_gate_record_decision_exit" ;;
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
