#!/usr/bin/env bash
# SessionStart and PostToolUse hook: injects the execution doctrine
# (.claude/doctrine/execution.md) into the session's context, verbatim through
# hookSpecificOutput.additionalContext, exactly when the session works on a
# branch. It injects when the session's tree is a linked worktree, or the main
# checkout on a branch other than the default; a session that stays on the
# default branch in the main checkout never receives it. After a compaction it
# also gives every session a short note and the run's STATE.md.
#
# Triggers: SessionStart (startup, resume, clear, compact), PostToolUse
# EnterWorktree, and PostToolUse Bash when the command arms the
# checkout/switch/worktree-add fragment below. The arm only decides whether to
# look; the doctrine decision is always the tree's HEAD after the command ran.
# Branch detection and keys (lib/doctrine-branch.sh) reuse the usage ledger's
# primitives (usage-lib.sh, branch-name-lib.sh), and the marker's root reuses
# main-root-lib.sh; neither the hook nor that library adds a second branch rule.
#
# Worktree backstop: a session that never read the lifecycle can make a tree
# with a plain Bash `git worktree add` and then work on it by absolute path
# from the main checkout, where nothing provisions it and audit markers and
# tools resolve the wrong tree. When the command added a linked worktree under
# a `.claude/worktrees/` directory (confirmed through `git worktree list
# --porcelain` against the -C directory or the payload cwd, paths compared
# physically), the output starts with text naming the tree's path and branch,
# `EnterWorktree({path: ...})`, the lifecycle reference, and, when the branch is
# not a minted name or HEAD is detached, the rename to mint before the first
# push. It is advisory, never a deny: a command it cannot parse, a failed add
# whose target git never registered, or a command whose `worktree add` sits in data the verb-arming proof masks
# yields nothing. A tree outside `.claude/worktrees/` is a deliberate side tree
# (a migration verification tree, say), not a lifecycle worktree, so it gets
# nothing. The backstop fires on every such call, outside the doctrine dedupe,
# and a default-branch session in the main checkout still receives it; it rides
# ahead of the key line and doctrine in the one JSON value. The payload budget
# in workflow-doctrine-inject.bats covers the key line and doctrine only; the
# backstop sits on top of it, bounded by the path and branch lengths.
#
# Cost order, because it runs after every `git *` and `gh pr checkout *`
# Bash call: CI and jq gates, one payload parse, the arming check before any git process, then one git call. Branch,
# worktree kind, and origin/HEAD are read from the git directory's files after
# that call, falling back to git where the layout is not the plain files
# format. The marker's main root and the doctrine are read only once those
# reads call for an injection or a marker must be cleared. The inject path
# spends no second jq: the output is encoded in bash when the text is plain
# printable ASCII, and only other text goes through jq.
#
# Output: nothing, or exactly one JSON value on stdout whose hookEventName
# echoes the input event. The key line (a branch key or a session key, with the
# command that links or binds research to it) precedes the doctrine and is
# omitted, never rewritten, when the key fails the ledger's ref grammar or is a
# hashed off-grammar branch. On EnterWorktree onto the harness's worktree
# spelling, a line naming the rename to the canonical branch precedes the key
# line. Nothing is written to stderr and every path exits
# 0: a failure means no doctrine, and a pending lead text is still printed.
#
# Dedupe: a per-session marker under <main root>/.gaia/local/cache holds the
# last injected key. startup and PostToolUse skip when it matches; clear,
# compact, and resume always inject, because a resumed session may not hold
# context injected earlier. A no-injection decision on those three events
# removes the marker, so a stale one cannot suppress the next real injection.
# The marker lives under the main root only; nothing is created in the tree
# the session entered.
#
# A doctrine file that is missing or over the byte cap is skipped silently,
# never truncated; a compact then gets its note and its STATE.md alone.
#
# On SessionStart source `compact`, every output starts with the compaction
# note, and the run's STATE.md follows the doctrine, cut to what fits under
# Claude Code's 10,000-character additionalContext cap
# (.claude/hooks/lib/run-state-inject.sh says which file and how it is cut).
# STATE.md is read from disk at each compaction. A
# default-branch session in the main checkout gets the note and its
# `session-<id>` STATE.md, without the doctrine. STATE.md needs jq and a
# well-formed session id; without them the note comes without it.
#
# Without jq only SessionStart injects: the event and session id are read from
# the flat payload with sed, the tree is the process cwd, the JSON is built with
# awk, and no marker is read or written. PostToolUse exits silently, which is
# the backstop's honest limit: on a machine without jq it is absent.
#
# The tree is the session's own (payload cwd, or the EnterWorktree
# worktreePath), never the path a `git -C <path>` command aims at, so a
# command that changes another tree's branch is not seen.

set -uo pipefail
trap 'exit 0' ERR

# Byte-wise string lengths, and no locale cost in the hot path. Not exported.
LC_ALL=C

# The text that leads the output: the worktree backstop or the compaction note,
# never both, because they belong to different events. It is built before the
# doctrine path runs and is pending until some output carries it: the doctrine
# path prepends it to the key line and clears the flag, and every other exit
# prints it alone from the EXIT trap, so a default-branch session and the
# doctrine dedupe cannot swallow it.
lead_text=""
lead_text_pending=0
# shellcheck disable=SC2329 # runs from the EXIT trap below
print_lead_text_alone() {
  [ "$lead_text_pending" = 1 ] && [ -n "$lead_text" ] || return 0
  lead_text_pending=0
  local text=$lead_text alone_output
  text=${text//\\/\\\\}
  text=${text//\"/\\\"}
  text=${text//$'\n'/\\n}
  text=${text//$'\t'/\\t}
  text=${text//$'\r'/\\r}
  case "$text" in
    *[![:print:]]*)
      alone_output=$(jq -n --arg event_name "$event" --arg lead_text "$lead_text" \
        '{hookSpecificOutput:{hookEventName:$event_name, additionalContext:$lead_text}}') || return 0
      ;;
    *)
      alone_output='{
  "hookSpecificOutput": {
    "hookEventName": "'"$event"'",
    "additionalContext": "'"$text"'"
  }
}'
      ;;
  esac
  [ -z "$alone_output" ] || printf '%s\n' "$alone_output"
}
trap print_lead_text_alone EXIT

# A GitHub Actions claude-code-action run (the forensics triage workflow) loads
# project SessionStart hooks and must not receive the interactive execution
# doctrine.
[ -n "${GITHUB_ACTIONS:-}" ] && exit 0

here="${BASH_SOURCE[0]}"
case "$here" in */*) here="${here%/*}" ;; *) here=. ;; esac
doctrine_document="$here/../doctrine/execution.md"
scripts="$here/../../.gaia/scripts"
maximum_bytes=3584
context_cap=10000

payload=$(cat)

event="" session_id="" source="" tool="" worktree_path="" cwd="" tool_command=""
have_jq=0
if command -v jq >/dev/null 2>&1; then
  have_jq=1
  fields=$(jq -r '
    def s(f): (try (f | strings) catch null) // "";
    [ s(.hook_event_name), s(.session_id), s(.source), s(.tool_name),
      s(.tool_response.worktreePath), s(.cwd), s(.tool_input.command) ]
    | join("\u001f")' <<<"$payload" 2>/dev/null) || exit 0
  IFS=$'\037' read -r -d '' event session_id source tool worktree_path cwd tool_command <<<"$fields" || true
else
  event=$(printf '%s\n' "$payload" | sed -n 's/.*"hook_event_name"[[:space:]]*:[[:space:]]*"\([A-Za-z]*\)".*/\1/p' | sed -n 1p)
  [ "$event" = SessionStart ] || exit 0
  session_id=$(printf '%s\n' "$payload" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([A-Za-z0-9_-]*\)".*/\1/p' | sed -n 1p)
  source=$(printf '%s\n' "$payload" | sed -n 's/.*"source"[[:space:]]*:[[:space:]]*"\([A-Za-z]*\)".*/\1/p' | sed -n 1p)
fi

# The compaction note. The state line joins it only when the output also carries
# the run's STATE.md.
compaction_state_line=""
if [ "$event" = SessionStart ] && [ "$source" = compact ]; then
  lead_text="This session was just compacted: what you know from before is a summary. Any figure you have for how full the context is predates the compaction and is out of date. Never quote a file from the summary: read the file again first."
  # Claude Code refuses a write to a file the session has only seen through a hook.
  compaction_state_line=" Check limits and decisions in the run's STATE.md below before you act on them. Open that file with the Read tool before you change it."
  lead_text_pending=1
fi

# The command word is a variable so the backstop and key lines read as text,
# not as a cwd-relative interpreter call, to the cwd-relative-load lint.
run=bash

worktree_add_view=""
case "$event" in
  SessionStart) ;;
  PostToolUse)
    case "$tool" in
      EnterWorktree) ;;
      Bash)
        _verb_arming_library="$here/lib/verb-arming.sh"
        # shellcheck source=/dev/null
        [ -f "$_verb_arming_library" ] && . "$_verb_arming_library" 2>/dev/null
        type gaia_verb_armed >/dev/null 2>&1 || exit 0
        verb_pattern='(git([[:space:]]+-C[[:space:]]+("[^"]*"|'"'"'[^'"'"']*'"'"'|[^[:space:]]+))?[[:space:]]+(checkout|switch|worktree[[:space:]]+add)|gh[[:space:]]+pr[[:space:]]+checkout)([[:space:]]|$)'
        if gaia_verb_armed "$verb_pattern" 'git checkout;git switch;git worktree add;git -C * checkout;git -C * switch;git -C * worktree add;gh pr checkout' "$tool_command"; then
          # The deciding match's own text, so a worktree add the data proof
          # masked out of a heredoc body never reaches the parser. Joined,
          # because the parser gives up on a backslash.
          gaia_verb_arm_unwrap "${GAIA_VERB_ARM_VIEW:-}"
          if [[ $GAIA_VERB_ARM_UNWRAPPED =~ worktree[[:space:]]+add ]]; then worktree_add_view=$GAIA_VERB_ARM_UNWRAPPED; fi
        else
          exit 0
        fi
        ;;
      *) exit 0 ;;
    esac
    ;;
  *) exit 0 ;;
esac

if [ -n "$worktree_add_view" ]; then
  _backstop_library="$here/lib/worktree-backstop.sh"
  # shellcheck source=/dev/null
  [ -f "$_backstop_library" ] && . "$_backstop_library" 2>/dev/null
  if type compute_backstop >/dev/null 2>&1; then compute_backstop; fi
fi

# Which tree the session is in.
tree=""
if [ "$event" = PostToolUse ] && [ "$tool" = EnterWorktree ]; then tree="$worktree_path"; fi
[ -n "$tree" ] || tree="$cwd"
[ -n "$tree" ] || tree="$PWD"
case "$tree" in
  /*) ;;
  *) exit 0 ;;
esac
[ -d "$tree" ] || exit 0

# Set by the two reads in lib/doctrine-branch.sh.
common="" linked=0 raw="" normalized_branch_name="" inject=0 key="" state_folder=""
# shellcheck source=/dev/null
. "$here/lib/doctrine-branch.sh" 2>/dev/null || exit 0
type doctrine_read_branch >/dev/null 2>&1 || exit 0
doctrine_read_branch || exit 0

# Marker work is possible only with jq and a valid session id.
use_marker=0
if [ "$have_jq" = 1 ] && [[ "$session_id" =~ ^[A-Za-z0-9_-]{1,64}$ ]]; then use_marker=1; fi
refresh=0
if [ "$event" = SessionStart ]; then
  case "$source" in clear | compact | resume) refresh=1 ;; esac
fi

# The main checkout's root, which anchors the marker. A standard layout (git
# dir named .git) reads straight off the common directory; any other layout
# goes through the shared resolver.
marker=""
main_root=""
resolve_marker() {
  local resolved_common_directory="$common"
  if [ "$linked" = 1 ]; then resolved_common_directory=$(cd "$common" 2>/dev/null && pwd -P) || resolved_common_directory=""; fi
  case "$resolved_common_directory" in
    /?*/.git) main_root="${resolved_common_directory%/.git}" ;;
    *)
      type gaia_resolve_main_root >/dev/null 2>&1 || {
        # shellcheck source=/dev/null
        . "$scripts/main-root-lib.sh" 2>/dev/null || return 1
      }
      main_root=$(gaia_resolve_main_root "$tree" 2>/dev/null) || return 1
      ;;
  esac
  [ -n "$main_root" ] || return 1
  marker="$main_root/.gaia/local/cache/doctrine-injected.$session_id"
}

# run_state_after_compact <branch folder or empty> <bytes already used>: the
# STATE.md block for a compact, or nothing. Needs resolve_marker's main_root.
run_state_after_compact() {
  [ "$source" = compact ] && [ "$use_marker" = 1 ] && [ -n "$main_root" ] || return 0
  # shellcheck source=/dev/null
  . "$here/lib/run-state-inject.sh" 2>/dev/null || return 0
  type run_state_block >/dev/null 2>&1 || return 0
  run_state_block "$main_root" "$1" "$session_id" $((context_cap - $2))
}

# add_run_state <branch folder or empty> <bytes already used>: sets $state_block
# and, when there is one, completes the compaction note with its state line.
state_block=""
add_run_state() {
  state_block=$(run_state_after_compact "$1" $(($2 + ${#lead_text} + ${#compaction_state_line} + 1)))
  [ -z "$state_block" ] || lead_text="$lead_text$compaction_state_line"
}

# add_run_state_alone <branch folder or empty>: for a compact that injects no
# doctrine. The EXIT trap prints the note and the STATE.md as the whole output.
add_run_state_alone() {
  add_run_state "$1" 0
  [ -z "$state_block" ] || lead_text="$lead_text"$'\n'"$state_block"
}

if [ "$inject" = 0 ]; then
  if [ "$refresh" = 1 ] && [ "$use_marker" = 1 ] && resolve_marker; then
    rm -f "$marker" 2>/dev/null
    add_run_state_alone ""
  fi
  exit 0
fi

# Doctrine file: present, readable, and within the byte cap. At most one byte
# past the cap is read, so an oversize file costs the same as a full one.
doctrine_usable=0
content=""
if [ -f "$doctrine_document" ] && [ -r "$doctrine_document" ]; then
  IFS= read -r -d '' -n $((maximum_bytes + 1)) content <"$doctrine_document" || true
  if [ "${#content}" -le "$maximum_bytes" ]; then doctrine_usable=1; fi
fi
# A compact still gets the run's STATE.md, which needs the key below.
[ "$doctrine_usable" = 1 ] || [ "$source" = compact ] || exit 0

doctrine_derive_key "$session_id" || exit 0

if [ "$doctrine_usable" = 0 ]; then
  if [ "$use_marker" = 1 ] && resolve_marker; then
    rm -f "$marker" 2>/dev/null
    add_run_state_alone "$state_folder"
  fi
  exit 0
fi

# EnterWorktree({name}) lands on the harness's `worktree-<name>` spelling, and
# GAIA's rename to the canonical name lives only in the isolation reference a
# skill reads. A session that called EnterWorktree on its own would push the
# spelling, fail the head-branch conventions check, and need a new pull
# request, since GitHub cannot rename a pull request's head. Naming the rename
# here covers that path; the hook does not run it, because only the main thread
# changes git state. Agent worktrees are the harness's own and keep their name.
rename_line=""
if [ "$tool" = EnterWorktree ]; then
  case "$raw" in
    worktree-agent-* | *[!A-Za-z0-9._/+-]*) ;;
    worktree-?*) rename_line="This branch is the worktree spelling the harness assigns; rename it to its canonical name before the first push: git -C \"$tree\" branch -m $raw $normalized_branch_name" ;;
  esac
fi

if [ "$use_marker" = 1 ]; then
  resolve_marker || exit 0
  # A pending rename is not deduped: re-entering an unrenamed worktree repeats it.
  if [ "$refresh" = 0 ] && [ -z "$rename_line" ] && [ -f "$marker" ]; then
    last=""
    IFS= read -r last <"$marker" || true
    [ "$last" = "$key" ] && exit 0
  fi
fi

keyline=""
if gaia_usage_valid_reference "$key"; then
  case "$key" in
    branch:%*) ;;
    branch:*) keyline="Branch key: $key. Link its initiative once with: $run .gaia/scripts/usage.sh link $key research:<date>-<topic> (or issue:<n>)" ;;
    session:*) keyline="Session key: $key. Bind research with: $run .gaia/scripts/usage.sh declare research:<date>-<topic> --session $session_id" ;;
  esac
fi
if [ -n "$rename_line" ]; then
  if [ -n "$keyline" ]; then keyline="$rename_line"$'\n'"$keyline"; else keyline="$rename_line"; fi
fi

add_run_state "$state_folder" $((${#keyline} + 1 + ${#content} + 1))
[ -z "$state_block" ] || content="$content"$'\n'"$state_block"
if [ "$lead_text_pending" = 1 ]; then
  if [ -n "$keyline" ]; then keyline="$lead_text"$'\n'"$keyline"; else keyline="$lead_text"; fi
  lead_text_pending=0
fi

if [ "$have_jq" = 1 ]; then
  # The doctrine already sits in $content. Plain printable ASCII is encoded in
  # bash, in the pretty-printed shape jq emits; anything else (a control byte,
  # a non-ASCII byte) goes through jq so the encoding stays jq's.
  text="$content"
  [ -z "$keyline" ] || text="$keyline"$'\n'"$content"
  text=${text//\\/\\\\}
  text=${text//\"/\\\"}
  text=${text//$'\n'/\\n}
  text=${text//$'\t'/\\t}
  text=${text//$'\r'/\\r}
  case "$text" in
    *[![:print:]]*)
      hook_output=$(jq -n --arg event_name "$event" --arg keyline "$keyline" --arg doctrine "$content" \
        '{hookSpecificOutput:{hookEventName:$event_name, additionalContext:(if $keyline == "" then $doctrine else $keyline + "\n" + $doctrine end)}}') || exit 0
      ;;
    *)
      hook_output='{
  "hookSpecificOutput": {
    "hookEventName": "'"$event"'",
    "additionalContext": "'"$text"'"
  }
}'
      ;;
  esac
  [ -n "$hook_output" ] || exit 0
  printf '%s\n' "$hook_output"
else
  body=$({ [ -z "$keyline" ] || printf '%s\n' "$keyline"; cat "$doctrine_document"; } | awk '
    function esc(text,   i, character, escaped_text) {
      escaped_text = ""
      for (i = 1; i <= length(text); i++) {
        character = substr(text, i, 1)
        if (character == "\\") escaped_text = escaped_text "\\\\"
        else if (character == "\"") escaped_text = escaped_text "\\\""
        else if (character == "\t") escaped_text = escaped_text "\\t"
        else if (character == "\r") escaped_text = escaped_text "\\r"
        else escaped_text = escaped_text character
      }
      return escaped_text
    }
    { printf "%s\\n", esc($0) }') || exit 0
  [ -n "$body" ] || exit 0
  printf '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"%s"}}\n' "$body"
fi

# The marker is written only after the output went out; a failure here costs a
# repeat injection, never a lost one.
if [ "$use_marker" = 1 ]; then
  cache="${marker%/*}"
  if [ -d "$cache" ] || mkdir -p "$cache" 2>/dev/null; then
    temporary_marker_file="$cache/.doctrine-injected.$session_id.$$"
    if printf '%s\n' "$key" >"$temporary_marker_file" 2>/dev/null; then
      mv -f "$temporary_marker_file" "$marker" 2>/dev/null || rm -f "$temporary_marker_file" 2>/dev/null
    else
      rm -f "$temporary_marker_file" 2>/dev/null
    fi
  fi
fi
exit 0
