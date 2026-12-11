#!/usr/bin/env bash
# PreToolUse Bash hook: deny `git commit` / `git push` that carry a hook
# bypass, so GAIA's commit-time deterministic floor (typecheck / lint / test,
# run by the pre-commit hook, .githooks/pre-commit) cannot be silently skipped.
#
# "Enforced, not advisory" applies to GAIA's own gate: a floor the agent can
# opt out of is advisory. This closes the commit/push layer. The apex merge
# gate (pr-merge-audit-check.sh) already holds and is untouched.
#
# Bypass tokens denied (on commit OR push, unless noted):
#   --no-verify                     skips client-side hooks
#   -n                              COMMIT ONLY (= --no-verify). On `push`, -n
#                                   means --dry-run and is harmless, never block it.
#   -c core.hooksPath=<path>        redirects hooks to a path with no floor
#   --config-env core.hooksPath=<v> the same, from an environment variable
#
# Command-position anchoring: a token is only a bypass when it belongs to a
# real `git commit` / `git push` INVOCATION, i.e. `git` is the command word of
# a pipeline segment (start of command, after a `| & ; ( )` separator, or after
# an env-var prefix like `GIT_AUTHOR_DATE=...`). Command TEXT that merely mentions the words
# (a grep pattern, an echo string, a path, an argument to another program such
# as `grep -n -e git commit file`) is not an invocation and never fires. Without
# this anchor the matcher fired on free-floating substrings: any command whose
# text contained `commit` plus a `-n` flag tripped, even when `git` was not the
# program being run.
#
# No carve-out is needed for a GAIA script that passes --no-verify inside
# itself: this guard reads only the command the agent typed, never what an
# invoked script runs, so it never sees the flag. Do not "fix" the missing
# carve-out, there is no bug.
#
# Residual fail-closed edge: a bypass token written literally INSIDE a commit
# message (e.g. `git commit -m "use --no-verify"`) still over-blocks. That is
# the safe direction; rephrase the message. The unambiguous tokens
# (--no-verify, core.hooksPath=) also get a whole-command
# fail-closed safety net so segment-splitting on a shell metacharacter inside a
# message can never let a real bypass slip. Policy: wiki/decisions/Quality Gate.md
set -euo pipefail

payload=''
IFS= read -r -d '' payload || :
# jq-availability arm: refuse loudly rather than fail open when the interpreter
# this hook reads its payload with is absent. What that buys, and the contract
# the literals below satisfy, live in .claude/hooks/lib/jq-availability.sh.
_jq_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)" || _jq_library_directory=''
set +e
# shellcheck source=lib/jq-availability.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/jq-availability.sh" ] && . "$_jq_library_directory/jq-availability.sh" 2>/dev/null
set -e
if ! type gaia_require_jq >/dev/null 2>&1; then
  printf 'BLOCKED: block-no-verify.sh cannot load lib/jq-availability.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_require_jq 'the commit-floor bypass guard' "$payload" tool_input 'git'

set +e
# shellcheck source=lib/hook-payload.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/hook-payload.sh" ] && . "$_jq_library_directory/hook-payload.sh" 2>/dev/null
set -e
if ! type gaia_hook_payload_read >/dev/null 2>&1; then
  printf 'BLOCKED: block-no-verify.sh cannot load lib/hook-payload.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_hook_payload_read_or_refuse "$payload" block-no-verify.sh

command_line=$GAIA_HOOK_COMMAND

# Only act on git commands, short-circuit everything else. (Fast path only;
# correctness comes from the command-position scan below.)
[[ "$command_line" =~ (^|[[:space:]&;|()])git([[:space:]]|$) ]] || exit 0

# Segment helpers shared with the other git deny guard, loaded after the fast
# path so a non-git call never pays for them. Same errexit bracket and
# fail-closed degrade as the jq-availability load above.
set +e
# shellcheck source=lib/git-segments.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/git-segments.sh" ] && . "$_jq_library_directory/git-segments.sh" 2>/dev/null
set -e
if ! type gaia_collapsed_substitutions >/dev/null 2>&1 || ! type gaia_segment_command_word_set >/dev/null 2>&1; then
  printf 'BLOCKED: block-no-verify.sh cannot load lib/git-segments.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi

# The destructive-git guard's word parser reads a `-c` or `--config-env` value
# the way git receives it (quotes removed, `=`-joined or separate), and the
# config-key classifier is the one list of what core.hooksPath and its siblings
# are. This hook's own deny, defined below, replaces the parser's.
set +e
# shellcheck source=lib/main-git-guard-parse.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/main-git-guard-parse.sh" ] && . "$_jq_library_directory/main-git-guard-parse.sh" 2>/dev/null
# shellcheck source=lib/git-command-config.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/git-command-config.sh" ] && . "$_jq_library_directory/git-command-config.sh" 2>/dev/null
set -e
for _required in parse_git_globals:main-git-guard-parse gaia_git_config_key_class_set:git-command-config; do
  if ! type "${_required%%:*}" >/dev/null 2>&1; then
    printf 'BLOCKED: block-no-verify.sh cannot load lib/%s.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' "${_required#*:}" >&2
    exit 2
  fi
done

# Repo-scope: this repo's commit-floor policy governs this repo only. A git
# command aimed at a different repo (e.g. `git -C ../other commit --no-verify`)
# is out of scope, allow it. Fail-closed: any ambiguity falls through and the
# policy still enforces. Mirrors block-main-destructive-git.sh.
#
# Bracketed in `set +e` because errexit is armed above. An unparseable copy (an
# unresolved merge conflict, a truncated write) would otherwise abandon the shell
# before the `type` check below can degrade, and that exit is 2 -- the deny code --
# refusing every matching call including the edit that would repair the library.
# Suspending errexit for the one command lets the `type` check do the degrading, at
# no fork and at any source depth. `bash -n` cannot: it does not recurse.
#
# Rooted at this file's own on-disk location, never at the process working
# directory: a bare test is false from anywhere below the repository root, and
# the `type` degrade below reads that as a missing library. Resolved through the
# ancestor rather than a lib child, for the reason
# block-main-destructive-git.sh states at the same load: the ancestor cannot
# fail, so no degrade branch is owed, and a missing carve-out here is a silent
# fail-open rather than a deny.
_hook_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd)" || _hook_root=''
_repo_scope_library="$_hook_root/.claude/hooks/lib/repo-scope.sh"
set +e
# shellcheck source=/dev/null
[ -n "$_hook_root" ] && [ -f "$_repo_scope_library" ] && . "$_repo_scope_library" 2>/dev/null
set -e
if type command_targets_foreign_repo >/dev/null 2>&1 \
   && command_targets_foreign_repo "$command_line"; then
  exit 0
fi

deny() {
  jq -n --arg reason "$1" '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: $reason
    }
  }' || { printf 'BLOCKED: %s\n' "$1" >&2; exit 2; }
  exit 0
}

floor_message() {
  local message="Hook bypass on 'git $sub' is forbidden ($1). The Quality Gate floor (typecheck/lint/test) runs via the pre-commit hook (.githooks/pre-commit), fix the failures, don't skip the gate. See wiki/decisions/Quality Gate.md."
  # The over-block workaround applies to commit only: push carries no -m text
  # a bypass token could be merely mentioned inside.
  if [ "$sub" = "commit" ]; then
    message="$message If this token appears only inside your commit message text, not as a real flag, that is this hook's documented over-block: rephrase the message, the gate was not bypassed. A shell reserved word inside that quoted text ('then', 'do', 'if', an open brace) can put the words after it in command position for this check, so quoted prose describing a bypass reaches the over-block more readily than the flag alone would."
  fi
  echo "$message"
}

# Walk each command-position segment. Separators (`| & ; ( )`, newlines) split
# the command into segments, so every segment begins at a command word; leading
# env-var assignments and shell reserved words are stripped to expose it. A segment
# acts only when its command word is `git` and it carries a `commit` / `push`
# subcommand token, so a `-n` that belongs to a different program on the same
# command line (the `git commit && grep -n …` case) never trips the commit
# branch.
saw_commit=0
saw_push=0
if ! collapsed=$(gaia_collapsed_substitutions "$command_line"); then
  printf 'BLOCKED: block-no-verify.sh cannot collapse the command substitutions (the sed in lib/git-segments.sh failed), so this call cannot be checked. Retry the call; if it is refused again, stop and report it.\n' >&2
  exit 2
fi
# Split in the shell: a here-string, a pipe or a process substitution that
# cannot be created hands the loop nothing, which would allow the command.
# `set -f` stops the split from expanding globs.
set -f
IFS=$'|&;()\n'
# shellcheck disable=SC2206 # split at the separators on purpose
segments=($command_line $collapsed)
unset IFS
set +f
for segment in ${segments[@]+"${segments[@]}"}; do
  # Command word = the first token past the prefixes lib/git-segments.sh strips.
  gaia_segment_command_word_set "$segment"
  segment_command=$GAIA_SEGMENT_COMMAND_WORD
  [[ "$segment_command" =~ ^git([[:space:]]|$) ]] || continue

  is_commit=0
  is_push=0
  [[ "$segment" =~ (^|[[:space:]])commit([[:space:]]|$) ]] && is_commit=1
  [[ "$segment" =~ (^|[[:space:]])push([[:space:]]|$) ]] && is_push=1
  [[ "$is_commit" -eq 1 || "$is_push" -eq 1 ]] || continue

  [[ "$is_commit" -eq 1 ]] && saw_commit=1
  [[ "$is_push" -eq 1 ]] && saw_push=1

  sub="commit"
  [[ "$is_commit" -eq 1 ]] || sub="push"

  # All bypass checks are scoped to THIS git segment.

  # --no-verify, both commit and push.
  if [[ "$segment" =~ (^|[[:space:]])--no-verify([[:space:]]|=|$) ]]; then
    deny "$(floor_message '--no-verify')"
  fi

  # -c or --config-env core.hooksPath override, both, read from the parsed
  # globals so a quoted (`-c 'core.hooksPath=x'`) or `--config-env` spelling
  # cannot slip past a text match.
  parse_git_globals "$segment"
  # shellcheck disable=SC2154  # both arrays are set by parse_git_globals
  for config_setting in ${git_config_settings[@]+"${git_config_settings[@]}"} \
                        ${git_config_environment_settings[@]+"${git_config_environment_settings[@]}"}; do
    gaia_git_config_key_class_set "${config_setting%%=*}"
    if [ "$GAIA_GIT_CONFIG_KEY_CLASS" = hookspath ]; then
      deny "$(floor_message '-c core.hooksPath override')"
    fi
  done

  # -n short flag = --no-verify, COMMIT ONLY. `git push -n` is --dry-run and
  # must pass. Matches a single-dash short-flag bundle containing n (-n, -nm,
  # -anm), never the long --no-verify (handled above) or --dry-run. Scoped to
  # the git segment so a `-n` on another program (grep/head/sort/tail) is inert.
  if [[ "$is_commit" -eq 1 ]] \
     && [[ "$segment" =~ (^|[[:space:]])-[a-zA-Z]*n[a-zA-Z]*([[:space:]]|$) ]]; then
    deny "$(floor_message '-n (= --no-verify)')"
  fi
done

# Fail-closed safety net for the UNAMBIGUOUS tokens. Segment-splitting on a
# `| & ; ( )` that is actually inside a quoted commit message could orphan a
# trailing bypass flag from its `git` segment (e.g. `git commit -m "a|b"
# --no-verify`). These tokens are specific enough that a whole-command
# match, given a confirmed command-position commit/push above, is a real bypass
#, re-assert it. (`-n` is deliberately excluded: it is too common in other
# programs to test whole-command without re-introducing false positives.)
if [[ "$saw_commit" -eq 1 || "$saw_push" -eq 1 ]]; then
  sub="commit"
  [[ "$saw_commit" -eq 1 ]] || sub="push"
  if [[ "$command_line" =~ (^|[[:space:]])--no-verify([[:space:]]|=|$) ]]; then
    deny "$(floor_message '--no-verify')"
  fi
  # Matched in bash: a grep that fails reads as no match.
  hooks_path_pattern='-c[[:space:]]+core\.hookspath='
  shopt -s nocasematch
  if [[ "$command_line" =~ $hooks_path_pattern ]]; then
    deny "$(floor_message '-c core.hooksPath override')"
  fi
  shopt -u nocasematch
fi

exit 0
