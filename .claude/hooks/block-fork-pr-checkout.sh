#!/usr/bin/env bash
# PreToolUse Bash hook: deny bringing a fork pull request's head into this
# checkout. Arms on `gh pr checkout <n>` and on a `git fetch` whose refspec
# names `pull/<n>/head` (or `pull/<n>/merge`, which carries the same fork
# content), asks gh whether pull request <n> is cross-repository, and denies
# when it is, or when gh cannot answer.
#
# WHY BEFORE THE CHECKOUT. Every other fork refusal (the merge gate, the audit
# loop checkpoint) runs the hook copy in the working tree, and once a fork
# head is checked out that copy is the fork's: it can be edited to allow
# anything. This hook runs from the tree that is current before the checkout,
# which is still the maintainer's own, so it is the one fork control that
# acts before fork content lands. The check and the refusal message live in
# .claude/hooks/lib/cross-repo-refusal.sh.
#
# WHAT IT DOES NOT CATCH, stated so nobody relies on it for more:
#   - A head fetched by some other spelling: `git fetch <fork-url> <branch>`,
#     `git remote add` of the fork, `git pull`, a refspec assembled from a
#     variable. Only the forms above name the pull request this hook can ask
#     gh about.
#   - A pull request in another repository by a `cd` into a sibling checkout:
#     gh is asked about the number in the repository of the working directory,
#     and a `cd` is not modelled. A `-R`/`--repo` anywhere in the call, before
#     or after the target, is denied outright, and so is a pull-request URL
#     naming a repository other than the working directory's.
# The fail direction for a `gh pr checkout` whose target is not a number or a
# pull-request URL is deny, with the by-number spelling named. A call naming
# more distinct pull requests than the hook asks gh about is denied too.
set -uo pipefail

input=''
IFS= read -r -d '' input || :

# Every call this hook binds carries `checkout` (gh pr checkout) or `pull/`
# (the fetch refspec), so a payload holding neither word is outside its remit.
# This runs on every Bash call, so it decides that in bash alone, before any
# library load or jq spawn. `pull` rather than `pull/` because the payload is
# JSON, which may escape the slash.
#
# Bash deletes quote and backslash bytes before gh or git sees a word, so
# `che\ckout` and `che""ckout` are `checkout`. The words are matched with those
# bytes allowed between letters, by regex rather than a strip of them, which
# grows with matches times length on bash 3.2.
_skippable="[\\\"'"$'\n'"]*"
_checkout_word="c${_skippable}h${_skippable}e${_skippable}c${_skippable}k${_skippable}o${_skippable}u${_skippable}t"
_pull_word="p${_skippable}u${_skippable}l${_skippable}l"
if ! [[ "$input" =~ $_checkout_word ]] && ! [[ "$input" =~ $_pull_word ]]; then
  exit 0
fi

# jq-availability arm: refuse loudly rather than fail open when the interpreter
# this hook reads its payload with is absent. What that buys, and the contract
# the literals below satisfy, live in .claude/hooks/lib/jq-availability.sh.
# A refspec spelled without `pull/` (assembled by the shell) is outside what
# the arming below reads anyway.
_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)" || _library_directory=''
# shellcheck source=lib/jq-availability.sh
[ -n "$_library_directory" ] && [ -f "$_library_directory/jq-availability.sh" ] && . "$_library_directory/jq-availability.sh" 2>/dev/null
if ! type gaia_require_jq >/dev/null 2>&1; then
  printf 'BLOCKED: block-fork-pr-checkout.sh cannot load lib/jq-availability.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_require_jq 'the fork pull request checkout guard' "$input" tool_input 'checkout' 'pull/'

deny() {
  gaia_print_deny "$1"
  exit 0
}

# shellcheck source=lib/hook-payload.sh
[ -n "$_library_directory" ] && [ -f "$_library_directory/hook-payload.sh" ] && . "$_library_directory/hook-payload.sh" 2>/dev/null
if ! type gaia_hook_payload_read >/dev/null 2>&1; then
  printf 'BLOCKED: block-fork-pr-checkout.sh cannot load lib/hook-payload.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_hook_payload_read_or_refuse "$input" block-fork-pr-checkout.sh

# Empty for any tool but Bash, so one read covers both checks.
command_line=""
[ "$GAIA_HOOK_TOOL_NAME" = "Bash" ] && command_line=$GAIA_HOOK_COMMAND
[ -n "$command_line" ] || exit 0

# shellcheck source=lib/git-segments.sh
[ -n "$_library_directory" ] && [ -f "$_library_directory/git-segments.sh" ] && . "$_library_directory/git-segments.sh" 2>/dev/null
# The flags and the target are read with backslashes removed, as bash does
# before gh sees a word: `gh \-R other/repo pr checkout 12` is `gh -R other/repo
# pr checkout 12`, and read raw it neither arms the guard nor shows its flag.
# The raw text stays too, because the arming library reads backslashes to track
# quotes and to join a continuation line: stripped first, `echo \"; gh pr
# checkout 12; echo \"` reads as one quoted string. A call arms when either
# reading arms it. A library that did not load is denied for further down, once
# the call is armed.
raw_command_line=$command_line
# An escaped-backslash pair goes first, so only a backslash-newline that is a
# real continuation (bash deletes it whole) is deleted next: in `\\<newline>`
# the newline separates two commands and stays.
if type gaia_delete_matches_set >/dev/null 2>&1; then
  gaia_delete_matches_set "$command_line" $'\\\\\\\\'
  gaia_delete_matches_set "$GAIA_DELETE_RESULT" $'\\\\\n'
  gaia_delete_matches_set "$GAIA_DELETE_RESULT" '[\\]'
  command_line=$GAIA_DELETE_RESULT
else
  # The same strip by expansion, slower on bash 3.2: a call it arms is denied
  # below for the missing library, and one split by a continuation must arm.
  escaped_backslash=$'\\\\'
  continuation=$'\\\n'
  command_line=${command_line//"$escaped_backslash"/}
  command_line=${command_line//"$continuation"/}
  command_line=${command_line//\\/}
fi

checkout_fragment='gh[[:space:]]+pr[[:space:]]+checkout([[:space:]]|$)'
fetch_fragment='git([[:space:]]+-C[[:space:]]+[^[:space:]]+)?[[:space:]]+fetch([[:space:]]|$)'
pull_reference_pattern='pull/[0-9]+/(head|merge)'

# Arming. With the shared decision loaded, a verb only cited in data (a heredoc
# body, a commit message) does not arm. Without it the raw match decides, which
# over-arms: a library that cannot load must deny an armed call rather than let
# it through, and the raw match is the widest reading available.
verb_arming_loaded=0
if [ -n "$_library_directory" ] && [ -f "$_library_directory/verb-arming.sh" ]; then
  # shellcheck source=lib/verb-arming.sh
  if . "$_library_directory/verb-arming.sh" 2>/dev/null && type gaia_verb_armed >/dev/null 2>&1; then
    verb_arming_loaded=1
  fi
fi

checkout_armed=0
fetch_armed=0
if [ "$verb_arming_loaded" -eq 1 ]; then
  if gaia_verb_armed "$checkout_fragment" 'gh pr checkout' "$command_line" ||
    { [ "$raw_command_line" != "$command_line" ] &&
      gaia_verb_armed "$checkout_fragment" 'gh pr checkout' "$raw_command_line"; }; then
    checkout_armed=1
  fi
  if { gaia_verb_armed "$fetch_fragment" 'git fetch;git -C * fetch' "$command_line" ||
    { [ "$raw_command_line" != "$command_line" ] &&
      gaia_verb_armed "$fetch_fragment" 'git fetch;git -C * fetch' "$raw_command_line"; }; } &&
    [[ "$command_line" =~ $pull_reference_pattern ]]; then
    fetch_armed=1
  fi
else
  [[ "$command_line" =~ $checkout_fragment || "$raw_command_line" =~ $checkout_fragment ]] && checkout_armed=1
  [[ "$command_line" =~ $fetch_fragment || "$raw_command_line" =~ $fetch_fragment ]] && [[ "$command_line" =~ $pull_reference_pattern ]] && fetch_armed=1
fi

# A verb split by empty quotes (`che""ckout`) is the verb once bash has removed
# them, and neither reading above shows it. The quote-free text is a last
# reading, adopted only when it arms; over-arming a quoted mention costs one gh
# lookup, never a missed checkout.
if [ "$checkout_armed" -eq 0 ] && [ "$fetch_armed" -eq 0 ]; then
  gaia_delete_matches_set "$command_line" "[\"']"
  unquoted_command_line=$GAIA_DELETE_RESULT
  if [ "$unquoted_command_line" != "$command_line" ]; then
    if [ "$verb_arming_loaded" -eq 1 ]; then
      gaia_verb_armed "$checkout_fragment" 'gh pr checkout' "$unquoted_command_line" && checkout_armed=1
      gaia_verb_armed "$fetch_fragment" 'git fetch;git -C * fetch' "$unquoted_command_line" &&
        [[ "$unquoted_command_line" =~ $pull_reference_pattern ]] && fetch_armed=1
    else
      [[ "$unquoted_command_line" =~ $checkout_fragment ]] && checkout_armed=1
      [[ "$unquoted_command_line" =~ $fetch_fragment ]] &&
        [[ "$unquoted_command_line" =~ $pull_reference_pattern ]] && fetch_armed=1
    fi
    if [ "$checkout_armed" -eq 1 ] || [ "$fetch_armed" -eq 1 ]; then
      command_line=$unquoted_command_line
    fi
  fi
fi
[ "$checkout_armed" -eq 1 ] || [ "$fetch_armed" -eq 1 ] || exit 0

# The arming library reads through quotes, but the target and refspec reads
# below match the text literally, so an armed call whose verb or refspec is
# split by quotes is read from the quote-free text.
if { [ "$checkout_armed" -eq 1 ] && ! [[ "$command_line" =~ gh[[:space:]]+pr[[:space:]]+checkout ]]; } ||
  { [ "$fetch_armed" -eq 1 ] && ! [[ "$command_line" =~ $pull_reference_pattern ]]; }; then
  gaia_delete_matches_set "$command_line" "[\"']"
  command_line=$GAIA_DELETE_RESULT
fi

if [ "$verb_arming_loaded" -ne 1 ]; then
  deny "Fork pull request checkout guard: cannot load .claude/hooks/lib/verb-arming.sh, so it cannot tell whether this call checks out a pull request. It denies rather than let a fork's head into this checkout. Restore the library (it ships with the framework) and retry."
fi
cross_repo_loaded=0
if [ -n "$_library_directory" ] && [ -f "$_library_directory/cross-repo-refusal.sh" ]; then
  # shellcheck source=lib/cross-repo-refusal.sh
  if . "$_library_directory/cross-repo-refusal.sh" 2>/dev/null && type gaia_cross_repo_deny_reason >/dev/null 2>&1; then
    cross_repo_loaded=1
  fi
fi
if [ "$cross_repo_loaded" -ne 1 ]; then
  deny "Fork pull request checkout guard: cannot load .claude/hooks/lib/cross-repo-refusal.sh, so it cannot tell whether this pull request comes from a fork. It denies rather than let a fork's head into this checkout. Restore the library (it ships with the framework) and retry."
fi
# shellcheck source=lib/git-segments.sh
[ -n "$_library_directory" ] && [ -f "$_library_directory/git-segments.sh" ] && . "$_library_directory/git-segments.sh" 2>/dev/null
if ! type gaia_delete_matches_set >/dev/null 2>&1; then
  deny "Fork pull request checkout guard: cannot load .claude/hooks/lib/git-segments.sh, so it cannot read this call's target. It denies rather than let a fork's head into this checkout. Restore the library (it ships with the framework) and retry."
fi

# Every read below matches and splits in the shell: a grep that fails, a heredoc
# whose temp file bash 3.2 cannot write and a substitution that cannot fork each
# hand a loop nothing, which would allow the checkout.

# gaia_matches <pattern> <text>: set GAIA_MATCHES to every non-overlapping match,
# line by line, as `grep -oE` lists them. The pattern must not end in a
# quantifier or an optional group: it is grouped beside a trailing `(.*)`, and
# which group takes the shared text then depends on the regex library.
# Each match copies the remainder, so the cost grows with matches times length;
# the walk stops past `maximum_matches` and sets GAIA_MATCHES_OVERFLOW, which a
# caller reads as a call too large to check, and denies.
maximum_matches=64
gaia_matches() {
  # The last group takes what follows the match. Stripping the match off with
  # `#` instead tries every prefix, which grows with the square of its offset.
  local pattern="($1)(.*)" rest anchor_guard line
  local -a lines
  GAIA_MATCHES=()
  GAIA_MATCHES_OVERFLOW=0
  set -f
  IFS=$'\n'
  # shellcheck disable=SC2206 # split into lines on purpose
  lines=($2)
  unset IFS
  set +f
  for line in ${lines[@]+"${lines[@]}"}; do
    rest=$line
    anchor_guard=''
    while [[ "$anchor_guard$rest" =~ $pattern ]]; do
      GAIA_MATCHES+=("${BASH_REMATCH[1]}")
      if [ "${#GAIA_MATCHES[@]}" -gt "$maximum_matches" ]; then
        GAIA_MATCHES_OVERFLOW=1
        return 0
      fi
      rest=${BASH_REMATCH[${#BASH_REMATCH[@]} - 1]}
      # The remainder is not a line start, so `^` must not match ahead of it.
      anchor_guard='x'
    done
  done
}

# Collect every pull request number the call names.
pr_numbers=()
unreadable_target=''
url_repositories=()

if [ "$checkout_armed" -eq 1 ]; then
  # gh takes `-R`/`--repo` ahead of the subcommand too, where the occurrence
  # match below cannot see it. The arming mask blanks that flag, so a checkout
  # the masked text holds and the raw text does not carried one, and is denied
  # as the trailing flag is.
  checkout_occurrence_pattern='gh[[:space:]]+pr[[:space:]]+checkout'
  # Heads only, no argument tail: a tail would swallow a following substitution
  # checkout in the masked text and tie the counts. Counted only where the
  # arming library starts a command, so quoted prose that cites a prefixed
  # checkout mid-sentence is not mistaken for one.
  checkout_command_start_pattern='(^|&&|;|\|\||\||\$\(|`|<\(|>\(|&|\)|\{[[:space:]]|![[:space:]]|(^|[[:space:];&|(])(if|then|do|else|elif|while|until|time|coproc)[[:space:]])[[:space:](]*'"$checkout_occurrence_pattern"
  flag_before_subcommand=0
  too_many_checkouts=0
  flag_pass_done=0
  for counted_text in "$command_line" "$raw_command_line"; do
    # Identical texts give identical counts, so the second pass adds nothing.
    [ "$counted_text" = "$command_line" ] && [ "$counted_text" = "$raw_command_line" ] &&
      [ "$flag_pass_done" -eq 1 ] && continue
    flag_pass_done=1
    gaia_verb_arm_mask "$counted_text"
    gaia_matches "$checkout_command_start_pattern" "$GAIA_VERB_ARM_MASKED"
    masked_count=${#GAIA_MATCHES[@]}
    [ "$GAIA_MATCHES_OVERFLOW" -eq 1 ] && too_many_checkouts=1
    gaia_matches "$checkout_command_start_pattern" "$counted_text"
    [ "$GAIA_MATCHES_OVERFLOW" -eq 1 ] && too_many_checkouts=1
    [ "$masked_count" -gt "${#GAIA_MATCHES[@]}" ] && flag_before_subcommand=1
  done
  if [ "$too_many_checkouts" -eq 1 ]; then
    deny "Fork pull request checkout guard: this call names \`gh pr checkout\` more than ${maximum_matches} times, and reading each can outlast the hook timeout, so it denies. Check out the pull requests in separate calls."
  fi
  if [ "$flag_before_subcommand" -eq 1 ]; then
    deny "Fork pull request checkout guard: this \`gh pr checkout\` names another repository (a repository flag before the subcommand), and this guard can only ask gh about pull requests in the repository of the working directory, so it denies. Check out that pull request from a clone of its own repository."
  fi
  # What follows each `gh pr checkout` up to the next separator is its
  # arguments; the first positional is the target. The flags that take a
  # separated value are the ones gh documents for this subcommand.
  set -f
  IFS=$';&|\n'
  # shellcheck disable=SC2206 # split at the separators on purpose
  pieces=($command_line)
  unset IFS
  set +f
  argument_pattern="${checkout_occurrence_pattern}(.*)"
  occurrences=()
  for piece in ${pieces[@]+"${pieces[@]}"}; do
    [[ "$piece" =~ $argument_pattern ]] && occurrences+=("${BASH_REMATCH[1]}")
  done
  quote_pattern="[\\\\\"']"
  for occurrence in ${occurrences[@]+"${occurrences[@]}"}; do
    target=''
    is_flag_value=0
    # A `for` over the words, not `set --` and `shift`: `$#` walks the whole
    # list on every pass, so a long argument list outlasts the hook timeout.
    set -f
    # shellcheck disable=SC2086 # word splitting is the tokenizer here
    for token in $occurrence; do
      if [ "$is_flag_value" -eq 1 ]; then
        is_flag_value=0
        continue
      fi
      # Bash removes a backslash as well as a quote, so `\-R` reaches gh as `-R`.
      case "$token" in
        *[\"\'\\]*)
          gaia_delete_matches_set "$token" "$quote_pattern"
          token=$GAIA_DELETE_RESULT
          ;;
      esac
      case "$token" in
        -R | --repo | -R=* | --repo=* | -R?*)
          deny "Fork pull request checkout guard: this \`gh pr checkout\` names another repository (${token}), and this guard can only ask gh about pull requests in the repository of the working directory, so it denies. Check out that pull request from a clone of its own repository."
          ;;
        -b | --branch) is_flag_value=1 ;;
        -*) ;;
        *)
          # The first positional is the target; the scan goes on past it
          # because gh takes its flags on either side of the target, and a
          # `-R`/`--repo` after it must still be seen.
          [ -n "$target" ] || target="$token"
          ;;
      esac
    done
    set +f
    case "$target" in
      '') unreadable_target='(none)' ;;
      \#*[!0-9]* | \#) unreadable_target="$target" ;;
      \#*) pr_numbers+=("${target#\#}") ;;
      *[!0-9]*)
        if [[ "$target" =~ ^https?://[^/]+/([^/]+/[^/]+)/pull/([0-9]+)(/|$|[?#]) ]]; then
          url_repositories+=("${BASH_REMATCH[1]}")
          pr_numbers+=("${BASH_REMATCH[2]}")
        else
          unreadable_target="$target"
        fi
        ;;
      *) pr_numbers+=("$target") ;;
    esac
  done
fi

if [ "$fetch_armed" -eq 1 ]; then
  gaia_matches "$pull_reference_pattern" "$command_line"
  if [ "$GAIA_MATCHES_OVERFLOW" -eq 1 ]; then
    deny "Fork pull request checkout guard: this call names a pull request ref more than ${maximum_matches} times, and reading each can outlast the hook timeout, so it denies. Fetch the pull requests in separate calls."
  fi
  for reference in ${GAIA_MATCHES[@]+"${GAIA_MATCHES[@]}"}; do
    reference="${reference#pull/}"
    pr_numbers+=("${reference%%/*}")
  done
fi

if [ -n "$unreadable_target" ]; then
  deny "Fork pull request checkout guard: cannot read which pull request this \`gh pr checkout\` targets (${unreadable_target}), so it cannot ask gh whether it comes from a fork, and it denies rather than guess. Name the pull request by number: \`gh pr checkout <number>\`."
fi

# Each distinct pull request costs a gh call, and a hook past its timeout does
# not block, so a call naming more than a handful is refused before gh is asked.
maximum_pull_requests=5
distinct_numbers=()
checked=' '
for pr_number in ${pr_numbers[@]+"${pr_numbers[@]}"}; do
  case "$checked" in *" $pr_number "*) continue ;; esac
  checked="${checked}${pr_number} "
  distinct_numbers+=("$pr_number")
  [ "${#distinct_numbers[@]}" -le "$maximum_pull_requests" ] ||
    deny "Fork pull request checkout guard: this call names more than ${maximum_pull_requests} pull requests, and asking gh about each can outlast the hook timeout, so it denies. Check out or fetch them in separate calls."
done

# A pull request URL names its own repository, but the number is asked about in
# the repository of the working directory, so a URL naming any other repository
# is denied, and so is one whose own repository cannot be read from gh.
if [ "${#url_repositories[@]}" -gt 0 ]; then
  current_repository=$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null)
  current_repository=$(printf '%s' "$current_repository" | tr '[:upper:]' '[:lower:]')
  for url_repository in ${url_repositories[@]+"${url_repositories[@]}"}; do
    url_repository=$(printf '%s' "$url_repository" | tr '[:upper:]' '[:lower:]')
    if [ -z "$current_repository" ]; then
      deny "Fork pull request checkout guard: this \`gh pr checkout\` names a pull request URL (${url_repository}), and gh could not say which repository this checkout belongs to, so the guard cannot tell whether the URL is another repository's. It denies. Check gh (gh auth status, the network) and retry, or name the pull request by number: \`gh pr checkout <number>\`."
    fi
    if [ "$url_repository" != "$current_repository" ]; then
      deny "Fork pull request checkout guard: this \`gh pr checkout\` names a pull request URL in ${url_repository}, not this repository (${current_repository}), and this guard can only ask gh about pull requests in the repository of the working directory, so it denies. Check out that pull request from a clone of its own repository."
    fi
  done
fi

for pr_number in ${distinct_numbers[@]+"${distinct_numbers[@]}"}; do
  # The status travels in the output: a substitution that cannot get its pipe or
  # fork returns 1, the same status as "not a fork", but prints nothing.
  fork_answer=$(
    gaia_cross_repo_deny_reason "$pr_number" '' \
      "Fork pull request checkout guard: pull request ${pr_number}. " \
      "Fork pull request checkout guard: cannot tell whether pull request ${pr_number}" \
      "so it denies rather than let a fork's head into this checkout. Check gh (gh auth status, the network) and retry."
    printf '\nstatus:%s' "$?"
  )
  case "$fork_answer" in
    *$'\nstatus:1') ;;
    *$'\nstatus:0') deny "${fork_answer%$'\nstatus:0'}" ;;
    *) deny "Fork pull request checkout guard: the fork check for pull request ${pr_number} could not run, so it denies rather than let a fork's head into this checkout. Retry the call." ;;
  esac
done

exit 0
