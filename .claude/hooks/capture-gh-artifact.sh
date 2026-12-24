#!/usr/bin/env bash
# PostToolUse Bash hook on `gh pr create`. Records the PR-to-branch edge in the
# usage ledger (`usage.sh link --pr`), and drops a breadcrumb (the PR number,
# repo, branch, and session) that only block-main-destructive-git.sh's
# session-ownership check reads, as proof that a session owns the branch it
# holds the main checkout on. GAIA_USAGE_HOOKS_DISABLE=1 skips the edge; it is
# a test seam for suites that run this real hook. Every cost-recording surface
# (the prose maintenance commands and the /gaia-wiki chain) binds its
# artifact by direct pass-through instead and reads no breadcrumb; see
# .gaia/scripts/gh-artifact-lib.sh for the full rationale.
#
# Degrade silently, never emit a permission decision, never write to stdout, always
# exit 0.

set -euo pipefail
trap 'exit 0' ERR

command -v jq >/dev/null 2>&1 || exit 0

payload=$(cat)

_hook_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)"
# shellcheck source=/dev/null
[ -n "${_hook_library_directory:-}" ] && . "$_hook_library_directory/hook-payload.sh" 2>/dev/null || true
type gaia_hook_payload_read >/dev/null 2>&1 || exit 0
gaia_hook_payload_read "$payload" || exit 0
[ "$GAIA_HOOK_TOOL_NAME" = "Bash" ] || exit 0

command=$GAIA_HOOK_COMMAND

# Uses the shared arming decision, the same one pr-merge-cost.sh uses
# (.claude/hooks/lib/verb-arming.sh). Deliberately does NOT match `gh issue
# create`: the breadcrumb and the ledger edge both record a pull request. A
# quoted verb inside prose still arms here; the top-level read past the gate
# drops it when another gh command holds it.
#
# This load runs before the arming gate, on every `gh` Bash call, so whatever
# guards it is paid on every call. Measured on this machine rather than assumed:
# `bash -n` on the real verb-arming.sh costs ~3.1ms on bash 3.2.57 and ~5.7ms
# on 5.3.15, over 200 forks, against a ~16-21ms hook process. A surcharge, not
# a doubling, and worth paying. That per-fork figure is the one to size a fifth
# parse-checked hook off: no end-to-end per-hook delta is quoted here because
# it could not be measured on this machine, and the header of
# verb-arming-cost.bats records why.
#
# The cheaper `{ . lib || true; }` arm was the first spelling here and is not
# enough. It closes the bash 5 half only: under `set -e` an unparseable
# verb-arming.sh still abandons the shell ahead of the arm on a stock 3.2 at
# exit 2, and it suppresses the syntax error that would name the broken file,
# so what survives is a denial with no stated reason. The parse check removes
# both, which is why the cost above is spent here.
#
# The check does not recurse into the two libs verb-arming.sh lazily sources
# (verb-arming-walk.sh, repo-scope.sh), because `bash -n` does not follow a
# sourced file. verb-arming.sh brackets each load with set +e and a type check,
# so an unparseable copy degrades rather than aborting the shell.
# shellcheck source=/dev/null
[ -n "${_hook_library_directory:-}" ] && "${BASH:-bash}" -n "$_hook_library_directory/verb-arming.sh" 2>/dev/null && . "$_hook_library_directory/verb-arming.sh" 2>/dev/null || true
type gaia_verb_armed >/dev/null 2>&1 || exit 0

verb_pattern='gh[[:space:]]+pr[[:space:]]+create([[:space:]]|$)'
if gaia_verb_armed "$verb_pattern" 'gh pr create' "$command"; then
  :
else
  exit 0
fi
_gh_create_in_substitution=0
# shellcheck disable=SC2016  # the literal opener text, never expanded
case "$GAIA_VERB_ARM_KIND:${GAIA_VERB_ARM_MATCH[1]:-}" in
  'sep:$(' | $'sep:\140') _gh_create_in_substitution=1 ;;
esac

# Past the arming gate, so this load parse-checks: `bash -n` answers both
# "does it open" and "does it parse" in one call and subsumes the existence
# test the trailing `|| exit 0` could not deliver. Under `set -e` a failed `.`
# abandons the shell ahead of that arm: a file bash cannot open exits 1, losing
# the breadcrumb, and one it cannot parse exits 2. Both halves are 3.2-only
# here, because the arm this replaced was `|| exit 0` and bash 5 reaches it for
# an unparseable lib exactly as for a missing one; measured 2 and 0 on 3.2.57
# and 5.3.15. Only a bare `.` with no arm dies on both shells, which is the
# shape the verb-arming load above carried and this one did not.
# This is PostToolUse, so neither exit refuses the
# `gh pr create` that already ran; both contradict the "degrade silently,
# always exit 0" contract in this file's header. What degrades in the arm's
# place is the `type` check.
#
# Rooted through the location resolved for the arming load above rather than
# the process working directory: the parse check answers false for a library it
# cannot see, and the `type` degrade below reads that as an unusable lib.
# Three levels up, not two: $_hook_library_directory is the `lib` DIRECTORY
# (<root>/.claude/hooks/lib), so the repository root is ../../.. from it.
# Empty when the rooting above failed, and guarded rather than defaulted to a
# bare `.claude/hooks/lib`: that default resolves against the process working
# directory, so the one branch where the rooting fails would revert to exactly
# the resolution this rooting exists to remove, indistinguishably from an
# absent library. Same shape as the arming load above.
_gh_artifact_library="${_hook_library_directory:+$_hook_library_directory/../../../.gaia/scripts/gh-artifact-lib.sh}"
# shellcheck source=/dev/null
[ -n "$_gh_artifact_library" ] && "${BASH:-bash}" -n "$_gh_artifact_library" 2>/dev/null && . "$_gh_artifact_library" 2>/dev/null || true
type gaia_gh_artifact_parse_url >/dev/null 2>&1 || exit 0
_gh_repository_library="${_hook_library_directory:+$_hook_library_directory/../../../.gaia/scripts/gh-repository-lib.sh}"
# shellcheck source=/dev/null
[ -n "$_gh_repository_library" ] && "${BASH:-bash}" -n "$_gh_repository_library" 2>/dev/null && . "$_gh_repository_library" 2>/dev/null || true

stdout_text=$(jq -r '.tool_response.stdout // ""' <<<"$payload")
[ -n "$(gaia_gh_artifact_parse_url "$stdout_text")" ] || exit 0
command_view="${GAIA_VERB_ARM_VIEW:-$command}"
statements_text="$command_view"
# verb-arming.sh loads the scanner only when its own decision needed it.
if ! type gaia_walk_next >/dev/null 2>&1; then
  # shellcheck source=/dev/null
  "${BASH:-bash}" -n "$_hook_library_directory/repo-scope.sh" 2>/dev/null && . "$_hook_library_directory/repo-scope.sh" 2>/dev/null || true
fi
# A quote inside a `$(cat <<WORD` body would end the quoted span around it, so
# its text would read as commands, pipes and redirections.
if type _gaia_gh_collapse_heredocs >/dev/null 2>&1; then
  _gaia_gh_collapse_heredocs "$statements_text"
  # shellcheck disable=SC2154  # set by the call above
  statements_text="$_gaia_gh_collapsed"
fi

session_id=$GAIA_HOOK_SESSION_ID
branch="$(git branch --show-current 2>/dev/null || true)"

# The PR-to-branch edge is written before the cache and breadcrumb exits below,
# so a cache that cannot be written never costs the merge hook its way back to
# the branch. No network call.
# The registration runs this on every `gh` call, so quoted text in another gh
# command (`gh pr edit --body` holding a `gh pr create` line) can arm it, and the
# pull request URL that command prints names no create. The top-level commands
# are read to tell the two apart. A create in a shape this read does not enter
# (a substitution, a nested shell) records only when no top-level gh command
# could have printed the URL instead. A heredoc the arming walk proves is data
# is masked.
_gh_create_seen=0 _gh_other_seen=0 _gh_create_silent=0 _gh_prefix_repository=""
_gh_create_previews=0 _gh_create_masked=0 _gh_link_printers=0

# Drops what the shell reads ahead of a command's own first word: a group
# opener, a reserved word, an assignment. An assignment holding a substitution
# stays, since the scanner splits it into words that are not the command's.
_gh_drop_command_prefix() {
  local word
  while [ "${#GAIA_FIRST_COMMAND_WORDS[@]}" -gt 0 ]; do
    word="${GAIA_FIRST_COMMAND_WORDS[0]}"
    word="${word#"${word%%[!(]*}"}"
    GAIA_FIRST_COMMAND_WORDS[0]="$word"
    # shellcheck disable=SC2016  # literal patterns, never expanded
    case "$word" in
      '' | '{' | '!' | if | then | elif | else | while | until | do | time) ;;
      *'$('* | *'`'*) return 0 ;;
      *) [[ $word =~ ^[A-Za-z_][A-Za-z0-9_]*\+?= ]] || return 0 ;;
    esac
    GAIA_FIRST_COMMAND_WORDS=("${GAIA_FIRST_COMMAND_WORDS[@]:1}")
  done
}

# 0 when a word of GAIA_FIRST_COMMAND_WORDS matches the pattern <$1>.
_gh_any_word_matches() {
  local word
  for word in ${GAIA_FIRST_COMMAND_WORDS[@]+"${GAIA_FIRST_COMMAND_WORDS[@]}"}; do
    # A subshell leaves its closing parenthesis on the last word.
    word="${word%"${word##*[!)]}"}"
    if [[ $word =~ $1 ]]; then return 0; fi
  done
  return 1
}

# 0 when the create's own words open a browser or only preview, so it has no URL
# of its own at all. Never ask this of a later pipe segment: `grep -w` is not
# gh's `--web`. Known limit: a create in a substitution is never read.
_gh_create_opens_no_pull_request() {
  _gh_any_word_matches '^(--web|--dry-run|-[def]*w[def]*)$'
}

# 0 when the words send stdout to a file. A word holding whitespace was quoted,
# so a body opening with a `> ` quote is no redirection. Known limits, both
# beside another gh command that can print a pull request URL: a later command
# that prints that file still loses the edge, and a create in a substitution is
# never read.
_gh_redirects_stdout() {
  # In a variable, because GNU regex reads an escaped `>` as a word end.
  local redirection_word='^1?>[^[:space:]]*$'
  _gh_any_word_matches "$redirection_word"
}

# Called for every statement of <text>, in order. A command after the create
# that is joined by anything but `&&` can hide the create's failure from the
# call's exit status; _gh_create_masked records one.
_gh_note_chaining() {
  # The walk's offsets count bytes.
  local LC_ALL=C word
  # An empty piece is the second half of `&&` or `||`.
  [ "${#GAIA_FIRST_COMMAND_WORDS[@]}" -gt 0 ] || return 0
  word="${GAIA_FIRST_COMMAND_WORDS[0]}"
  word="${word#"${word%%[!(]*}"}"
  case "${word%%)*}" in
    '' | '}' | fi | done | 'esac') ;;
    *) [ "$_gh_create_seen$_gh_unchained" != 11 ] || _gh_create_masked=1 ;;
  esac
  _gh_unchained=1
  if [ "${1:$((GAIA_WALK_END - 1)):2}" = '&&' ] || gaia_cut_in_redirection "$1" "$GAIA_WALK_END"; then
    _gh_unchained=0
  fi
}

# 0 when a `--json` field list among the words can print a pull request URL:
# it names `url` or a `...References` field, or it cannot be read.
_gh_json_fields_hold_link() {
  local word fields expects_fields=0 link_field='(^|,)(url|[A-Za-z]*References)(,|$)'
  for word in ${GAIA_FIRST_COMMAND_WORDS[@]+"${GAIA_FIRST_COMMAND_WORDS[@]}"}; do
    case "$word" in
      --json) expects_fields=1; continue ;;
      --json=*) fields="${word#*=}" ;;
      *) [ "$expects_fields" = 1 ] || continue; fields="$word" ;;
    esac
    expects_fields=0
    case "$fields" in *'$'* | *'`'*) return 0 ;; esac
    fields="${fields//[\"\')]/}"
    if [[ $fields =~ $link_field ]]; then return 0; fi
  done
  # A `--json` with no word after it has a list this read cannot see.
  [ "$expects_fields" = 1 ]
}

# 0 when the gh statement in GAIA_FIRST_COMMAND_WORDS, already past
# gaia_gh_subcommand_index, can print a pull request URL alone on a line.
_gh_statement_prints_link() {
  local subcommand verb
  subcommand="${GAIA_FIRST_COMMAND_WORDS[$GAIA_GH_SUBCOMMAND_INDEX]:-}"
  verb="${GAIA_FIRST_COMMAND_WORDS[$((GAIA_GH_SUBCOMMAND_INDEX + 1))]:-}"
  [ "${subcommand%%)*}" != api ] || return 0
  [ "$subcommand ${verb%%)*}" != 'pr edit' ] || return 0
  # The others answer `--json url` with a run, release or repository URL.
  case "${subcommand%%)*}" in
    pr | issue | search) _gh_json_fields_hold_link ;;
    *) return 1 ;;
  esac
}

# Sets _gh_continues to how the statement gaia_walk_next last read in <text>
# goes on: `|` into a pipe, `&` when the scanner cut it at the ampersand of a
# redirection (`2>&1`, `&>file`), empty when it ended.
_gh_read_continuation() {
  # The walk's offsets count bytes.
  local LC_ALL=C around
  _gh_continues=""
  [ "$GAIA_WALK_END" -ge 2 ] || return 0
  around="${1:$((GAIA_WALK_END - 2)):3}"
  case "$around" in
    ?'||'*) ;;
    ?'|'*) _gh_continues='|' ;;
    *) if gaia_cut_in_redirection "$1" "$GAIA_WALK_END"; then _gh_continues='&'; fi ;;
  esac
}

# 0 when the pipe segment in GAIA_FIRST_COMMAND_WORDS leaves the create's URL
# alone on its line. A grep does when it looks for the URL and has no option
# that prints something else (`-q`, `-c`, `-n`, `-l`, `-L`, `-v`, or a long form).
_gh_passes_url_on() {
  local word names_url=1
  case "${GAIA_FIRST_COMMAND_WORDS[0]%%)*}" in
    cat | head | tail | tee) return 0 ;;
    grep) ;;
    *) return 1 ;;
  esac
  for word in ${GAIA_FIRST_COMMAND_WORDS[@]+"${GAIA_FIRST_COMMAND_WORDS[@]}"}; do
    case "$word" in
      --quiet | --silent | --count | --line-number | --files-with* | --invert-match) return 1 ;;
      --*) ;;
      -*[qcnlLv]*) return 1 ;;
      *http* | *github*) names_url=0 ;;
    esac
  done
  return "$names_url"
}

_gh_read_statements() {
  local verb piped=0
  _gh_continues="" _gh_unchained=0
  gaia_walk_start "$1"
  while gaia_walk_next; do
    _gh_note_chaining "$1"
    # The rest of the create's own pipeline: what becomes of its URL.
    if [ -n "$_gh_continues" ]; then
      # A comment after the pipe reads as a piece with no words.
      [ "${#GAIA_FIRST_COMMAND_WORDS[@]}" -gt 0 ] || continue
      [ "$_gh_continues" != '|' ] || piped=1
      # Before any pipe, the piece is still the create's own words, past a `&`.
      if [ "$piped" = 0 ] && _gh_create_opens_no_pull_request; then _gh_create_previews=1; fi
      if _gh_redirects_stdout || { [ "$_gh_continues" = '|' ] && ! _gh_passes_url_on; }; then _gh_create_silent=1; fi
      _gh_read_continuation "$1"
      continue
    fi
    _gh_drop_command_prefix
    [ "${#GAIA_FIRST_COMMAND_WORDS[@]}" -ge 1 ] && [ "${GAIA_FIRST_COMMAND_WORDS[0]}" = gh ] || continue
    if gaia_gh_subcommand_index; then
      if [ "${GAIA_FIRST_COMMAND_WORDS[$GAIA_GH_SUBCOMMAND_INDEX]:-}" = pr ]; then
        # `(gh pr create)` leaves the closing parenthesis on the verb.
        verb="${GAIA_FIRST_COMMAND_WORDS[$((GAIA_GH_SUBCOMMAND_INDEX + 1))]:-}"
        if [ "${verb%%)*}" = create ]; then
          _gh_create_seen=1 piped=0
          [ "$GAIA_GH_PREFIX_REPOSITORY_GIVEN" = 0 ] || _gh_prefix_repository="$GAIA_GH_PREFIX_REPOSITORY"
          if _gh_create_opens_no_pull_request; then _gh_create_previews=1; fi
          if _gh_redirects_stdout; then _gh_create_silent=1; fi
          _gh_read_continuation "$1"
          continue
        fi
      fi
      if _gh_statement_prints_link; then _gh_link_printers=$((_gh_link_printers + 1)); fi
    fi
    _gh_other_seen=1
  done
}
if type gaia_walk_next >/dev/null 2>&1; then _gh_read_statements "$statements_text"; fi

# The counts below read $command_view. A body nothing can run is dropped from it,
# except when the read found only other gh commands: one of them may only mention
# the create.
if type _gaia_gh_collapse_heredocs >/dev/null 2>&1 && [ "$_gh_other_seen$_gh_create_seen$_gh_create_in_substitution" != 100 ]; then
  _gaia_gh_collapse_heredocs "$command_view" text-flags
  command_view="$_gaia_gh_collapsed"
fi

# Which pull request URL is the create's. A create prints its URL alone on a
# line, and another command's output can mention any other, so one URL alone on
# a line decides. Without one, the only URL stdout holds decides, provided the
# create was not read at top level and no other gh command ran that could have
# printed it. _gh_url_unsure is 1 when
# neither settles it, or when a check below doubts the URL. No edge is written
# then, but the breadcrumb is, since it proves only that this session ran a
# create here; with nothing settled it takes the first URL.
# Only the gh commands that can print a pull request URL count, so neither
# `gh auth status` nor the word gh in a title does. Quoted text spelling one of
# them still counts, which can lose the breadcrumb or the edge, never write a
# wrong one.
# Accepted limits: when the output holds exactly one pull request link, and it is
# another's, two commands record that pull request here. One is a commit message
# naming `gh pr create` beside a gh call that prints no pull request link, such as
# `gh auth status`. The other is a `--dry-run` in a substitution whose heading
# line is filtered off and whose body holds the link.
_gh_command_word='(^|[^[:alnum:]_-])gh[[:space:]]+(-|(pr|issue|api|search|status|project|release|repo|run)([[:space:]]|$))'
_gh_alone=1
if [[ $command_view =~ $_gh_command_word ]] &&
  [[ ${command_view#*"${BASH_REMATCH[0]}"} =~ $_gh_command_word ]]; then
  _gh_alone=0
fi
_gh_url_unsure=0
_gh_bare_urls="$(grep -E "^[[:space:]]*${GAIA_GH_PULL_REQUEST_URL_PATTERN}[[:space:]]*\$" <<<"$stdout_text" | tr -d '[:blank:]\r')" || true
_gh_url="$(sort -u <<<"$_gh_bare_urls")"
# A create read at top level prints its URL alone on its line or not at all.
if [ -z "$_gh_url" ] && [ "$_gh_alone" = 1 ] && [ "$_gh_create_seen" = 0 ]; then
  _gh_url="$(grep -Eo "$GAIA_GH_PULL_REQUEST_URL_PATTERN" <<<"$stdout_text" | sort -u)" || true
fi
case "$_gh_url" in '' | *$'\n'*) _gh_url_unsure=1 _gh_url="$stdout_text" ;; esac
parsed="$(gaia_gh_artifact_parse_url "$_gh_url")"

number="$(jq -r '.number' <<<"$parsed" 2>/dev/null)"
repo="$(jq -r '.repo' <<<"$parsed" 2>/dev/null)"
_gh_write_breadcrumb() {
  local cache_directory breadcrumb_path
  cache_directory="$(gaia_gh_artifact_cache_directory)"
  [ -n "$cache_directory" ] || return 0
  breadcrumb_path="$(gaia_gh_artifact_path "$cache_directory" "$branch")"
  [ -n "$breadcrumb_path" ] || return 0
  gaia_gh_artifact_write "$breadcrumb_path" "$number" "$repo" "$branch" "$session_id" >/dev/null 2>&1 || true
}
if [ "$_gh_other_seen" = 1 ] && [ "$_gh_create_seen" = 0 ] && [ "$_gh_alone" = 0 ]; then
  # A create run in a substitution still opened a pull request from this branch,
  # so the ownership proof stands; only the edge is dropped, since the URL may
  # name another pull request.
  [ "$_gh_create_in_substitution" = 0 ] || _gh_write_breadcrumb
  exit 0
fi

# With the create unseen, a lone URL may come from another substitution. Only a
# second command of a kind that answers with pull request links casts that
# doubt, so `$(gh release view)` beside the create does not. Known limit: a
# mention in a title or in a body left in $command_view, or a later
# `$(gh pr view "$url")`, casts it too and loses the edge.
_gh_link_command='(^|[^[:alnum:]_-])gh[[:space:]]+((-R|--repo)[=[:space:]]*[^[:space:]]+[[:space:]]+)?(pr|issue|api|search|status)([[:space:]]|$)'
if [ "$_gh_create_seen" = 0 ] && [[ $command_view =~ $_gh_link_command ]] &&
  [[ ${command_view#*"${BASH_REMATCH[0]}"} =~ $_gh_link_command ]]; then
  _gh_url_unsure=1
fi

# A URL alone on its line, beside a create that did not print its own that way,
# is another gh command's.
if [ "$_gh_create_silent" = 1 ] && [ "$_gh_alone" = 0 ]; then _gh_url_unsure=1; fi
# A create that opened a browser or previewed left no URL, whatever ran beside it.
if [ "$_gh_create_previews" = 1 ]; then _gh_url_unsure=1; fi
# A create whose failure the call's exit status hides may have printed nothing,
# leaving the other command's link as the lone one. A URL on more lines than
# there are other commands to print it is the create's too.
if [ "$_gh_create_masked" = 1 ] && [ "$_gh_link_printers" -gt 0 ] &&
  [ "$(grep -c . <<<"$_gh_bare_urls" || true)" -le "$_gh_link_printers" ]; then
  _gh_url_unsure=1
fi
# gh heads every `--dry-run` preview with this line, and the body under it can
# name any pull request.
case "$stdout_text" in *'Would have created a Pull Request with:'*) _gh_url_unsure=1 ;; esac
# Only the edge needs the matcher: without it the breadcrumb is still written.
if ! type gaia_gh_repository_names_origin >/dev/null 2>&1; then
  _gh_write_breadcrumb
  exit 0
fi

# A repo flag naming a repository other than origin means the PR lives there, so
# its number names nothing on the local branch and no edge is written. Read for
# it: the create's prefix flag, which the read above saw, and the statement
# starting at every `gh pr create` in the command. The created URL is not
# compared with origin, because a fork workflow creates a PR in the upstream
# repository from the local branch.
_gh_fragment='gh[[:space:]]+pr[[:space:]]+create([[:space:]]|$)'
gaia_verb_arm_mask "$command"
_gh_foreign=0
if [ -n "$_gh_prefix_repository" ] && ! gaia_gh_repository_names_origin "$_gh_prefix_repository" .; then
  _gh_foreign=1
fi
if [[ $GAIA_VERB_ARM_MASKED =~ $_gh_fragment ]]; then
  if gaia_gh_statements_name_other_repository "$command" "$_gh_fragment" .; then _gh_foreign=1; fi
else
  # A verb spelled so the fragment misses it (`gh pr "create"`).
  gaia_gh_first_statement "$command"
  if gaia_gh_text_names_other_repository "$GAIA_GH_STATEMENT" .; then _gh_foreign=1; fi
fi
if [ "${GAIA_USAGE_HOOKS_DISABLE:-}" != 1 ] && [ -n "$branch" ] && [ "$_gh_foreign" = 0 ] && [ "$_gh_url_unsure" = 0 ]; then
  _usage_sh="${_hook_library_directory:+$_hook_library_directory/../../../.gaia/scripts/usage.sh}"
  if [ -n "$_usage_sh" ] && [ -f "$_usage_sh" ]; then
    bash "$_usage_sh" link --pr "$number" --branch "$branch" --source gh-pr-create --session "$session_id" >/dev/null 2>&1 || true
  fi
fi

_gh_write_breadcrumb

exit 0
