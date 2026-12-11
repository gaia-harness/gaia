#!/usr/bin/env bash
# shellcheck shell=bash
#
# The glob and brace reading autonomy-gate.sh's is_protected uses for a word
# the shell may expand. Sourced by the gate on every arm; it calls the gate's
# is_protected_path, protected_globs, deny_unverified and physical_path
# (audit-loop-write-scan.sh) and reads its cwd,
# tree_root, main_root, PROTECTED_GLOBS and GAIA_HOOK_COMMAND, sets
# _GAIA_AUTONOMY_UNREAD for gaia_autonomy_bash_gate, and calls
# gaia_safe_read_lines (safe-read.sh) and gaia_autonomy_names_guarded_spelling
# (autonomy-guarded-spellings.sh).
# Defines functions and does no work at source time. Bash 3.2 compatible.
# shellcheck disable=SC2154,SC2034 # cwd is the gate's; PROTECTED_HIT is read by it

# protected_glob <word>: rc 0 when a path the word can expand to, from the
# session's working directory, is protected or is a folder holding protected
# paths (holds_protected; the destination of a lone `cp` or `mv` is judged by
# what lands in it), or when the word is past the
# _PROTECTED_GLOB_MAXIMUM_PATTERNS pattern cap, or when the session's working directory cannot be entered. A word it cannot expand for another reason (an expansion
# the shell would run, a `**` segment bash cannot expand, or a relative pattern
# in a command holding a `cd`, `pushd`, `popd` or `env -C`, or an escape that can
# spell one, that matches nothing
# protected from here) is rc 0 when it
# names a guarded spelling, else rc 1 with _GAIA_AUTONOMY_UNREAD set, so
# gaia_autonomy_bash_gate refuses the command as unverified instead of parking
# the run. Bash's dotglob, globstar and no globskipdots make the
# expansion a superset of bash's and zsh's defaults. Brace groups are expanded
# here, never by eval, which would run the word: a group holding a `,` becomes
# one pattern per alternative, a `..` sequence widens to `*` (its members are
# letters or digits), and any other group is the literal text the shell leaves
# it. A zsh glob group or qualifier, or an extglob, is widened first, with
# its operator, to `*`, or to `*` or `*/**/*` when it holds a `/`, a superset
# of what either shell matches; an unclosed `(` widens to `*` from there on.
# A pattern with a `**` path segment where bash has no globstar (3.2)
# is not expanded: the word's other patterns are still checked, and when none is
# protected the word is judged as unexpandable (above). Any other `**` is a `*`
# to both shells. A pattern naming a guarded spelling with no match is refused
# too: the command may run from another directory (a `cd`), and nothing here
# shows where. PROTECTED_HIT is the gate's message path.
#
# A pattern word cut from a command substitution is judged like one holding an
# expansion.
_PROTECTED_GLOB_MAXIMUM_PATTERNS=64
# The characters after a `$` this reading takes to start a bash or zsh
# expansion; before anything else this reading takes a `$` as literal (a
# regular expression's anchor), except an unquoted `$'` or `$"`. A brace group holding a blank is not one the shell
# expands. A `(` after `$`, `<`, `>` or `=` is a substitution, not a group.
_PROTECTED_GLOB_PARAMETER_REGEX='^[A-Za-z0-9_({=~^+#[]'
_PROTECTED_GLOB_EXPANSION_REGEX='\$[A-Za-z0-9_({=~^+#[]|`'
_PROTECTED_GLOB_PATTERN_REGEX='[*?]|\[.*\]|\{[^{}[:space:]]*(,|\.\.)[^{}[:space:]]*\}|\(.*\||(^|[^$<>=])\(([^)]|$)'
# `${NAME}`, `${#NAME}` and an array element, dropped before the pattern test.
_PROTECTED_GLOB_PLAIN_PARAMETER_REGEX='^(.*)\$\{#?[A-Za-z0-9_]+(\[[@*0-9]+\])?\}(.*)$'
# A `${...}` operator that matches a pattern (`%`, `#`, `/`): that pattern is
# never globbed, so only a `/` form's replacement stays for
# the pattern test. A nested `${...}` is left whole.
_PROTECTED_GLOB_REMOVAL_REGEX='^(.*)\$\{[A-Za-z0-9_]+(\[[@*0-9]+\])?(%|#)[^{}]*\}(.*)$'
_PROTECTED_GLOB_REPLACEMENT_REGEX='^(.*)\$\{[A-Za-z0-9_]+(\[[@*0-9]+\])?//?[#%]?[^{}/]*(/([^{}]*))?\}(.*)$'
_PROTECTED_GLOB_GLOBSTAR_REGEX='(^|/)\*\*+(/|$)'
# What a blank split leaves of a word that began with a substitution
# (`"$(echo out)"/x?` arrives as `out)/x?`): an unopened `)` running into a path.
_PROTECTED_GLOB_CUT_REGEX='^[^(]*\)+[/.*?{[]'
# A word that can move the directory a relative pattern expands from: `cd`,
# `pushd`, `popd`, or `env` with `-C`, matched anywhere in the command with its
# quotes and backslashes removed, since a later word in a loop body, a keyword
# or an assignment before it can all put one in command position.
_PROTECTED_GLOB_CHANGE_DIRECTORY_REGEX=$'(^|[^A-Za-z0-9_./-])(cd|pushd|popd)([^A-Za-z0-9_./-]|$)|(^|[^A-Za-z0-9_.-])env([[:blank:]][^;&|\n]*)?[[:blank:]](-[A-Za-z]*C|--chdir)'
# A `$'...'` string with a hex, octal or Unicode escape, which can spell any of
# those words without their letters, so it counts as one.
_PROTECTED_GLOB_ENCODED_WORD_REGEX=$'\\$\'([^\'\\\\]|\\\\.)*\\\\([0-7]|[xuU][0-9A-Fa-f])'
# A command that is one `cp` or `mv` of plain words: no quote, no expansion, no
# separator and no redirect.
_PROTECTED_GLOB_COPY_REGEX=$'^[[:blank:]]*(cp|mv)([[:blank:]]+[^[:space:];&|<>()$`\'"\\\\]+)+[[:blank:]]*$'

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

# protected_glob_read_words <command>: record each word of the command that
# holds `$`, a backtick or `~`: its text without quotes and backslashes,
# whether the shell would run a `$` or backtick expansion in it, and
# whether it holds an unquoted `~`. The predicate is handed words with their
# quotes already gone, so only the command shows which characters were quoted.
# rc 1 when the command cannot be split into lines.
# shellcheck disable=SC2329 # called by protected_glob_read_expansions
protected_glob_read_words() {
  local line character next state=u raw='' dollar=0 tilde=0 index length window run
  local stripped offset
  local -a lines
  gaia_safe_read_lines "$1" || return 1
  lines=(${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"})
  _PROTECTED_GLOB_WORDS=()
  _PROTECTED_GLOB_DOLLARS=()
  _PROTECTED_GLOB_TILDES=()
  # Bytes, since every character the walk acts on is ASCII: bash 3.2 converts
  # the whole line for each substring in a multibyte locale.
  local LC_ALL=C
  for line in ${lines[@]+"${lines[@]}"}; do
    length=${#line}
    for ((index = 0; index <= length; index++)); do
      # A run holding nothing the current state acts on is appended whole, so a
      # long quoted script argument stays inside the gate's scan deadline.
      window=${line:index:256}
      case "$state" in
        s) run=${window%%\'*} ;;
        a) run=${window%%[\'\\]*} ;;
        d) run=${window%%[\"\\\`\$]*} ;;
        u) run=${window%%[\'\"\\\`\$\~\#\;\&\|\<\>[:blank:]]*} ;;
      esac
      if [ -n "$run" ]; then
        raw="$raw$run"
        index=$((index + ${#run} - 1))
        continue
      fi
      character=${line:index:1}
      [ "$index" -lt "$length" ] || character=$'\n'
      next=${line:index+1:1}
      # The state is the quoting the character is read in: u unquoted, s
      # single, d double, a ANSI-C (`$'`).
      case "$state$character" in
        "s'" | 'd"' | "a'") state=u ;;
        s*) ;;
        [adu]\\*)
          raw="$raw$character$next"
          index=$((index + 1))
          continue
          ;;
        a*) ;;
        'd`' | 'u`') dollar=1 ;;
        'd$' | 'u$')
          [[ ! "$next" =~ $_PROTECTED_GLOB_PARAMETER_REGEX ]] || dollar=1
          case "$state$next" in
            "u'")
              dollar=1
              state=a
              raw="$raw$character$next"
              index=$((index + 1))
              continue
              ;;
            'u"') dollar=1 ;;
          esac
          ;;
        d*) ;;
        "u'") state=s ;;
        'u"') state=d ;;
        'u~') tilde=1 ;;
        'u#')
          [ -n "$raw" ] || break
          ;;
        'u ' | $'u\t' | $'u\n' | 'u;' | 'u&' | 'u|' | 'u<' | 'u>')
          case "$raw" in
            *'$'* | *'`'* | *'~'*)
              # Stripped a slice at a time: bash 3.2's global replace is
              # quadratic in the length of the string.
              stripped=''
              for ((offset = 0; offset < ${#raw}; offset += 256)); do
                window=${raw:offset:256}
                stripped="$stripped${window//[\'\"\\]/}"
              done
              _PROTECTED_GLOB_WORDS[${#_PROTECTED_GLOB_WORDS[@]}]=$stripped
              _PROTECTED_GLOB_DOLLARS[${#_PROTECTED_GLOB_DOLLARS[@]}]=$dollar
              _PROTECTED_GLOB_TILDES[${#_PROTECTED_GLOB_TILDES[@]}]=$tilde
              ;;
          esac
          raw=''
          dollar=0
          tilde=0
          continue
          ;;
      esac
      raw="$raw$character"
    done
  done
}

# protected_glob_read_expansions <word>: set the caller's dollar and tilde to 1
# when the shell would run that expansion in the word. A word the command does
# not show whole, and any command with a heredoc (quotes in a body quote
# nothing), is judged by the word's own characters.
# shellcheck disable=SC2329 # called by protected_glob
protected_glob_read_expansions() {
  local index found=0 command_text=${GAIA_HOOK_COMMAND-}
  dollar=0
  tilde=0
  case "$1" in
    *'$'* | *'`'* | *'~'*) ;;
    *) return 0 ;;
  esac
  case "$command_text" in
    *'<<'*) ;;
    *)
      if [ "${_PROTECTED_GLOB_READ_COMMAND-}" != "$command_text" ] &&
        protected_glob_read_words "$command_text"; then
        _PROTECTED_GLOB_READ_COMMAND=$command_text
      fi
      if [ "${_PROTECTED_GLOB_READ_COMMAND-}" = "$command_text" ]; then
        for ((index = 0; index < ${#_PROTECTED_GLOB_WORDS[@]}; index++)); do
          [ "${_PROTECTED_GLOB_WORDS[index]}" = "$1" ] || continue
          found=1
          [ "${_PROTECTED_GLOB_DOLLARS[index]}" -eq 0 ] || dollar=1
          [ "${_PROTECTED_GLOB_TILDES[index]}" -eq 0 ] || tilde=1
        done
      fi
      ;;
  esac
  [ "$found" -eq 0 ] || return 0
  [[ ! "$1" =~ $_PROTECTED_GLOB_EXPANSION_REGEX ]] || dollar=1
  case "$1" in *'~'*) tilde=1 ;; esac
}

# protected_glob_unverifiable <word>: protected_glob's verdict for a word it
# cannot read.
# shellcheck disable=SC2329 # called by protected_glob
protected_glob_unverifiable() {
  ! gaia_autonomy_names_guarded_spelling "$1" || return 0
  _GAIA_AUTONOMY_UNREAD=1
  return 1
}

# Each directory a protected glob lies under: its leading components that hold
# no wildcard, repo-relative, and `.claude/worktrees`, which holds every linked
# worktree.
_PROTECTED_DIRECTORIES=()
# The roots of every checkout of this repository, and the last component of
# each root and protected directory, newline-delimited.
_PROTECTED_ROOTS=()
_PROTECTED_NAMES=$'\n'
# shellcheck disable=SC2329 # called by holds_protected
protected_directories() {
  [ "${#_PROTECTED_DIRECTORIES[@]}" -eq 0 ] || return 0
  protected_globs
  local glob rest prefix part seen=$'\n' listing line directory
  gaia_safe_read_lines "$PROTECTED_GLOBS" || deny_unverified
  for glob in ${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"}; do
    rest=$glob prefix=''
    while [[ "$rest" == */* ]]; do
      part=${rest%%/*}
      case "$part" in *[\*\?\[]*) break ;; esac
      rest=${rest#*/}
      prefix=${prefix:+$prefix/}$part
      case "$seen" in *$'\n'"$prefix"$'\n'*) continue ;; esac
      seen="$seen$prefix"$'\n'
      _PROTECTED_DIRECTORIES[${#_PROTECTED_DIRECTORIES[@]}]=$prefix
    done
  done
  _PROTECTED_DIRECTORIES[${#_PROTECTED_DIRECTORIES[@]}]=.claude/worktrees
  listing=$(git -C "$main_root" worktree list --porcelain 2>/dev/null) || deny_unverified
  _PROTECTED_ROOTS=("$main_root")
  [ -z "$tree_root" ] || _PROTECTED_ROOTS[1]=$tree_root
  gaia_safe_read_lines "$listing" || deny_unverified
  for line in ${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"}; do
    case "$line" in 'worktree '*) ;; *) continue ;; esac
    line=${line#worktree }
    [ "$line" = "$main_root" ] || [ "$line" = "$tree_root" ] ||
      _PROTECTED_ROOTS[${#_PROTECTED_ROOTS[@]}]=$line
  done
  for directory in ${_PROTECTED_ROOTS[@]+"${_PROTECTED_ROOTS[@]}"} ${_PROTECTED_DIRECTORIES[@]+"${_PROTECTED_DIRECTORIES[@]}"}; do
    _PROTECTED_NAMES="$_PROTECTED_NAMES${directory##*/}"$'\n'
  done
}

# holds_protected <match>: rc 0 when a glob or brace match is a checkout root or
# a directory a protected glob lies under, in any checkout of this repository,
# whether or not the match names a guarded spelling. Compared by file identity
# with no fork per match, since a `**` word can match thousands; only a symlink
# or a last component some root or protected directory carries is compared.
# shellcheck disable=SC2329 # called by protected_glob
holds_protected() {
  local path="$1" directory root name known=1 case_was_off=0
  case "$path" in /*) ;; *) path="$cwd/$path" ;; esac
  [ -d "$path" ] || return 1
  if [ -z "$main_root" ]; then
    gaia_autonomy_names_guarded_spelling "$1/"
    return
  fi
  protected_directories
  while [[ "$path" == ?*/ ]]; do path=${path%/}; done
  name=${path##*/}
  # Without regard to case, for a case-insensitive filesystem.
  shopt -q nocasematch || case_was_off=1
  shopt -s nocasematch
  case "$name" in
    . | ..) ;;
    *) case "$_PROTECTED_NAMES" in *$'\n'"$name"$'\n'*) ;; *) known=0 ;; esac ;;
  esac
  [ "$case_was_off" -eq 0 ] || shopt -u nocasematch
  [ "$known" -eq 1 ] || [ -L "$path" ] || return 1
  for root in ${_PROTECTED_ROOTS[@]+"${_PROTECTED_ROOTS[@]}"}; do
    # `.` and `..` name no operand rm or mv will take, so neither is a root here.
    if [ "$name" != . ] && [ "$name" != .. ] && [ "$path" -ef "$root" ]; then
      PROTECTED_HIT="$1"
      return 0
    fi
    for directory in ${_PROTECTED_DIRECTORIES[@]+"${_PROTECTED_DIRECTORIES[@]}"}; do
      if [ "$path" -ef "$root/$directory" ]; then
        PROTECTED_HIT="$directory"
        return 0
      fi
    done
  done
  return 1
}

# protected_glob_changes_directory: rc 0 when the command holds a word that
# can move the directory. Read once per hook run, which has one command.
_PROTECTED_GLOB_CHANGES_DIRECTORY=''
# shellcheck disable=SC2329 # called by protected_glob
protected_glob_changes_directory() {
  if [ -z "$_PROTECTED_GLOB_CHANGES_DIRECTORY" ]; then
    # Bytes, and stripped a slice at a time: bash 3.2 converts the whole string
    # per substring in a multibyte locale, and its global replace is quadratic.
    local LC_ALL=C command_text=${GAIA_HOOK_COMMAND-} stripped='' window offset
    for ((offset = 0; offset < ${#command_text}; offset += 256)); do
      window=${command_text:offset:256}
      stripped="$stripped${window//[\'\"\\]/}"
    done
    if [[ "$stripped" =~ $_PROTECTED_GLOB_CHANGE_DIRECTORY_REGEX ||
      "$command_text" =~ $_PROTECTED_GLOB_ENCODED_WORD_REGEX ]]; then
      _PROTECTED_GLOB_CHANGES_DIRECTORY=1
    else
      _PROTECTED_GLOB_CHANGES_DIRECTORY=0
    fi
  fi
  [ "$_PROTECTED_GLOB_CHANGES_DIRECTORY" -eq 1 ]
}

# protected_glob_writes_protected <path>: rc 0 when the path is protected, is a
# checkout root, or is a folder holding protected paths, present or not. The path
# is read with its symlinks followed and without regard to case, for a
# case-insensitive filesystem. Needs a main checkout.
# shellcheck disable=SC2329 # called by protected_glob_destination_only
protected_glob_writes_protected() {
  local resolved root directory result=1 case_was_off=0
  resolved=$(physical_path "$1" "$cwd")
  protected_globs
  protected_directories
  shopt -q nocasematch || case_was_off=1
  shopt -s nocasematch
  if is_protected_path "$resolved" || { [ -d "$resolved" ] && holds_protected "$resolved"; }; then
    result=0
  else
    for root in ${_PROTECTED_ROOTS[@]+"${_PROTECTED_ROOTS[@]}"}; do
      case "$resolved" in "$root") result=0 PROTECTED_HIT=$resolved ;; esac
      for directory in ${_PROTECTED_DIRECTORIES[@]+"${_PROTECTED_DIRECTORIES[@]}"}; do
        case "$resolved" in "$root/$directory") result=0 PROTECTED_HIT=$directory ;; esac
      done
    done
  fi
  [ "$case_was_off" -eq 0 ] || shopt -u nocasematch
  return "$result"
}

# protected_glob_destination_only <word> <match>: rc 0 when the whole command is
# one `cp` or `mv` whose last operand is the word, the match is the one
# directory it expands to, and nothing it writes inside that directory reaches
# the protected set. rc 2 when something it writes does, which refuses the
# command whatever the folder holds; otherwise anything this cannot read whole is
# rc 1, which leaves the match to holds_protected.
# shellcheck disable=SC2329 # called by protected_glob
protected_glob_destination_only() {
  local command_text=${GAIA_HOOK_COMMAND-} destination=${2%/} index source written readable=0
  local -a words
  [ -n "$main_root" ] || return 1
  [[ "$command_text" != *$'\n'* && "$command_text" =~ $_PROTECTED_GLOB_COPY_REGEX ]] || return 1
  # Split on blanks with globbing off, so each word stays as written.
  local noglob_was_on=0 IFS=$' \t'
  case $- in *f*) noglob_was_on=1 ;; esac
  set -f
  # shellcheck disable=SC2206 # blank splitting is the point
  words=($command_text)
  [ "$noglob_was_on" -eq 1 ] || set +f
  index=$((${#words[@]} - 1))
  [ "${words[index]}" = "$1" ] || return 1
  [ "$index" -ge 2 ] || return 1
  for ((index = 1; index < ${#words[@]} - 1; index++)); do
    source=${words[index]}
    # A source whose written name this cannot tell: a glob, a brace, a `~`, a
    # directory's contents (a trailing `/`, `.` or `..`) or an option that takes
    # or changes the destination.
    case "$source" in
      -*[!afinpvRr]*) return 1 ;;
      -*) continue ;;
      # The other sources are still read, so one this cannot tell hides none.
      *[\*\?\[\{\~]* | */ | . | .. | */. | */..)
        readable=1
        continue
        ;;
    esac
    written="$destination/${source##*/}"
    ! protected_glob_writes_protected "$written" || return 2
  done
  return "$readable"
}

# shellcheck disable=SC2329 # called by is_protected, itself invoked by name
protected_glob() {
  local pattern content alternative match open=$'\001' close=$'\002'
  local word="$1" prefix group_regex='^(.*)\(([^()]*)\)#*(.*)$' open_paren='(' close_paren=')'
  local previous_directory=$PWD found unreadable=0 saved_separators
  local dotglob_was_off=0 nullglob_was_off=0 globstar_was_off=0 skipdots_was_on=0 noglob_was_on=0
  local dollar=0 tilde=0 index destination_status
  local -a pending patterns matches unmatched
  local operator_dropped=0
  PROTECTED_HIT="$1"
  # `$?`, `$*`, a plain `${NAME}` and a `${...}` operator's pattern are dropped
  # before looking for a pattern, so their own `?`, `*` and braces do not make
  # an expansion a glob.
  content=${word//'$?'/}
  content=${content//'$*'/}
  while [[ "$content" =~ $_PROTECTED_GLOB_PLAIN_PARAMETER_REGEX ]]; do
    content="${BASH_REMATCH[1]}${BASH_REMATCH[3]}"
  done
  while :; do
    if [[ "$content" =~ $_PROTECTED_GLOB_REMOVAL_REGEX ]]; then
      content="${BASH_REMATCH[1]}${BASH_REMATCH[4]}"
    elif [[ "$content" =~ $_PROTECTED_GLOB_REPLACEMENT_REGEX ]]; then
      content="${BASH_REMATCH[1]}${BASH_REMATCH[4]}${BASH_REMATCH[5]}"
    else
      break
    fi
    operator_dropped=1
  done
  # With no glob character left outside the operators, there is nothing to
  # expand, and expanding the operator's own pattern would only over-refuse.
  [ "$operator_dropped" -eq 0 ] || [[ "$content" == *[\*\?\[\{\(]* ]] || return 1
  if [[ "$content" =~ $_PROTECTED_GLOB_PATTERN_REGEX ]]; then
    protected_glob_read_expansions "$word"
    if [ "$dollar" -eq 1 ] || protected_glob_follows_substitution "$word"; then
      protected_glob_unverifiable "$1"
      return
    fi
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
  # Checked per pattern: a brace alternative can lead with a `~` (`{~+,x}/a`).
  if [ "$tilde" -eq 1 ]; then
    for pattern in ${patterns[@]+"${patterns[@]}"}; do
      case "$pattern" in
        '~'*)
          protected_glob_unverifiable "$1"
          return
          ;;
      esac
    done
  fi
  local moved=0
  ! protected_glob_changes_directory || moved=1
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
  # By index: with IFS empty, bash 3.2 joins `${patterns[@]+"${patterns[@]}"}`
  # into one word.
  for ((index = 0; index < ${#patterns[@]}; index++)); do
    pattern=${patterns[index]}
    # The shell may expand it from another directory, so a match from here
    # proves a hit but no match proves nothing.
    case "$pattern" in
      /*) ;;
      *) [ "$moved" -eq 0 ] || unreadable=1 ;;
    esac
    if [[ "$pattern" =~ $_PROTECTED_GLOB_GLOBSTAR_REGEX ]] && ! shopt -q globstar 2>/dev/null; then
      # One unexpandable pattern leaves the others to be judged: a brace
      # alternative beside it may reach a protected path.
      shopt -s globstar 2>/dev/null || {
        unreadable=1
        unmatched[${#unmatched[@]}]="$pattern"
        continue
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
  PROTECTED_HIT=''
  for match in ${unmatched[@]+"${unmatched[@]}"}; do
    ! gaia_autonomy_names_guarded_spelling "$match" || {
      PROTECTED_HIT="$match"
      return 0
    }
  done
  for match in ${matches[@]+"${matches[@]}"}; do
    ! is_protected_path "$match" || return 0
    if [ "${#matches[@]}" -eq 1 ] && [ "$unreadable" -eq 0 ]; then
      destination_status=0
      protected_glob_destination_only "$1" "$match" || destination_status=$?
      case "$destination_status" in
        0) continue ;;
        2) return 0 ;;
      esac
    fi
    ! holds_protected "$match" || return 0
  done
  if [ "$unreadable" -ne 0 ]; then
    PROTECTED_HIT="$1"
    protected_glob_unverifiable "$1"
    return
  fi
  return 1
}
