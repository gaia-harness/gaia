#!/bin/bash
# GAIA project-scoped statusline.
#
# Reads JSON from stdin (Claude Code convention), prints a single line: the
# left side, then the GAIA nudges right-aligned beside it. Each side lives in
# its own sourced sibling, gaia-statusline-left.sh and gaia-statusline-right.sh;
# this script resolves the session's state, picks the left side, and composes
# the two.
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
# The context percentage and the usage windows are only drawn, never written
# (see rate-limits-reading.sh for the windows).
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
# the context percentage, model and effort, the usage windows); fields are
# joined by a control character no value contains, and a field that is absent or
# the wrong type comes out empty. Silent on jq failure: every field then reads
# empty and the render continues. Indexing a non-object
# throws and would fail the whole call, so `context_window`, `rate_limits` and
# its windows are narrowed before they are read.
session_id=""
session_directory=""
opened_folder=""
context_percentage=""
model_name=""
effort_level=""
five_hour_percentage=""
five_hour_resets_at=""
seven_day_percentage=""
seven_day_resets_at=""
fields=$(printf '%s' "$input" | jq -r '
  def printable_string: if type == "string" then gsub("[\u0000-\u001f]"; "") else "" end;
  def whole_percentage: if type == "number" and . >= 0 and . <= 999 then (round | tostring) else "" end;
  def epoch_seconds: if type == "number" and . >= 1 and . <= 999999999999 then (floor | tostring) else "" end;
  (.rate_limits | if type == "object" then . else {} end) as $rate_limits
  | ($rate_limits.five_hour | if type == "object" then . else {} end) as $five_hour
  | ($rate_limits.seven_day | if type == "object" then . else {} end) as $seven_day
  | (.context_window | if type == "object" then . else {} end) as $context
  | [ (.session_id | printable_string),
      ((.workspace.current_dir // .cwd) | printable_string),
      (.workspace.project_dir | printable_string),
      ($context.used_percentage | whole_percentage),
      (.model.display_name | printable_string),
      (.effort.level | printable_string),
      ($five_hour.used_percentage | whole_percentage),
      ($five_hour.resets_at | epoch_seconds),
      ($seven_day.used_percentage | whole_percentage),
      ($seven_day.resets_at | epoch_seconds) ]
  | join("\u001f")' 2>/dev/null) || fields=""
IFS=$'\037' read -r session_id session_directory opened_folder context_percentage model_name effort_level five_hour_percentage five_hour_resets_at seven_day_percentage seven_day_resets_at <<<"$fields"
[ -n "$session_directory" ] || session_directory="$PROJECT_ROOT"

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

# ---------- Usage windows ----------
# The four values GAIA's left side draws: the payload's own windows, else the
# stored ones, and the percentages where they turn yellow and red. With a library
# absent nothing is set and no usage segment renders. `now` is read once here and
# handed to the left side.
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
usage_levels=""
if [ -f "$GAIA_DIRECTORY/scripts/autonomy-lib.sh" ]; then
  # shellcheck source=/dev/null
  . "$GAIA_DIRECTORY/scripts/autonomy-lib.sh" 2>/dev/null || true
  usage_levels="${AUTONOMY_USAGE_DEFAULT_LEVELS:-}"
  # Most machines have no such file, and reading it takes git and jq.
  if [ -f "$STATE_ROOT/.gaia/local/protected/autonomy.json" ] && command -v autonomy_usage_levels >/dev/null 2>&1; then
    usage_levels=$(autonomy_usage_levels "$STATE_ROOT" 2>/dev/null) || usage_levels="${AUTONOMY_USAGE_DEFAULT_LEVELS:-}"
  fi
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
    if gaia_statusline_left "$STATE_ROOT" "$session_directory" "$IS_WORKTREE" "$model_name" "$effort_level" "$context_percentage" "$_GAIA_RATE_LIMITS_FIVE_HOUR_PERCENTAGE" "$_GAIA_RATE_LIMITS_FIVE_HOUR_RESETS_AT" "$_GAIA_RATE_LIMITS_SEVEN_DAY_PERCENTAGE" "$_GAIA_RATE_LIMITS_SEVEN_DAY_RESETS_AT" "$rate_limits_now" "$usage_levels" 2>/dev/null; then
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
    if gaia_statusline_right "$GAIA_DIRECTORY" "$STATE_ROOT" "$IS_WORKTREE" "$left" "$opened_folder" 2>/dev/null; then
      right="$_GAIA_STATUSLINE_RIGHT"
      right_padding="$_GAIA_STATUSLINE_RIGHT_PADDING"
    fi
  fi
fi

# Fire the background refreshers; never block. Both are run from the MAIN
# checkout's copy, because check-updates.sh measures the files of the checkout
# it sits in.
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
