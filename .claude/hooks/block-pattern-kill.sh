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
#     `kill "$(lsof -ti:5173)"`, a backtick span);
#   - `kill` whose operand is `-1` or `0` (`kill -9 -1`, `kill -s KILL -1`,
#     `kill -KILL -- -1`, `kill 0`): every process the user owns (-1) or the
#     caller's process group (0).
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
#   - a PID reached through indirection is not read: `pid=$(pgrep x); kill
#     $pid`, `for p in $(pgrep x); do kill $p; done` and `pgrep x | while read
#     p; do kill $p; done` pass, since the hook sees only a `kill` of a name it
#     cannot trace;
#   - a command word spelled `$'pkill'`, or behind a `2>&1` redirection (the
#     walk cuts at its `&`), is not read as a command;
#   - a command inside a quoted string handed to another shell (`bash -c
#     "pkill x"`) or inside a backtick span is not read as a command;
#   - a `<<` inside quoted text (`echo "<<EOF"`, `printf "<<%h>>"`) opens a
#     phantom heredoc that hides the lines after it up to a line equal to the
#     word, which for most words is every later line;
#   - a heredoc delimiter is read up to whitespace, a metacharacter, a quote or
#     a backslash, so `<<E"O"F` waits for a line `E` and hides every later line.
# Limits failing toward deny:
#   - a separator inside quoted text (`echo "a; pkill x"`) puts the word after
#     it in command position; deliver such text through a file;
#   - `kill $((n))` reads as a substitution;
#   - two `((...))` spans around a real heredoc opener on one line strip the
#     opener, so a kill word in its body is read as a command.
# A heredoc body is data, not commands, so a kill word in it passes.
set -euo pipefail

payload=''
IFS= read -r -d '' payload || :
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
gaia_hook_payload_read_or_refuse "$payload" block-pattern-kill.sh

shopt -s nocasematch
# Fast path, forking nothing: every denied form spells `kill` once quote,
# backslash and newline bytes are dropped, and this hook runs on every Bash
# call. A regex, not a strip of those bytes: bash 3.2's `${command//...}` grows
# with matches times length.
quotes="[\\\"'"$'\n'"]*"
kill_pattern="k${quotes}i${quotes}l${quotes}l"
[[ "$GAIA_HOOK_COMMAND" =~ $kill_pattern ]] || exit 0

set +e
# shellcheck source=lib/git-segments.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/git-segments.sh" ] && . "$_jq_library_directory/git-segments.sh" 2>/dev/null
set -e
if ! type gaia_segment_command_word_set >/dev/null 2>&1; then
  printf 'BLOCKED: block-pattern-kill.sh cannot load lib/git-segments.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi

# Splice backslash-newline continuations, which bash removes before reading words.
# Escaped-backslash pairs go first: in `\\<newline>` the newline ends a command.
# The words below are read with backslashes dropped anyway.
gaia_delete_matches_set "$GAIA_HOOK_COMMAND" $'\\\\\\\\'
gaia_delete_matches_set "$GAIA_DELETE_RESULT" $'\\\\\n'
command_line=$GAIA_DELETE_RESULT

# A jq that cannot run prints no decision, so the refusal falls to exit 2.
deny() {
  gaia_print_deny "$1"
  exit 0
}

quote_pattern="[\\\\\"']"

allowed_alternative="Kill only a process you started: kill <pid> with the PID you launched (\$! after a background start), or stop your own background task with TaskStop. Bound a run that may hang up front with a timeout instead of killing it afterwards. Rule: .claude/rules/no-pattern-kill.md."

# Set resolved to the bare word bash would run: quote and backslash bytes and any
# directory dropped. A variable, not stdout: a fork per segment fails or outruns
# the hook timeout, and neither blocks the call.
resolve_word() {
  gaia_delete_matches_set "$1" "$quote_pattern"
  # A regex, not `##*/`: bash 3.2 takes minutes on a long word with an early or
  # no slash.
  # A regex that errors must not end the hook under `set -e`, which would allow
  # the call.
  if [[ "$GAIA_DELETE_RESULT" =~ ^(.*/)?([^/]*)$ ]]; then
    resolved=${BASH_REMATCH[2]}
  else
    resolved=$GAIA_DELETE_RESULT
  fi
}

# Drop each heredoc body (the lines after a <<WORD, <<-WORD or quoted-delimiter
# opener, up to the delimiter line): its text is data, not commands. The opener
# line itself stays.
heredoc_quote_class="[\"'\\\\]"
heredoc_pattern="(^|[^<])<<(-?)[[:space:]]*${heredoc_quote_class}?([^[:space:]\"'<>|&;()\\\\]+)"
without_heredoc_bodies=''
heredoc_delimiter=''
heredoc_strips_tabs=0
# Lines and words are split in the shell: a here-string, a pipe or a process
# substitution that cannot be created hands a loop nothing, which would allow
# the command. `set -f` stops the splits from expanding globs and stays on to
# the end of the hook.
set -f
IFS=$'\n'
# shellcheck disable=SC2206 # split into lines on purpose
lines=($command_line)
unset IFS
# The split drops empty lines, which carry no command and never match a delimiter.
for line in ${lines[@]+"${lines[@]}"}; do
  if [ -n "$heredoc_delimiter" ]; then
    candidate=$line
    [ "$heredoc_strips_tabs" -eq 1 ] && candidate=${line#"${line%%[!$'\t']*}"}
    [ "$candidate" = "$heredoc_delimiter" ] && heredoc_delimiter=''
    continue
  fi
  without_heredoc_bodies+="$line"$'\n'
  # A `<<` inside `((...))` is a shift, not an opener: drop from the first `((`
  # through the last `))`. Regex matches and substring slices, not `${line//...}`,
  # which on bash 3.2 grows faster than the square of a line holding many `(`.
  # Neither match is an unanchored `\(\(.*\)\)`: glibc retries that from every
  # `((`, quadratic on Linux, over a minute of CPU on a 300 KB line.
  opener_line=$line
  if [[ "$line" =~ \(\(.*$ ]]; then
    from_first_opener=${BASH_REMATCH[0]}
    if [[ "${from_first_opener:2}" =~ ^.*\)\) ]]; then
      after_last_closer=$((${#line} - ${#from_first_opener} + 2 + ${#BASH_REMATCH[0]}))
      opener_line=${line:0:${#line}-${#from_first_opener}}${line:after_last_closer}
    fi
  fi
  if [[ "$opener_line" =~ $heredoc_pattern ]]; then
    heredoc_delimiter=${BASH_REMATCH[3]}
    if [ -n "${BASH_REMATCH[2]}" ]; then heredoc_strips_tabs=1; else heredoc_strips_tabs=0; fi
  fi
done
command_line=$without_heredoc_bodies

# Each `| & ; ( )` or newline starts a new command, so every segment below
# begins at one. Cutting at `(` is also what exposes a command substitution: `kill
# $(pgrep x)` yields the segment `kill $`, whose trailing `$` is the opener.
IFS=$'|&;()\n'
# shellcheck disable=SC2206 # split at the separators on purpose
segments=($command_line)
unset IFS
for segment in ${segments[@]+"${segments[@]}"}; do
  # A run of separators (`((((`) splits into blank segments, one per byte: skip
  # them before the per-segment call, which would cost seconds across 300 KB.
  [[ "$segment" == *[![:space:]]* ]] || continue
  # The strip runs under the global nocasematch: on a case-insensitive
  # filesystem `Time pkill node` runs /usr/bin/time, so a reserved word in any
  # case is stripped. Over-stripping `Do` only denies more. No per-segment
  # `shopt`, which costs a builtin pair per segment on a 300 KB command.
  gaia_segment_command_word_set "$segment"
  # shellcheck disable=SC2206 # split into words on purpose
  words=($GAIA_SEGMENT_COMMAND_WORD)
  first_word=${words[0]:-}
  [ -n "$first_word" ] || continue
  arguments=(${words[@]+"${words[@]:1}"})
  resolve_word "$first_word"
  case "$resolved" in
    pkill | killall)
      deny "Pattern kill denied: '$resolved' picks processes by name or command line, so it also stops other sessions' and worktrees' processes. $allowed_alternative"
      ;;
    xargs)
      xargs_arguments=(${arguments[@]+"${arguments[@]}"})
      # Skip xargs' own options, plus the value a value-taking option takes as the
      # next word (`-n 1`, `-rn 1`, `--max-args 1`; `--eof` and `--max-lines` bind
      # one only with `=`), then judge only the command it runs, so
      # `xargs grep -l kill` passes.
      xargs_index=0
      xargs_count=${#xargs_arguments[@]}
      shopt -u nocasematch
      while [ "$xargs_index" -lt "$xargs_count" ]; do
        argument=${xargs_arguments[$xargs_index]}
        case "$argument" in
          --) xargs_index=$((xargs_index + 1)); break ;;
          --max-args | --max-procs | --max-chars | --delimiter | --arg-file | --process-slot-var)
            xargs_index=$((xargs_index + 2)) ;;
          --*) xargs_index=$((xargs_index + 1)) ;;
          -[IJnPLsdEaRS] | -[!-]*[IJnPLsdEaRS]) xargs_index=$((xargs_index + 2)) ;;
          -?*) xargs_index=$((xargs_index + 1)) ;;
          *) break ;;
        esac
      done
      shopt -s nocasematch
      if [ "$xargs_index" -lt "$xargs_count" ]; then
        resolve_word "${xargs_arguments[$xargs_index]}"
        case "$resolved" in
          kill | pkill | killall)
            deny "Pattern kill denied: 'xargs $resolved' kills whatever PIDs its input lists, and a process listing or lsof names other sessions' processes too. $allowed_alternative"
            ;;
        esac
      fi
      ;;
    kill)
      trimmed=${segment%"${segment##*[![:space:]]}"}
      # An odd run of trailing dollars is the opener of a substitution; an even
      # run is `$$` (the shell's own PID), which is no substitution.
      trailing_dollars=${trimmed##*[!$]}
      if [ $((${#trailing_dollars} % 2)) -eq 1 ] || [[ "$segment" == *'`'* ]]; then
        deny "Pattern kill denied: a kill whose PID comes from a command substitution (kill \$(pgrep ...), kill \$(lsof -ti:...)) picks processes by pattern, so it also stops other sessions' and worktrees' processes. $allowed_alternative"
      fi
      # Operands after the one signal spec: `-1` is every process the user
      # owns and `0` every process in the group, whatever the signal spelling.
      kill_words=(${arguments[@]+"${arguments[@]}"})
      kill_index=0
      kill_count=${#kill_words[@]}
      if [ "$kill_index" -lt "$kill_count" ]; then
        case "${kill_words[0]}" in
          -s | -n) kill_index=2 ;;
          --) ;;
          -?*) kill_index=1 ;;
        esac
      fi
      if [ "$kill_index" -lt "$kill_count" ] && [ "${kill_words[$kill_index]}" = "--" ]; then
        kill_index=$((kill_index + 1))
      fi
      while [ "$kill_index" -lt "$kill_count" ]; do
        gaia_delete_matches_set "${kill_words[$kill_index]}" "$quote_pattern"
        kill_operand=$GAIA_DELETE_RESULT
        if [ "$kill_operand" = "-1" ] || [ "$kill_operand" = "0" ]; then
          deny "Pattern kill denied: 'kill $kill_operand' signals every process the user owns (-1) or the whole process group (0), so it also stops other sessions' and worktrees' processes. $allowed_alternative"
        fi
        kill_index=$((kill_index + 1))
      done
      ;;
  esac
done

exit 0
