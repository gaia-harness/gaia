# shellcheck shell=bash
# Whether a `gh` repository flag names this repository, for the usage hooks
# (.claude/hooks/capture-gh-artifact.sh, .gaia/scripts/usage-merge.sh) and the
# draft pull request guard (.claude/hooks/block-pr-create-without-draft.sh).
# "This repository" is the `origin` remote, read from git config alone.
#
# No side effects at source time beyond initializing GAIA_GH_STATEMENT and
# GAIA_GH_HOME_REPOSITORY_FLAG. gaia_gh_repository_names_origin,
# gaia_gh_text_names_other_repository and
# gaia_gh_statements_name_other_repository answer with their status; every
# other function returns 0 except the `_gaia_gh_origin` helper.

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
gaia_gh_repository_names_origin() {
  _gaia_gh_origin "$2" || return 1
  _gaia_gh_repository_split "$1"
  [ "$_gaia_gh_path" = "$_gaia_gh_origin_slug" ] || return 1
  if [ "$_gaia_gh_origin_host" = github.com ] && [ -n "$_gaia_gh_host" ] && [ "$_gaia_gh_host" != github.com ]; then
    return 1
  fi
  return 0
}

# _gaia_gh_collapse_heredocs <text>
# Sets _gaia_gh_collapsed to <text> with each `$(cat <<WORD ... WORD )` replaced
# by `x`: the body is data, and its quotes and separators would move the
# scanner's cut. At the first shape it cannot close, or a `<<-` (whose
# terminator may be indented), it stops and leaves the rest as it is.
_gaia_gh_collapse_heredocs() {
  local text="$1" newline=$'\n' collapsed="" after delimiter body rest
  # shellcheck disable=SC2016  # the literal opener text, never expanded
  local opener='$(cat <<'
  local delimiter_pattern=$'^[ \t]*[\'"\\]?([A-Za-z_][A-Za-z0-9_]*)[\'"]?[ \t]*\n'
  while [[ $text == *"$opener"* ]]; do
    after="${text#*"$opener"}"
    [[ $after =~ $delimiter_pattern ]] || break
    delimiter="${BASH_REMATCH[1]}"
    body="$newline${after#"${BASH_REMATCH[0]}"}"
    rest="${body#*"$newline$delimiter$newline"}"
    [ "$rest" != "$body" ] || break
    rest="${rest#"${rest%%[![:space:]]*}"}"
    [ "${rest:0:1}" = ')' ] || break
    collapsed="$collapsed${text%%"$opener"*}x"
    text="${rest:1}"
  done
  _gaia_gh_collapsed="$collapsed$text"
}

# gaia_gh_first_statement <text>
# Sets GAIA_GH_STATEMENT to the first command of <text>, so a flag a later
# command takes (`grep -R`) is not read as gh's. A `$(cat <<WORD` body is
# collapsed first. <text> whole when the command scanner
# (.claude/hooks/lib/repo-scope.sh) is not loaded, or when the command holds any
# other substitution or heredoc, `$'` or `>&`, which the scanner can cut short.
# Whole errs toward reading a later flag as gh's.
GAIA_GH_STATEMENT=""

gaia_gh_first_statement() {
  local continuation=$'\\\n'
  _gaia_gh_collapse_heredocs "${1//"$continuation"/ }"
  GAIA_GH_STATEMENT="$_gaia_gh_collapsed"
  type gaia_scan_first_command >/dev/null 2>&1 || return 0
  # The scanner reports byte offsets, so the slice below must count bytes.
  local LC_ALL=C
  gaia_scan_first_command "$GAIA_GH_STATEMENT" 0 || true
  local statement="${GAIA_GH_STATEMENT:0:$GAIA_FIRST_COMMAND_END}"
  # shellcheck disable=SC2016  # literal patterns, never expanded
  case "$statement" in
    *'<<'* | *'$('* | *'`'* | *"\$'"* | *'>&'*) return 0 ;;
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
# ahead of the real command cannot stand in for it. The caller has loaded
# verb-arming.sh. Sets GAIA_GH_HOME_REPOSITORY_FLAG to the last value naming
# origin across those statements, empty when none.
gaia_gh_statements_name_other_repository() {
  local text mask match before skip home=""
  _gaia_gh_collapse_heredocs "$1"
  text="$_gaia_gh_collapsed"
  # The mask keeps the length, so an offset in it is an offset in the text,
  # where gh's prefix flag is intact.
  gaia_verb_arm_mask "$text"
  mask="$GAIA_VERB_ARM_MASKED"
  while [[ $mask =~ $2 ]]; do
    match="${BASH_REMATCH[0]}"
    before="${mask%%"$match"*}"
    gaia_gh_first_statement "${text:${#before}}"
    gaia_gh_text_names_other_repository "$GAIA_GH_STATEMENT" "$3" && return 0
    home="${GAIA_GH_HOME_REPOSITORY_FLAG:-$home}"
    skip=$((${#before} + ${#match}))
    text="${text:$skip}"
    mask="${mask:$skip}"
  done
  GAIA_GH_HOME_REPOSITORY_FLAG="$home"
  return 1
}
