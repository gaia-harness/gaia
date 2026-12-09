#!/usr/bin/env bash
# shellcheck shell=bash
#
# The path spellings the autonomy gate arms on: a call or a word that names
# none of them is never resolved against the protected set. autonomy-gate.sh
# reads them in its raw pre-filter, before any fork, so this file stays pure
# bash: an array and a substring match, no subprocess. Matching a spelling is
# not membership in the protected set (.gaia/autonomy-protected-paths.json): a
# spelling added here widens what the gate reads, and, when jq is absent or no
# main checkout resolves, what it refuses on the spelling alone.
#
# Sourced only; does no work at source time. Bash 3.2 compatible.

GAIA_AUTONOMY_GUARDED_SPELLINGS=('.claude/' 'CLAUDE.md' 'CLAUDE.local.md' 'local/protected' 'autonomy-' '.gaia/scripts/' '.gaia/audit/prompts/')

# _gaia_autonomy_fragment_patterns: build, once per process, the regex
# alternations of every proper prefix and suffix of the guarded spellings
# (`_GAIA_AUTONOMY_SUFFIXES_AFTER_NAME` keeps only the suffixes that can follow
# an unbraced `$NAME`, those not starting with a name character) and the list
# of spellings with a trailing `/` dropped. Derived from the list above, so a
# spelling added there reaches every check below.
_gaia_autonomy_fragment_patterns() {
  [ -z "${_GAIA_AUTONOMY_PREFIXES-}" ] || return 0
  local spelling index piece prefixes='' suffixes='' suffixes_after_name=''
  _GAIA_AUTONOMY_SPELLINGS_UNSLASHED=()
  for spelling in ${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]+"${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"}; do
    [ "${spelling%/}" = "$spelling" ] ||
      _GAIA_AUTONOMY_SPELLINGS_UNSLASHED[${#_GAIA_AUTONOMY_SPELLINGS_UNSLASHED[@]}]="${spelling%/}"
    for ((index = 1; index < ${#spelling}; index++)); do
      piece="${spelling:0:index}"
      prefixes="$prefixes|${piece//./\\.}"
      piece="${spelling:index}"
      suffixes="$suffixes|${piece//./\\.}"
      case "$piece" in [A-Za-z0-9_]*) ;; *) suffixes_after_name="$suffixes_after_name|${piece//./\\.}" ;; esac
    done
  done
  _GAIA_AUTONOMY_PREFIXES="(${prefixes#|})"
  _GAIA_AUTONOMY_SUFFIXES="(${suffixes#|})"
  _GAIA_AUTONOMY_SUFFIXES_AFTER_NAME="(${suffixes_after_name#|})"
}

# _gaia_autonomy_unquoted <json text>: set AUTONOMY_UNQUOTED to the text with
# every backslash and quote removed and each JSON `\n`, `\t` and `\r` escape
# made a blank, so it still separates words. Split with `read` and joined
# rather than `${text//[\\\"\']/}`: bash 3.2's pattern substitution is
# quadratic, seconds on a heredoc of a few thousand characters.
_gaia_autonomy_unquoted() {
  local index joined
  local -a pieces
  # shellcheck disable=SC2141 # splitting at the JSON escapes' literal backslash is the point
  IFS=$'\\' read -r -d '' -a pieces <<<"${1-}" || true
  for ((index = 1; index < ${#pieces[@]}; index++)); do
    case "${pieces[index]}" in [ntr]*) pieces[index]=" ${pieces[index]#?}" ;; esac
  done
  local IFS=''
  joined="${pieces[*]-}"
  IFS="\"'" read -r -d '' -a pieces <<<"$joined" || true
  AUTONOMY_UNQUOTED="${pieces[*]-}"
}

# gaia_autonomy_may_assemble_guarded_spelling <text>: rc 0 when a plain
# assignment and a `$NAME` or `${NAME}` expansion in the text could join into a
# guarded spelling the text never writes in one piece, so the raw pre-filter
# hands the command to the Bash arm, which expands plain assignments before it
# checks a word. That arm denies only a word holding a guarded spelling, and a
# spelling an expansion completes must cross the expansion's edge, so the text
# qualifies only when, with quotes and backslashes removed (a quoted `"$D"/x`
# and a split `.cla"ude/"` both join):
#   - it holds a guarded spelling, or one with its trailing `/` dropped (the
#     arm checks every assigned value with `/x` appended: `D=.claude; rm -r $D`);
#   - a fragment of a spelling is glued to an expansion: text ending in a
#     proper prefix just before it (`F=.md; rm CLAUDE$F`), or text starting
#     with a proper suffix just after it (`D=.claude; rm $D/hooks/h.sh`,
#     `F=CLAUDE; rm $F.md`);
#   - two expansions sit in one word (`rm $D$F`, a spelling split across two
#     variables);
#   - a `NAME+=` value starts with a proper suffix or lies inside a spelling
#     (`D=.cla; D+=ude/; rm ${D}hooks/h.sh`).
# Any other spelling lies whole inside one plain assignment's value, which the
# text writes, so the first case already read it. A path built by command
# substitution, a `${...}` form other than `${NAME}`, or a variable set any
# other way still passes, as the gate's header says. Defined above
# gaia_autonomy_names_guarded_spelling so a library that half-loads (a parse
# error below) never defines that one, whose absence skips the pre-filter,
# without this one.
gaia_autonomy_may_assemble_guarded_spelling() {
  local assignment='(^|[^A-Za-z0-9_])[A-Za-z_][A-Za-z0-9_]*\+?=' expansion='\$[{A-Za-z_]'
  local name='[A-Za-z_][A-Za-z0-9_]*' word_character='[^][:space:];&|()<>`$]' text spelling value rest pattern
  [[ "${1-}" =~ $assignment ]] && [[ "${1-}" =~ $expansion ]] || return 1
  _gaia_autonomy_fragment_patterns
  _gaia_autonomy_unquoted "$1"
  text="$AUTONOMY_UNQUOTED"
  for spelling in ${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]+"${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"} \
    ${_GAIA_AUTONOMY_SPELLINGS_UNSLASHED[@]+"${_GAIA_AUTONOMY_SPELLINGS_UNSLASHED[@]}"}; do
    [[ "$text" == *"$spelling"* ]] && return 0
  done
  pattern="$_GAIA_AUTONOMY_PREFIXES\\\$(\\{|[A-Za-z_])"
  [[ "$text" =~ $pattern ]] && return 0
  pattern="\\\$\\{$name\\}$_GAIA_AUTONOMY_SUFFIXES"
  [[ "$text" =~ $pattern ]] && return 0
  pattern="\\\$$name$_GAIA_AUTONOMY_SUFFIXES_AFTER_NAME"
  [[ "$text" =~ $pattern ]] && return 0
  pattern="\\\$(\\{$name\\}|$name)$word_character*\\\$(\\{|[A-Za-z_])"
  [[ "$text" =~ $pattern ]] && return 0
  rest="$text"
  pattern="(^|[^A-Za-z0-9_])$name\\+=($word_character*)"
  while [[ "$rest" =~ $pattern ]]; do
    value="${BASH_REMATCH[2]}"
    rest="${rest#*"${BASH_REMATCH[0]}"}"
    [ -n "$value" ] || continue
    [[ "$value" =~ ^$_GAIA_AUTONOMY_SUFFIXES ]] && return 0
    for spelling in ${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]+"${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"}; do
      [[ "$spelling" == *"$value"* ]] && return 0
    done
  done
  return 1
}

# gaia_autonomy_names_guarded_spelling <text>: rc 0 when the text contains any
# guarded spelling, or when the list has no members (fail closed: the gate then
# reads the call rather than allowing it).
gaia_autonomy_names_guarded_spelling() {
  local spelling
  [ -n "${GAIA_AUTONOMY_GUARDED_SPELLINGS[*]+set}" ] || return 0
  for spelling in ${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]+"${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"}; do
    [[ "${1-}" == *"$spelling"* ]] && return 0
  done
  return 1
}
