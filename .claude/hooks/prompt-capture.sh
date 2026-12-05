#!/usr/bin/env bash
# UserPromptSubmit and PostToolUse(AskUserQuestion) hook: records, per session,
# the user's prompts and menu answers and other sessions' messages. It judges
# nothing, prints nothing and always exits 0.
#
# Rows, one JSON object per line, in <main>/.gaia/local/captures/<session id>.jsonl:
#   {ts, session_id, cwd, kind: "prompt"|"message", text}
#   {ts, session_id, cwd, kind: "answer", question, answer|null, notes?}
#
# Harness text also arrives as UserPromptSubmit, told apart only by its opening
# wrapper: another session's message (<cross-session-message ...>) records as
# `message`, and a background task's <task-notification> is not recorded. Any
# other injected wrapper records as `prompt`.
#
# Linking: a session that records a row, or commits through --link, is listed
# once in captures.list of its branch's run folder
# (.gaia/local/runs/<normalized branch>/), or of runs/session-<id>/ on the
# default branch or a detached HEAD.
# `prompt-capture.sh --link <session id> <directory>` only links, for
# .githooks/post-commit.
#
# A sub-agent's call records nothing, and GAIA_AUDIT_CHILD=1 skips everything: an
# audit child's prompts are not the user's.

set -uo pipefail
trap 'exit 0' ERR

[ "${GAIA_AUDIT_CHILD:-}" != 1 ] || exit 0

scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)/../../.gaia/scripts"
for library in main-root-lib.sh branch-name-lib.sh usage-lib.sh; do
  [ -f "$scripts/$library" ] || exit 0
  # shellcheck source=/dev/null
  . "$scripts/$library"
done

# The session id becomes a file and folder name.
usable_session_id() { [[ "$1" =~ ^[A-Za-z0-9-]{1,128}$ ]]; }

link_session() { # <session id> <directory>
  local session_id="$1" tree_root main_root branch key="" list
  tree_root="$(gaia_resolve_tree_root "$2")" || return 0
  main_root="$(gaia_resolve_main_root "$tree_root" 2>/dev/null)" || return 0
  branch="$(git -C "$tree_root" branch --show-current 2>/dev/null)" || branch=""
  if [ -n "$branch" ] && [ "$branch" != "$(gaia_usage_default_branch "$tree_root")" ]; then
    key="$(gaia_branch_normalize "$branch")"
  fi
  list="$main_root/.gaia/local/runs/${key:-session-$session_id}/captures.list"
  mkdir -p "${list%/*}" 2>/dev/null || return 0
  grep -qxF -- "$session_id" "$list" 2>/dev/null || printf '%s\n' "$session_id" >>"$list"
}

if [ "${1:-}" = --link ]; then
  if usable_session_id "${2:-}" && [ -n "${3:-}" ]; then
    link_session "$2" "$3"
  fi
  exit 0
fi

command -v jq >/dev/null 2>&1 || exit 0
payload="$(cat)"
session_id="$(jq -r '.session_id // "" | strings' <<<"$payload" 2>/dev/null)" || exit 0
cwd="$(jq -r '.cwd // "" | strings' <<<"$payload" 2>/dev/null)" || exit 0
usable_session_id "$session_id" || exit 0
case "$cwd" in /*) ;; *) exit 0 ;; esac
main_root="$(gaia_resolve_main_root "$cwd" 2>/dev/null)" || exit 0

# shellcheck disable=SC2016 # jq program, not shell
rows="$(jq -c --arg ts "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '
  def row: {ts: $ts, session_id: .session_id, cwd: .cwd};
  def opens($tag): test("^\\s*<" + $tag + "[\\s>]");
  select(has("agent_id") | not)
  | if .hook_event_name == "UserPromptSubmit" then
      (.prompt | strings) as $text
      | select($text | opens("task-notification") | not)
      | row + {kind: (if ($text | opens("cross-session-message")) then "message" else "prompt" end), text: $text}
    elif .hook_event_name == "PostToolUse" and .tool_name == "AskUserQuestion" then
      (.tool_response.answers // .tool_input.answers // {}) as $answers
      | (.tool_response.annotations // .tool_input.annotations // {}) as $annotations
      | .tool_input.questions[]?.question as $question
      | $answers[$question] as $answer
      | ($annotations[$question].notes // "") as $notes
      | select($answer != null or $notes != "")
      | row + {kind: "answer", question: $question, answer: $answer}
        + (if $notes != "" then {notes: $notes} else {} end)
    else empty end
' <<<"$payload" 2>/dev/null)" || exit 0
[ -n "$rows" ] || exit 0

# A prompt can hold a pasted secret, so what the writes below create is
# owner-only.
umask 077
captures="$main_root/.gaia/local/captures"
mkdir -p "$captures" 2>/dev/null || exit 0
printf '%s\n' "$rows" >>"$captures/$session_id.jsonl" || exit 0
link_session "$session_id" "$cwd"
exit 0
