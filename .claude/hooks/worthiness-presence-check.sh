#!/usr/bin/env bash
# PreToolUse Bash hook: DENY `gh pr merge` when a test in scope the PR changed
# has no worthiness-ledger line matching its CURRENT content. This is the
# merge-time half of the worthiness audit: a fresh-context judge (the worthiness
# evaluator) judges each test in scope, and the worthiness step appends one
# ledger line per judged test
# (.gaia/scripts/audit-ledger/append-worthiness.mjs); this hook enforces at merge
# that such a line exists for the content being merged. It sits ALONGSIDE
# pr-merge-audit-check.sh: both gate `gh pr merge` and deny independently.
#
# WHAT THIS PROVES (and what it does NOT). The check is a LEDGER LOOKUP + a
# SIGNAL RECOMPUTE; it never re-runs tests and never re-runs the evaluator. A
# present, signal-matching ledger line proves only that the test-identity
# extractor RAN over the test's current content and a verdict was recorded
# against that exact content. It does NOT prove a human (or an LLM) applied
# judgement: a scripted rubber-stamp (run extract-test-signals.mjs, append a
# `keep` for every emitted signal) mints every matching line at near-zero cost
# and is the cost-minimizing path through this gate. The judgement guarantee
# rests on the human PR rollup, NOT on the mere presence of a line. The gate
# checks PRESENCE + signal match ONLY; it never reads the verdict
# at all (that keeps the verdict advisory).
#
# This gate does NOT re-check static test-honesty lint. That invariant is owned,
# once, by its own gate: lint at commit (eslint --max-warnings=0) and CI lint at
# PR. A file carrying a honesty-lint error cannot be committed or
# merged, so re-checking it here would double-gate an invariant another system
# already enforces ruthlessly. The worthiness gate owns presence; lint owns
# honesty.
#
# SCOPE. The gate scopes to the test files THIS PR changed (the diff against
# the merge base with the default branch), not the whole repo's tests. A changed
# test file is in scope when it matches the package descriptor's scope globs
# (`emergentTests` and `unitTests`, via .claude/hooks/lib/gaia-packages.sh,
# never a literal `app/` prefix) and the determinism classifier
# (.gaia/scripts/classifier/classify-determinism.mjs) labels it `strict`,
# `emergent` or `route`. A strict (deterministic) test is in scope
# too: the review judges it on honesty and worth. When ZERO tests in
# scope changed, the gate is a NO-OP and allows the merge. An unusable registry
# or descriptor DENIES: with no globs the gate would silently match nothing. An
# EXACT rename (R100: the content is byte-identical, so there is nothing new to
# judge) is skipped; any other change, including a rename that also edits the
# file, is in scope at its new path. When the main checkout's `gaia audit
# exempt` proves that the whole pull request changes only comments, docs or
# class names, no test is in scope: such a pull request runs no audit, so
# nothing would have judged its tests (.claude/hooks/lib/audit-exempt.sh). That
# proof runs from the merge base with the pull request's own base branch, and
# with the default branch when gh names none. The tests in scope are always
# taken from the default branch's merge base.
#
# COST/LATENCY. The recompute is O(test files in scope changed in the PR): each
# in-scope file is fed through the signal helper once. Wall-clock therefore
# scales with the in-scope test count; this axis is not made sub-linear.
#
# Fail-open vs fail-closed (threat model: wiki/concepts/Machinery Threat Model.md):
#   - git / node / the test-signals lib / the classifier or extractor script
#     unavailable -> exit 0
#     (allow). Sibling-hook posture; the gate enforces only where its tooling
#     answers. A missing jq refuses loudly (exit 2) through lib/jq-availability.sh
#     for a command that carries `gh`, and an unloadable jq-availability.sh or
#     hook-payload.sh, or a non-empty payload hook-payload.sh cannot read, also
#     exits 2.
#   - a changed in-scope test file the classifier or the signal helper cannot
#     parse (mid-edit syntax error) -> that file is skipped, never denied.
#     Fail-open.
#   - a classifier or signal helper that is present and cannot run (no
#     `typescript`, a crash, an unreadable file) -> deny, naming the cause.
#     Skipping could empty the scan and allow a merge nothing checked.
#   - no temporary file for the tests in scope, or a jq that cannot read one of
#     them -> exit 2.
#
# The signal covers the test's comment-free content, so a comment reword
# leaves it unchanged and a matching line still counts. Stale-signal lines (a
# line written before a later edit to what the test executes) carry the old
# signal and so never match the recomputed current signal -> rejected.
#
# See wiki/decisions/Worthiness Presence Gate.md for the full contract.

# -e is intentionally omitted: we must not abort before writing the deny JSON.
# All error-prone commands are individually guarded (|| true, 2>/dev/null).
set -uo pipefail

# A read that fails is not an empty payload, which the reader below lets through.
input=$(cat) || {
  printf 'BLOCKED: worthiness-presence-check.sh cannot read its input, so this call cannot be checked. Retry the call.\n' >&2
  exit 2
}

# jq-availability arm: refuse loudly rather than fail open when the interpreter
# this hook reads its payload with is absent. What that buys, and the contract
# the literal below satisfies, live in .claude/hooks/lib/jq-availability.sh.
# No errexit bracket around the source, unlike the armed hooks that run under
# `set -e`: this one deliberately does not, per the header above.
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
  printf 'BLOCKED: worthiness-presence-check.sh cannot load lib/jq-availability.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_require_jq 'the worthiness presence gate' "$input" tool_input 'gh'

# shellcheck source=lib/hook-payload.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/hook-payload.sh" ] && . "$_jq_library_directory/hook-payload.sh" 2>/dev/null
if ! type gaia_hook_payload_read >/dev/null 2>&1; then
  printf 'BLOCKED: worthiness-presence-check.sh cannot load lib/hook-payload.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_hook_payload_read_or_refuse "$input" worthiness-presence-check.sh

tool_name=$GAIA_HOOK_TOOL_NAME
[ "$tool_name" = "Bash" ] || exit 0

command=$GAIA_HOOK_COMMAND

# deny_with_reason <reason>: print the deny decision and exit. When jq cannot
# print it, exit 2 refuses the call: empty output with exit 0 is an allow.
deny_with_reason() {
  jq -n --arg r "$1" '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: $r
    }
  }' || {
    printf 'BLOCKED: %s\n' "$1" >&2
    exit 2
  }
  exit 0
}

# refuse_unchecked_tests <cause>: refuse the merge without starting jq, which
# may be the tool that failed. A test left out of the check would be allowed.
refuse_unchecked_tests() {
  printf 'BLOCKED: the worthiness presence gate %s, so this merge cannot be checked. Retry the merge.\n' "$1" >&2
  exit 2
}

# Arm the gate when this tool call carries a `gh pr merge`, through the shared
# arming decision (.claude/hooks/lib/verb-arming.sh): the same raw start/sep
# match this hook always paid, re-tested against a same-length view that masks
# a heredoc body proven to be data, plus the first-command tokenizer arm, which
# this hook lacked before, so a quoted verb (`gh pr "merge" <n>`) now arms it
# too. See that library's own header for the full three-pass contract; residual
# 1 still applies at this site: a quoted string carrying a separator before the
# verb still arms the hook, fail-closed, with no safe narrowing.
#
# Loaded from this hook's OWN on-disk location, never cwd: the bats suites run
# this hook by absolute path from a sandbox cwd with no .claude/, so a
# cwd-relative source would miss the lib and flip the arming answer.
#
# This runs BEFORE arming, ahead of even knowing whether the tool call is a
# merge, so an unloadable library denies every Bash tool call rather than
# merge attempts alone.
_hook_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)"
_verb_arming_ok=0
if [ -n "$_hook_library_directory" ] && [ -f "$_hook_library_directory/verb-arming.sh" ]; then
  # shellcheck source=/dev/null
  if . "$_hook_library_directory/verb-arming.sh" && type gaia_verb_armed >/dev/null 2>&1; then
    _verb_arming_ok=1
  fi
fi
if [ "$_verb_arming_ok" -ne 1 ]; then
  deny_with_reason "Worthiness presence gate: cannot load the shared verb-arming decision (.claude/hooks/lib/verb-arming.sh must exist, be readable, and define gaia_verb_armed). This check runs before the gate knows whether the tool call is a gh pr merge at all, so it denies every Bash tool call rather than merge attempts alone. Restore .claude/hooks/lib/verb-arming.sh (it ships with the framework; a missing or corrupted checkout is the usual cause) and retry."
fi

gate_verb_fragment='gh[[:space:]]+pr[[:space:]]+merge([[:space:]]|$)'
if gaia_verb_armed "$gate_verb_fragment" 'gh pr merge' "$command"; then
  : # armed
else
  exit 0
fi

# Repo-scope: a `gh pr merge` aimed at a different repo (`-R owner/other`, or
# `cd ../other && gh pr merge`) has no bearing on this repo's worthiness ledger,
# so allow it. Fail-closed (enforce) on any ambiguity.
#
# Every library below is rooted at this file's own directory, reusing the value
# resolved for the verb-arming load above, and never at the process working
# directory. A bare `.claude/hooks/lib/...` test is false from anywhere under
# the repository root, and the fail-open degrades that follow each load are
# written for a BROKEN library: they cannot tell that case from a moved working
# directory, so a bare test would let one `cd` disarm this merge gate silently.
[ -n "$_hook_library_directory" ] && [ -f "$_hook_library_directory/repo-scope.sh" ] && . "$_hook_library_directory/repo-scope.sh"
if type command_targets_foreign_repo >/dev/null 2>&1 \
   && command_targets_foreign_repo "$command"; then
  exit 0
fi

# Shared test-signals lib: the signal-helper wrapper and repo-relative
# normalization. The worthiness ledger writer uses the SAME helper, so signals
# byte-match. Without it we cannot recompute identity, so fail-open.
[ -n "$_hook_library_directory" ] && [ -f "$_hook_library_directory/test-signals.sh" ] && . "$_hook_library_directory/test-signals.sh"
type test_signals_repo_relative_path >/dev/null 2>&1 || exit 0
type test_signals_signals >/dev/null 2>&1 || exit 0
type test_signals_signal_script >/dev/null 2>&1 || exit 0

# Shared worthiness-ledger lib: the one definition of where a tree's
# worthiness verdicts live, also called by the ledger writer
# (.gaia/scripts/audit-ledger/append-worthiness.mjs) so the two never hand-
# build the path independently. Without it we cannot locate the ledger, so
# fail-open.
[ -n "$_hook_library_directory" ] && [ -f "$_hook_library_directory/worthiness-ledger.sh" ] && . "$_hook_library_directory/worthiness-ledger.sh"
type worthiness_ledger_path >/dev/null 2>&1 || exit 0

command -v git >/dev/null 2>&1 || exit 0
command -v node >/dev/null 2>&1 || exit 0

# This hook only enforces where git answers (a real work tree at pwd).
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0

# Script-rooted for the reason the library loads above are: the absence test on
# the next line is an outright `exit 0`, so a cwd below the repository root
# would retire this whole gate rather than report anything.
_gaia_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd)" || exit 0
classifier_script="$_gaia_root/.gaia/scripts/classifier/classify-determinism.mjs"
[ -f "$classifier_script" ] || exit 0

# The shared main-root resolver, sourced from this hook's own checkout via
# BASH_SOURCE (never process cwd): the worthiness ledger is per-tree state,
# so its root is the ACTING tree, not wherever this hook process happens to
# sit. Derived from the root resolved just above rather than resolving it a
# second time, so the two cannot answer differently.
gaia_scripts="$_gaia_root/.gaia/scripts"
# shellcheck source=/dev/null
source "$gaia_scripts/main-root-lib.sh" 2>/dev/null || exit 0

# The acting agent's working directory: the payload cwd when it is absolute
# and resolves to a checkout, this hook's process cwd otherwise. "Resolves to
# a checkout" is the resolver's own question, so it is asked by calling it
# rather than by a raw git call this hook writes itself. Payload cwd is
# measured, not contracted, and only established on PreToolUse, so the
# fallback is mandatory.
payload_cwd=$GAIA_HOOK_CWD
source_cwd="$PWD"
if [[ "$payload_cwd" == /* ]] && gaia_resolve_tree_root "$payload_cwd" >/dev/null 2>&1; then
  source_cwd="$payload_cwd"
fi
# The command's own target outranks both. A home verdict covers this
# REPOSITORY, and every linked worktree of it is this repository, so a leading
# `cd <worktree> &&` ahead of the merge means the merge acts on a checkout that
# is not this hook's, while the payload cwd is only where the agent was
# standing. The merge-base diff and the per-tree ledger below both belong to
# that checkout. The repo-scope verdict publishes the `cd` target only once it
# resolved as this repository, so an unresolvable one never reaches here.
if [ -n "${GAIA_REPO_SCOPE_LEAD_CD:-}" ] \
   && gaia_resolve_tree_root "$GAIA_REPO_SCOPE_LEAD_CD" >/dev/null 2>&1; then
  source_cwd="$GAIA_REPO_SCOPE_LEAD_CD"
fi
tree_root="$(gaia_resolve_tree_root "$source_cwd" 2>/dev/null)" || exit 0

# Worthiness ledger location (per tree), anchored on and
# keyed to this tree's root via the shared resolver. A missing ledger means
# zero matches, which denies for the clean case below.
ledger="$(worthiness_ledger_path "$tree_root")" || exit 0

# The package descriptor decides which changed paths are tests in scope.
# Loaded from the ACTING tree (its registry and descriptor are the ones under
# test) through the library rooted at this hook's own location. A missing
# library or an unusable registry denies: an empty glob would let every
# test through unjudged.
[ -n "$_hook_library_directory" ] && [ -f "$_hook_library_directory/gaia-packages.sh" ] && . "$_hook_library_directory/gaia-packages.sh"
if ! type gaia_packages_load >/dev/null 2>&1; then
  deny_with_reason "Worthiness presence gate: cannot load .claude/hooks/lib/gaia-packages.sh, so the test globs are unknown and this merge cannot be checked. Next step: restore .claude/hooks/lib/gaia-packages.sh from the GAIA release and retry."
fi
packages_status=0
gaia_packages_load "$tree_root" || packages_status=$?
if [ "$packages_status" -ne 0 ]; then
  deny_with_reason "$GAIA_PACKAGES_ERROR"
fi

# ---------------------------------------------------------------------------
# Resolve the PR base in the ACTING tree: the branch being merged is that
# checkout's HEAD, so a base resolved anywhere else scopes the diff to another
# branch's changes. The shared resolver owns the default-branch ladder, so this
# gate and the audit merge gate scope the same changed set on the same head; a
# private copy here would agree only until the next edit to the resolver.
# Every trust level is taken as is: this gate's posture is fail-open, and an
# unresolvable base or an empty diff means nothing in scope for it.
# ---------------------------------------------------------------------------
[ -n "$_hook_library_directory" ] && [ -f "$_hook_library_directory/audit-base-provenance.sh" ] && . "$_hook_library_directory/audit-base-provenance.sh"
type audit_resolve_base_provenance >/dev/null 2>&1 || exit 0
prov="$(audit_resolve_base_provenance "$tree_root" default-branch)" || prov=""
IFS=$'\t' read -r _ _ base <<< "$prov" || true
[ -n "$base" ] || exit 0

# Ahead of the selection, whose walk can itself deny. Without the library, or
# without a proof, the tests are checked as usual.
[ -n "$_hook_library_directory" ] && [ -f "$_hook_library_directory/audit-exempt.sh" ] && . "$_hook_library_directory/audit-exempt.sh"
if type audit_change_is_exempt >/dev/null 2>&1; then
  # The pull request's own base, as the merge gate takes it, so a stacked pull
  # request gets one answer. When gh names none, the default branch's base.
  exempt_base="$base"
  if pr_base_branch="$(audit_github_pr_base_branch "$tree_root" 2>/dev/null)"; then
    prov="$(audit_resolve_base_provenance "$tree_root" pr-record "" "$pr_base_branch")" || prov=""
    IFS=$'\t' read -r _ _ exempt_base <<< "$prov" || true
  fi
  if audit_change_is_exempt "$tree_root" "$exempt_base" "$(git -C "$tree_root" rev-parse HEAD 2>/dev/null)"; then
    exit 0
  fi
fi

# The selection (which changed files are tests in scope, which tests they hold,
# which refusals deny) lives in lib/worthiness-selection.sh, shared with the
# worthiness step so the two judge the same set. The walk writes to a file and
# runs in this shell: a pipe or command substitution would lose its status and
# the refusal reason, and a lost refusal reads as an allowed merge.
if ! [ -n "$_hook_library_directory" ] || ! [ -f "$_hook_library_directory/worthiness-selection.sh" ]; then
  deny_with_reason "Worthiness presence gate: cannot load .claude/hooks/lib/worthiness-selection.sh, so the tests in scope are unknown and this merge cannot be checked. Next step: restore .claude/hooks/lib/worthiness-selection.sh from the GAIA release and retry."
fi
# shellcheck source=lib/worthiness-selection.sh
. "$_hook_library_directory/worthiness-selection.sh"
# shellcheck disable=SC2034
WORTHINESS_SELECTION_CLASSIFIER="$classifier_script"
# shellcheck disable=SC2034
WORTHINESS_SELECTION_ERE="$(worthiness_selection_scope_ere)"

records_file=$(mktemp "${TMPDIR:-/tmp}/worthiness-records-XXXXXX") \
  || refuse_unchecked_tests 'cannot create a temporary file for the tests in scope'
walk_status=0
worthiness_selection_walk "$tree_root" "$base" >"$records_file" || walk_status=$?
if [ "$walk_status" -ne 0 ]; then
  rm -f "$records_file"
  deny_with_reason "$WORTHINESS_SELECTION_ERROR"
fi

# Collect missing-line offenders as "file\tfullName" lines.
offenders=""
unreadable_test_path=""

while IFS=$'\t' read -r relative_path line; do
  [ -n "$line" ] || continue
  if ! full=$(printf '%s' "$line" | jq -r '.fullName // empty' 2>/dev/null) \
     || ! signal=$(printf '%s' "$line" | jq -r '.signal // empty' 2>/dev/null); then
    unreadable_test_path="$relative_path"
    break
  fi
  [ -n "$full" ] && [ -n "$signal" ] || continue

  # Require >=1 ledger line with schema 1, this file, this fullName, and this
  # CURRENT signal. A matching line at a stale signal (the test's executed
  # content was edited after its verdict; a comment reword does not change the
  # signal) does not count -> stale-signal rejection. A missing ledger file
  # means zero matches -> deny. Presence is the whole decision; the
  # verdict stays advisory and is never read here.
  matched=""
  if [ -f "$ledger" ]; then
    matched=$(jq -r --arg test_file_path "$relative_path" --arg test_full_name "$full" --arg test_signal "$signal" '
      select((.schema // 0) == 1
        and (.file // "") == $test_file_path
        and (.fullName // "") == $test_full_name
        and (.signal // "") == $test_signal)
      | "1"' "$ledger" 2>/dev/null \
      | head -1 || true)
  fi

  if [ -z "$matched" ]; then
    offenders="${offenders}${relative_path}	${full}
"
  fi
done <"$records_file"
rm -f "$records_file"
[ -z "$unreadable_test_path" ] \
  || refuse_unchecked_tests "cannot read the name or signal of a test in $unreadable_test_path"

# ---------------------------------------------------------------------------
# Decision: allow when no offenders; otherwise deny.
# ---------------------------------------------------------------------------
if [ -z "$offenders" ]; then
  exit 0
fi

reason="Worthiness presence gate: a test this PR changed has no matching worthiness-ledger line at its current content."

if [ -n "$offenders" ]; then
  missing_list=$(printf '%s' "$offenders" \
    | while IFS=$'\t' read -r offender_file offender_full_name; do
        [ -n "$offender_file" ] || continue
        printf '  \xe2\x80\xa2 %s \xe2\x80\xba %s\n' "$offender_file" "$offender_full_name"
      done)
  reason="${reason}

No worthiness-ledger line matches the current signal for:

${missing_list}

These tests changed in this PR, but no worthiness verdict was recorded for their current content. The line proves only that the test-identity extractor ran over the current bytes, not that judgement was applied; the human PR rollup carries that. The signal covers the test's comment-free content, so rewording a comment leaves the line intact, but a change to what the test executes invalidates the line (the signal changes), so a fresh verdict must be recorded for the current body."
fi

reason="${reason}

To unblock:
  1. Run the worthiness evaluator on the tests listed above, as .claude/skills/gaia/references/worthiness-step.md says, and record each verdict. Recording needs no commit.
  2. Report each fix and delete verdict to the user. Never change the test on this pull request for it: that would cost another audit.
  3. Retry gh pr merge.

See wiki/decisions/Worthiness Presence Gate.md for the full contract."

deny_with_reason "$reason"
