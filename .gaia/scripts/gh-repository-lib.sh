# shellcheck shell=bash
# Whether a `gh` repository flag names this repository, for the usage hooks
# (.claude/hooks/capture-gh-artifact.sh, .gaia/scripts/usage-merge.sh) and the
# draft pull request guard (.claude/hooks/block-pr-create-without-draft.sh).
# "This repository" is the `origin` remote, read from git config alone.
#
# No side effects at source time beyond initializing GAIA_GH_STATEMENT and
# GAIA_GH_HOME_REPOSITORY_FLAG. gaia_gh_repository_names_origin,
# gaia_gh_text_names_other_repository,
# gaia_gh_statements_name_other_repository and the `_gaia_gh_origin`,
# `_gaia_gh_can_misread` and `_gaia_gh_opener_is_literal` helpers answer with
# their status; every other function returns 0.

# _gaia_gh_repository_split <url-or-slug>
# Sets _gaia_gh_host (empty when the value carries none) and _gaia_gh_path, both
# lowercased, with a trailing `/` and `.git` dropped.
_gaia_gh_repository_split() {
  local value authority
  value="$(printf '%s' "$1" | LC_ALL=C tr '[:upper:]' '[:lower:]')"
  value="${value%/}"
  value="${value%.git}"
  _gaia_gh_host="" _gaia_gh_path="$value"
  case "$value" in
    *://*)
      value="${value#*://}"
      authority="${value%%/*}"
      _gaia_gh_path="${value#"$authority"}"
      _gaia_gh_path="${_gaia_gh_path#/}"
      _gaia_gh_host="${authority##*@}"
      _gaia_gh_host="${_gaia_gh_host%%:*}"
      ;;
    *:*)
      authority="${value%%:*}"
      case "$authority" in
        */*) ;;
        *)
          _gaia_gh_host="${authority##*@}"
          _gaia_gh_path="${value#*:}"
          ;;
      esac
      ;;
    */*/*)
      _gaia_gh_host="${value%%/*}"
      _gaia_gh_path="${value#*/}"
      ;;
  esac
  _gaia_gh_host="${_gaia_gh_host#www.}"
}

# _gaia_gh_origin <checkout>
# Sets _gaia_gh_origin_slug to the lowercase `owner/name` of <checkout>'s
# `origin` remote and _gaia_gh_origin_host to its host. 1 when origin is
# unreadable or unparseable.
_gaia_gh_origin() {
  local remote_url owner
  _gaia_gh_origin_slug="" _gaia_gh_origin_host=""
  remote_url="$(git -C "$1" remote get-url origin 2>/dev/null)" || return 1
  _gaia_gh_repository_split "$remote_url"
  # The last two segments: a local-path or proxy origin carries more ahead.
  case "$_gaia_gh_path" in */*) ;; *) return 1 ;; esac
  owner="${_gaia_gh_path%/*}"
  _gaia_gh_origin_slug="${owner##*/}/${_gaia_gh_path##*/}"
  _gaia_gh_origin_host="$_gaia_gh_host"
}

# gaia_gh_origin_repository <checkout>: print origin's lowercase `owner/name`,
# or nothing.
gaia_gh_origin_repository() {
  _gaia_gh_origin "$1" && printf '%s\n' "$_gaia_gh_origin_slug"
  return 0
}

# gaia_gh_repository_names_origin <value> <checkout>
# 0 when <value>, a gh [HOST/]OWNER/REPO or a URL spelling of one, names the
# repository <checkout>'s `origin` remote points at, compared case-insensitively
# as GitHub resolves names. 1 otherwise, an unreadable or unparseable origin
# included. A different host is another repository only when origin is on
# github.com: any other origin host can be an ssh alias or a proxy that never
# matches what gh is given.
#
# repo_slug_is_foreign (.claude/hooks/lib/repo-scope-home.sh) refuses every host
# but the home one, and the two rules differ on purpose. It knows the real host,
# because it asks GitHub through `gh repo view`. This one reads git config
# alone, so the comparison costs its callers no network call, and an
# alias such as `git@github-work:o/r.git` does not say which host it stands for.
# The cost: under such an origin, another host's `o/r` reads as this repository.
gaia_gh_repository_names_origin() {
  _gaia_gh_origin "$2" || return 1
  _gaia_gh_repository_split "$1"
  [ "$_gaia_gh_path" = "$_gaia_gh_origin_slug" ] || return 1
  if [ "$_gaia_gh_origin_host" = github.com ] && [ -n "$_gaia_gh_host" ] && [ "$_gaia_gh_host" != github.com ]; then
    return 1
  fi
  return 0
}

# _gaia_gh_can_misread <text>
# 0 when <text> holds a construct whose quotes or separators the command scanner
# can misread. gaia_gh_first_statement keeps its own list, without `${`: there a
# match reads the whole text, which counts a later command's flag as gh's.
_gaia_gh_can_misread() {
  # shellcheck disable=SC2016  # literal patterns, never expanded
  case "$1" in *'<<'* | *'$('* | *'${'* | *'`'* | *"\$'"*) return 0 ;; esac
  return 1
}

# _gaia_gh_opener_is_literal <text ahead of a command substitution opener>
# 0 when the shell provably reads the opener as text: one backslash escapes it,
# or it sits inside single quotes. The quotes are read by probing: a closing
# quote, a `;` and a word end the text as a command of their own only when a
# single quote was open. 1 when the text ahead holds a construct the command
# scanner can misread, or the scanner is not loaded.
_gaia_gh_opener_is_literal() {
  local LC_ALL=C probe="$1';x" last=""
  case "$1" in \\ | *[!\\]\\) return 0 ;; esac
  ! _gaia_gh_can_misread "$1" || return 1
  type gaia_walk_next >/dev/null 2>&1 || return 1
  gaia_walk_start "$probe"
  while gaia_walk_next; do last="${GAIA_FIRST_COMMAND_WORDS[*]+"${GAIA_FIRST_COMMAND_WORDS[*]}"}"; done
  [ "$last" = x ] && [ "$GAIA_WALK_END" = "${#probe}" ]
}

# _gaia_gh_collapse_heredocs <text> [text-flags]
# Sets _gaia_gh_collapsed to <text> with each `$(cat <<WORD ... WORD )` replaced
# by `x`: the body is data, and its quotes and separators would move the
# scanner's cut. `<<-` closes at the first tab-indented terminator line, as in
# the shell. An opener that is only text (`_gaia_gh_opener_is_literal`) becomes
# `x` too, so it neither ends the collapsing nor reads as a substitution. At any
# other opener it cannot close it stops and leaves the rest as it is. Known
# limit: `$(cat <<WORD | ...)` and other openers with more on their line are
# not closed, so a later command's flag can still count as gh's. With
# `text-flags`, only a body nothing can run is replaced: the quoted value of a
# flag that takes text (`--body "$(cat`), with no substitution the shell expands
# in it. An unquoted one can stand inside the string of a `bash -c`.
_gaia_gh_collapse_heredocs() {
  local LC_ALL=C text="$1" newline=$'\n' collapsed="" before after delimiter terminator body rest
  local text_flag='(^|[[:space:]])(--body|--message|--notes|-b|-a?m)[=[:space:]]+"$' quoted_word=$'^-?[ \t]*[\'"\\]'
  # An opener behind an odd number of backslashes is escaped.
  # shellcheck disable=SC2016  # a literal pattern, never expanded
  local live_substitution='(^|[^\])(\\\\)*(\$\(|`)'
  # shellcheck disable=SC2016  # the literal opener text, never expanded
  local opener='$(cat <<'
  local delimiter_pattern=$'^-?[ \t]*[\'"\\]?([A-Za-z_][A-Za-z0-9_]*)[\'"]?[ \t]*\n' indented_terminator
  while [[ $text == *"$opener"* ]]; do
    before="${text%%"$opener"*}"
    after="${text#*"$opener"}"
    if _gaia_gh_opener_is_literal "$collapsed$before"; then
      collapsed="$collapsed${before}x"
      text="$after"
      continue
    fi
    [[ $after =~ $delimiter_pattern ]] || break
    delimiter="${BASH_REMATCH[1]}"
    body="$newline${after#"${BASH_REMATCH[0]}"}"
    terminator="$newline$delimiter$newline"
    if [ "${after:0:1}" = - ]; then
      indented_terminator=$'\n\t*'"$delimiter"$'\n'
      [[ $body =~ $indented_terminator ]] || break
      terminator="${BASH_REMATCH[0]}"
    fi
    rest="${body#*"$terminator"}"
    [ "$rest" != "$body" ] || break
    if [ "${2:-}" = text-flags ] && { ! [[ $before =~ $text_flag ]] ||
      { ! [[ $after =~ $quoted_word ]] && [[ ${body%%"$terminator"*} =~ $live_substitution ]]; }; }; then
      collapsed="$collapsed$before$opener"
      text="$after"
      continue
    fi
    rest="${rest#"${rest%%[![:space:]]*}"}"
    [ "${rest:0:1}" = ')' ] || break
    collapsed="$collapsed${before}x"
    text="${rest:1}"
  done
  _gaia_gh_collapsed="$collapsed$text"
}

# _gaia_gh_read_command_ends <text>
# Sets _gaia_gh_command_ends to the byte offsets where the top-level commands of
# <text> end, up to the first command holding a construct whose quotes or
# separators the scanner can misread. Empty when the scanner is not loaded.
_gaia_gh_read_command_ends() {
  local LC_ALL=C piece
  _gaia_gh_command_ends=()
  type gaia_walk_next >/dev/null 2>&1 || return 0
  gaia_walk_start "$1"
  while gaia_walk_next; do
    piece="${1:$GAIA_WALK_START:$((GAIA_WALK_END - GAIA_WALK_START))}"
    ! _gaia_gh_can_misread "$piece" || return 0
    if gaia_cut_in_redirection "$1" "$GAIA_WALK_END"; then continue; fi
    _gaia_gh_command_ends[${#_gaia_gh_command_ends[@]}]=$GAIA_WALK_END
  done
}

# gaia_gh_first_statement <text>
# Sets GAIA_GH_STATEMENT to the first command of <text>, so a flag a later
# command takes (`grep -R`) is not read as gh's. A `$(cat <<WORD` body is
# collapsed first. <text> whole when the command scanner
# (.claude/hooks/lib/repo-scope.sh) is not loaded, or when the command holds any
# other command substitution or heredoc, or `$'`, which the scanner can cut short.
# Whole errs toward reading a later flag as gh's.
GAIA_GH_STATEMENT=""

gaia_gh_first_statement() {
  local continuation=$'\\\n'
  _gaia_gh_collapse_heredocs "${1//"$continuation"/ }"
  GAIA_GH_STATEMENT="$_gaia_gh_collapsed"
  type gaia_scan_first_command >/dev/null 2>&1 || return 0
  # The scanner reports byte offsets, so the slice below must count bytes.
  local LC_ALL=C end=0 statement
  while :; do
    gaia_scan_first_command "$GAIA_GH_STATEMENT" "$end" || true
    end=$GAIA_FIRST_COMMAND_END
    gaia_cut_in_redirection "$GAIA_GH_STATEMENT" "$end" || break
  done
  statement="${GAIA_GH_STATEMENT:0:$end}"
  # shellcheck disable=SC2016  # literal patterns, never expanded
  case "$statement" in
    *'<<'* | *'$('* | *'`'* | *"\$'"*) return 0 ;;
  esac
  GAIA_GH_STATEMENT="$statement"
}

# gaia_gh_text_names_other_repository <command-text> <checkout>
# 0 when any repository flag in <command-text> (`-R x`, `-Rx`, `-R=x`,
# `--repo x`, `--repo=x`) has a value that does not name origin. Every
# occurrence is read, quoted prose included, so a caller errs toward treating
# the call as another repository's. Sets GAIA_GH_HOME_REPOSITORY_FLAG to the last value naming
# origin, empty when none, for a caller that must hand gh the same repository.
GAIA_GH_HOME_REPOSITORY_FLAG=""

gaia_gh_text_names_other_repository() {
  local text="$1" continuation=$'\\\n' value quote
  # `-[a-z]*R` reads a short-flag cluster such as `-sR`.
  local flag_pattern='(^|[[:space:]])(-[a-z]*R|--repo)(=|[[:space:]]*)([^[:space:];&|()<>]*)'
  GAIA_GH_HOME_REPOSITORY_FLAG=""
  text="${text//"$continuation"/ }"
  while [[ $text =~ $flag_pattern ]]; do
    value="${BASH_REMATCH[4]}"
    text="${text#*"${BASH_REMATCH[0]}"}"
    quote="${value:0:1}"
    case "$quote" in
      \" | \')
        if [ "${#value}" -gt 1 ] && [ "${value: -1}" = "$quote" ]; then value="${value:1:${#value}-2}"; fi
        ;;
    esac
    gaia_gh_repository_names_origin "$value" "$2" || return 0
    # shellcheck disable=SC2034  # read by usage-merge.sh
    GAIA_GH_HOME_REPOSITORY_FLAG="$value"
  done
  return 1
}

# gaia_gh_statements_name_other_repository <command> <verb-regex> <checkout>
# gaia_gh_text_names_other_repository over the statement starting at every match
# of <verb-regex> in <command>, so a mention in a heredoc body or quoted prose
# ahead of the real command cannot stand in for it. A match inside a quoted
# argument reads the closing quote as an opening one, so its statement is also
# cut where the command holding it ends, when that end can be read from the
# start of the text (_gaia_gh_read_command_ends). Known limit: past a construct
# that reader stops at, such a match still reads to the end of the text, and a
# later command's flag can count as gh's. The caller has loaded
# verb-arming.sh. Sets GAIA_GH_HOME_REPOSITORY_FLAG to the last value naming
# origin across those statements, empty when none.
gaia_gh_statements_name_other_repository() {
  # Bytes throughout: the scanner's offsets count them.
  local LC_ALL=C text mask match before offset=0 start end command_end home=""
  _gaia_gh_collapse_heredocs "$1"
  text="$_gaia_gh_collapsed"
  # The mask keeps the length, so an offset in it is an offset in the text,
  # where gh's prefix flag is intact.
  gaia_verb_arm_mask "$text"
  mask="$GAIA_VERB_ARM_MASKED"
  _gaia_gh_read_command_ends "$text"
  while [[ $mask =~ $2 ]]; do
    match="${BASH_REMATCH[0]}"
    before="${mask%%"$match"*}"
    start=$((offset + ${#before}))
    end=${#text}
    for command_end in ${_gaia_gh_command_ends[@]+"${_gaia_gh_command_ends[@]}"}; do
      if [ "$command_end" -gt "$start" ]; then end=$command_end; break; fi
    done
    gaia_gh_first_statement "${text:$start:$((end - start))}"
    gaia_gh_text_names_other_repository "$GAIA_GH_STATEMENT" "$3" && return 0
    home="${GAIA_GH_HOME_REPOSITORY_FLAG:-$home}"
    offset=$((start + ${#match}))
    mask="${mask:$((${#before} + ${#match}))}"
  done
  GAIA_GH_HOME_REPOSITORY_FLAG="$home"
  return 1
}
