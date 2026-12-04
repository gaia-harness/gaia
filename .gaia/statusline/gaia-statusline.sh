#!/bin/bash
# GAIA project-scoped statusline.
#
# Reads JSON from stdin (Claude Code convention), prints a single line: the
# left side, then the GAIA nudges right-aligned beside it. Each side lives in
# its own sourced sibling, gaia-statusline-left.sh and gaia-statusline-right.sh;
# this script resolves the session's state, writes the context reading, picks
# the left side, and composes the two.
#
# Left-side resolution (first match wins):
#   1. User has `statusLine.command` in `~/.claude/settings.json` → run that
#      (so the adopter's existing global statusline appears unchanged), unless
#      the machine chose GAIA's bar in /setup-gaia (statusline.left "gaia").
#   2. No global command → the default left side (project, branch with a
#      linked-worktree marker, model and effort, a colored context bar, usage
#      windows).
#   3. Last resort, when that cannot render → bare "Claude Code" label.
#
# Whatever the left side is, the right side always renders, and every render
# also writes the session's context reading for the audit-loop bound hook (see
# context-reading.sh) and writes the payload's usage windows to its own
# session's rate-limit reading, and GAIA's left side displays the windows the
# writer returns (see rate-limits-reading.sh).
#
# The hot path stays no-network: no network calls, no `pnpm` calls. It is no
# longer under 50ms, and that target is retired rather than quietly missed:
# resolving the main checkout root canonically (`gaia_resolve_main_root`, a
# handful of `git` invocations behind an env scrub) costs more than the
# hand-rolled `git rev-parse` forks it replaces, and that is the right trade
# at this size. Making the resolver itself cheaper would return most of it
# and is worth doing, but it is the resolver library's change to make, not
# this consumer's.
# A background refresher (.gaia/scripts/check-updates.sh) writes the cache.
#
# Partial failures are silent; a broken statusline disappears in Claude Code,
# which is the worst UX. Do NOT add `set -e`.

# Resolve script directory so the resolver library is found regardless of
# caller cwd. This is the script's INSTALL path, which is not necessarily the
# session's checkout; the state paths below are anchored on the resolved main
# root instead.
SCRIPT_DIRECTORY="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GAIA_DIRECTORY="$(cd "$SCRIPT_DIRECTORY/.." && pwd)"
PROJECT_ROOT="$(cd "$GAIA_DIRECTORY/.." && pwd)"

# Read JSON input once.
input=$(cat)

# ---------- Where this session's state lives ----------
# Every path below is anchored on the MAIN checkout, resolved from the
# SESSION's directory (carried on the StatusLine payload) through the one
# canonical resolver. Not from this script's install path: a maintainer
# wrapper execs the shipped script from the main checkout while the session
# runs in a linked worktree, so the install path answers for the wrong
# checkout. Every state file is registry scope "shared", so main is
# where they physically live for every tree, provisioned or not.
#
# Resolver failure degrades silently, this consumer's documented disposition:
# fall back to this script's own checkout. A tree git cannot resolve has no
# linked worktrees either, so the install path is the only checkout there --
# which keeps a scaffolded-but-not-yet-`git init` project rendering.
# One jq call extracts every stdin field this script uses (session directory,
# project directory, transcript path, the context reading, model and effort, the usage
# windows); fields are joined by a control character no value contains. The percentage is rounded to
# six decimals so the writer's validation accepts it; a field that is absent or
# the wrong type comes out empty. Silent on jq failure: every field then reads
# empty, nothing is written, and the render continues. Indexing a non-object
# throws and would fail the whole call, so `context_window`, `rate_limits` and
# its windows are narrowed before they are read.
session_id=""
session_directory=""
project_directory=""
transcript_path=""
model_id=""
context_percentage=""
context_window_size=""
context_used_tokens=""
model_name=""
effort_level=""
five_hour_percentage=""
five_hour_resets_at=""
seven_day_percentage=""
seven_day_resets_at=""
fields=$(printf '%s' "$input" | jq -r '
  def printable_string: if type == "string" then gsub("[\u0000-\u001f]"; "") else "" end;
  def usage_percentage: if type == "number" and . >= 0 and . <= 999 then (round | tostring) else "" end;
  def epoch_seconds: if type == "number" and . >= 1 and . <= 999999999999 then (floor | tostring) else "" end;
  (.rate_limits | if type == "object" then . else {} end) as $rate_limits
  | ($rate_limits.five_hour | if type == "object" then . else {} end) as $five_hour
  | ($rate_limits.seven_day | if type == "object" then . else {} end) as $seven_day
  | (.context_window | if type == "object" then . else {} end) as $context
  | (if ($context.used_percentage | type) == "number" and $context.used_percentage >= 0 and $context.used_percentage <= 999
     then ($context.used_percentage * 1000000 | round) / 1000000 else null end) as $percentage
  | (if ($context.context_window_size | type) == "number" and $context.context_window_size >= 1 and $context.context_window_size <= 999999999999
     then ($context.context_window_size | floor) else null end) as $window_size
  | [ (.session_id | printable_string),
      ((.workspace.current_dir // .cwd) | printable_string),
      ((.workspace.project_dir // .workspace.current_dir // .cwd) | printable_string),
      (.transcript_path | printable_string),
      (if $percentage != null and $window_size != null then ($percentage | if . < 0.001 then "0" else tostring end) else "" end),
      (if $percentage != null and $window_size != null then ($window_size | tostring) else "" end),
      (.model.display_name | printable_string),
      (.model.id | printable_string),
      (.effort.level | printable_string),
      ($five_hour.used_percentage | usage_percentage),
      ($five_hour.resets_at | epoch_seconds),
      ($seven_day.used_percentage | usage_percentage),
      ($seven_day.resets_at | epoch_seconds) ]
  | join("\u001f")' 2>/dev/null) || fields=""
IFS=$'\037' read -r session_id session_directory project_directory transcript_path context_percentage context_window_size model_name model_id effort_level five_hour_percentage five_hour_resets_at seven_day_percentage seven_day_resets_at <<<"$fields"
[ -n "$session_directory" ] || session_directory="$PROJECT_ROOT"
[ -n "$project_directory" ] || project_directory="$session_directory"

if [ -f "$GAIA_DIRECTORY/scripts/main-root-lib.sh" ]; then
  # shellcheck source=/dev/null
  . "$GAIA_DIRECTORY/scripts/main-root-lib.sh" 2>/dev/null || true
fi
STATE_ROOT=""
if command -v gaia_resolve_main_root >/dev/null 2>&1; then
  STATE_ROOT="$(gaia_resolve_main_root "$session_directory" 2>/dev/null || true)"
fi
[ -n "$STATE_ROOT" ] || STATE_ROOT="$PROJECT_ROOT"

# Whether this session is on a linked worktree, resolved once. Failure
# direction: render. "No" and "indeterminate" (git unavailable, predicate
# unresolvable) both read "false", and an unsourced library fails the
# command -v guard -- all three keep the right side rendering, same as today.
IS_WORKTREE="false"
if command -v gaia_is_linked_worktree >/dev/null 2>&1; then
  if gaia_is_linked_worktree "$session_directory"; then
    IS_WORKTREE="true"
  fi
fi

# ---------- Context reading (written on every render) ----------
# The audit-loop bound hook reads the main session's context from a file only
# this script can produce, so the write comes first: before the left side,
# before any early exit, and regardless of IS_WORKTREE, GAIA_STATUSLINE_NESTED
# or the right side's setup-gaia gating. A sibling that is absent (an older checkout)
# or a write that fails never prints and never stops the render. The lib is
# sourced as "$GAIA_DIRECTORY/scripts/...", not from SCRIPT_DIRECTORY: a maintainer wrapper
# execs a patched copy that sits in a different directory.
# The session's effort level is written beside the context reading, from the
# same render but independent of the context_window fields: usage.sh record
# reads it for the close rows, and only this script sees the level.
# The compaction point is resolved here (why: context-checkpoint-lib.sh
# header), with project settings read from the payload's project directory,
# never this process's working directory.
if [ -f "$GAIA_DIRECTORY/scripts/context-checkpoint-lib.sh" ]; then
  # shellcheck source=/dev/null
  . "$GAIA_DIRECTORY/scripts/context-checkpoint-lib.sh" 2>/dev/null || true
fi
if [ -f "$GAIA_DIRECTORY/statusline/context-reading.sh" ]; then
  # shellcheck source=/dev/null
  . "$GAIA_DIRECTORY/statusline/context-reading.sh" 2>/dev/null || true
fi
# used_tokens is the input side of the session's latest main-thread request
# (input plus cache read plus cache creation), the count Claude Code's own
# meter shows, read from the last assistant usage in the transcript's tail;
# only the tail is read, since the file grows to megabytes. Never the
# payload's total_input_tokens, which is cumulative. When the transcript gives
# no count (including right after a compaction, before the next reply), the
# fallback is used_percentage times the auto-compact setting capped at the
# window: Claude Code's percentage is a share of that setting (its meter
# reads "204.3K of 400K" on a 1M window), so multiplying by the window would
# overstate it 2.5x. With no setting (an older lib) the window stands in.
# Lines from the end: a turn's tool results and progress entries sit after
# its last assistant entry, and 64 lines reach past a parallel batch of them.
GAIA_STATUSLINE_TRANSCRIPT_TAIL_LINES=64
context_compaction_setting_tokens=""
context_compaction_tokens=""
context_used_tokens=""
context_used_tokens_source=""
if [ -n "$context_window_size" ] && command -v gaia_context_compaction_setting >/dev/null 2>&1; then
  context_compaction_setting_tokens=$(gaia_context_compaction_setting "$context_window_size" "$model_id" "$project_directory" 2>/dev/null) || context_compaction_setting_tokens=""
  [ -z "$context_compaction_setting_tokens" ] ||
    context_compaction_tokens=$(gaia_context_compaction_from_setting "$context_compaction_setting_tokens" "$context_window_size" 2>/dev/null) || context_compaction_tokens=""
fi
if [ -n "$context_percentage" ] && [ -n "$context_window_size" ]; then
  if [ -n "$transcript_path" ] && [ -f "$transcript_path" ]; then
    # fromjson? skips a line still being written; a sidechain entry or a
    # synthetic message with zero usage is not the main thread's request, and a
    # compact_boundary entry discards every usage before it (the figure is the
    # pre-compaction context until the next reply lands).
    context_used_tokens=$(tail -n "$GAIA_STATUSLINE_TRANSCRIPT_TAIL_LINES" "$transcript_path" 2>/dev/null | jq -nR '
      def count: if type == "number" and . >= 0 then . else 0 end;
      reduce (inputs | fromjson? | objects) as $entry (null;
        if $entry.type == "system" and $entry.subtype == "compact_boundary" then null
        elif $entry.type == "assistant" and $entry.isSidechain != true then
          ((($entry.message.usage | objects
            | ((.input_tokens | count) + (.cache_read_input_tokens | count) + (.cache_creation_input_tokens | count))
            | select(. > 0 and . <= 999999999999) | floor)) // .)
        else . end)
      // empty' 2>/dev/null) || context_used_tokens=""
    # The transcript is a file Claude's own tools can append to, so its figure
    # is accepted only when it is not more than one percentage point below
    # the payload's own percentage of the denominator (a forged low usage
    # cannot lower the guarded reading further); a lower one is dropped and
    # the percentage-derived figure below stands.
    if [ -n "$context_used_tokens" ]; then
      if awk -v used="$context_used_tokens" -v percentage="$context_percentage" -v denominator="${context_compaction_setting_tokens:-$context_window_size}" 'BEGIN { exit !(used + 0 >= (percentage - 1) / 100 * denominator) }' 2>/dev/null; then
        context_used_tokens_source=transcript
      else
        context_used_tokens=""
      fi
    fi
  fi
  if [ -z "$context_used_tokens" ]; then
    context_used_tokens=$(awk -v percentage="$context_percentage" -v denominator="${context_compaction_setting_tokens:-$context_window_size}" 'BEGIN { printf "%d\n", percentage / 100 * denominator + 0.5 }' 2>/dev/null) || context_used_tokens=""
    [ -z "$context_used_tokens" ] || context_used_tokens_source=percentage
  fi
fi
if command -v gaia_statusline_write_context >/dev/null 2>&1; then
  gaia_statusline_write_context "$STATE_ROOT" "$session_id" "$context_percentage" "$context_window_size" "$context_used_tokens" "$context_compaction_tokens" "$context_compaction_setting_tokens" "$context_used_tokens_source" >/dev/null 2>&1 || true
fi
if command -v gaia_statusline_write_effort >/dev/null 2>&1; then
  gaia_statusline_write_effort "$STATE_ROOT" "$session_id" "$effort_level" >/dev/null 2>&1 || true
fi

# ---------- Rate-limit reading (written on every render) ----------
# The usage windows are written to this session's own reading file under the
# main checkout, and the display shows whichever session's figure changed most
# recently. Like the context reading, the write comes before left-side
# resolution and happens whatever draws the left side, so a user-command left
# side still produces it. The writer's display records come back as the four
# values GAIA's left side draws. With the library absent nothing is set and no
# usage segment renders. `now` is read once here and handed to the left side.
rate_limits_now=""
_GAIA_RATE_LIMITS_FIVE_HOUR_PERCENTAGE=""
_GAIA_RATE_LIMITS_FIVE_HOUR_RESETS_AT=""
_GAIA_RATE_LIMITS_SEVEN_DAY_PERCENTAGE=""
_GAIA_RATE_LIMITS_SEVEN_DAY_RESETS_AT=""
if [ -f "$GAIA_DIRECTORY/scripts/rate-limits-lib.sh" ]; then
  # shellcheck source=/dev/null
  . "$GAIA_DIRECTORY/scripts/rate-limits-lib.sh" 2>/dev/null || true
fi
if [ -f "$GAIA_DIRECTORY/statusline/rate-limits-reading.sh" ]; then
  # shellcheck source=/dev/null
  . "$GAIA_DIRECTORY/statusline/rate-limits-reading.sh" 2>/dev/null || true
fi
if command -v gaia_rate_limits_now >/dev/null 2>&1; then
  rate_limits_now=$(gaia_rate_limits_now 2>/dev/null) || rate_limits_now=""
fi
if [ -n "$rate_limits_now" ] && command -v gaia_statusline_rate_limits >/dev/null 2>&1; then
  gaia_statusline_rate_limits "$STATE_ROOT" "$rate_limits_now" "$session_id" "$five_hour_percentage" "$five_hour_resets_at" "$seven_day_percentage" "$seven_day_resets_at" >/dev/null 2>&1 || true
fi

# ---------- Left side ----------
# First match wins: the user's own global `statusLine.command`, then the ported
# default (project, branch, model and effort, context bar, usage windows), then
# the bare label.
# A machine whose opt-ins file (main's .gaia/local/settings.json, written by
# /setup-gaia) says statusline.left "gaia" skips the global command. Any other
# value, a missing key, or a file without version 1 or that does not parse
# keeps the global command, which is the behavior with no file at all.
left=""
left_choice=""
if [ -f "$STATE_ROOT/.gaia/local/settings.json" ] && command -v jq >/dev/null 2>&1; then
  left_choice=$(jq -r 'if type == "object" and .version == 1 and (.statusline | type) == "object" and .statusline.left == "gaia" then "gaia" else empty end' "$STATE_ROOT/.gaia/local/settings.json" 2>/dev/null)
fi
if [ "$GAIA_STATUSLINE_NESTED" != "1" ] && [ "$left_choice" != "gaia" ]; then
  user_command=""
  if [ -f "$HOME/.claude/settings.json" ] && command -v jq >/dev/null 2>&1; then
    user_command=$(jq -r '.statusLine.command // empty' "$HOME/.claude/settings.json" 2>/dev/null)
  fi
  # Skip if it points back at this wrapper (avoid recursion).
  case "$user_command" in
    *gaia-statusline.sh*) user_command="" ;;
  esac
  if [ -n "$user_command" ]; then
    left=$(printf '%s' "$input" | GAIA_STATUSLINE_NESTED=1 bash -c "$user_command" 2>/dev/null)
  fi
fi

if [ -z "$left" ] && [ -f "$GAIA_DIRECTORY/statusline/gaia-statusline-left.sh" ]; then
  # shellcheck source=/dev/null
  . "$GAIA_DIRECTORY/statusline/gaia-statusline-left.sh" 2>/dev/null || true
  if command -v gaia_statusline_left >/dev/null 2>&1; then
    if gaia_statusline_left "$STATE_ROOT" "$session_directory" "$IS_WORKTREE" "$model_name" "$effort_level" "$context_percentage" "$context_window_size" "$context_used_tokens" "$_GAIA_RATE_LIMITS_FIVE_HOUR_PERCENTAGE" "$_GAIA_RATE_LIMITS_FIVE_HOUR_RESETS_AT" "$_GAIA_RATE_LIMITS_SEVEN_DAY_PERCENTAGE" "$_GAIA_RATE_LIMITS_SEVEN_DAY_RESETS_AT" "$rate_limits_now" "$context_compaction_tokens" 2>/dev/null; then
      left="$_GAIA_STATUSLINE_LEFT"
    fi
  fi
fi

[ -z "$left" ] && left="Claude Code"

CHECK_SCRIPT="$STATE_ROOT/.gaia/scripts/check-updates.sh"
DEBT_REFRESH_SCRIPT="$STATE_ROOT/.gaia/scripts/debt-count-refresh.sh"

# ---------- Right side ----------
right=""
right_padding=0
if [ -f "$GAIA_DIRECTORY/statusline/gaia-statusline-right.sh" ]; then
  # shellcheck source=/dev/null
  . "$GAIA_DIRECTORY/statusline/gaia-statusline-right.sh" 2>/dev/null || true
  if command -v gaia_statusline_right >/dev/null 2>&1; then
    if gaia_statusline_right "$GAIA_DIRECTORY" "$STATE_ROOT" "$IS_WORKTREE" "$left" 2>/dev/null; then
      right="$_GAIA_STATUSLINE_RIGHT"
      right_padding="$_GAIA_STATUSLINE_RIGHT_PADDING"
    fi
  fi
fi

# Fire the background refreshers; never block. Both are run from the MAIN
# checkout's copy, so both write the one shared cache this script has just
# read. Firing a worktree's own copy would refresh a cache nobody reads: each
# refresher derives its paths from its own install path, so the worktree's
# copy writes the worktree's `.gaia/local` -- and a segment fed by a cache that
# never refreshes is the silent death this script's shape exists to end, one
# hop further along.
#
# Gated on IS_WORKTREE independently of the right side's own gating, which
# has already returned: a linked worktree cannot act on
# either refresher's output, so neither fires from one. Main's own next
# render fires both past the TTL; no compensating fire is needed.

# The update-check refresher.
if [ -x "$CHECK_SCRIPT" ] && [ "$IS_WORKTREE" != "true" ]; then
  (cd "$STATE_ROOT" && nohup bash "$CHECK_SCRIPT" >/dev/null 2>&1 &) >/dev/null 2>&1
fi

# The independent debt-count refresher. Detached so the hot path stays
# no-network (the count above is read from the pinned cache only).
if [ -x "$DEBT_REFRESH_SCRIPT" ] && [ "$IS_WORKTREE" != "true" ]; then
  (cd "$STATE_ROOT" && nohup bash "$DEBT_REFRESH_SCRIPT" >/dev/null 2>&1 &) >/dev/null 2>&1
fi

# ---------- Compose with right-alignment ----------
if [ -z "$right" ]; then
  printf '%b' "$left"
  exit 0
fi

spaces=$(printf '%*s' "$right_padding" '')
printf '%b%s%s' "$left" "$spaces" "$right"
