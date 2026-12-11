#!/usr/bin/env bash
# shellcheck shell=bash
#
# The plain-assignment reading gaia_autonomy_bash_gate (autonomy-statements.sh)
# uses to expand a variable an earlier statement set into the later ones.
# Sourced by autonomy-gate.sh beside that library, whose
# _GAIA_AUTONOMY_PLAIN_ASSIGNMENT_REGEX and _GAIA_AUTONOMY_MAXIMUM_CHARACTERS it
# reads, and beside audit-loop-write-scan.sh, whose has_write_spelling it
# calls; defines functions and does no work at source time.
# Bash 3.2 compatible.

# Each plain assignment adds a bound value that every later statement is expanded
# against, so the work grows with their product. The bound values cap that
# product's factors, the expansions cap one budget summed across every
# statement of the command, and _GAIA_AUTONOMY_MAXIMUM_CHARACTERS caps the
# length of each expanded text, the expansions of one statement kept together,
# the expanded text of the whole command (gaia_autonomy_bash_gate), and the work
# of one statement, its combinations times its length, since each
# expansion walks the whole statement once per reference to a bound name and so
# costs time even when the bound value is empty and the output stays short;
# past any of them the gate reads the whole text, its assignment values
# included (_gaia_autonomy_assigned_values_gate below), which refuses more,
# never less, inside the 10 s hook timeout.
_GAIA_AUTONOMY_MAXIMUM_BOUND_VALUES=48
_GAIA_AUTONOMY_MAXIMUM_EXPANSIONS=64

# _gaia_autonomy_plain_assignments <statement>: rc 0 when every blank-separated
# word is a plain `NAME=value` or `NAME+=value`; on rc 0 fills
# _GAIA_AUTONOMY_ASSIGNED_NAMES, _GAIA_AUTONOMY_ASSIGNED_VALUES and
# _GAIA_AUTONOMY_ASSIGNED_APPENDS (1 for `+=`), one entry per word.
_gaia_autonomy_plain_assignments() {
  local -a words
  local word name
  _GAIA_AUTONOMY_ASSIGNED_NAMES=()
  _GAIA_AUTONOMY_ASSIGNED_VALUES=()
  _GAIA_AUTONOMY_ASSIGNED_APPENDS=()
  gaia_safe_read_words "$1" || {
    _GAIA_AUTONOMY_UNREAD=1
    return 1
  }
  words=(${GAIA_SAFE_WORDS[@]+"${GAIA_SAFE_WORDS[@]}"})
  [ "${#words[@]}" -gt 0 ] || return 1
  for word in ${words[@]+"${words[@]}"}; do
    [[ "$word" =~ $_GAIA_AUTONOMY_PLAIN_ASSIGNMENT_REGEX ]] || return 1
    name="${word%%=*}"
    if [ "${name%+}" != "$name" ]; then
      _GAIA_AUTONOMY_ASSIGNED_APPENDS[${#_GAIA_AUTONOMY_ASSIGNED_APPENDS[@]}]=1
      name="${name%+}"
    else
      _GAIA_AUTONOMY_ASSIGNED_APPENDS[${#_GAIA_AUTONOMY_ASSIGNED_APPENDS[@]}]=0
    fi
    _GAIA_AUTONOMY_ASSIGNED_NAMES[${#_GAIA_AUTONOMY_ASSIGNED_NAMES[@]}]="$name"
    _GAIA_AUTONOMY_ASSIGNED_VALUES[${#_GAIA_AUTONOMY_ASSIGNED_VALUES[@]}]="${word#*=}"
  done
}

# _gaia_autonomy_expand <statement>: sets AUTONOMY_EXPANDED to the statement
# with `$NAME` (not before another name character) replaced by the value in
# _GAIA_AUTONOMY_EXPAND_VALUES for each name in _GAIA_AUTONOMY_EXPAND_NAMES.
# Parallel arrays, for bash 3.2. Returns 1 once the text passes
# _GAIA_AUTONOMY_MAXIMUM_CHARACTERS, so a long value named many times is never
# expanded in full.
_gaia_autonomy_expand() {
  local text="$1" index name value
  for ((index = 0; index < ${#_GAIA_AUTONOMY_EXPAND_NAMES[@]}; index++)); do
    name="${_GAIA_AUTONOMY_EXPAND_NAMES[index]}"
    value="${_GAIA_AUTONOMY_EXPAND_VALUES[index]}"
    while [[ "$text" =~ ^(.*)\$$name(([^A-Za-z0-9_].*)?)$ ]]; do
      text="${BASH_REMATCH[1]}$value${BASH_REMATCH[2]}"
      [ "${#text}" -le "$_GAIA_AUTONOMY_MAXIMUM_CHARACTERS" ] || return 1
    done
  done
  AUTONOMY_EXPANDED="$text"
}

# _gaia_autonomy_expansions <statement>: fills _GAIA_AUTONOMY_EXPANSIONS with the
# statement expanded once for every combination of the values each bound name
# it names was ever bound to (a reassignment that may not run in the parent
# shell, such as `true || P=/tmp/x` or `P=/tmp/x &`, leaves the earlier value
# live). Returns 1, leaving the caller to read the text whole, when the
# running total of combinations, summed over the statements of one command,
# passes _GAIA_AUTONOMY_MAXIMUM_EXPANSIONS, when the statement's combinations
# times its length pass _GAIA_AUTONOMY_MAXIMUM_CHARACTERS (the work, checked
# before any expansion is built, whatever the bound values hold), or when an
# expansion passes _GAIA_AUTONOMY_MAXIMUM_CHARACTERS, alone or summed across the
# expansions of one statement as they are built. A statement naming no bound name
# adds nothing, and the total restarts when no name is bound yet, which is the
# first statement of every command.
_gaia_autonomy_expansions() {
  local text="$1" index name seen ref combos=1 place count kept=0
  [ "${#_GAIA_AUTONOMY_BOUND_NAMES[@]}" -gt 0 ] || _GAIA_AUTONOMY_EXPANSION_TOTAL=0
  local -a ref_names ref_counts ref_places
  ref_names=()
  ref_counts=()
  ref_places=()
  _GAIA_AUTONOMY_EXPANSIONS=()
  for ((index = 0; index < ${#_GAIA_AUTONOMY_BOUND_NAMES[@]}; index++)); do
    name="${_GAIA_AUTONOMY_BOUND_NAMES[index]}"
    [[ "$text" == *"\$$name"* ]] || continue
    seen=0
    for ((ref = 0; ref < ${#ref_names[@]}; ref++)); do
      [ "${ref_names[ref]}" != "$name" ] || { seen=1; ref_counts[ref]=$((ref_counts[ref] + 1)); }
    done
    [ "$seen" -eq 0 ] || continue
    ref_names[${#ref_names[@]}]="$name"
    ref_counts[${#ref_counts[@]}]=1
    ref_places[${#ref_places[@]}]=0
  done
  for ((ref = 0; ref < ${#ref_names[@]}; ref++)); do
    combos=$((combos * ref_counts[ref]))
    [ "$combos" -le "$_GAIA_AUTONOMY_MAXIMUM_EXPANSIONS" ] || return 1
  done
  [ "$((combos * ${#text}))" -le "$_GAIA_AUTONOMY_MAXIMUM_CHARACTERS" ] || return 1
  if [ "${#ref_names[@]}" -gt 0 ]; then
    _GAIA_AUTONOMY_EXPANSION_TOTAL=$((${_GAIA_AUTONOMY_EXPANSION_TOTAL:-0} + combos))
    [ "$_GAIA_AUTONOMY_EXPANSION_TOTAL" -le "$_GAIA_AUTONOMY_MAXIMUM_EXPANSIONS" ] || return 1
  fi
  while :; do
    _GAIA_AUTONOMY_EXPAND_NAMES=()
    _GAIA_AUTONOMY_EXPAND_VALUES=()
    for ((ref = 0; ref < ${#ref_names[@]}; ref++)); do
      count=0
      for ((index = 0; index < ${#_GAIA_AUTONOMY_BOUND_NAMES[@]}; index++)); do
        [ "${_GAIA_AUTONOMY_BOUND_NAMES[index]}" = "${ref_names[ref]}" ] || continue
        if [ "$count" -eq "${ref_places[ref]}" ]; then
          _GAIA_AUTONOMY_EXPAND_NAMES[${#_GAIA_AUTONOMY_EXPAND_NAMES[@]}]="${ref_names[ref]}"
          _GAIA_AUTONOMY_EXPAND_VALUES[${#_GAIA_AUTONOMY_EXPAND_VALUES[@]}]="${_GAIA_AUTONOMY_BOUND_VALUES[index]}"
        fi
        count=$((count + 1))
      done
    done
    _gaia_autonomy_expand "$text" || return 1
    kept=$((kept + ${#AUTONOMY_EXPANDED}))
    [ "$kept" -le "$_GAIA_AUTONOMY_MAXIMUM_CHARACTERS" ] || return 1
    _GAIA_AUTONOMY_EXPANSIONS[${#_GAIA_AUTONOMY_EXPANSIONS[@]}]="$AUTONOMY_EXPANDED"
    # Advance the odometer of value places; done when every place has wrapped.
    place=0
    for ((ref = 0; ref < ${#ref_names[@]}; ref++)); do
      place=$((ref_places[ref] + 1))
      if [ "$place" -lt "${ref_counts[ref]}" ]; then
        ref_places[ref]=$place
        place=-1
        break
      fi
      ref_places[ref]=0
    done
    [ "$place" -eq -1 ] || return 0
  done
}

# _gaia_autonomy_bind <statement>: when the statement is only plain
# assignments, record each as one more bound value of its name (`+=` appends the
# text to every value the name holds, each result a new bound value, or binds
# the text alone when the name is unbound). Every value stays, so a later
# statement is checked against each.
# Returns 1 once the bound values pass _GAIA_AUTONOMY_MAXIMUM_BOUND_VALUES.
_gaia_autonomy_bind() {
  local index bound held name value
  _gaia_autonomy_plain_assignments "$1" || return 0
  for ((index = 0; index < ${#_GAIA_AUTONOMY_ASSIGNED_NAMES[@]}; index++)); do
    name="${_GAIA_AUTONOMY_ASSIGNED_NAMES[index]}"
    value="${_GAIA_AUTONOMY_ASSIGNED_VALUES[index]}"
    held=0
    if [ "${_GAIA_AUTONOMY_ASSIGNED_APPENDS[index]}" = 1 ]; then
      for ((bound = ${#_GAIA_AUTONOMY_BOUND_NAMES[@]} - 1; bound >= 0; bound--)); do
        [ "${_GAIA_AUTONOMY_BOUND_NAMES[bound]}" = "$name" ] || continue
        held=1
        _GAIA_AUTONOMY_BOUND_NAMES[${#_GAIA_AUTONOMY_BOUND_NAMES[@]}]="$name"
        _GAIA_AUTONOMY_BOUND_VALUES[${#_GAIA_AUTONOMY_BOUND_VALUES[@]}]="${_GAIA_AUTONOMY_BOUND_VALUES[bound]}$value"
        [ "${#_GAIA_AUTONOMY_BOUND_NAMES[@]}" -le "$_GAIA_AUTONOMY_MAXIMUM_BOUND_VALUES" ] || return 1
      done
    fi
    [ "$held" -eq 0 ] || continue
    _GAIA_AUTONOMY_BOUND_NAMES[${#_GAIA_AUTONOMY_BOUND_NAMES[@]}]="$name"
    _GAIA_AUTONOMY_BOUND_VALUES[${#_GAIA_AUTONOMY_BOUND_VALUES[@]}]="$value"
    [ "${#_GAIA_AUTONOMY_BOUND_NAMES[@]}" -le "$_GAIA_AUTONOMY_MAXIMUM_BOUND_VALUES" ] || return 1
  done
}

# _gaia_autonomy_assigned_values_gate <text> <predicate> <deny>: the half of
# the whole-text reading that sees through a variable, which the raw text
# alone cannot: `P=.claude/hooks/h.sh; ... rm $P` would pass it once the text
# is too long or too odd to split. Only when the text carries a write spelling,
# or the write scan cannot run (has_write_spelling, audit-loop-write-scan.sh),
# does it run. Every `NAME=value` or `NAME+=value` word anywhere in the text
# binds one more value of its name, order and control flow ignored, so every
# value stays live.
# <deny> runs when <predicate> holds for a value, for a path inside it
# (`${value%/}/x`, so a directory whose every entry is protected, such as
# `.claude/hooks`, counts), or for any
# word expanded against those values (`rm $P$Q`). A word that names no
# assigned name is left to the raw reading, so a read beside a write gains a
# deny only through a variable. The words are _gaia_autonomy_assignment_words
# (so the target of a glued redirect, `>"$D$F"`, is a word of its own and is
# expanded). Past the bound-value cap, when _gaia_autonomy_expansions
# declines a word, or when safe-read.sh cannot run the split, it stops
# reading (each <predicate> call may fork, and the hook must finish inside its
# 10 s timeout) and returns 1, leaving the unverified refusal to the caller,
# whose later readings run first so a protected write one of them sees gets
# <deny>.
_gaia_autonomy_assigned_values_gate() {
  local text="$1" predicate="$2" deny="$3" word name value candidate bound expansion
  local bindings=$'\n' checked=$'\n' expanded_words=$'\n'
  local -a words candidates
  has_write_spelling "$text" || return 0
  _gaia_autonomy_assignment_words "$text" || return 1
  words=(${_GAIA_AUTONOMY_ASSIGNMENT_WORDS[@]+"${_GAIA_AUTONOMY_ASSIGNMENT_WORDS[@]}"})
  _GAIA_AUTONOMY_BOUND_NAMES=()
  _GAIA_AUTONOMY_BOUND_VALUES=()
  _GAIA_AUTONOMY_EXPANSION_TOTAL=0
  for word in ${words[@]+"${words[@]}"}; do
    [[ "$word" =~ $_GAIA_AUTONOMY_PLAIN_ASSIGNMENT_REGEX ]] || continue
    name="${word%%=*}"
    value="${word#*=}"
    candidates=("$value")
    if [ "${name%+}" != "$name" ]; then
      name="${name%+}"
      for ((bound = 0; bound < ${#_GAIA_AUTONOMY_BOUND_NAMES[@]}; bound++)); do
        [ "${_GAIA_AUTONOMY_BOUND_NAMES[bound]}" != "$name" ] ||
          candidates[${#candidates[@]}]="${_GAIA_AUTONOMY_BOUND_VALUES[bound]}$value"
      done
    fi
    _gaia_autonomy_resolve_self "$name" ${candidates[@]+"${candidates[@]}"}
    candidates=(${_GAIA_AUTONOMY_SELF_RESOLVED[@]+"${_GAIA_AUTONOMY_SELF_RESOLVED[@]}"})
    for candidate in ${candidates[@]+"${candidates[@]}"}; do
      case "$bindings" in *$'\n'"$name=$candidate"$'\n'*) continue ;; esac
      bindings="$bindings$name=$candidate"$'\n'
      _GAIA_AUTONOMY_BOUND_NAMES[${#_GAIA_AUTONOMY_BOUND_NAMES[@]}]="$name"
      _GAIA_AUTONOMY_BOUND_VALUES[${#_GAIA_AUTONOMY_BOUND_VALUES[@]}]="$candidate"
      if [ "${#_GAIA_AUTONOMY_BOUND_NAMES[@]}" -gt "$_GAIA_AUTONOMY_MAXIMUM_BOUND_VALUES" ]; then
        return 1
      fi
      case "$checked" in *$'\n'"$candidate"$'\n'*) continue ;; esac
      checked="$checked$candidate"$'\n'
      ! "$predicate" "$candidate" || "$deny"
      ! "$predicate" "${candidate%/}/x" || "$deny"
    done
  done
  [ "${#_GAIA_AUTONOMY_BOUND_NAMES[@]}" -gt 0 ] || return 0
  for word in ${words[@]+"${words[@]}"}; do
    [[ "$word" == *'$'* ]] || continue
    [[ ! "$word" =~ $_GAIA_AUTONOMY_PLAIN_ASSIGNMENT_REGEX ]] || word="${word#*=}"
    case "$expanded_words" in *$'\n'"$word"$'\n'*) continue ;; esac
    expanded_words="$expanded_words$word"$'\n'
    _gaia_autonomy_unbrace "$word"
    _gaia_autonomy_expansions "$AUTONOMY_UNBRACED" || return 1
    for expansion in "${_GAIA_AUTONOMY_EXPANSIONS[@]+"${_GAIA_AUTONOMY_EXPANSIONS[@]}"}"; do
      [ "$expansion" != "$AUTONOMY_UNBRACED" ] || continue
      ! "$predicate" "$expansion" || "$deny"
    done
  done
}

# _gaia_autonomy_assignment_words <text>: fills _GAIA_AUTONOMY_ASSIGNMENT_WORDS
# with the text's words, split at blanks and at newline ; & | ( ) < > and
# backtick, globbing off. One field split, not `${text//[...]/ }` and a blank
# split: bash 3.2's pattern substitution is quadratic in the text, past the
# gate's deadline on a few hundred lines. A non-blank separator leaves an empty
# field where the blank split leaves none, so empty fields are dropped.
_gaia_autonomy_assignment_words() {
  local field
  _GAIA_AUTONOMY_ASSIGNMENT_WORDS=()
  gaia_safe_read_fields "$1" $' \t\n;&|()`<>' || return 1
  for field in ${GAIA_SAFE_FIELDS[@]+"${GAIA_SAFE_FIELDS[@]}"}; do
    [ -z "$field" ] || _GAIA_AUTONOMY_ASSIGNMENT_WORDS[${#_GAIA_AUTONOMY_ASSIGNMENT_WORDS[@]}]="$field"
  done
}

# _gaia_autonomy_unbrace <text>: sets AUTONOMY_UNBRACED to the text with each
# plain `${NAME}` rewritten to `$NAME`, so the splitter, which declines any
# `${`, reads it and the expansion applies. A `${NAME}` followed by a name
# character stays, since `$NAME` would then read as a longer name; so does any
# other `${...}` form.
_gaia_autonomy_unbrace() {
  local text="$1" tail=''
  AUTONOMY_UNBRACED="$text"
  [ "${#text}" -le "$_GAIA_AUTONOMY_MAXIMUM_CHARACTERS" ] || return 0
  while [[ "$text" =~ ^(.*)\$\{([A-Za-z_][A-Za-z0-9_]*)\}(([^A-Za-z0-9_].*)?)$ ]]; do
    tail="\$${BASH_REMATCH[2]}${BASH_REMATCH[3]}$tail"
    text="${BASH_REMATCH[1]}"
  done
  # shellcheck disable=SC2034 # read by gaia_autonomy_bash_gate in autonomy-statements.sh
  AUTONOMY_UNBRACED="$text$tail"
}

# _gaia_autonomy_resolve_self <name> <value>...: fill _GAIA_AUTONOMY_SELF_RESOLVED
# with the values, each one that names its own `$NAME` (or `${NAME}`) written
# once for every value the name is already bound to, the reference replaced
# by it and its quotes removed. The shell reads `R="$R/x"` against the value R held before, and a
# value expanded against itself never stops growing, so the expansion would
# hit its cap and leave the command unverified. A value naming a name bound
# nowhere earlier in the text stays as written, and still reaches that cap.
_gaia_autonomy_resolve_self() {
  local name="$1" value text rest tail bound
  shift
  _GAIA_AUTONOMY_SELF_RESOLVED=()
  for value in "$@"; do
    _gaia_autonomy_unbrace "$value"
    text="$AUTONOMY_UNBRACED"
    if ! [[ "$text" =~ \$$name([^A-Za-z0-9_]|$) ]]; then
      _GAIA_AUTONOMY_SELF_RESOLVED[${#_GAIA_AUTONOMY_SELF_RESOLVED[@]}]="$value"
      continue
    fi
    local resolved=0
    for ((bound = 0; bound < ${#_GAIA_AUTONOMY_BOUND_NAMES[@]}; bound++)); do
      [ "${_GAIA_AUTONOMY_BOUND_NAMES[bound]}" = "$name" ] || continue
      # Replaced from the last reference back, so an inserted value is never
      # read again for the name.
      rest="$text"
      tail=''
      while [[ "$rest" =~ ^(.*)\$$name(([^A-Za-z0-9_].*)?)$ ]]; do
        tail="${_GAIA_AUTONOMY_BOUND_VALUES[bound]}${BASH_REMATCH[2]}$tail"
        rest="${BASH_REMATCH[1]}"
      done
      # Quotes removed as the shell removes them: kept, `R="$R/x"` resolves to
      # the quoted text, which no protected path matches, so a write the
      # unresolved value left unverified would pass.
      rest="$rest$tail"
      _GAIA_AUTONOMY_SELF_RESOLVED[${#_GAIA_AUTONOMY_SELF_RESOLVED[@]}]="${rest//[\"\']/}"
      resolved=1
    done
    [ "$resolved" -eq 1 ] || _GAIA_AUTONOMY_SELF_RESOLVED[${#_GAIA_AUTONOMY_SELF_RESOLVED[@]}]="$value"
  done
}
