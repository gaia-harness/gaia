# shellcheck shell=bash
#
# Shared context threshold lib. The ONE tracked place the context checkpoint
# line, the statusline bands and the unit round count are defined; the
# statusline and the audit-loop bound hook / evaluator both source it, so the
# bar color and the checkpoint can never disagree.
#
# Owns: the compaction point (where Claude Code auto-compacts the session),
# the checkpoint line (tokens capped by percent of the window and by the
# compaction point), the yellow/red/fire/skull bands (and the at-or-past-red
# predicate), K (rounds per unit), the freshness window for a context reading,
# the per-session context file (path, write, read), and the per-session effort
# reading beside it (path, write, read). The any-age reader and the session
# save target live in context-any-age-lib.sh, which sources this.
# Does not own: the round count, the grant size or the rubric defaults; those
# stay in audit-loop-eval.sh.
#
# Compaction point. Claude Code compacts a session at a token count, not at the
# end of the window (https://code.claude.com/docs/en/model-config, auto-compact
# window). Its setting resolves, highest first: the CLAUDE_CODE_AUTO_COMPACT_WINDOW
# environment variable, the --autocompact launch flag, the current model's
# modelSettings.<model>.autoCompactWindow (what /autocompact writes), the
# top-level autoCompactWindow, then auto: 400K on a window above 200K, else the
# window. Each settings key may sit in any settings file, and the files merge
# by https://code.claude.com/docs/en/settings precedence, highest first:
# managed (managed-settings.d/*.json, a later name winning, over
# managed-settings.json), command line, project local (.claude/settings.local.json), shared
# project (.claude/settings.json), user (${CLAUDE_CONFIG_DIR:-~/.claude}/settings.json).
# Limits: the launch flag and --settings are invisible to a child process,
# so a session started with either reads the files' value instead. A source
# holding an unusable value is skipped, as Claude Code skips it.
# Compaction runs a little before the setting: the docs give about 367K for a
# 400K setting and about 967K for 1M. TRIGGER_GAP is an estimate read off
# those two examples, not a documented formula. Only the statusline sees the
# model and the window together, so it resolves the point and stores it in
# the session's context file. The checkpoint hooks, the audit loop's line
# calls and the /gaia-next handoff take it from there, or the window's
# auto default when the file holds none; the session-start hook resolves it
# for the default window. The override's clamp reads the default window's
# point, since the audit loop freezes its value for the whole branch.
#
# Bands step down from the compaction point C: skull at C minus one step,
# fire at C minus two, and red at most C minus three, so a handoff started at
# any band finishes before compaction can drop its in-flight state. The step
# is BAND_STEP, or C / BAND_STEP_DIVISOR when that is smaller, so a lowered
# compaction point still keeps the bands in order.
#
# Override rule. An optional machine-local file, <main>/.gaia/local/protected/checkpoint-override.json,
# sets the line's token count, for example {"version":1,"context_checkpoint":{"ask_tokens":250000}}
# (version 1 is required). ask_tokens is honoured from MINIMUM to C minus three
# steps, clamped to the nearer end outside it, and 0 turns the checkpoint off; an absent key
# or file reads as the default, and an invalid one as the default with a
# warning, whose text the session-start hook owns. Claude's tool writes to the
# file are denied by block-audit-loop-write.sh, except the spellings under its
# WHAT IS NOT COVERED. A raise or off that slips past still waits for the next
# branch (the frozen line), and the round-count fallback and hard round cap
# still bound the loop. The same file may also set the audit loop's round cap,
# {"audit_loop":{"round_cap":4}}: a whole number from 1 to the hard round cap;
# above it reads as the hard cap with a notice, and anything else is invalid,
# which turns automatic continue and the hand-off off and leaves every
# checkpoint asking. It is parsed independently of ask_tokens, by
# gaia_loop_round_cap_state in audit-loop-automatic-lib.sh. The window share stays internal,
# because a lowered share would undercut the minimum on a large window.
#
# Low confidence: the shipped defaults are tunable estimates, not measured
# facts. Their evidence lives in research notes, not here.
#
# Sourcing defines constants and functions only and runs no external command,
# so it is safe in the statusline's hot path, under `set -u`, and with PATH
# empty. Bash 3.2 compatible, integer arithmetic only, never `cd`s, and has no
# `set -e`. Double-sourcing is a no-op.

[ -n "${_GAIA_CONTEXT_LIBRARY_LOADED:-}" ] && return 0
_GAIA_CONTEXT_LIBRARY_LOADED=1

GAIA_CONTEXT_ASK_TOKENS_DEFAULT=300000
# Below the minimum a session asks to clear before ordinary work, an audit
# included, can finish. The maximum is not a constant: it is three band steps
# below the compaction point, gaia_context_ask_tokens_maximum.
GAIA_CONTEXT_ASK_TOKENS_MINIMUM=200000
GAIA_CONTEXT_ASK_WINDOW_PERCENT_DEFAULT=50
GAIA_CONTEXT_COMPACTION_AUTO_SETTING=400000
GAIA_CONTEXT_COMPACTION_AUTO_WINDOW_LIMIT=200000
GAIA_CONTEXT_COMPACTION_SETTING_MINIMUM=100000
GAIA_CONTEXT_COMPACTION_TRIGGER_GAP=33000
# A step covers one handoff (the save, the usage join line, the printed
# prompt) plus one large tool result landing between two statusline renders.
GAIA_CONTEXT_BAND_STEP=25000
GAIA_CONTEXT_BAND_STEP_DIVISOR=6
# Where Claude Code looks for managed settings: macOS, then Linux.
_GAIA_CONTEXT_MANAGED_SETTINGS_DIRECTORIES=("/Library/Application Support/ClaudeCode" "/etc/claude-code")
# shellcheck disable=SC2034 # read by the bound hook and the evaluator that source this lib
GAIA_CONTEXT_UNIT_ROUNDS=3
# Yellow is a share of red so it always comes first: 5/6 of a 300,000 line
# is 250,000.
GAIA_CONTEXT_YELLOW_NUMERATOR=5
GAIA_CONTEXT_YELLOW_DENOMINATOR=6
GAIA_CONTEXT_YELLOW_WINDOW_PERCENT=30
GAIA_CONTEXT_FRESH_SECONDS=1800
GAIA_CONTEXT_FILE_VERSION=1
GAIA_CONTEXT_EFFORT_FILE_VERSION=1
GAIA_CONTEXT_DEFAULT_WINDOW=1000000
GAIA_CONTEXT_YIELD_LIMIT=2
# shellcheck disable=SC2034 # read by the sub-agent hook that sources this lib
GAIA_CONTEXT_TRANSCRIPT_HEAD_BYTES=65536
GAIA_CONTEXT_TRANSCRIPT_TAIL_BYTES=65536
GAIA_CONTEXT_TRANSCRIPT_WIDE_BYTES=262144

# A reader treats a reading written this many seconds in the future as still
# plausible: the writer (statusline) and the reader (hook) are separate
# processes and their clocks may differ slightly.
_GAIA_CONTEXT_SKEW_SECONDS=60

# gaia_context_is_session_id <s>: rc 0 for a UUID-shaped id. Builtins only.
gaia_context_is_session_id() {
  local regex='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  [[ ${1:-} =~ $regex ]]
}

# gaia_context_file <main-root> <session_id>: print the context file path.
gaia_context_file() {
  gaia_context_is_session_id "${2:-}" || return 1
  printf '%s/.gaia/local/cache/shared/context/%s.json\n' "${1:-}" "$2"
}

# gaia_context_compaction_setting_tokens <value>: print the token count an
# auto-compact setting names, or "auto"; rc 1 for a value Claude Code would not
# use. Accepts a token count, a k or M suffix, and a bare 100 to 1000 meaning
# thousands, the forms /autocompact takes. Builtins only.
gaia_context_compaction_setting_tokens() {
  local value="${1:-}" tokens
  case "$value" in
    auto | AUTO | Auto) printf 'auto\n'; return 0 ;;
  esac
  if [[ $value =~ ^([0-9]{1,9})$ ]]; then
    tokens=$((10#${BASH_REMATCH[1]}))
    [ "$tokens" -ge 100 ] && [ "$tokens" -le 1000 ] && tokens=$((tokens * 1000))
  elif [[ $value =~ ^([0-9]{1,6})[kK]$ ]]; then
    tokens=$((10#${BASH_REMATCH[1]} * 1000))
  elif [[ $value =~ ^([0-9]{1,3})[mM]$ ]]; then
    tokens=$((10#${BASH_REMATCH[1]} * 1000000))
  else
    return 1
  fi
  [ "$tokens" -ge "$GAIA_CONTEXT_COMPACTION_SETTING_MINIMUM" ] || return 1
  printf '%s\n' "$tokens"
}

# gaia_context_compaction_from_setting <setting> <window_size>: print the token
# count compaction runs at for a setting (tokens or "auto") on a window. The
# setting is capped at the window, and the gap below it is TRIGGER_GAP or a
# sixth of the setting (BAND_STEP_DIVISOR), whichever is smaller. rc 2 on a
# bad argument.
gaia_context_compaction_from_setting() {
  local regex='^[0-9]{1,12}$' setting="${1:-}" window gap
  [[ ${2:-} =~ $regex ]] && [ "$((10#$2))" -gt 0 ] || return 2
  window=$((10#$2))
  if [ "$setting" = auto ]; then
    setting=$window
    [ "$window" -gt "$GAIA_CONTEXT_COMPACTION_AUTO_WINDOW_LIMIT" ] && setting=$GAIA_CONTEXT_COMPACTION_AUTO_SETTING
  fi
  [[ $setting =~ $regex ]] || return 2
  setting=$((10#$setting))
  [ "$setting" -gt "$window" ] && setting=$window
  gap=$((setting / GAIA_CONTEXT_BAND_STEP_DIVISOR))
  [ "$gap" -gt "$GAIA_CONTEXT_COMPACTION_TRIGGER_GAP" ] && gap=$GAIA_CONTEXT_COMPACTION_TRIGGER_GAP
  printf '%s\n' "$((setting - gap))"
}

# gaia_context_compaction_point <window_size> <model_id> <project_root>: print
# the token count this session compacts at, resolved from the sources and in
# the order the header gives. An unusable value falls through to the next
# source; a missing jq, no settings file, or no usable value anywhere reads
# auto. rc 2 on a bad window.
gaia_context_compaction_point() {
  local window="${1:-}" model="${2:-}" project="${3:-}" model_base setting="" value="" directory file candidate
  local -a files=()
  gaia_context_compaction_from_setting auto "$window" >/dev/null || return 2
  if [ -n "${CLAUDE_CODE_AUTO_COMPACT_WINDOW:-}" ]; then
    setting=$(gaia_context_compaction_setting_tokens "$CLAUDE_CODE_AUTO_COMPACT_WINDOW") || setting=""
  fi
  if [ -z "$setting" ] && command -v jq >/dev/null 2>&1; then
    # Lowest precedence first: jq's object merge lets a later file win per key.
    for file in "${CLAUDE_CONFIG_DIR:-${HOME:-}/.claude}/settings.json" "$project/.claude/settings.json" "$project/.claude/settings.local.json"; do
      [ -f "$file" ] && files+=("$file")
    done
    for directory in ${_GAIA_CONTEXT_MANAGED_SETTINGS_DIRECTORIES[@]+"${_GAIA_CONTEXT_MANAGED_SETTINGS_DIRECTORIES[@]}"}; do
      [ -f "$directory/managed-settings.json" ] && files+=("$directory/managed-settings.json")
      for file in "$directory"/managed-settings.d/*.json; do
        [ -f "$file" ] && files+=("$file")
      done
    done
    # A [1m] or date suffix names the same modelSettings entry as the bare id.
    model_base="${model%%\[*}"
    [[ $model_base =~ ^(.+)-[0-9]{8}$ ]] && model_base="${BASH_REMATCH[1]}"
    if [ "${#files[@]}" -gt 0 ]; then
      value=$(jq -rn --arg model "$model" --arg model_base "$model_base" '
        def window_of: if type == "object" then .autoCompactWindow else null end
          | if type == "number" or type == "string" then tostring else null end;
        (reduce inputs as $file ({}; . * ($file | if type == "object" then . else {} end))) as $settings
        | ($settings.modelSettings | if type == "object" then . else {} end) as $models
        | ([$model, $model_base] | map(select(. != "") | $models[.] | window_of) | map(select(. != null))) as $per_model
        | [$per_model[], ($settings | window_of)] | map(select(. != null)) | join("\n")' ${files[@]+"${files[@]}"} 2>/dev/null) || value=""
      while IFS= read -r candidate; do
        setting=$(gaia_context_compaction_setting_tokens "$candidate") && break
        setting=""
      done <<<"$value"
    fi
  fi
  gaia_context_compaction_from_setting "${setting:-auto}" "$window"
}

# gaia_context_band_step <compaction_tokens>: print the token distance between
# the bands that step down from the compaction point.
gaia_context_band_step() {
  local step=$((${1:-0} / GAIA_CONTEXT_BAND_STEP_DIVISOR))
  [ "$step" -gt "$GAIA_CONTEXT_BAND_STEP" ] && step=$GAIA_CONTEXT_BAND_STEP
  printf '%s\n' "$step"
}

# gaia_context_ask_tokens_maximum <compaction_tokens>: print the highest line
# an override may set, three band steps below the compaction point.
gaia_context_ask_tokens_maximum() {
  local regex='^[0-9]{1,12}$' step
  [[ ${1:-} =~ $regex ]] || return 2
  step=$(gaia_context_band_step "$((10#$1))")
  printf '%s\n' "$((10#$1 - 3 * step))"
}

# _gaia_context_compaction_or_default <compaction_tokens or empty> <window_size>:
# print the given point when it is a positive whole number, else the window's
# auto default.
_gaia_context_compaction_or_default() {
  local regex='^[1-9][0-9]{0,11}$'
  if [[ ${1:-} =~ $regex ]]; then
    printf '%s\n' "$1"
  else
    gaia_context_compaction_from_setting auto "${2:-}"
  fi
}

# gaia_context_override_state <main-root> [<compaction_tokens>]: print "<status> <ask_tokens used> <value read>",
# status one of absent|ok|off|clamped-low|clamped-high|invalid, and "-" when
# no whole number was read. The maximum comes from the compaction point, the
# default window's auto point when none is given; a minimum or default above
# that maximum gives way to it. A missing jq reads as invalid: the file is there
# and cannot be honoured.
gaia_context_override_state() {
  local file="${1:-}/.gaia/local/protected/checkpoint-override.json" fields default_tokens="$GAIA_CONTEXT_ASK_TOKENS_DEFAULT"
  local compaction maximum minimum="$GAIA_CONTEXT_ASK_TOKENS_MINIMUM"
  compaction=$(_gaia_context_compaction_or_default "${2:-}" "$GAIA_CONTEXT_DEFAULT_WINDOW")
  maximum=$(gaia_context_ask_tokens_maximum "$compaction") || maximum=$default_tokens
  [ "$minimum" -gt "$maximum" ] && minimum=$maximum
  [ "$default_tokens" -gt "$maximum" ] && default_tokens=$maximum
  [ -f "$file" ] || { printf 'absent %s -\n' "$default_tokens"; return 0; }
  if command -v jq >/dev/null 2>&1; then
    fields=$(jq -r --argjson default_tokens "$default_tokens" --argjson minimum "$minimum" --argjson maximum "$maximum" '
      if type != "object" or .version != 1 then "invalid \($default_tokens) -"
      elif .context_checkpoint == null then "absent \($default_tokens) -"
      elif (.context_checkpoint | type) != "object" then "invalid \($default_tokens) -"
      elif (.context_checkpoint | has("ask_tokens") | not) then "absent \($default_tokens) -"
      else .context_checkpoint.ask_tokens as $tokens
        | if ($tokens | type) != "number" or $tokens != ($tokens | floor) or $tokens < 0 then "invalid \($default_tokens) -"
          elif $tokens == 0 then "off 0 0"
          elif $tokens < $minimum then "clamped-low \($minimum) \($tokens)"
          elif $tokens > $maximum then "clamped-high \($maximum) \($tokens)"
          else "ok \($tokens) \($tokens)" end
      end' "$file" 2>/dev/null) || fields=""
    if [[ $fields =~ ^(absent|ok|off|clamped-low|clamped-high|invalid)\ [0-9]{1,12}\ ([0-9][0-9.eE+]{0,24}|-)$ ]]; then
      printf '%s\n' "$fields"
      return 0
    fi
  fi
  printf 'invalid %s -\n' "$default_tokens"
}

# gaia_context_override <main-root> [<compaction_tokens>]: print "<ask_tokens> <ask_window_pct>", the
# pair every line consumer reads; ask_tokens 0 means the checkpoint is off.
gaia_context_override() {
  local tokens
  read -r _ tokens _ <<<"$(gaia_context_override_state "${1:-}" "${2:-}")"
  printf '%s %s\n' "$tokens" "$GAIA_CONTEXT_ASK_WINDOW_PERCENT_DEFAULT"
}

# gaia_context_line <window_size> <ask_tokens> <ask_window_pct> [<compaction_tokens>]:
# ask_tokens capped by the window share and by three band steps below the
# compaction point (the window's auto point when none is given). ask_tokens 0
# (checkpoint off) prints 0, which gaia_context_bands refuses.
gaia_context_line() {
  local regex='^[0-9]{1,12}$' cap compaction_cap compaction
  [[ ${1:-} =~ $regex && ${2:-} =~ $regex && ${3:-} =~ $regex ]] || return 2
  cap=$((10#$1 * 10#$3 / 100))
  if [ "$((10#$1))" -gt 0 ]; then
    compaction=$(_gaia_context_compaction_or_default "${4:-}" "$1") || return 2
    compaction_cap=$(gaia_context_ask_tokens_maximum "$compaction") || return 2
    [ "$compaction_cap" -lt "$cap" ] && cap=$compaction_cap
  fi
  if [ "$((10#$2))" -lt "$cap" ]; then printf '%s\n' "$((10#$2))"; else printf '%s\n' "$cap"; fi
}

# gaia_context_bands <window_size> <line> [<compaction_tokens>]: print
# "<yellow> <red> <fire> <skull>", fire and skull stepped down from the
# compaction point (the window's auto point when none is given) and never
# below the line. rc 1 on a zero line: with the checkpoint off there are no
# bands, and zero thresholds would read every reading as skull.
gaia_context_bands() {
  local regex='^[0-9]{1,12}$' yellow percent_anchor compaction step fire skull red
  [[ ${1:-} =~ $regex && ${2:-} =~ $regex ]] || return 2
  [ "$((10#$2))" -gt 0 ] || return 1
  [ "$((10#$1))" -gt 0 ] || return 2
  red=$((10#$2))
  yellow=$((red * GAIA_CONTEXT_YELLOW_NUMERATOR / GAIA_CONTEXT_YELLOW_DENOMINATOR))
  percent_anchor=$((10#$1 * GAIA_CONTEXT_YELLOW_WINDOW_PERCENT / 100))
  [ "$percent_anchor" -lt "$yellow" ] && yellow=$percent_anchor
  compaction=$(_gaia_context_compaction_or_default "${3:-}" "$1") || return 2
  step=$(gaia_context_band_step "$compaction")
  fire=$((compaction - 2 * step))
  skull=$((compaction - step))
  [ "$fire" -lt "$red" ] && fire=$red
  [ "$skull" -lt "$fire" ] && skull=$fire
  printf '%s %s %s %s\n' "$yellow" "$red" "$fire" "$skull"
}

# gaia_context_write <main-root> <session_id> <used_percentage> <used_tokens> <window_size> <epoch> [<compaction_tokens>]
# Atomic: write <file>.tmp.$$ beside the target, then mv -f. The `.tmp.<pid>`
# pattern is what the state housekeeping sweep removes when orphaned. The
# compaction point is an optional field, so a reader that predates it still
# parses the file; a value that is not a positive whole number is left out.
gaia_context_write() {
  local root="${1:-}" session_id="${2:-}" used_percentage="${3:-}" tokens="${4:-}" window="${5:-}" epoch="${6:-}" compaction="${7:-}"
  local integer_pattern='^[0-9]{1,12}$' percentage_pattern='^[0-9]{1,3}(\.[0-9]{1,6})?$' compaction_pattern='^[1-9][0-9]{0,11}$'
  local file directory temporary_file compaction_field=""
  [[ $tokens =~ $integer_pattern && $window =~ $integer_pattern && $epoch =~ $integer_pattern && $used_percentage =~ $percentage_pattern ]] || return 1
  [[ $compaction =~ $compaction_pattern ]] && compaction_field=",\"compaction_tokens\":$compaction"
  file=$(gaia_context_file "$root" "$session_id") || return 1
  directory="${file%/*}"
  mkdir -p "$directory" 2>/dev/null || return 1
  temporary_file="$file.tmp.$$"
  printf '{"version":%s,"session_id":"%s","used_percentage":%s,"used_tokens":%s,"context_window_size":%s,"written_at":%s%s}\n' \
    "$GAIA_CONTEXT_FILE_VERSION" "$session_id" "$used_percentage" "$tokens" "$window" "$epoch" "$compaction_field" >"$temporary_file" 2>/dev/null || { rm -f "$temporary_file"; return 1; }
  mv -f "$temporary_file" "$file" 2>/dev/null || { rm -f "$temporary_file"; return 1; }
}

# _gaia_context_parse_reading <main-root> <session_id> <now-epoch>: the one
# parse of a context reading (version, whole numbers, skew), shared by the
# readers. Sets _gaia_context_reading_used, _gaia_context_reading_window,
# _gaia_context_reading_written and _gaia_context_reading_compaction (empty when
# the file holds no compaction point) and returns 0, else returns 1 missing,
# 2 unparseable or 3 future. It hands its fields back in variables because a
# `$( )` around it would add a fork to the checkpoint injection's timed path.
_gaia_context_parse_reading() {
  local file reading_fields integer_pattern='^[0-9]{1,12}$'
  file=$(gaia_context_file "${1:-}" "${2:-}") || return 1
  [[ ${3:-} =~ $integer_pattern ]] || return 2
  [ -f "$file" ] || return 1
  command -v jq >/dev/null 2>&1 || return 2
  reading_fields=$(jq -r --argjson version "$GAIA_CONTEXT_FILE_VERSION" '
    def whole: type == "number" and . == floor and . >= 0;
    if type == "object" and .version == $version and (.used_tokens | whole) and (.context_window_size | whole) and (.written_at | whole)
    then "\(.used_tokens) \(.context_window_size) \(.written_at) \(if (.compaction_tokens | whole) and .compaction_tokens > 0 then .compaction_tokens else "-" end)" else empty end' "$file" 2>/dev/null) || reading_fields=""
  [[ $reading_fields =~ ^[0-9]{1,12}\ [0-9]{1,12}\ [0-9]{1,12}\ ([0-9]{1,12}|-)$ ]] || return 2
  read -r _gaia_context_reading_used _gaia_context_reading_window _gaia_context_reading_written _gaia_context_reading_compaction <<<"$reading_fields"
  [ "$_gaia_context_reading_compaction" != - ] || _gaia_context_reading_compaction=""
  [ "$_gaia_context_reading_written" -gt $(($3 + _GAIA_CONTEXT_SKEW_SECONDS)) ] && return 3
  return 0
}

# gaia_context_read <main-root> <session_id> <now-epoch>: one line, either
# "fresh <used_tokens> <window_size>" (rc 0) or missing|stale|future|unparseable (rc 1).
# Called outside a command substitution it also leaves the parse's reading
# variables set, the compaction point among them.
gaia_context_read() {
  local parse_status=0
  _gaia_context_parse_reading "${1:-}" "${2:-}" "${3:-}" || parse_status=$?
  case $parse_status in
    1) printf 'missing\n'; return 1 ;;
    2) printf 'unparseable\n'; return 1 ;;
    3) printf 'future\n'; return 1 ;;
  esac
  if [ $(($3 - _gaia_context_reading_written)) -gt "$GAIA_CONTEXT_FRESH_SECONDS" ]; then
    printf 'stale\n'
    return 1
  fi
  printf 'fresh %s %s\n' "$_gaia_context_reading_used" "$_gaia_context_reading_window"
}

# gaia_context_is_effort_level <level>: rc 0 for a level Claude Code reports.
gaia_context_is_effort_level() {
  case "${1:-}" in
    low | medium | high | xhigh | max) return 0 ;;
    *) return 1 ;;
  esac
}

# gaia_context_effort_file <main-root> <session_id>: print the effort file path.
gaia_context_effort_file() {
  gaia_context_is_session_id "${2:-}" || return 1
  printf '%s/.gaia/local/cache/shared/context/%s.effort.json\n' "${1:-}" "$2"
}

# gaia_context_effort_write <main-root> <session_id> <level> <epoch>
# A sibling of the context file, not a field on it, so no reader of the context
# file changes. Atomic the same way: the `.tmp.<pid>` orphan rule covers it.
gaia_context_effort_write() {
  local root="${1:-}" session_id="${2:-}" level="${3:-}" epoch="${4:-}"
  local integer_pattern='^[0-9]{1,12}$' file directory temporary_file
  gaia_context_is_effort_level "$level" || return 1
  [[ $epoch =~ $integer_pattern ]] || return 1
  file=$(gaia_context_effort_file "$root" "$session_id") || return 1
  directory="${file%/*}"
  mkdir -p "$directory" 2>/dev/null || return 1
  temporary_file="$file.tmp.$$"
  printf '{"version":%s,"session_id":"%s","effort":"%s","written_at":%s}\n' \
    "$GAIA_CONTEXT_EFFORT_FILE_VERSION" "$session_id" "$level" "$epoch" >"$temporary_file" 2>/dev/null || { rm -f "$temporary_file"; return 1; }
  mv -f "$temporary_file" "$file" 2>/dev/null || { rm -f "$temporary_file"; return 1; }
}

# gaia_context_effort_read <main-root> <session_id>: print the level and return
# 0, or print nothing and return 1. No freshness window: the value is the level
# last seen, whatever its age, and the context directory's age sweep bounds it.
gaia_context_effort_read() {
  local file level
  file=$(gaia_context_effort_file "${1:-}" "${2:-}") || return 1
  [ -f "$file" ] || return 1
  command -v jq >/dev/null 2>&1 || return 1
  level=$(jq -r --argjson version "$GAIA_CONTEXT_EFFORT_FILE_VERSION" --arg session_id "$2" '
    if type == "object" and .version == $version and .session_id == $session_id and (.effort | type) == "string"
    then .effort else empty end' "$file" 2>/dev/null) || return 1
  gaia_context_is_effort_level "$level" || return 1
  printf '%s\n' "$level"
}

# gaia_context_effective_line <main-root> <window_size> [<compaction_tokens>]: the
# checkpoint line with the override applied, 0 when it turns the checkpoint
# off. rc 2 on a non-integer window.
gaia_context_effective_line() {
  local override_values ask_tokens ask_window_percent
  override_values=$(gaia_context_override "${1:-}" "${3:-}") || return 2
  read -r ask_tokens ask_window_percent <<<"$override_values"
  gaia_context_line "${2:-}" "$ask_tokens" "$ask_window_percent" "${3:-}"
}

# gaia_context_session_compaction <main-root> <session_id> <window_size>: print
# the compaction point the session's context file holds, whatever its age,
# when it was written for this window; else the window's auto point. rc 2 on
# a bad window.
gaia_context_session_compaction() {
  local regex='^[1-9][0-9]{0,11}$' now="${EPOCHSECONDS:-}"
  [[ ${3:-} =~ $regex ]] || return 2
  [ -n "$now" ] || now=$(date +%s 2>/dev/null) || now=0
  if _gaia_context_parse_reading "${1:-}" "${2:-}" "$now" && [ -n "$_gaia_context_reading_compaction" ] &&
    [ "$_gaia_context_reading_window" = "$3" ]; then
    printf '%s\n' "$_gaia_context_reading_compaction"
    return 0
  fi
  gaia_context_compaction_from_setting auto "$3"
}

# gaia_context_band <used_tokens> <window_size> <line> [<compaction_tokens>]: green|yellow|red|fire|skull.
# A reading at or past a threshold is in that band, the same comparisons the
# statusline makes. rc 1 and no band on a zero line (checkpoint off), rc 2 on a
# bad argument.
gaia_context_band() {
  local regex='^[0-9]{1,12}$' bands yellow red fire skull
  [[ ${1:-} =~ $regex ]] || return 2
  bands=$(gaia_context_bands "${2:-}" "${3:-}" "${4:-}") || return $?
  read -r yellow red fire skull <<<"$bands"
  if [ "$((10#$1))" -ge "$skull" ]; then
    printf 'skull\n'
  elif [ "$((10#$1))" -ge "$fire" ]; then
    printf 'fire\n'
  elif [ "$((10#$1))" -ge "$red" ]; then
    printf 'red\n'
  elif [ "$((10#$1))" -ge "$yellow" ]; then
    printf 'yellow\n'
  else
    printf 'green\n'
  fi
}

# gaia_context_band_at_or_past_line <band>: rc 0 for red, fire or skull, rc 1 otherwise.
gaia_context_band_at_or_past_line() {
  case "${1:-}" in red | fire | skull) return 0 ;; *) return 1 ;; esac
}

# gaia_context_summary <used_tokens> <window_size>: "Context P% (Uk of Wk)", or
# "Context unavailable" for a zero window. rc 2 on a non-integer argument.
gaia_context_summary() {
  local regex='^[0-9]{1,12}$'
  [[ ${1:-} =~ $regex && ${2:-} =~ $regex ]] || return 2
  if [ "$((10#$2))" -le 0 ]; then
    printf 'Context unavailable\n'
    return 0
  fi
  printf 'Context %s%% (%sk of %sk)\n' "$((10#$1 * 100 / 10#$2))" "$((10#$1 / 1000))" "$((10#$2 / 1000))"
}

# gaia_context_yield_limit: print how many yields a unit of work is allowed.
gaia_context_yield_limit() {
  printf '%s\n' "$GAIA_CONTEXT_YIELD_LIMIT"
}

# gaia_context_last_window <main-root> <session_id>: print the session's
# context_window_size whatever the age of its reading (the window is fixed per
# session; freshness governs tokens, not window). rc 1 with no stdout when the
# file is missing, unparseable, a wrong version, or the window is not a
# positive whole number.
gaia_context_last_window() {
  local file window integer_pattern='^[0-9]{1,12}$'
  file=$(gaia_context_file "${1:-}" "${2:-}") || return 1
  [ -f "$file" ] || return 1
  command -v jq >/dev/null 2>&1 || return 1
  window=$(jq -r --argjson version "$GAIA_CONTEXT_FILE_VERSION" '
    if type == "object" and .version == $version
      and (.context_window_size | type == "number" and . == floor and . >= 1)
    then .context_window_size else empty end' "$file" 2>/dev/null) || return 1
  [[ $window =~ $integer_pattern ]] || return 1
  printf '%s\n' "$window"
}

# gaia_context_subagent_window <main-root> <session_id> <reading_tokens>: print
# the window a sub-agent's bands use. The main session's window stands while the
# reading fits inside it; a larger reading proves a larger window, so the
# default applies, as it does with no usable main reading. rc 2 on a
# non-integer reading.
gaia_context_subagent_window() {
  local integer_pattern='^[0-9]{1,12}$' last_window
  [[ ${3:-} =~ $integer_pattern ]] || return 2
  if last_window=$(gaia_context_last_window "${1:-}" "${2:-}") && [ "$((10#$3))" -le "$last_window" ]; then
    printf '%s\n' "$last_window"
  else
    printf '%s\n' "$GAIA_CONTEXT_DEFAULT_WINDOW"
  fi
}

# _gaia_context_tail_reading <transcript_path> <bytes>: scan the last <bytes>
# bytes for the last assistant usage record. A read that did not start at byte
# 0 may open mid-line, so its first line is dropped. Lines are split first and
# only those holding a usage object get a regex, because a regex over the whole
# buffer is slow in bash 3.2.
_gaia_context_tail_reading() {
  local path="$1" bytes="$2" size buffer line index body nested
  local -a candidates=()
  local type_pattern='(^|[^\\])"type":"assistant"'
  local usage_pattern='(^|[^\\])"usage":\{([^{}]*(\{[^{}]*\}[^{}]*)*)\}'
  local nested_pattern='\{[^{}]*\}'
  local input_pattern='(^|[^\\])"input_tokens":([0-9]{1,12})([^0-9]|$)'
  local creation_pattern='(^|[^\\])"cache_creation_input_tokens":([0-9]{1,12})([^0-9]|$)'
  local read_pattern='(^|[^\\])"cache_read_input_tokens":([0-9]{1,12})([^0-9]|$)'
  local input_tokens creation_tokens read_tokens skip_first=0
  size=$(wc -c <"$path" 2>/dev/null) || return 1
  size=${size//[[:space:]]/}
  [ "$size" -gt "$bytes" ] && skip_first=1
  buffer=$(tail -c "$bytes" "$path" 2>/dev/null) || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    if [ "$skip_first" -eq 1 ]; then
      skip_first=0
      continue
    fi
    case $line in
      *'"usage":{'*) candidates+=("$line") ;;
    esac
  done <<<"$buffer"
  index=${#candidates[@]}
  while [ "$index" -gt 0 ]; do
    index=$((index - 1))
    line=${candidates[$index]}
    [[ $line =~ $type_pattern ]] || continue
    [[ $line =~ $usage_pattern ]] || continue
    body=${BASH_REMATCH[2]}
    while [[ $body =~ $nested_pattern ]]; do
      nested=${BASH_REMATCH[0]}
      body=${body/"$nested"/}
    done
    [[ $body =~ $input_pattern ]] || continue
    input_tokens=${BASH_REMATCH[2]}
    [[ $body =~ $creation_pattern ]] || continue
    creation_tokens=${BASH_REMATCH[2]}
    [[ $body =~ $read_pattern ]] || continue
    read_tokens=${BASH_REMATCH[2]}
    printf '%s\n' "$((10#$input_tokens + 10#$creation_tokens + 10#$read_tokens))"
    return 0
  done
  return 1
}

# gaia_context_transcript_reading <transcript_path>: print input + cache
# creation + cache read tokens of the last assistant usage record, read from
# the tail of the file and widened once when the tail holds none. A quote
# preceded by a backslash sits inside a JSON string (a tool result that printed
# a transcript) and never counts. rc 1 with no stdout when nothing is found.
gaia_context_transcript_reading() {
  local path="${1:-}" size
  [ -f "$path" ] && [ -r "$path" ] || return 1
  _gaia_context_tail_reading "$path" "$GAIA_CONTEXT_TRANSCRIPT_TAIL_BYTES" && return 0
  size=$(wc -c <"$path" 2>/dev/null) || return 1
  size=${size//[[:space:]]/}
  [ "$size" -gt "$GAIA_CONTEXT_TRANSCRIPT_TAIL_BYTES" ] || return 1
  _gaia_context_tail_reading "$path" "$GAIA_CONTEXT_TRANSCRIPT_WIDE_BYTES"
}
