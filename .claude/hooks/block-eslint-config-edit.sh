#!/usr/bin/env bash
# PreToolUse Edit|Write|MultiEdit hook: guard eslint.config.{js,cjs,mjs,ts}
# at any path. The path gate matches on the filename, case-insensitively, so it
# works wherever the config lives (apps/web/eslint.config.mjs in GAIA).
#
# The guard is a filename match, and what a match buys is a QUESTION rather than
# a verdict: every edit to the file prompts the operator, whatever the edit does.
# Judging what an edit changes instead of which file it touches does not separate
# the legitimate case from the silencing one, because the two are the same shape.
# Adding a bare `...lint.<group>` preset spread is the migration GAIA's own
# CHANGELOG tells adopters to make, and it is also how a rule gets turned off: a
# later config object overrides an earlier one, and the groups in
# `@gaia-harness/lint` overlap heavily rather than partitioning the rule space.
# Adding `...lint.reactRouter` after `...lint.base` turns `no-empty-pattern` off;
# adding `...lint.storybook` after `...lint.react` turns
# `react-hooks/rules-of-hooks` off.
#
# Which of those an adopter wants is a fact about their intent, and no hook reads
# intent. Asking is what follows from that: the separating property is held by
# the operator, so the call goes to the party that holds it rather than being
# guessed here or refused outright.
#
# Comparing the resolved configs before and after the edit does not rescue a
# verdict. It reproduces the same conflict one layer down, because the sanctioned
# reactRouter migration is itself a severity drop: it takes `no-empty-pattern`
# from error to off on a route file, so a rule that denies any drop denies the
# migration. The answer also depends on which files are sampled, since the groups
# are glob-scoped; reaching it means executing the very config being judged; and
# its slow path is worse than its answer, because a PreToolUse hook past its
# deadline is cancelled with no decision at all and the write then proceeds
# uninspected. A guard whose slow path allows what it matched is worse than a
# guard that asks.
#
# What the guard owes in exchange for asking on the filename alone is a reason
# that says so. It admits the prompt is on the filename alone, names the edit
# that is legitimate, and points at the source file for the common case. A reason
# implying every edit here is a lint error being silenced is the defect this one
# exists not to repeat: it is wrong about the sanctioned migration, and it leaves
# whoever reads it with no way to tell the two cases apart either.
#
# The decision is JSON on stdout and the hook exits 0 with it; `ask` puts the
# call to the operator, and the reason string is what they read.
#
# One consequence of asking rather than refusing, recorded because the mechanism
# implies it and nothing here establishes otherwise. A refusal needs no prompt,
# while an `ask` does, so a session running with no human at the prompt (`claude
# -p --permission-mode bypassPermissions`, the shape GAIA's own maintainer smoke
# tests run) may resolve the ask to allow. Whether it does is the permission
# engine's behaviour rather than this hook's, it is not executed anywhere here,
# and the published hook reference does not document the interaction, so this is
# an open property of the mechanism rather than a settled behaviour in either
# direction. What is settled is the bound rather than the outcome: an ask is at
# best no stronger than a refusal, and an unattended session is also where nobody
# is reading the reason string above.
#
# Beyond an ordinary path-gate miss, one further case exits 0 silently and it is
# not an exemption: a payload with no file_path says nothing about whether the
# call even targets a config, so the path gate cannot fire on it. Every payload
# that does name a config asks. A payload lib/hook-payload.sh cannot read is
# refused.
set -euo pipefail

payload=''
IFS= read -r -d '' payload || :
# jq-availability arm: refuse loudly rather than fail open when the interpreter
# this hook reads its payload with is absent. This matcher cannot reach the jq
# install itself, so the refusal is unconditional within it and the call below
# passes no binding literal; the contract lives in
# .claude/hooks/lib/jq-availability.sh.
_jq_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)" || _jq_library_directory=''
set +e
# shellcheck source=lib/jq-availability.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/jq-availability.sh" ] && . "$_jq_library_directory/jq-availability.sh" 2>/dev/null
set -e
if ! type gaia_require_jq >/dev/null 2>&1; then
  printf 'BLOCKED: block-eslint-config-edit.sh cannot load lib/jq-availability.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_require_jq 'the ESLint flat-config guard' "$payload" tool_input

set +e
# shellcheck source=lib/hook-payload.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/hook-payload.sh" ] && . "$_jq_library_directory/hook-payload.sh" 2>/dev/null
set -e
if ! type gaia_hook_payload_read >/dev/null 2>&1; then
  printf 'BLOCKED: block-eslint-config-edit.sh cannot load lib/hook-payload.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_hook_payload_read_or_refuse "$payload" block-eslint-config-edit.sh
file_path=$GAIA_HOOK_FILE_PATH

# Matched in bash, never through grep: a pipe can SIGPIPE its writer on a long
# payload value and a here-string can fail to create its temp file, and either
# reads as no match, which is an unprompted allow. A newline bounds a match on
# either side, so a name ending a line of a multi-line value still asks.
# Case-insensitive, because the default macOS filesystem is, so
# `ESLint.config.MJS` names the same file.
eslint_config_pattern=$'(^|[/\n])eslint\\.config\\.(js|cjs|mjs|ts)($|\n)'
shopt -s nocasematch
[[ "$file_path" =~ $eslint_config_pattern ]] || exit 0
shopt -u nocasematch

jq -n --arg reason "CONFIRM: this hook asks on the filename alone, whatever the edit does, because no automatic test tells a lint error being silenced here apart from a legitimate config change. Most edits here are the first kind: fix the ESLint error in the source file where it occurs, not in this file. Some are not, and adding a '...lint.<group>' preset spread is one, including the '...lint.reactRouter' migration GAIA's CHANGELOG tells adopters to make. Approve only if you meant this edit; otherwise deny it, and do not disable this hook to get past it." '{
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "ask",
    permissionDecisionReason: $reason
  }
}' || {
  # A jq that cannot print leaves no decision, and a hook that exits with any
  # other status lets the edit through unprompted; exit 2 blocks it.
  printf 'BLOCKED: block-eslint-config-edit.sh could not print its confirmation for %s. Retry the call; if it is refused again, stop and report it.\n' "$file_path" >&2
  exit 2
}
exit 0
