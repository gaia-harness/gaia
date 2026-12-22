#!/usr/bin/env bash
#
# PreToolUse Bash hook: deny a `gh pr create` for this project's own repository
# that does not open a draft.
#
# Exit 2 = block the tool call; stderr is shown to Claude as the reason.
#
# WHY DRAFT-FIRST. Reviewers should be notified when a pull request is actually
# ready, and in a GAIA project that moment is the audit posting its GAIA-Audit
# success status. So a PR starts as a draft and the status posters
# (`gaia audit run`, the bypass stamp, the wiki CLI's land step) flip it to
# ready right after the status lands; a parked audit posts `failure` and leaves
# the draft state as it is. A PR opened ready would notify reviewers before any
# audit ran.
#
# WHAT IT READS. Each top-level command of the tool call (split on list
# operators and newlines), through the shared shell-word scanner
# (`gaia_scan_first_command`), so `git push ... && gh pr create ...` is read,
# and a `;` or a quote inside a title stays title text. Heredoc bodies the
# arming walk proves are data are masked first. Draft spellings: `--draft`,
# `--draft=true`, `-d`. Repository spellings: `--repo <v>`, `--repo=<v>`,
# `-R <v>`, `-R<v>`, after the subcommand or ahead of it (`gh -R <v> pr create`).
#
# OWN REPOSITORY. No `--repo`/`-R`, or one naming the `origin` remote's
# repository, as `gaia_gh_repository_names_origin` reads it. A `--repo` naming
# any other repository is allowed unchanged, for example the release command's
# PR into the scaffold repository.
#
# WHAT IT ALLOWS, rather than guessing (the honest limits):
#   - a `--repo`/`-R` value the shell expands (`$` or a backtick), whose value
#     only the shell knows;
#   - a `--repo`/`-R` when `origin` cannot be read or parsed, since the own
#     repository cannot be told from another one;
#   - a non-draft create when `gh repo view --json visibility` answers exactly
#     PRIVATE for the own repository, since GitHub refuses drafts there under
#     some plans; an erroring probe or any other answer keeps the deny;
#   - a `gh pr create` nested inside a command or process substitution, a
#     subshell, or a compound-command body (`if`, `while`, `{ }`), which the
#     top-level read does not enter;
#   - an unloadable hook library for the scanner (the jq and payload libraries
#     fail loud instead);
#   - a `--repo`/`-R` when the repository matcher library is unloadable.

payload=$(cat)

# jq-availability arm, narrowed by the `gh pr` literal so the command that
# installs jq is never caught: .claude/hooks/lib/jq-availability.sh.
_jq_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)" || _jq_library_directory=''
# shellcheck source=lib/jq-availability.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/jq-availability.sh" ] && . "$_jq_library_directory/jq-availability.sh" 2>/dev/null
if ! type gaia_require_jq >/dev/null 2>&1; then
  printf 'BLOCKED: block-pr-create-without-draft.sh cannot load lib/jq-availability.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_require_jq 'the draft pull request guard' "$payload" tool_input 'gh pr'

# shellcheck source=lib/hook-payload.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/hook-payload.sh" ] && . "$_jq_library_directory/hook-payload.sh" 2>/dev/null
if ! type gaia_hook_payload_read >/dev/null 2>&1; then
  printf 'BLOCKED: block-pr-create-without-draft.sh cannot load lib/hook-payload.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_hook_payload_read_or_refuse "$payload" block-pr-create-without-draft.sh

tool_name=$GAIA_HOOK_TOOL_NAME
[ "$tool_name" = "Bash" ] || exit 0
command_text=$GAIA_HOOK_COMMAND
[ -n "$command_text" ] || exit 0

_hook_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)" || exit 0
repository_root="$(cd "$_hook_library_directory/../../.." 2>/dev/null && pwd)" || exit 0
# shellcheck source=/dev/null
"${BASH:-bash}" -n "$_hook_library_directory/verb-arming.sh" 2>/dev/null && . "$_hook_library_directory/verb-arming.sh" 2>/dev/null
type gaia_verb_armed >/dev/null 2>&1 || exit 0

verb_pattern='gh[[:space:]]+pr[[:space:]]+create([[:space:]]|$)'
if gaia_verb_armed "$verb_pattern" 'gh pr create' "$command_text"; then
  :
else
  exit 0
fi

# The scanner comes with repo-scope.sh, which verb-arming.sh loads lazily; load
# it here in case the arming decision never needed it.
if ! type gaia_scan_first_command >/dev/null 2>&1; then
  # shellcheck source=/dev/null
  "${BASH:-bash}" -n "$_hook_library_directory/repo-scope.sh" 2>/dev/null && . "$_hook_library_directory/repo-scope.sh" 2>/dev/null
  type gaia_scan_first_command >/dev/null 2>&1 || exit 0
fi

# The data-masked view keeps byte offsets, so it scans like the original.
scan_text="$command_text"
case "${GAIA_VERB_ARM_KIND:-}" in
  start | sep) [ -n "${GAIA_VERB_ARM_VIEW:-}" ] && scan_text="$GAIA_VERB_ARM_VIEW" ;;
esac

# shellcheck source=/dev/null
"${BASH:-bash}" -n "$repository_root/.gaia/scripts/gh-repository-lib.sh" 2>/dev/null && . "$repository_root/.gaia/scripts/gh-repository-lib.sh" 2>/dev/null

origin_repository=""
origin_read=0
read_origin_repository() {
  [ "$origin_read" = 0 ] || return 0
  origin_read=1
  type gaia_gh_origin_repository >/dev/null 2>&1 || return 0
  origin_repository=$(gaia_gh_origin_repository "$repository_root")
}

# Reads GAIA_FIRST_COMMAND_WORDS for one `gh pr create` and sets draft_used,
# repository_given and repository_value.
read_create_command() {
  local index=$((GAIA_GH_SUBCOMMAND_INDEX + 2)) word_count="${#GAIA_FIRST_COMMAND_WORDS[@]}" word
  draft_used=0
  repository_given="$GAIA_GH_PREFIX_REPOSITORY_GIVEN"
  repository_value="$GAIA_GH_PREFIX_REPOSITORY"
  while [ "$index" -lt "$word_count" ]; do
    word="${GAIA_FIRST_COMMAND_WORDS[$index]}"
    case "$word" in
      --draft | --draft=true | -d) draft_used=1 ;;
      --repo | -R)
        index=$((index + 1))
        repository_given=1
        repository_value="${GAIA_FIRST_COMMAND_WORDS[$index]:-}"
        ;;
      --repo=*)
        repository_given=1
        repository_value="${word#--repo=}"
        ;;
      -R?*)
        repository_given=1
        repository_value="${word#-R}"
        ;;
    esac
    index=$((index + 1))
  done
}

deny_without_draft() {
  cat >&2 <<'EOF'
BLOCKED: `gh pr create` for this repository must open a draft pull request.

Run it again with the flag: `gh pr create --draft --title "<type>(<scope>): <summary>" --body-file <file> ...`.

Reviewers are notified when a pull request is ready, and here that is when the audit posts its GAIA-Audit success status; the poster then marks the draft ready for review by itself, so never run `gh pr ready` ahead of the audit. A pull request into another repository is not covered: name it with `--repo <owner>/<name>`. On a private repository where GitHub refuses draft pull requests, the non-draft form is allowed.
EOF
  exit 2
}

# deny_unless_private [<owner/name>]: deny, except when the repository answers
# exactly PRIVATE, where GitHub can refuse drafts under some plans and the
# non-draft create is the only working form. No plan probe is cheap, so a probe
# that errors or answers anything else keeps the deny. With no slug the probe
# resolves the repository from the checkout, as `gh pr create` itself does.
deny_unless_private() {
  local visibility
  visibility=$(cd "$repository_root" 2>/dev/null && gh repo view ${1:+"$1"} --json visibility --jq .visibility 2>/dev/null) || visibility=""
  [ "$visibility" = PRIVATE ] && return 0
  deny_without_draft
}

newline=$'\n'
offset=0
scan_guard=0
# The scan returns 1 for a command holding no words (a bare comment line), so
# the walk continues on its status and stops only when the offset stops
# advancing. 64 commands bounds a pathological input.
while [ "$scan_guard" -lt 64 ] && [ "$offset" -lt "${#scan_text}" ]; do
  scan_guard=$((scan_guard + 1))
  GAIA_FIRST_COMMAND_WORDS=()
  gaia_scan_first_command "$scan_text" "$offset" || true
  next_offset="$GAIA_FIRST_COMMAND_END"
  if [ "${#GAIA_FIRST_COMMAND_WORDS[@]}" -ge 3 ] &&
    [ "${GAIA_FIRST_COMMAND_WORDS[0]}" = gh ] &&
    gaia_gh_subcommand_index &&
    [ "${GAIA_FIRST_COMMAND_WORDS[$GAIA_GH_SUBCOMMAND_INDEX]}" = pr ] &&
    [ "${GAIA_FIRST_COMMAND_WORDS[$((GAIA_GH_SUBCOMMAND_INDEX + 1))]:-}" = create ]; then
    read_create_command
    if [ "$draft_used" = 0 ]; then
      if [ "$repository_given" = 0 ]; then
        read_origin_repository
        deny_unless_private "$origin_repository"
      fi
      case "$repository_value" in
        *'$'* | *'`'*) ;;
        *)
          if type gaia_gh_repository_names_origin >/dev/null 2>&1 &&
            gaia_gh_repository_names_origin "$repository_value" "$repository_root"; then
            read_origin_repository
            deny_unless_private "$origin_repository"
          fi
          ;;
      esac
    fi
  fi
  # A comment closed the command: skip to the end of its line.
  if [ "$next_offset" -gt 0 ] && [ "${scan_text:$((next_offset - 1)):1}" = '#' ]; then
    rest="${scan_text:$next_offset}"
    after_newline="${rest#*"$newline"}"
    [ "$after_newline" != "$rest" ] || break
    next_offset=$((next_offset + ${#rest} - ${#after_newline}))
  fi
  [ "$next_offset" -gt "$offset" ] || break
  offset="$next_offset"
done

exit 0
