#!/usr/bin/env bash
# shellcheck shell=bash
# Markdown backticks in printf formats are literal, not expansions.
# shellcheck disable=SC2016
#
# autonomy-park.sh: the park procedure an unattended run, or the audit driver
# on a parked verdict, uses to stop, resumably, where it needs a human.
#
#   autonomy-park.sh --reason <code> [--pr <n>] [--detail <text>]
#                    [--no-comment | --body-file <path>] [--root <path>]
#                    [--unpushed-branch <branch>]
#
# Reason codes, and what each requires, are defined once in
# .gaia/autonomy-park-reasons.json; a code it does not list is refused. It
# parks the working tree named by --root, else the checkout that holds this
# script, so an invocation by absolute path parks that tree from any working
# directory. In order, it:
#
#   1. saves resumable state: a `## Parked` section in the run folder's
#      STATE.md (.gaia/local/runs/<branch key>/), replacing any earlier one
#   2. pushes the branch to origin, unless the branch carries a commit the
#      autonomy sweep holds (refs/gaia/autonomy-held/) that the default branch
#      does not; then it says so on stderr and in STATE.md
#   3. comments on the PR, when there is one and --no-comment is absent, with
#      the reason's headline, the detail and how to resume, or with the text
#      of --body-file (the audit driver's park comment). The comment is
#      edited in place under its marker when the account `gh api user` names wrote one, else posted anew. A `question`
#      park always posts anew, under its own marker. With --body-file, --detail
#      feeds only STATE.md: it is neither posted nor scanned.
#   4. writes the parked marker (the data file's `marker_file`) in the run
#      folder: {schema, reason, branch, pr, head, parked_at}, branch null on
#      a detached HEAD, and removes the tree's pending-park marker
#      (autonomy_pending_park_file), which a refused second park leaves
#   5. prints one line telling Claude what to do next
#
# On the default branch or a detached HEAD there is no work branch to push and
# no pull request to comment on, so it skips steps 2 and 3 and refuses --pr:
# the state and the marker land in the default branch's run folder, or for a
# detached HEAD in .gaia/local/runs/session-<CLAUDE_CODE_SESSION_ID>/ with the
# tree's path in the state, and an interactive /gaia-next offers them before
# its queue, the default branch's first, and removes the marker once
# the question is settled. A detached HEAD with no
# session id to name that folder is refused. A second park in either folder
# while the first's marker stands is refused, since it would overwrite the
# first job's saved question.
#
# --unpushed-branch parks that branch, whatever the tree has checked out, and
# pushes nothing: the audit driver passes it when HEAD moved during its run, so
# what nobody reviewed stays local.
#
# Every input is checked before step 1, and a marker left by an earlier park
# is removed then, so a park that fails partway never leaves a parked marker.
# The caller-supplied part of the comment, the --detail text or the
# --body-file text, is scanned with machine-local-ref-lib.sh and refused on a
# hit. The posted --detail has paths under the main checkout made relative and
# the home folder written ~ (autonomy-park-paths-lib.sh, which names what it
# does not catch); the --body-file text is posted as given.
#
# Exit: 0 parked; 1 a step failed, with one stderr line naming it (push
# refused, gh unauthenticated); 2 usage error, refused input, or a caller
# carrying GAIA_AUDIT_CHILD=1, refused before anything else. A failed park is
# reported, never retried.
#
# The script reads no autonomy setting: its callers decide when to park. It
# cannot tell a sub-agent's call from the main session's, since both share one
# environment; while the switch is live, autonomy-sweep.sh refuses a sub-agent's.

set -u

# `gaia audit run` sets this marker on every model child it starts, which must
# never park: the audit owns its verdict, and a park from inside it would push
# and comment midway.
# Never set it for an in-process subagent, which shares the environment of the
# process driving the audit.
if [ "${GAIA_AUDIT_CHILD:-}" = 1 ]; then
  printf 'autonomy-park: refused: an audit child never parks; report what blocked you in your reply\n' >&2
  exit 2
fi

PARK_SCRIPT_DIRECTORY="${BASH_SOURCE[0]%/*}"
[ "$PARK_SCRIPT_DIRECTORY" = "${BASH_SOURCE[0]}" ] && PARK_SCRIPT_DIRECTORY="."
PARK_REASONS_FILE="$PARK_SCRIPT_DIRECTORY/../autonomy-park-reasons.json"
PARK_DETAIL_MAX_BYTES=2000

park_fail() {
  printf 'autonomy-park: %s\n' "$1" >&2
  exit "${2:-1}"
}

park_usage() {
  printf 'usage: autonomy-park.sh --reason <code> [--pr <n>] [--detail <text>] [--no-comment | --body-file <path>] [--root <path>] [--unpushed-branch <branch>]\n' >&2
  exit 2
}

# shellcheck source=/dev/null
. "$PARK_SCRIPT_DIRECTORY/main-root-lib.sh" || park_fail "cannot load main-root-lib.sh" 2
# shellcheck source=/dev/null
. "$PARK_SCRIPT_DIRECTORY/branch-name-lib.sh" || park_fail "cannot load branch-name-lib.sh" 2
# shellcheck source=/dev/null
. "$PARK_SCRIPT_DIRECTORY/usage-lib.sh" || park_fail "cannot load usage-lib.sh" 2
# shellcheck source=/dev/null
. "$PARK_SCRIPT_DIRECTORY/autonomy-park-paths-lib.sh" || park_fail "cannot load autonomy-park-paths-lib.sh" 2

# release_hold: remove the tree's pending-park marker. While it stands, the
# autonomy sweep refuses every call but a read and this script.
# The path is autonomy_pending_park_file's (autonomy-lib.sh), spelled here
# because a merge can leave that library conflicted, itself a reason to park.
release_hold() {
  local physical
  physical=$(cd -P -- "$tree_root" 2>/dev/null && pwd -P) || return 0
  rm -f "$main_root/.gaia/local/protected/autonomy-pending-park/${physical//\//+}" 2>/dev/null
  return 0
}

reason="" pr="" detail="" detail_given=0 root_argument="" comment=1 body_file="" unpushed_branch=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --reason) [ "$#" -ge 2 ] || park_usage; reason="$2"; shift 2 ;;
    --pr) [ "$#" -ge 2 ] || park_usage; pr="$2"; shift 2 ;;
    --detail) [ "$#" -ge 2 ] || park_usage; detail="$2"; detail_given=1; shift 2 ;;
    --root) [ "$#" -ge 2 ] || park_usage; root_argument="$2"; shift 2 ;;
    --unpushed-branch) [ "$#" -ge 2 ] && [ -n "$2" ] || park_usage; unpushed_branch="$2"; shift 2 ;;
    --no-comment) comment=0; shift ;;
    --body-file) [ "$#" -ge 2 ] || park_usage; body_file="$2"; shift 2 ;;
    *) park_usage ;;
  esac
done
[ -n "$reason" ] || park_usage
[ -z "$body_file" ] || [ "$comment" = 1 ] || park_fail "--body-file and --no-comment are exclusive" 2

command -v jq >/dev/null 2>&1 || park_fail "jq is required and was not found on PATH" 2
command -v git >/dev/null 2>&1 || park_fail "git is required and was not found on PATH" 2

[ -f "$PARK_REASONS_FILE" ] || park_fail "reason codes file missing: $PARK_REASONS_FILE" 2
reason_entry="$(jq -ce --arg code "$reason" '
  select(.schema == 1 and (.marker_file | type == "string" and test("^[A-Za-z0-9._-]+$")))
  | .reasons[$code] // empty
  | select((.summary | type == "string") and (.headline | type == "string") and (.resume | type == "string")
      and (.requires_pr | type == "boolean") and (.requires_detail | type == "boolean"))' "$PARK_REASONS_FILE" 2>/dev/null)" ||
  park_fail "unknown reason code '$reason' (known: $(jq -r '.reasons | keys | join(", ")' "$PARK_REASONS_FILE" 2>/dev/null))" 2
marker_name="$(jq -r '.marker_file' "$PARK_REASONS_FILE")"
summary="$(printf '%s' "$reason_entry" | jq -r '.summary')"
resume="$(printf '%s' "$reason_entry" | jq -r '.resume')"
headline="$(printf '%s' "$reason_entry" | jq -r '.headline')"

if [ -n "$pr" ]; then
  [[ "$pr" =~ ^[1-9][0-9]{0,8}$ ]] || park_fail "--pr must be a pull request number, got '$pr'" 2
elif [ "$(printf '%s' "$reason_entry" | jq -r '.requires_pr')" = true ]; then
  park_fail "reason '$reason' needs --pr <n>" 2
fi
if [ "$(printf '%s' "$reason_entry" | jq -r '.requires_detail')" = true ] && [ -z "$detail" ]; then
  park_fail "reason '$reason' needs --detail <text>" 2
fi
[ "$detail_given" = 0 ] || [ -n "$detail" ] || park_fail "--detail is empty" 2
[ "${#detail}" -le "$PARK_DETAIL_MAX_BYTES" ] || park_fail "--detail is longer than $PARK_DETAIL_MAX_BYTES characters" 2
if [ -n "$body_file" ]; then
  [ -n "$pr" ] || park_fail "--body-file needs --pr <n>" 2
  [ -s "$body_file" ] || park_fail "--body-file is missing or empty: $body_file" 2
fi

if [ -z "$root_argument" ]; then
  root_argument="$(cd "$PARK_SCRIPT_DIRECTORY/../.." 2>/dev/null && pwd -P)" ||
    park_fail "cannot resolve the checkout that holds this script" 2
fi
[ -d "$root_argument" ] || park_fail "--root is not a directory: $root_argument" 2
tree_root="$(gaia_resolve_tree_root "$root_argument")" || park_fail "not inside a git working tree: $root_argument" 2
main_root="$(gaia_resolve_main_root "$tree_root" 2>/dev/null)" || park_fail "cannot resolve the main checkout" 2
branch="$(git -C "$tree_root" branch --show-current 2>/dev/null)" || branch=""
[ -z "$unpushed_branch" ] || branch="$unpushed_branch"
# local_only: no work branch to push and no pull request, so the park saves
# only the state and the marker, and a standing marker refuses a second park.
local_only=0
if [ -z "$branch" ]; then
  local_only=1
  [ -z "$pr" ] || park_fail "HEAD is detached: there is no branch or pull request to park, so --pr is refused" 2
  [[ "${CLAUDE_CODE_SESSION_ID:-}" =~ ^[A-Za-z0-9-]{1,64}$ ]] ||
    park_fail "HEAD is detached and no CLAUDE_CODE_SESSION_ID names its run folder: create a branch at this HEAD with git switch -c <branch>, then park again" 2
  branch_key="session-$CLAUDE_CODE_SESSION_ID"
  park_place="a detached HEAD"
  # There is no branch for a resume line to name.
  resume="$(printf '%s' "$reason_entry" | jq -r '.detached_resume // .resume')"
else
  [ "$branch" != "$(gaia_usage_default_branch "$tree_root")" ] || local_only=1
  [ "$local_only" = 0 ] || [ -z "$pr" ] ||
    park_fail "on the default branch '$branch' there is no pull request to park: --pr is refused" 2
  branch_key="$(gaia_branch_normalize "$branch")"
  park_place="the default branch '$branch'"
fi
[[ "$branch_key" =~ ^[A-Za-z0-9._/-]{1,128}$ ]] || park_fail "branch '$branch' cannot name a run folder" 2
case "$branch_key" in *..* | *//* | /* | */) park_fail "branch '$branch' cannot name a run folder" 2 ;; esac
# gaia-next.sh releases a park once the branch's own commit is not the marker's.
head_sha="$(git -C "$tree_root" rev-parse --verify --quiet "${unpushed_branch:+refs/heads/}${unpushed_branch:-HEAD}")" ||
  park_fail "cannot read ${unpushed_branch:-HEAD}" 2

# A commit the autonomy sweep holds changes a protected file with nothing to
# explain it: a branch carrying one is not pushed. One that has since reached
# the default branch was accepted there.
held_commit=""
if [ "$local_only" = 0 ] && [ -z "$unpushed_branch" ]; then
  default_reference="refs/remotes/origin/$(gaia_usage_default_branch "$tree_root")"
  held_commits="$(git -C "$tree_root" for-each-ref --format='%(objectname)' refs/gaia/autonomy-held)" ||
    park_fail "cannot read the held commits"
  for commit in $held_commits; do
    git -C "$tree_root" merge-base --is-ancestor "$commit" HEAD 2>/dev/null || continue
    git -C "$tree_root" merge-base --is-ancestor "$commit" "$default_reference" 2>/dev/null && continue
    held_commit=$commit
  done
fi

run_directory="$main_root/.gaia/local/runs/$branch_key"
state_file="$run_directory/STATE.md"
marker_file="$run_directory/$marker_name"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/autonomy-park.XXXXXX")" || park_fail "cannot create a temporary directory"
trap 'rm -rf "$scratch"' EXIT

comment_file="$scratch/comment.md"
PARK_MARKER='<!-- gaia:autonomy-park -->'
# A question's marker is its own, so no later park of another reason edits over
# it, and the comment step below never edits a question at all.
[ "$reason" != question ] || PARK_MARKER='<!-- gaia:autonomy-park:question -->'
# How a question comment opened under the shared marker, before it had its own.
# One may still be unanswered, so the comment step never edits it.
EARLIER_QUESTION_HEADLINE='**Parked: a question only a human can answer.**'
if [ -n "$pr" ] && [ "$comment" = 1 ]; then
  if [ -n "$body_file" ]; then
    cp "$body_file" "$scratch/caller.txt" || park_fail "cannot read --body-file $body_file" 2
    caller_option=--body-file
  elif [ -n "$detail" ]; then
    park_shorten_paths "$detail" "$main_root"
    # shellcheck disable=SC2154 # park_shorten_paths sets it
    printf '%s\n' "$posted_detail" > "$scratch/caller.txt"
    caller_option=--detail
  fi
  if [ -e "$scratch/caller.txt" ] &&
    ! hits="$(bash "$PARK_SCRIPT_DIRECTORY/machine-local-ref-lib.sh" text "$scratch/caller.txt" 2>&1)"; then
    park_fail "$caller_option names a machine-local reference ($(printf '%s' "$hits" | head -n 1)); reword $caller_option" 2
  fi
  {
    printf '%s\n' "$PARK_MARKER"
    if [ -n "$body_file" ]; then
      cat "$scratch/caller.txt"
    elif [ -z "$detail" ]; then
      printf '**%s** %s\n' "$headline" "$resume"
    else
      printf '**%s**\n\n%s\n\n%s\n' "$headline" "$posted_detail" "$resume"
    fi
  } > "$comment_file"
fi

mkdir -p "$run_directory" || park_fail "cannot create the run folder $run_directory"
if [ "$local_only" = 1 ] && [ -e "$marker_file" ]; then
  park_fail "a park is already pending on $park_place ($marker_file), and this park would overwrite its saved question; an interactive /gaia-next takes it up and removes its marker once the question is settled" 2
fi
rm -f "$marker_file" || park_fail "cannot remove the earlier parked marker $marker_file"
prior_state=""
if [ -f "$state_file" ]; then
  prior_state="$(awk '/^## Parked$/ { skip = 1; next } skip && /^## / { skip = 0 } !skip' "$state_file")" ||
    park_fail "cannot read $state_file"
fi
{
  if [ -f "$state_file" ]; then
    printf '%s\n' "$prior_state"
  else
    printf '# State\n'
  fi
  printf '\n## Parked\n\n'
  printf -- '- Reason: %s (%s)\n' "$reason" "$summary"
  printf -- '- PR: %s\n' "${pr:+#$pr}"
  printf -- '- Head: %s\n' "$head_sha"
  [ -n "$branch" ] || printf -- '- Tree: %s (detached HEAD)\n' "$tree_root"
  [ -z "$detail" ] || printf -- '- Detail: %s\n' "$(printf '%s' "$detail" | tr '\n' ' ')"
  [ -z "$held_commit" ] || printf -- '- Push: skipped, the branch holds commit %s with an unexplained protected change\n' "$held_commit"
  [ -z "$unpushed_branch" ] || printf -- '- Push: skipped, HEAD moved during the audit\n'
  printf -- '- Resume: %s\n' "$resume"
} > "$scratch/STATE.md" || park_fail "cannot write the run state"
mv -f "$scratch/STATE.md" "$state_file" || park_fail "cannot save $state_file"

if [ -n "$held_commit" ]; then
  printf 'autonomy-park: not pushed: commit %s holds an unexplained protected change\n' "$held_commit" >&2
elif [ -n "$unpushed_branch" ]; then
  printf 'autonomy-park: not pushed: HEAD moved during the audit\n' >&2
elif [ "$local_only" = 0 ] && ! push_output="$(git -C "$tree_root" push -u origin "$branch" 2>&1)"; then
  # Git's own lines end a refused push and may not say why. The reason
  # is above them: a FAIL line of GAIA's pre-push checks, which print a summary
  # after it; else the server's first `remote: error:` line, since GitHub ends a
  # rule violation with a URL or a commit, but not the trace id and help link
  # that open its oversized-file message, and with the first broken rule under a
  # branch-rule headline (GH006, GH013); else git's `! [remote rejected]` line,
  # unless it only says a hook declined; else the server's last `remote:` line;
  # else git's `! [...]` line, since a pre-push hook that passed has printed
  # lines of its own; else the first `error:` or `fatal:` line, since an HTTPS
  # push that fails partway ends on `Everything up-to-date`; else the last line
  # of the hook that refused, or of an ssh that could not connect.
  park_fail "push refused: $(printf '%s\n' "$push_output" | awk '
    { sub(/[[:space:]]+$/, "") }
    /^remote:/ {
      sub(/^remote: */, "")
      if ($0 != "") remote = $0
      if (server == "") { if (/^error: / && !/^error: (Trace:|See http)/) server = $0 }
      else if (rule == "" && server ~ /^error: GH0(06|13):/ && /^(- |error: )/ && !/^- GITHUB PUSH PROTECTION$/) { rule = $0; sub(/^(- |error: )/, " ", rule) }
      next
    }
    /^$/ || /^To [^ ]+$/ || /^hint: / || /^error: failed to push some refs/ || /^fatal: Could not read from remote repository/ || /^Please make sure you have the correct access rights$/ || /^and the repository exists\.$/ || /^Everything up-to-date$/ { if ($0 != "") closing = $0; next }
    /^ ! \[/ { rejected = $0; sub(/^ /, "", rejected); if (rejected ~ /^! \[remote / && rejected !~ /hook declined\)$/) declined = rejected; next }
    /^FAIL / { failed = $0 }
    /^(error|fatal): / { if (cause == "") cause = $0 }
    { reason = $0 }
    END { print (failed != "" ? failed : server != "" ? server rule : declined != "" ? declined : remote != "" ? remote : rejected != "" ? rejected : cause != "" ? cause : reason != "" ? reason : closing) }')"
fi

if [ -n "$pr" ] && [ "$comment" = 1 ]; then
  command -v gh >/dev/null 2>&1 || park_fail "gh is required to comment on PR #$pr and was not found on PATH"
  # Only this account's own comment is edited: anyone can post one opening with
  # the marker. A token that cannot name its account (a GitHub App's) posts a
  # new comment instead.
  login="$(cd "$tree_root" && gh api user --jq .login 2>/dev/null)" || login=""
  existing_comment=""
  # Editing an earlier question would erase one nobody has answered.
  if [ "$reason" != question ] && [[ "$login" =~ ^[A-Za-z0-9_-]+(\[bot\])?$ ]]; then
    # gh fills {owner}/{repo} from the checkout it runs in. Its stderr stays out
    # of the ids: an update notice there would read as the newest one.
    if ! existing_comment="$(cd "$tree_root" && gh api "repos/{owner}/{repo}/issues/$pr/comments" --paginate \
      --jq ".[] | select(.user.login == \"$login\" and ((.body // \"\") | startswith(\"$PARK_MARKER\")) and ((.body // \"\") | startswith(\"$PARK_MARKER\\n$EARLIER_QUESTION_HEADLINE\") | not)) | .id" 2>"$scratch/gh-stderr")"; then
      park_fail "cannot list the comments of PR #$pr: $(tail -n 1 "$scratch/gh-stderr")"
    fi
  fi
  # The API lists oldest first.
  existing_comment="${existing_comment##*$'\n'}"
  if [[ "$existing_comment" =~ ^[0-9]+$ ]]; then
    gh_command=(gh api --method PATCH "repos/{owner}/{repo}/issues/comments/$existing_comment" -F "body=@$comment_file")
    gh_label="gh api --method PATCH of comment $existing_comment"
  else
    gh_command=(gh pr comment "$pr" --body-file "$comment_file")
    gh_label="gh pr comment"
  fi
  if ! gh_output="$(cd "$tree_root" && ${gh_command[@]+"${gh_command[@]}"} 2>&1)"; then
    park_fail "$gh_label on PR #$pr failed: $(printf '%s' "$gh_output" | tail -n 1)"
  fi
fi

jq -n --arg reason "$reason" --arg branch "$branch" --arg pr "$pr" --arg head "$head_sha" \
  --arg parked_at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  '{schema: 1, reason: $reason, branch: (if $branch == "" then null else $branch end), pr: (if $pr == "" then null else ($pr | tonumber) end),
    head: $head, parked_at: $parked_at}' > "$scratch/marker.json" || park_fail "cannot write the parked marker"
mv -f "$scratch/marker.json" "$marker_file" || park_fail "cannot save the parked marker $marker_file"
release_hold

printf 'Parked %s on %s%s. Next: send a PushNotification if that tool is available, then end this iteration and schedule no work on this item.\n' \
  "$reason" "${branch:-a detached HEAD at ${head_sha:0:12}}" "${pr:+ (PR #$pr)}"
