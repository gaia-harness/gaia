#!/usr/bin/env bash
# shellcheck shell=bash
#
# The glob and brace reading autonomy-gate.sh's is_protected uses for a word
# the shell may expand. Sourced by the gate on every arm; it calls the gate's
# is_protected_path and reads its cwd, and calls
# gaia_autonomy_names_guarded_spelling (autonomy-guarded-spellings.sh).
# Defines functions and does no work at source time. Bash 3.2 compatible.
# shellcheck disable=SC2154,SC2034 # cwd is the gate's; PROTECTED_HIT is read by it

# protected_glob <word>: rc 0 when a path the word can expand to, from the
# session's working directory, is protected, or when the word cannot be
# expanded here. Bash's dotglob, globstar and no globskipdots make the
# expansion a superset of bash's and zsh's defaults. Brace groups are expanded
# here, never by eval, which would run the word: a group holding a `,` becomes
# one pattern per alternative, a `..` sequence widens to `*` (its members are
# letters or digits), and any other group is the literal text the shell leaves
# it. A zsh glob group or qualifier, or an extglob, is widened first, with
# its operator, to `*`, or to `*` or `*/**/*` when it holds a `/`, a superset
# of what either shell matches; an unclosed `(` widens to `*` from there on.
# Past _PROTECTED_GLOB_MAXIMUM_PATTERNS patterns, and with a `**` path segment
# where bash has no globstar (3.2), the word cannot be read; any other `**` is
# a `*` to both shells. Nor can a pattern word holding an expansion (`$NAME`,
# `${`, `$(`, a backtick), or cut from a command substitution, or a leading
# `~`: it may stand for the working directory (`$PWD`, `~+`). A pattern naming a guarded
# spelling with no match is refused too: the command may run from another
# directory (a `cd`), and nothing here shows where. PROTECTED_HIT is the gate's
# message path.
_PROTECTED_GLOB_MAXIMUM_PATTERNS=64
# A `$` before anything else is literal text (a regular expression's anchor),
# and a brace group holding a blank is not one the shell expands.
_PROTECTED_GLOB_EXPANSION_REGEX='\$[A-Za-z0-9_({[]|`|^~'
_PROTECTED_GLOB_PATTERN_REGEX='[*?]|\[.*\]|\{[^{}[:space:]]*(,|\.\.)[^{}[:space:]]*\}|\(.*\|'
_PROTECTED_GLOB_GLOBSTAR_REGEX='(^|/)\*\*+(/|$)'
# What a blank split leaves of a word that began with a substitution
# (`"$(cmd)"/x?` arrives as `cmd)/x?`): an unopened `)` running into a path.
_PROTECTED_GLOB_CUT_REGEX='^[^(]*\)+[/.*?{[]'

# protected_glob_follows_substitution <word>: rc 0 when the command holds a
# command substitution the word was cut from. The scan ends a word at `)` and
# at a backtick, so `$(cmd)/x?` arrives as `/x?`; GAIA_HOOK_COMMAND, the gate's
# command text, shows what stood before it.
# shellcheck disable=SC2329 # called by protected_glob
protected_glob_follows_substitution() {
  local command_text=${GAIA_HOOK_COMMAND-}
  # shellcheck disable=SC2016 # a literal `$(` or backtick in the command
  case "$command_text" in
    *'$('*")$1"* | *'`'*'`'"$1"*) return 0 ;;
    *'$('*) [[ "$1" =~ $_PROTECTED_GLOB_CUT_REGEX ]] ;;
    *) return 1 ;;
  esac
}

# shellcheck disable=SC2329 # called by is_protected, itself invoked by name
protected_glob() {
  local pattern content alternative match open=$'\001' close=$'\002'
  local word="$1" prefix group_regex='^(.*)\(([^()]*)\)#*(.*)$' open_paren='(' close_paren=')'
  local previous_directory=$PWD found unreadable=0 saved_separators
  local dotglob_was_off=0 nullglob_was_off=0 globstar_was_off=0 skipdots_was_on=0 noglob_was_on=0
  local -a pending patterns matches unmatched
  PROTECTED_HIT="$1"
  # `$?`, `$*` and `${...}` are dropped before looking for a pattern, so their
  # own `?`, `*` and braces do not make an expansion a glob.
  content=${word//'$?'/}
  content=${content//'$*'/}
  while [[ "$content" =~ ^(.*)\$\{[^{}]*\}(.*)$ ]]; do
    content="${BASH_REMATCH[1]}${BASH_REMATCH[2]}"
  done
  if [[ "$content" =~ $_PROTECTED_GLOB_PATTERN_REGEX ]]; then
    [[ ! "$word" =~ $_PROTECTED_GLOB_EXPANSION_REGEX ]] || return 0
    ! protected_glob_follows_substitution "$word" || return 0
  fi
  while [[ "$word" =~ $group_regex ]]; do
    prefix=${BASH_REMATCH[1]}
    content=${BASH_REMATCH[2]}
    pattern=${BASH_REMATCH[3]}
    case "$prefix" in *[\!@+?*]) prefix=${prefix%?} ;; esac
    case "$content" in
      */*) word="$prefix{*,*/**/*}$pattern" ;;
      *) word="$prefix*$pattern" ;;
    esac
  done
  case "$word" in *'('*) word="${word%%"$open_paren"*}*" ;; esac
  pending=("${word//"$close_paren"/*}")
  patterns=()
  while [ "${#pending[@]}" -gt 0 ]; do
    pattern=${pending[${#pending[@]} - 1]}
    unset "pending[$((${#pending[@]} - 1))]"
    if [[ "$pattern" =~ ^(.*)\{([^{}]*)\}(.*)$ ]]; then
      content=${BASH_REMATCH[2]}
      case "$content" in
        *,*)
          while :; do
            alternative=${content%%,*}
            pending[${#pending[@]}]="${BASH_REMATCH[1]}$alternative${BASH_REMATCH[3]}"
            [ "$alternative" != "$content" ] || break
            content=${content#*,}
          done
          ;;
        *..*) pending[${#pending[@]}]="${BASH_REMATCH[1]}*${BASH_REMATCH[3]}" ;;
        *) pending[${#pending[@]}]="${BASH_REMATCH[1]}$open$content$close${BASH_REMATCH[3]}" ;;
      esac
      [ $((${#pending[@]} + ${#patterns[@]})) -le "$_PROTECTED_GLOB_MAXIMUM_PATTERNS" ] || return 0
    else
      pattern=${pattern//$open/\{}
      patterns[${#patterns[@]}]=${pattern//$close/\}}
    fi
  done
  # Expanded in this shell, not a subshell: a long unsound text holds many such
  # words, and a fork per word spends the gate's scan deadline. The directory
  # and every option changed here are put back before a match is checked.
  matches=()
  unmatched=()
  cd -- "$cwd" 2>/dev/null || return 0
  shopt -q dotglob || dotglob_was_off=1
  shopt -q nullglob || nullglob_was_off=1
  shopt -s dotglob nullglob
  if shopt -q globskipdots 2>/dev/null; then
    skipdots_was_on=1
    shopt -u globskipdots
  fi
  case $- in *f*) noglob_was_on=1 ;; esac
  set +f
  saved_separators=$IFS
  IFS=''
  for pattern in ${patterns[@]+"${patterns[@]}"}; do
    if [[ "$pattern" =~ $_PROTECTED_GLOB_GLOBSTAR_REGEX ]] && ! shopt -q globstar 2>/dev/null; then
      shopt -s globstar 2>/dev/null || {
        unreadable=1
        break
      }
      globstar_was_off=1
    fi
    found=0
    # shellcheck disable=SC2086 # pathname expansion of the word on purpose
    for match in $pattern; do
      matches[${#matches[@]}]="$match"
      found=1
    done
    [ "$found" -eq 1 ] || unmatched[${#unmatched[@]}]="$pattern"
  done
  IFS=$saved_separators
  [ "$noglob_was_on" -eq 0 ] || set -f
  [ "$skipdots_was_on" -eq 0 ] || shopt -s globskipdots
  [ "$globstar_was_off" -eq 0 ] || shopt -u globstar
  [ "$dotglob_was_off" -eq 0 ] || shopt -u dotglob
  [ "$nullglob_was_off" -eq 0 ] || shopt -u nullglob
  cd -- "$previous_directory" 2>/dev/null || return 0
  [ "$unreadable" -eq 0 ] || return 0
  PROTECTED_HIT=''
  for match in ${unmatched[@]+"${unmatched[@]}"}; do
    ! gaia_autonomy_names_guarded_spelling "$match" || {
      PROTECTED_HIT="$match"
      return 0
    }
  done
  for match in ${matches[@]+"${matches[@]}"}; do
    ! is_protected_path "$match" || return 0
  done
  return 1
}
