#!/usr/bin/env bash
# shellcheck shell=bash
#
# The glob and brace reading autonomy-gate.sh's is_protected uses for a word
# the shell may expand. Sourced by the gate on every arm; it calls the gate's
# is_protected_path and reads its cwd, and calls gaia_safe_read_lines
# (safe-read.sh) and gaia_autonomy_names_guarded_spelling
# (autonomy-guarded-spellings.sh). Defines functions and does no work at
# source time. Bash 3.2 compatible.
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
# Past _PROTECTED_GLOB_MAXIMUM_PATTERNS patterns, and with a `**` where bash
# has no globstar (3.2), the word cannot be read. A pattern naming a guarded
# spelling with no match is refused too: the command may run from another
# directory (a `cd`), and nothing here shows where. PROTECTED_HIT is the gate's
# message path.
_PROTECTED_GLOB_MAXIMUM_PATTERNS=64
# shellcheck disable=SC2329 # called by is_protected, itself invoked by name
protected_glob() {
  local pattern content alternative match expanded open=$'\001' close=$'\002'
  local word="$1" prefix group_regex='^(.*)\(([^()]*)\)#*(.*)$' open_paren='(' close_paren=')'
  local -a pending patterns
  PROTECTED_HIT="$1"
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
  # Each match prints as `1<path>`, each pattern with no match as `0<pattern>`.
  expanded=$(
    cd -- "$cwd" 2>/dev/null || exit 1
    shopt -s dotglob nullglob
    shopt -u globskipdots 2>/dev/null
    set +f
    IFS=''
    for pattern in ${patterns[@]+"${patterns[@]}"}; do
      # The case pattern opens with a paren: bash 3.2 otherwise reads its
      # closing paren as the end of this substitution.
      case "$pattern" in (*'**'*) shopt -s globstar 2>/dev/null || exit 1 ;; esac
      content=''
      # shellcheck disable=SC2086 # pathname expansion of the word on purpose
      for match in $pattern; do
        printf '1%s\n' "$match"
        content=1
      done
      [ -n "$content" ] || printf '0%s\n' "$pattern"
    done
  ) || return 0
  PROTECTED_HIT=''
  gaia_safe_read_lines "$expanded" || return 0
  for match in ${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"}; do
    case "$match" in
      0*)
        ! gaia_autonomy_names_guarded_spelling "${match#0}" || {
          PROTECTED_HIT="${match#0}"
          return 0
        }
        ;;
      *) ! is_protected_path "${match#1}" || return 0 ;;
    esac
  done
  return 1
}
