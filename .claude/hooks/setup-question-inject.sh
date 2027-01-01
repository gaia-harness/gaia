#!/usr/bin/env bash
# UserPromptSubmit hook: while /setup-gaia has never completed on this clone,
# the first prompt of each session has Claude ask whether to run it, then
# answer the prompt. A hook cannot open a question itself, so it injects the
# instruction as additionalContext and never blocks: a block would discard the
# prompt.
#
# Complete means <main>/.gaia/local/setup-state.json holds a `completed_at`, even
# when the file is damaged: /setup-gaia cannot repair it, so a question would
# come back every session and no yes could end it.
# Setup features still owed after an update are the status bar's nudge, never a
# question here.
#
# /setup-gaia refuses in a linked worktree, and its relative script paths do not
# resolve from a package folder, so a session in a worktree, or one started in a
# package with GAIA's full settings such as apps/web, gets a notice naming the
# main checkout's root instead of the question. Stub package settings do not
# register this hook.
#
# Silent for:
#   - the /setup-gaia prompt itself, and while setup runs (a setup-running
#     marker under 120 minutes old; a dead session leaves one behind)
#   - a project whose /gaia-init has not finished: that skill deletes itself
#     and continues into setup
#   - sessions with nobody to answer: every CLAUDE_CODE_ENTRYPOINT but the
#     terminal, the VS Code extension and the desktop app (`claude -p` reports
#     `sdk-cli`), a live autonomy switch, and a sub-agent
#   - text no person typed: another session's message, a background task's
#     notification
#   - a folder outside git, where setup cannot record that it completed
#
# Asked once per session: the marker .gaia/local/cache/setup-question.<session
# id> is written before the output, and when it cannot be written the hook says
# nothing, because a question on every prompt is worse than none.
#
# Every prompt pays for this hook, so a completed clone exits after one file
# read, before any git. It needs no jq: a new machine may lack it.
# Every path exits 0.

set -uo pipefail
trap 'exit 0' ERR
exec 2>/dev/null

payload=$(cat)

here="${BASH_SOURCE[0]}"
case "$here" in */*) here="${here%/*}" ;; *) here=. ;; esac
tree="$here/../.."
scripts="$tree/.gaia/scripts"

setup_is_complete() { # <checkout root>
  local state="$1/.gaia/local/setup-state.json" content=''
  local completed='"completed_at"[[:space:]]*:[[:space:]]*"[^"]'
  [ -f "$state" ] || return 1
  content=$(<"$state") || return 1
  [[ $content =~ $completed ]]
}

# In a provisioned worktree .gaia/local links to the main checkout's, so this
# answers there too.
if setup_is_complete "$tree"; then exit 0; fi

case "${CLAUDE_CODE_ENTRYPOINT:-}" in
  cli | claude-vscode | claude-desktop) ;;
  *) exit 0 ;;
esac

# An escaped key sits inside a string value, so a key counts only when no
# backslash precedes its opening quote.
key_start='(^|[^\\])'
event_pattern=$key_start'"hook_event_name"[[:space:]]*:[[:space:]]*"UserPromptSubmit"'
agent_pattern=$key_start'"agent_id"[[:space:]]*:'
session_pattern=$key_start'"session_id"[[:space:]]*:[[:space:]]*"([^"]*)"'
cwd_pattern=$key_start'"cwd"[[:space:]]*:[[:space:]]*"([^"]*)"'
prompt_start=$key_start'"prompt"[[:space:]]*:[[:space:]]*"([[:space:]]|\\[nrt])*'
skipped_pattern=$prompt_start'(/setup-gaia(["[:space:]]|\\[nrt])|<cross-session-message|<task-notification)'
[[ $payload =~ $event_pattern ]] || exit 0
if [[ $payload =~ $agent_pattern ]]; then exit 0; fi
if [[ $payload =~ $skipped_pattern ]]; then exit 0; fi
[[ $payload =~ $session_pattern ]] || exit 0
session_id="${BASH_REMATCH[2]}"
[[ $payload =~ $cwd_pattern ]] || exit 0
cwd="${BASH_REMATCH[2]}"
case "$cwd" in *\\*) exit 0 ;; /*) ;; *) exit 0 ;; esac

for library in session-id-lib.sh main-root-lib.sh autonomy-lib.sh; do
  # shellcheck source=/dev/null
  . "$scripts/$library" || exit 0
done
gaia_is_session_id "$session_id" || exit 0
main_root=$(gaia_resolve_main_root "$cwd") || exit 0
[ -n "$main_root" ] || exit 0

if setup_is_complete "$main_root"; then exit 0; fi
# gaia:maintainer-only:start
# GAIA's own source repo never runs /setup-gaia. Its CLI source is
# release-excluded, so no adopter's checkout has this folder.
if [ -d "$main_root/.gaia/cli/src" ]; then exit 0; fi
# gaia:maintainer-only:end
if [ -f "$main_root/.claude/skills/gaia-init/SKILL.md" ]; then exit 0; fi
running="$main_root/.gaia/local/setup-running"
if [ -f "$running" ] && [ -n "$(find "$running" -mmin -120)" ]; then exit 0; fi
if autonomy_active "$cwd"; then exit 0; fi

marker="$main_root/.gaia/local/cache/setup-question.$session_id"
# The reaper ages the marker by mtime, and a session stays resumable from its
# last use, not from when it was asked.
if [ -e "$marker" ]; then
  touch "$marker"
  exit 0
fi
mkdir -p "${marker%/*}" || exit 0
: >"$marker" || exit 0

# `cwd` follows the shell's `cd`, so it only tells a linked worktree from the
# main checkout. In the main checkout the session's start folder decides.
session_root=$(gaia_resolve_tree_root "$cwd") || exit 0
if [ "$session_root" = "$main_root" ]; then
  session_root=$(cd "${CLAUDE_PROJECT_DIR:-$cwd}" && pwd -P) || exit 0
fi
if [ "$session_root" = "$main_root" ]; then
  # Setup's commands are relative to the root, and the shell may have left it.
  cd_step=''
  if [ "$(cd "$cwd" && pwd -P)" != "$main_root" ]; then
    cd_step="first run \`cd \"$main_root\"\` in a Bash call of its own (the shell has left the project's root and setup's commands are relative to it, so this is an exception to .claude/rules/shell-cwd.md), then "
  fi
  text="GAIA's /setup-gaia has never completed in this project on this computer. Before you act on the user's prompt, ask them once with AskUserQuestion:

- header: GAIA setup
- question: GAIA isn't set up in this project on your computer yet. Run /setup-gaia now? Your request comes right after.
- first option: \"Run setup now (Recommended)\", description \"Checks the tools GAIA needs, installs what is missing and offers the project's GitHub settings.\"
- second option: \"Not now\", description \"Goes on with your request. GAIA asks again in your next session.\"

When they choose to run it, they have started /setup-gaia. The Skill tool refuses it, so ${cd_step}read $main_root/.claude/skills/setup-gaia/SKILL.md whole and run it from its \"## Pre-flight: Worktree check\" to its end, with RECONFIGURE empty. When setup halts instead, give its failure message. Either way, then act on their prompt in the same turn.

On any other answer, a dismissed question included, tell them this, then act on their prompt in the same turn:

GAIA isn't set up in this project on your computer yet, so tools, commit checks or GitHub settings it relies on may be missing. Type /setup-gaia when you're ready.

Do not ask again in this session."
else
  text="GAIA's /setup-gaia has never completed in this project on this computer, and it cannot run from this session's folder. Start your reply by telling the user this, then act on their prompt in the same turn:

GAIA isn't set up in this project on your computer yet, and setup runs only from the project's main folder. Open a session in $main_root and type /setup-gaia.

Say it once in this session, and do not run setup here."
fi

# JSON string encoding. The text is the fixed wording above and a path.
text=${text//\\/\\\\}
text=${text//\"/\\\"}
text=${text//$'\t'/\\t}
text=${text//$'\n'/\\n}
printf '{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"%s"}}\n' "$text"
exit 0
