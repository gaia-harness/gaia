#!/usr/bin/env bash
# shellcheck shell=bash
#
# The path spellings the autonomy gate arms on: a call or a word that names
# none of them is never resolved against the protected set. autonomy-gate.sh
# reads them in its raw pre-filter, ahead of the gate's other forks, so this file
# forks only for the write scan's `sed`, run only for a glob no assignment or
# expansion shares a word with (_gaia_autonomy_may_write). The rest is
# substring and regex matches, and `read` splits whose here-strings may write a
# temp file (bash 3.2). Matching a spelling is
# not membership in the protected set (.gaia/autonomy-protected-paths.json): a
# spelling added here widens what the gate reads, and, when jq is absent or no
# main checkout resolves, what it refuses on the spelling alone.
#
# Sourced only; at source time it sets the list below and clears the fragment
# cache, and runs nothing else. Bash 3.2 compatible.

GAIA_AUTONOMY_GUARDED_SPELLINGS=('.claude/' 'CLAUDE.md' 'CLAUDE.local.md' 'local/protected' 'autonomy-' '.gaia/scripts/' '.gaia/audit/prompts/')
# Cleared so a value the environment presets can neither skip the cache's
# build nor supply its patterns.
unset _GAIA_AUTONOMY_FRAGMENTS_BUILT _GAIA_AUTONOMY_PREFIXES _GAIA_AUTONOMY_SUFFIXES _GAIA_AUTONOMY_SUFFIXES_AFTER_NAME _GAIA_AUTONOMY_SPELLINGS_UNSLASHED

# _gaia_autonomy_fragment_patterns: build, once per process, the regex
# alternations of every proper prefix and suffix of the guarded spellings
# (`_GAIA_AUTONOMY_SUFFIXES_AFTER_NAME` keeps only the suffixes that can follow
# an unbraced `$NAME`, those not starting with a name character) and the list
# of spellings with a trailing `/` dropped. Derived from the list above, so a
# spelling added there reaches every check below.
_gaia_autonomy_fragment_patterns() {
  [ -z "${_GAIA_AUTONOMY_FRAGMENTS_BUILT-}" ] || return 0
  local spelling index piece prefixes='' suffixes='' suffixes_after_name=''
  _GAIA_AUTONOMY_SPELLINGS_UNSLASHED=()
  for spelling in ${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]+"${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"}; do
    [ "${spelling%/}" = "$spelling" ] ||
      _GAIA_AUTONOMY_SPELLINGS_UNSLASHED[${#_GAIA_AUTONOMY_SPELLINGS_UNSLASHED[@]}]="${spelling%/}"
    for ((index = 1; index < ${#spelling}; index++)); do
      _gaia_autonomy_regex_literal "${spelling:0:index}"
      prefixes="$prefixes|$AUTONOMY_REGEX_LITERAL"
      piece="${spelling:index}"
      _gaia_autonomy_regex_literal "$piece"
      suffixes="$suffixes|$AUTONOMY_REGEX_LITERAL"
      case "$piece" in [A-Za-z0-9_]*) ;; *) suffixes_after_name="$suffixes_after_name|$AUTONOMY_REGEX_LITERAL" ;; esac
    done
  done
  _GAIA_AUTONOMY_PREFIXES="(${prefixes#|})"
  _GAIA_AUTONOMY_SUFFIXES="(${suffixes#|})"
  _GAIA_AUTONOMY_SUFFIXES_AFTER_NAME="(${suffixes_after_name#|})"
  _GAIA_AUTONOMY_FRAGMENTS_BUILT=1
}

# _gaia_autonomy_regex_literal <text>: set AUTONOMY_REGEX_LITERAL to an ERE
# matching the text literally. Every character sits in its own bracket
# expression (`]`, `^` and `\` escaped), because one unescaped metacharacter
# in one spelling would make the whole alternation invalid, and an invalid
# alternation admits every command to the Bash arm.
_gaia_autonomy_regex_literal() {
  local text="${1-}" index character
  AUTONOMY_REGEX_LITERAL=''
  for ((index = 0; index < ${#text}; index++)); do
    character="${text:index:1}"
    case "$character" in
      []\\^]) AUTONOMY_REGEX_LITERAL="${AUTONOMY_REGEX_LITERAL}\\$character" ;;
      *) AUTONOMY_REGEX_LITERAL="${AUTONOMY_REGEX_LITERAL}[$character]" ;;
    esac
  done
}

# _gaia_autonomy_unquoted <json text>: set AUTONOMY_UNQUOTED to the command
# the JSON text carries with every quote and backslash removed, each `\n`,
# `\t` and `\r` escape a blank, and a backslash-newline continuation joined as
# the shell joins it. An unbraced `$NAME` that a removed character cut off
# from what follows is rewritten `${NAME}`, so `"$F"md` keeps its name
# boundary and never reads as `$Fmd`.
# Both passes split with `read` and walk the array by value, appending past
# its end only: bash 3.2's pattern substitution and `#*` removal are
# quadratic, and its indexed array access walks the list from the head.
# rc 1, and the caller then admits the command rather than reading it as
# clean, when a split yields nothing (a here-string that could not be written),
# when the text holds a `\u` escape (left undecoded, it could hide a fragment of
# a spelling the arm, which decodes it, would read), or when the hook's
# AUTONOMY_GATE_SCAN_DEADLINE_SECONDS has passed (the arm then refuses on its
# own deadline rather than the hook's timeout).
_gaia_autonomy_unquoted() {
  # The loops split as the default IFS does, whatever IFS the caller set.
  local IFS=$' \t\n'
  local piece first=1 after_escaped_backslash=0 held_backslash=0 count=0 pending='' name
  # Not \001: bash uses that byte internally, and `read` ignores it in IFS.
  local marker=$'\037'
  # autonomy-gate.sh's deadline counts from the hook's start, as SECONDS does;
  # a caller that sets none gets a value SECONDS never reaches.
  local deadline="${AUTONOMY_GATE_SCAN_DEADLINE_SECONDS:-2147483647}"
  local -a pieces decoded
  decoded=()
  # Assigned before each `read`: one that reads nothing leaves the array
  # unset, which bash 3.2 then refuses to count under `set -u`.
  pieces=()
  # Pass 1: decode the JSON escapes. A JSON-escaped double quote or backslash
  # becomes the marker (a single quote arrives unescaped; pass 2 drops it); a
  # JSON `\\` leaves an empty piece, and the piece after it is literal text,
  # never an escape letter.
  # shellcheck disable=SC2141 # splitting at the JSON escapes' literal backslash is the point
  IFS=$'\\' read -r -d '' -a pieces <<<"${1-}" || true
  [ "${#pieces[@]}" -gt 0 ] || return 1
  for piece in ${pieces[@]+"${pieces[@]}"}; do
    [ "$SECONDS" -lt "$deadline" ] || return 1
    if [ "$first" -eq 1 ]; then
      first=0
    elif [ "$after_escaped_backslash" -eq 1 ]; then
      after_escaped_backslash=0
    elif [ -z "$piece" ]; then
      [ "$held_backslash" -eq 0 ] || { decoded[count]="$marker"; count=$((count + 1)); }
      held_backslash=1
      after_escaped_backslash=1
      continue
    else
      case "$piece" in
        n*)
          if [ "$held_backslash" -eq 1 ]; then held_backslash=0; else decoded[count]=' '; count=$((count + 1)); fi
          piece="${piece#?}"
          ;;
        t* | r*) decoded[count]=' '; count=$((count + 1)); piece="${piece#?}" ;;
        /*) ;;
        u*) return 1 ;;
        *) decoded[count]="$marker"; count=$((count + 1)); piece="${piece#?}" ;;
      esac
    fi
    [ -n "$piece" ] || continue
    [ "$held_backslash" -eq 0 ] || { decoded[count]="$marker"; count=$((count + 1)); held_backslash=0; }
    decoded[count]="$piece"
    count=$((count + 1))
  done
  [ "$held_backslash" -eq 0 ] || decoded[count]="$marker"
  IFS=''
  piece="${decoded[*]-}"
  # Pass 2: drop the markers and the quotes, bracing a name cut off by one.
  pieces=()
  IFS="$marker\"'" read -r -d '' -a pieces <<<"$piece" || true
  [ "${#pieces[@]}" -gt 0 ] || return 1
  # Default IFS for the loop: with IFS empty, bash 3.2 joins the elements of
  # `${pieces[@]+"${pieces[@]}"}` into one word.
  IFS=$' \t\n'
  decoded=()
  count=0
  for piece in ${pieces[@]+"${pieces[@]}"}; do
    [ "$SECONDS" -lt "$deadline" ] || return 1
    [ -n "$piece" ] || continue
    if [ -n "$pending" ]; then
      if [[ "$pending" =~ \$[A-Za-z_][A-Za-z0-9_]*$ ]]; then
        name="${BASH_REMATCH[0]}"
        pending="${pending:0:${#pending}-${#name}}\${${name#?}}"
      fi
      decoded[count]="$pending"
      count=$((count + 1))
    fi
    pending="$piece"
  done
  decoded[count]="$pending"
  IFS=''
  AUTONOMY_UNQUOTED="${decoded[*]-}"
}

# _gaia_autonomy_regex_admits <text> <ERE>: rc 0 when the text matches, and
# when the ERE fails to compile (`=~` rc 2), so a broken pattern sends the
# command on to the Bash arm instead of past it.
_gaia_autonomy_regex_admits() {
  [[ "$1" =~ $2 ]]
  [ "$?" -ne 1 ]
}

# _gaia_autonomy_mask_glob_braces <word> <deadline>: set AUTONOMY_GLOB_UNBRACED
# to the word with each `${...}` replaced by `$_`, so a glob character inside
# one never counts. Each pass rescans the word, so the deadline is checked on
# every pass: rc 1 once it has passed.
_gaia_autonomy_mask_glob_braces() {
  AUTONOMY_GLOB_UNBRACED="$1"
  while [[ "$AUTONOMY_GLOB_UNBRACED" =~ ^(.*)\$\{[^}]*\}(.*)$ ]]; do
    [ "$SECONDS" -lt "$2" ] || return 1
    AUTONOMY_GLOB_UNBRACED="${BASH_REMATCH[1]}\$_${BASH_REMATCH[2]}"
  done
}

# gaia_autonomy_may_assemble_guarded_spelling <text>: rc 0 when a plain
# assignment and a `$NAME` or `${NAME}` expansion in the text could join into a
# guarded spelling the text never writes in one piece, so the raw pre-filter
# hands the command to the Bash arm, which expands plain assignments before it
# checks a word. That arm denies only a word holding a guarded spelling, and a
# spelling an expansion completes must cross the expansion's edge, so the text
# qualifies only when, with quotes and backslashes removed (a quoted `"$D"/x`
# and a split `.cla"ude/"` both join):
#   - it holds a guarded spelling, or one with its trailing `/` dropped (when
#     the arm reads a command whole, it checks every assigned value with `/x`
#     appended);
#   - a word holding `NAME=` or `NAME+=` (an assignment, or an option such
#     as `--include=`), or holding an expansion, also holds a glob character
#     (`*`, `?`, `[`) outside `$?`, `$*` and any `${...}`: the pattern can
#     match a guarded path whose spelling the text never writes whole
#     (`P=CLAUDE.m?; rm $P`, `D=.cla; rm $D*/hooks/h.sh`);
#   - a word holding neither also holds a glob character, counted as above,
#     and the Bash arm's write scan finds a write, move or delete spelling in
#     the text, read both unquoted and raw: no assigned part completes the
#     pattern, but the arm expands a redirect target's pattern against the
#     working directory (`A=1; echo $A > CLAUDE.m?`), and on an unsound
#     reading every word's. The raw read keeps the quotes and backslashes the
#     arm sees, so a quoted or escaped `/dev/null` redirect still counts as a
#     write, as it does there (`2>"/dev/null"`); the unquoted read sees a verb
#     after a JSON `\n`. A glob in a command that writes nothing
#     (`for f in *.ts`, a `[` test) still exits;
#   - it holds an array assignment (`NAME=(` or `NAME+=(`) and a word holding
#     a glob character, counted as above: each element is a word of its own,
#     so the check above never sees its `NAME=` (`P=( CLAUDE.m? ); rm $P`);
#   - a fragment of a spelling is glued to an expansion: text ending in a
#     proper prefix just before it (`F=.md; rm CLAUDE$F`), or text starting
#     with a proper suffix just after it (`D=.claude; rm $D/hooks/h.sh`,
#     `F=CLAUDE; rm $F.md`);
#   - two expansions sit in one word (`rm $D$F`, a spelling split across two
#     variables);
#   - a `NAME+=` value starts with an expansion or a proper suffix, or lies
#     inside a spelling (`D=.cla; D+=$X`, `D=.cla; D+=ude/; rm ${D}hooks/h.sh`).
# Any other spelling lies whole inside one plain assignment's value, which the
# text writes, so the first case already read it. A path built by command
# substitution, a `${...}` form other than `${NAME}`, or a variable set any
# other way still passes, as the gate's header says. It also admits when the
# raw text holds a backslash followed by `u` (a JSON unicode escape, or an
# escaped backslash before a `u`), when _gaia_autonomy_unquoted returns 1, when
# this function's word split is empty, when a fragment ERE fails to compile,
# when a bare glob's write scan cannot load, and once the hook's scan deadline has passed.
# Defined above gaia_autonomy_names_guarded_spelling so a library that
# half-loads (a parse error below) never defines that one, whose absence skips
# the pre-filter, without this one.
gaia_autonomy_may_assemble_guarded_spelling() {
  local IFS=$' \t\n'
  local assignment='(^|[^A-Za-z0-9_])[A-Za-z_][A-Za-z0-9_]*\+?=' expansion='\$[{A-Za-z_]'
  local name='[A-Za-z_][A-Za-z0-9_]*' word_character='[^][:space:];&|()<>`$]' text spelling value word pattern
  local deadline="${AUTONOMY_GATE_SCAN_DEADLINE_SECONDS:-2147483647}" glob_word assigning_word globbed=0 array_assigned=0 bare_glob=0
  local -a words fragment_patterns
  # Before the raw checks below: an escape can hide the `$` or `=` they look for.
  [[ "${1-}" != *$'\\'u* ]] || return 0
  [ "$SECONDS" -lt "$deadline" ] || return 0
  [[ "${1-}" =~ $assignment ]] && [[ "${1-}" =~ $expansion ]] || return 1
  _gaia_autonomy_fragment_patterns
  _gaia_autonomy_unquoted "$1" || return 0
  text="$AUTONOMY_UNQUOTED"
  [[ "$text" != *[*?[]* ]] || globbed=1
  for spelling in ${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]+"${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"} \
    ${_GAIA_AUTONOMY_SPELLINGS_UNSLASHED[@]+"${_GAIA_AUTONOMY_SPELLINGS_UNSLASHED[@]}"}; do
    [ "$SECONDS" -lt "$deadline" ] || return 0
    [[ "$text" == *"$spelling"* ]] && return 0
  done
  fragment_patterns=("$_GAIA_AUTONOMY_PREFIXES\\\$(\\{|[A-Za-z_])"
    "\\\$\\{$name\\}$_GAIA_AUTONOMY_SUFFIXES"
    "\\\$$name$_GAIA_AUTONOMY_SUFFIXES_AFTER_NAME"
    "\\\$(\\{$name\\}|$name)$word_character*\\\$(\\{|[A-Za-z_])")
  for pattern in ${fragment_patterns[@]+"${fragment_patterns[@]}"}; do
    [ "$SECONDS" -lt "$deadline" ] || return 0
    _gaia_autonomy_regex_admits "$text" "$pattern" && return 0
  done
  [[ "$text" == *+=* ]] || [ "$globbed" -eq 1 ] || return 1
  # Walked word by word, by value: advancing through the text with a `#*`
  # removal is quadratic on bash 3.2, and so is a pattern substitution, which
  # therefore runs only on a single globbed word.
  words=()
  IFS=$' \t\n;&|()<>`' read -r -d '' -a words <<<"$text" || true
  [ "${#words[@]}" -gt 0 ] || return 0
  # Unanchored: the first word carries the payload's `:{command:` before it.
  assigning_word="(^|[^A-Za-z0-9_])$name\\+?="
  pattern="$assigning_word\\("
  [ "$SECONDS" -lt "$deadline" ] || return 0
  [[ "$text" =~ $pattern ]] && array_assigned=1
  pattern="^$name\\+=(.*)$"
  for word in ${words[@]+"${words[@]}"}; do
    [ "$SECONDS" -lt "$deadline" ] || return 0
    if [ "$globbed" -eq 1 ] && [[ "$word" == *[*?[]* ]]; then
      _gaia_autonomy_mask_glob_braces "$word" "$deadline" || return 0
      glob_word="$AUTONOMY_GLOB_UNBRACED"
      # Each substitution is quadratic on bash 3.2, so it runs only on a word
      # holding its target, and the deadline is checked between the two.
      case "$glob_word" in *'$?'*) glob_word="${glob_word//'$?'/}" ;; esac
      [ "$SECONDS" -lt "$deadline" ] || return 0
      case "$glob_word" in *'$*'*) glob_word="${glob_word//'$*'/}" ;; esac
      if [[ "$glob_word" == *[*?[]* ]]; then
        [ "$array_assigned" -eq 0 ] || return 0
        [[ "$glob_word" == *'$'* ]] && return 0
        [[ "$glob_word" =~ $assigning_word ]] && return 0
        bare_glob=1
      fi
    fi
    [[ "$word" =~ $pattern ]] || continue
    value="${BASH_REMATCH[1]}"
    [ -n "$value" ] || continue
    # An appended expansion joins its value to the name's earlier one.
    [[ "$value" == '$'* ]] && return 0
    _gaia_autonomy_regex_admits "$value" "^$_GAIA_AUTONOMY_SUFFIXES" && return 0
    for spelling in ${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]+"${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"}; do
      [[ "$spelling" == *"$value"* ]] && return 0
    done
  done
  [ "$bare_glob" -eq 1 ] || return 1
  [ "$SECONDS" -lt "$deadline" ] || return 0
  _gaia_autonomy_may_write "$text" "$1" && return 0
  return 1
}

# _gaia_autonomy_may_write <text>...: rc 0 when the Bash arm's own write scan
# (has_write_spelling) finds a write, move or delete spelling in any text, and
# when that scan cannot load, so a lost library sends the command on rather
# than past the gate. Sourced from this file's directory on every call (only a
# bare glob needs it), so its definition replaces one the environment presets
# as an exported function.
_gaia_autonomy_may_write() {
  local directory="${BASH_SOURCE[0]%/*}"
  [ "$directory" != "${BASH_SOURCE[0]}" ] || directory=.
  unset -f has_write_spelling
  # shellcheck source=/dev/null
  { [ -f "$directory/audit-loop-write-scan.sh" ] && . "$directory/audit-loop-write-scan.sh" 2>/dev/null; } || return 0
  type has_write_spelling >/dev/null 2>&1 || return 0
  local text
  for text in "$@"; do
    has_write_spelling "$text" && return 0
  done
  return 1
}

# gaia_autonomy_names_guarded_spelling <text>: rc 0 when the text contains any
# guarded spelling, or when the list has no members (fail closed: the gate then
# reads the call rather than allowing it).
gaia_autonomy_names_guarded_spelling() {
  # With IFS empty, bash 3.2 joins the list's elements into one word, so no
  # text would match and every call would read as naming nothing guarded.
  local IFS=$' \t\n'
  local spelling
  [ -n "${GAIA_AUTONOMY_GUARDED_SPELLINGS[*]+set}" ] || return 0
  for spelling in ${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]+"${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"}; do
    [[ "${1-}" == *"$spelling"* ]] && return 0
  done
  return 1
}
