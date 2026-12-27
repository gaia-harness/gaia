#!/usr/bin/env bash
# shellcheck shell=bash
#
# UserPromptSubmit hook: record a human's `audit-accept <pr> <n>: <reason>`,
# which accepts the findings `<n>` names in the last `gaia audit run` park on
# that PR as by design. They come from the numbered stopping file the driver
# wrote on that park, never from the prompt, and land with the reason in
# `accept-<head>.json` beside the verdict records. A rerun on the same head
# clears once every stopping finding is accepted; on a new head the accepts
# become rulings in the audit's brief. The recording lives in
# lib/audit-park-accept.sh. It records only when ALL of these hold, and says so
# out loud when it declines (a silent decline reads as a recorded accept):
#
#   1. The whole submitted prompt is exactly that line. A line pasted inside
#      longer text, quoted in a question or mentioned in passing is rejected,
#      so no copied, quoted or generated text ever accepts. The grammar and its
#      parser live in audit-loop-state-lib.sh (gaia_loop_parse_line); only the
#      message for a malformed line restates it.
#   2. The session is interactive. The hook's own environment must carry
#      CLAUDE_CODE_ENTRYPOINT=cli, claude-vscode (the IDE extension) or
#      claude-desktop (the desktop app), and every transcript record that
#      carries an `entrypoint` field must hold one of them. Claude's Bash tool
#      can start a nested `claude -p` session in the same checkout that loads
#      these same project hooks, with any prompt Claude likes: a fresh one
#      reports `sdk-cli` in its environment, and a resumed one (`claude -c -p`)
#      appends records whose entrypoint is not interactive to the same
#      transcript. The UserPromptSubmit event alone is not proof a person typed
#      the line. A session's first prompt can fail this check too: until a
#      record carrying `entrypoint` is written, it is refused.
#
# A `!` command a user types and a command Claude's Bash tool runs are
# indistinguishable to a script, so neither can be trusted to carry the accept;
# only a submitted prompt, seen by this hook, can.
#
# Invoked with arguments, with no payload on stdin, or with a payload that
# mentions the keyword but is for an event other than UserPromptSubmit, the hook
# exits 1 and records nothing, so running it by hand or from a tool call cannot
# record anything either. A payload not mentioning it exits 0 first.
#
# Cost. A prompt that does not mention the keyword exits 0 with no output before
# any jq or git call, using shell builtins only.
#
# Never exit 2: that blocks the prompt and erases it. Every decline exits 0
# (Claude Code shows stdout JSON only on exit 0) with the reason in both fields:
# `systemMessage` reaches only the person and `additionalContext` reaches only
# Claude, which otherwise reports an accept that was never recorded. Bash 3.2;
# never `cd`s outside the command substitution that locates the libraries.

set -u

# _gl_escape_json <text>: JSON string body, builtins only (works with jq absent).
_gl_escape_json() {
  local text="${1-}"
  text="${text//\\/\\\\}"
  text="${text//\"/\\\"}"
  text="${text//$'\n'/\\n}"
  text="${text//$'\t'/\\t}"
  text="${text//$'\r'/ }"
  text="${text//[[:cntrl:]]/ }"
  printf '%s' "$text"
}

_GL_NOTHING_RECORDED_FOR_CLAUDE="Claude: no audit accept was recorded."

# _gl_say <message> [claude-context]: the UserPromptSubmit JSON response. With
# no context it is a decline, and Claude gets the message and what it means.
_gl_say() {
  printf '{"systemMessage":"%s","hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"%s"}}\n' \
    "$(_gl_escape_json "$1")" \
    "$(_gl_escape_json "${2:-$1 $_GL_NOTHING_RECORDED_FOR_CLAUDE Do not say it was recorded. Tell the person why and what to do next.}")"
}

# Arguments mean someone is running the recorder by hand.
if [ "$#" -gt 0 ]; then
  printf 'audit-loop-grant: records only from a UserPromptSubmit payload on stdin; nothing recorded\n' >&2
  exit 1
fi

payload=""
if [ ! -t 0 ]; then
  IFS= read -r -d '' payload || true
fi
if [ -z "$payload" ]; then
  printf 'audit-loop-grant: no UserPromptSubmit payload on stdin; nothing recorded\n' >&2
  exit 1
fi

# Cheap exit: the keyword is nowhere in the payload.
case "$payload" in
  *audit-accept*) ;;
  *) exit 0 ;;
esac

# Event check without jq: the payload must be a UserPromptSubmit.
case "$payload" in
  *'"hook_event_name":"UserPromptSubmit"'* | *'"hook_event_name": "UserPromptSubmit"'*) ;;
  *)
    printf 'audit-loop-grant: payload is not a UserPromptSubmit event; nothing recorded\n' >&2
    exit 1
    ;;
esac

if ! command -v jq >/dev/null 2>&1; then
  _gl_say "The audit line could not be recorded because jq is missing. Install jq and type the line again."
  exit 0
fi

_gl_hook_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd)" || _gl_hook_root=''
_gl_scripts="$_gl_hook_root/.gaia/scripts"
if [ -z "$_gl_hook_root" ] || [ ! -f "$_gl_scripts/audit-loop-state-lib.sh" ]; then
  _gl_say "The audit line could not be recorded: the audit libraries were not found next to this hook. Nothing recorded."
  exit 0
fi
# shellcheck source=/dev/null
. "$_gl_scripts/main-root-lib.sh"
# shellcheck source=/dev/null
. "$_gl_scripts/audit-loop-state-lib.sh"

prompt="$(printf '%s' "$payload" | jq -r '.prompt // "" | strings' 2>/dev/null)" || prompt=""
parsed="$(gaia_loop_parse_line "$prompt")"
case "$parsed" in
  none) exit 0 ;;
  malformed)
    malformed_message="Not recorded: the whole prompt must be exactly audit-accept <pr> <n>: <reason> on one line, with nothing else in the message. <n> is one finding number, a list such as 1,3,5 or a range such as 1-8, with no spaces and no number twice."
    _gl_say "$malformed_message" "$malformed_message $_GL_NOTHING_RECORDED_FOR_CLAUDE If the person was only mentioning the line, answer them normally; otherwise tell them this."
    exit 0
    ;;
esac

# shellcheck source=/dev/null
if ! . "$_gl_hook_root/.claude/hooks/lib/audit-park-accept.sh" 2>/dev/null; then
  _gl_say "Not recorded: the audit accept library was not found next to this hook."
  exit 0
fi

cwd="$(printf '%s' "$payload" | jq -r '.cwd // "" | strings' 2>/dev/null)" || cwd=""
case "$cwd" in
  /*) ;;
  *) cwd="" ;;
esac
main=""
if [ -n "$cwd" ]; then
  main="$(gaia_resolve_main_root "$cwd" 2>/dev/null)" || main=""
fi

# Interactive check. Maintainer ruling: "Entrypoints cli, claude-vscode, claude-desktop for audit-accept only."
transcript="$(printf '%s' "$payload" | jq -r '.transcript_path // "" | strings' 2>/dev/null)" || transcript=""
interactive_exit_status=0
gaia_loop_session_is_interactive "$transcript" "cli claude-vscode claude-desktop" || interactive_exit_status=$?
case "$interactive_exit_status" in
  0) ;;
  2)
    printf 'audit-loop-grant: no transcript record yet; nothing recorded\n' >&2
    _gl_say "Not recorded: the transcript has no record yet to show this session is interactive, as on a session's first prompt. Send any other message first, then type the line again."
    exit 0
    ;;
  *)
    printf 'audit-loop-grant: session is not interactive; nothing recorded\n' >&2
    audited_folder=""
    [ -z "$main" ] || audited_folder="$(gaia_parked_checkout "$main" "$parsed")" || audited_folder=""
    [ -n "$audited_folder" ] || audited_folder="the audited branch's checkout"
    _gl_say "Not recorded: this session is not interactive, and --continue or --resume of it stays that way. In a new Claude Code terminal session in $audited_folder, send any message, then type the line."
    exit 0
    ;;
esac

session_id="$(printf '%s' "$payload" | jq -r '.session_id // "" | strings' 2>/dev/null)" || session_id=""
if [ -z "$main" ]; then
  _gl_say "Not recorded: the session's working directory does not resolve to a git checkout, so no audit state was found."
  exit 0
fi

# shellcheck disable=SC2034 # read by gaia_record_park_accept (lib/audit-park-accept.sh)
branch="$(gaia_loop_key "$cwd" 2>/dev/null)" || branch=""

gaia_record_park_accept "$main" "$parsed" "$session_id"
exit 0
