#!/usr/bin/env bash
# PreToolUse Bash/Monitor hook: deny a process kill chosen by name or pattern,
# which also reaches the processes of every other session, worktree and lane
# sharing the machine. Policy: .claude/rules/no-pattern-kill.md.
#
# Denied, when the word stands in command position:
#   - `pkill` and `killall`, whatever their options (`-P <pid>` included);
#   - `xargs` handing its input to `kill`, `pkill` or `killall`, the pipe form
#     of a pattern kill (`pgrep -f x | xargs kill`, `lsof -ti:5173 | xargs kill`);
#   - `kill` whose argument is a command substitution (`kill $(pgrep x)`,
#     `kill "$(lsof -ti:5173)"`, a backtick span).
# A plain `kill <pid>`, `kill "$pid"` or `kill %1` passes: a PID the agent
# started is legitimate, and whether it is its own is the rule's to settle.
#
# The command word is read the way bash resolves it: quote and backslash bytes
# dropped (`p""kill`, `p\kill`), a leading directory dropped (`/usr/bin/pkill`),
# and case ignored, since macOS volumes are case-insensitive by default.
#
# Honest limits, each failing toward allow:
#   - a command wrapper (`timeout 5 pkill`, `sudo`, `env`, `nohup`) hides the
#     word, as lib/git-segments.sh states for its own command-word reading;
#   - a command inside a quoted string handed to another shell (`bash -c
#     "pkill x"`) or inside a backtick span is not read as a command.
# One limit fails toward deny: a separator inside quoted text (`echo "a; pkill
# x"`) puts the word after it in command position. Deliver such text through a
# file. `kill $((n))` reads as a substitution and is denied the same way.
set -euo pipefail

payload=$(cat)
# jq-availability arm: refuse loudly rather than fail open when the interpreter
# this hook reads its payload with is absent. What that buys, and the contract
# the literal below satisfies, live in .claude/hooks/lib/jq-availability.sh.
_jq_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)" || _jq_library_directory=''
set +e
# shellcheck source=lib/jq-availability.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/jq-availability.sh" ] && . "$_jq_library_directory/jq-availability.sh" 2>/dev/null
set -e
if ! type gaia_require_jq >/dev/null 2>&1; then
  printf 'BLOCKED: block-pattern-kill.sh cannot load lib/jq-availability.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_require_jq 'the pattern-kill guard' "$payload" tool_input 'kill'

set +e
# shellcheck source=lib/hook-payload.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/hook-payload.sh" ] && . "$_jq_library_directory/hook-payload.sh" 2>/dev/null
set -e
if ! type gaia_hook_payload_read >/dev/null 2>&1; then
  printf 'BLOCKED: block-pattern-kill.sh cannot load lib/hook-payload.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_hook_payload_read "$payload" || exit 0

# Splice backslash-newline continuations, which bash removes before reading words.
command_line=${GAIA_HOOK_COMMAND//\\$'\n'/}

shopt -s nocasematch
# Fast path, forking nothing: every denied form spells `kill` once quote and
# backslash bytes are dropped, and this hook runs on every Bash call.
[[ "${command_line//[\\\"\']/}" == *kill* ]] || exit 0

set +e
# shellcheck source=lib/git-segments.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/git-segments.sh" ] && . "$_jq_library_directory/git-segments.sh" 2>/dev/null
set -e
if ! type gaia_segment_command_word >/dev/null 2>&1; then
  printf 'BLOCKED: block-pattern-kill.sh cannot load lib/git-segments.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi

deny() {
  jq -n --arg reason "$1" '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: $reason
    }
  }'
  exit 0
}

allowed_alternative="Kill only a process you started: kill <pid> with the PID you launched (\$! after a background start), or stop your own background task with the task-stop tool. Bound a run that may hang up front with a timeout instead of killing it afterwards. Rule: .claude/rules/no-pattern-kill.md."

# The bare word bash would run: quote and backslash bytes and any directory dropped.
resolved_word() {
  local word=${1//[\\\"\']/}
  printf '%s' "${word##*/}"
}

# Each `| & ; ( )` or newline starts a new command, so every line below begins
# at one. Cutting at `(` is also what exposes a command substitution: `kill
# $(pgrep x)` yields the segment `kill $`, whose trailing `$` is the opener.
while IFS= read -r segment; do
  stripped=$(gaia_segment_command_word "$segment")
  read -r first_word remaining_words <<<"$stripped" || true
  [ -n "${first_word:-}" ] || continue
  word=$(resolved_word "$first_word")
  case "$word" in
    pkill | killall)
      deny "Pattern kill denied: '$word' picks processes by name or command line, so it also stops other sessions' and worktrees' processes. $allowed_alternative"
      ;;
    xargs)
      xargs_arguments=()
      read -r -a xargs_arguments <<<"${remaining_words:-}" || true
      for argument in ${xargs_arguments[@]+"${xargs_arguments[@]}"}; do
        case "$(resolved_word "$argument")" in
          kill | pkill | killall)
            deny "Pattern kill denied: 'xargs $(resolved_word "$argument")' kills whatever PIDs its input lists, and a process listing or lsof names other sessions' processes too. $allowed_alternative"
            ;;
        esac
      done
      ;;
    kill)
      trimmed=${segment%"${segment##*[![:space:]]}"}
      if [[ "$trimmed" == *'$' || "$segment" == *'`'* ]]; then
        deny "Pattern kill denied: a kill whose PID comes from a command substitution (kill \$(pgrep ...), kill \$(lsof -ti:...)) picks processes by pattern, so it also stops other sessions' and worktrees' processes. $allowed_alternative"
      fi
      ;;
  esac
done < <(printf '%s\n' "$command_line" | tr '|&;()' '\n')

exit 0
