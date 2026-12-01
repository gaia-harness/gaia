#!/usr/bin/env bash
# shellcheck shell=bash
#
# The plain-assignment reading gaia_autonomy_bash_gate (autonomy-statements.sh)
# uses to expand a variable an earlier statement set into the later ones.
# Sourced by autonomy-gate.sh beside that library, whose
# _GAIA_AUTONOMY_PLAIN_ASSIGNMENT_REGEX and _GAIA_AUTONOMY_MAXIMUM_CHARACTERS it
# reads; defines functions and does no work at source time.
# Bash 3.2 compatible.

# Each plain assignment adds a bound value that every later statement is expanded
# against, so the work grows with their product; past either bound the gate reads
# the whole text, which refuses more, never less, inside the 10 s hook timeout.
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
  # shellcheck disable=SC2162 # words carry no backslash the split would eat
  read -ra words <<<"$1"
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
# Parallel arrays, for bash 3.2.
_gaia_autonomy_expand() {
  local text="$1" index name value
  for ((index = 0; index < ${#_GAIA_AUTONOMY_EXPAND_NAMES[@]}; index++)); do
    name="${_GAIA_AUTONOMY_EXPAND_NAMES[index]}"
    value="${_GAIA_AUTONOMY_EXPAND_VALUES[index]}"
    while [[ "$text" =~ ^(.*)\$$name(([^A-Za-z0-9_].*)?)$ ]]; do
      text="${BASH_REMATCH[1]}$value${BASH_REMATCH[2]}"
    done
  done
  AUTONOMY_EXPANDED="$text"
}

# _gaia_autonomy_expansions <statement>: fills _GAIA_AUTONOMY_EXPANSIONS with the
# statement expanded once for every combination of the values each bound name
# it names was ever bound to (a reassignment that may not run in the parent
# shell, such as `true || P=/tmp/x` or `P=/tmp/x &`, leaves the earlier value
# live). Returns 1, leaving the caller to read the text whole, when the
# combinations pass _GAIA_AUTONOMY_MAXIMUM_EXPANSIONS.
_gaia_autonomy_expansions() {
  local text="$1" index name seen ref combos=1 place count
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
    _gaia_autonomy_expand "$text"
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
# assignments, record each as one more bound value of its name (`+=` binds the
# name's latest value plus the appended text, or the text alone when the name
# is unbound). Every value stays, so a later statement is checked against each.
# Returns 1 once the bound values pass _GAIA_AUTONOMY_MAXIMUM_BOUND_VALUES.
_gaia_autonomy_bind() {
  local index bound found value
  _gaia_autonomy_plain_assignments "$1" || return 0
  for ((index = 0; index < ${#_GAIA_AUTONOMY_ASSIGNED_NAMES[@]}; index++)); do
    value="${_GAIA_AUTONOMY_ASSIGNED_VALUES[index]}"
    if [ "${_GAIA_AUTONOMY_ASSIGNED_APPENDS[index]}" = 1 ]; then
      found=-1
      for ((bound = 0; bound < ${#_GAIA_AUTONOMY_BOUND_NAMES[@]}; bound++)); do
        [ "${_GAIA_AUTONOMY_BOUND_NAMES[bound]}" != "${_GAIA_AUTONOMY_ASSIGNED_NAMES[index]}" ] || found=$bound
      done
      [ "$found" -lt 0 ] || value="${_GAIA_AUTONOMY_BOUND_VALUES[found]}$value"
    fi
    _GAIA_AUTONOMY_BOUND_NAMES[${#_GAIA_AUTONOMY_BOUND_NAMES[@]}]="${_GAIA_AUTONOMY_ASSIGNED_NAMES[index]}"
    _GAIA_AUTONOMY_BOUND_VALUES[${#_GAIA_AUTONOMY_BOUND_VALUES[@]}]="$value"
    [ "${#_GAIA_AUTONOMY_BOUND_NAMES[@]}" -le "$_GAIA_AUTONOMY_MAXIMUM_BOUND_VALUES" ] || return 1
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
