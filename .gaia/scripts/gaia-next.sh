#!/usr/bin/env bash
# shellcheck shell=bash
#
# gaia-next.sh: the job picker behind /gaia-next (.claude/skills/gaia-next/SKILL.md).
# pick, debt and comments read state and change none; worktree may add a
# linked worktree. The queue's rules: wiki/concepts/GAIA Next.md.
#
#   gaia-next.sh pick [--skip-usage] [--root <path>]
#   gaia-next.sh debt --backlog <file> --report <file> [--root <path>]
#   gaia-next.sh comments --pr <n> [--root <path>]
#   gaia-next.sh worktree --branch <b> [--root <path>]
#
# --root names the checkout to read, default the one holding the working
# directory; run folders are read from its main checkout.
#
# pick first checks this session's context band, before every tier and whatever
# the autonomy switch says (gaia-next-handoff-lib.sh owns the rule); at the red
# band or past it, it prints
#   {"job":"handoff","band":<band>,"used_tokens":<n>,"context_window_size":<n>,"save_path":<abs>,...}
# and takes no job. It then checks the session's own usage windows against
# their lines (gaia-next-usage-lib.sh owns the rule); a window at or past its
# line prints
#   {"job":"pause","window":<name>,"used_percentage":<n>,"line":<n>,"resets_at":<epoch>,"resets_label":<s>,"resume_minute":<n>,...}
# and takes no job. --skip-usage (pick only) skips that check in an attended
# run; an unattended run checks whatever it is passed. Otherwise it walks these tiers in order and prints
# one JSON object:
#   {"job":"parked","branch":<b>,"parked":<code>,"state_file":<abs>,"marker":<abs>,...}
#                                                      a park on the default branch, then one on a detached
#                                                      HEAD with "branch":null (interactive runs only)
#   {"job":"pr","pr":<n>,"branch":<b>,...}            an open PR you authored whose branch is local
#   {"job":"debt-resume","issue":<n>,"branch":<b>,...} a claimed debt fix whose local branch has no PR
#                                                      (debt-stuck-fixes.sh owns the rule)
#   {"job":"backlog",...}                              none: read the debt backlog, then run `debt`
# debt takes the ordered backlog (the ordering command in
# .claude/skills/gaia/references/debt.md) and debt-backlog.sh's report on it,
# and prints {"job":"debt","issue":<n>,...} for the first candidate it does not
# skip, else {"job":"none",...}.
# Every object carries "skipped": [{"item","reason"}], and each skip is also
# printed to stderr as `gaia-next: skipped <item>: <reason>`. A pr job whose
# branch holds a parked marker, and a debt-resume job alike, carries
# "parked": <its reason code> and "marker": <abs>, the file whose removal
# releases the park.
#
# Skips apply in an unattended run only (autonomy_active or
# autonomy_session_headless in autonomy-lib.sh), except a branch another live
# Claude session holds, and a pull
# request whose branch holds a give-up record from this session with the PR's
# head and last-updated time unchanged (gaia-next-give-up-lib.sh owns the rule),
# which are skipped always; the skip rules are in wiki/concepts/GAIA Next.md (## Skips in an unattended run, ## Skips in every run).
#
# comments prints
#   {"pr":<n>,"comments":[{kind,author,permission,created_at,url,body}],
#    "withheld":[{author,permission,count}]}
# over the PR's conversation comments, review comments and review bodies, oldest
# first, less what the audit wrote on its own finding threads and every audit
# summary but the newest. permission is the author's repository permission
# (`gh api repos/{owner}/{repo}/collaborators/<login>/permission`), `none` when
# the lookup fails. In an unattended run a comment whose author's permission is not
# admin or write is withheld: counted by author, its body never printed.
#
# worktree gives a pr job's branch the linked worktree the job runs in, so the
# main checkout never leaves its branch: once an open pull request's branch sits
# in the main checkout, the main-checkout hop guard denies checking the default
# branch back out. It prints {"branch":<b>,"worktree":<abs>,"added":<bool>},
# naming the linked worktree that already holds the branch (added false), else
# the one it adds under .claude/worktrees/ (added true). It fails when the main
# checkout itself holds the branch, the branch's worktree entry is stale (its
# folder is gone), or the add fails.
#
# Exit: 0 an answer; 1 a read failed (git, gh, an input file) or
# the worktree verb refused, with one stderr line; 2 usage, a library that will not load, or a --root
# outside a git working tree.

set -u

NEXT_SCRIPT_DIRECTORY="${BASH_SOURCE[0]%/*}"
[ "$NEXT_SCRIPT_DIRECTORY" = "${BASH_SOURCE[0]}" ] && NEXT_SCRIPT_DIRECTORY="."
NEXT_PARK_REASONS_FILE="${GAIA_NEXT_PARK_REASONS_FILE:-$NEXT_SCRIPT_DIRECTORY/../autonomy-park-reasons.json}"

next_fail() {
  printf 'gaia-next: %s\n' "$1" >&2
  exit "${2:-1}"
}

next_usage() {
  printf 'usage: gaia-next.sh pick [--skip-usage] [--root <path>]\n       gaia-next.sh debt --backlog <file> --report <file> [--root <path>]\n       gaia-next.sh comments --pr <n> [--root <path>]\n       gaia-next.sh worktree --branch <b> [--root <path>]\n' >&2
  exit 2
}

# shellcheck source=/dev/null
. "$NEXT_SCRIPT_DIRECTORY/autonomy-lib.sh" || next_fail "cannot load autonomy-lib.sh" 2
# shellcheck source=/dev/null
. "$NEXT_SCRIPT_DIRECTORY/branch-name-lib.sh" || next_fail "cannot load branch-name-lib.sh" 2
# shellcheck source=/dev/null
. "$NEXT_SCRIPT_DIRECTORY/branch-worktree-lib.sh" || next_fail "cannot load branch-worktree-lib.sh" 2
# shellcheck source=/dev/null
. "$NEXT_SCRIPT_DIRECTORY/gaia-next-handoff-lib.sh" || next_fail "cannot load gaia-next-handoff-lib.sh" 2
# shellcheck source=/dev/null
. "$NEXT_SCRIPT_DIRECTORY/gaia-next-give-up-lib.sh" || next_fail "cannot load gaia-next-give-up-lib.sh" 2
# shellcheck source=/dev/null
. "$NEXT_SCRIPT_DIRECTORY/gaia-next-usage-lib.sh" || next_fail "cannot load gaia-next-usage-lib.sh" 2
# shellcheck source=/dev/null
. "$NEXT_SCRIPT_DIRECTORY/usage-lib.sh" || next_fail "cannot load usage-lib.sh" 2

verb="${1:-}"
[ "$#" -gt 0 ] && shift
root_argument="" backlog_file="" report_file="" pr="" branch_argument="" skip_usage=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --root) [ "$#" -ge 2 ] || next_usage; root_argument="$2"; shift 2 ;;
    --backlog) [ "$#" -ge 2 ] || next_usage; backlog_file="$2"; shift 2 ;;
    --report) [ "$#" -ge 2 ] || next_usage; report_file="$2"; shift 2 ;;
    --pr) [ "$#" -ge 2 ] || next_usage; pr="$2"; shift 2 ;;
    --branch) [ "$#" -ge 2 ] || next_usage; branch_argument="$2"; shift 2 ;;
    --skip-usage) skip_usage=1; shift ;;
    *) next_usage ;;
  esac
done
[ "$verb" = pick ] || [ "$skip_usage" = 0 ] || next_usage
case "$verb" in
  pick) [ -z "$backlog_file$report_file$pr$branch_argument" ] || next_usage ;;
  debt) [ -n "$backlog_file" ] && [ -n "$report_file" ] && [ -z "$pr$branch_argument" ] || next_usage ;;
  comments) [[ "$pr" =~ ^[1-9][0-9]{0,8}$ ]] && [ -z "$backlog_file$report_file$branch_argument" ] || next_usage ;;
  worktree) [ -n "$branch_argument" ] && [ -z "$backlog_file$report_file$pr" ] || next_usage ;;
  *) next_usage ;;
esac

command -v jq >/dev/null 2>&1 || next_fail "jq is required and was not found on PATH"
command -v git >/dev/null 2>&1 || next_fail "git is required and was not found on PATH"
tree_root="$(gaia_resolve_tree_root "${root_argument:-$PWD}")" ||
  next_fail "not inside a git working tree: ${root_argument:-$PWD}" 2
main_root="$(gaia_resolve_main_root "$tree_root" 2>/dev/null)" || next_fail "cannot resolve the main checkout"

autonomous=0
{ autonomy_active "$tree_root" || autonomy_session_headless; } && autonomous=1

SKIPPED=""
skip() {
  printf 'gaia-next: skipped %s: %s\n' "$1" "$2" >&2
  SKIPPED="$SKIPPED$(jq -cn --arg item "$1" --arg reason "$2" '{item: $item, reason: $reason}')"$'\n'
}

answer() {
  printf '%s' "$SKIPPED" | jq -cs --argjson job "$1" '$job + {skipped: .}'
  exit 0
}

PROTECTED_GLOBS="" PROTECTED_READ=0
# protected_path_named <file>...: prints the first path the files name that is
# in the protected set, or `the protected set (unreadable)` when the set cannot
# be read. Returns 1 when they name none.
protected_path_named() {
  local token named_text
  if [ "$PROTECTED_READ" = 0 ]; then
    PROTECTED_GLOBS="$(autonomy_protected_globs "$tree_root" 2>/dev/null)" || PROTECTED_GLOBS=""
    PROTECTED_READ=1
  fi
  if [ -z "$PROTECTED_GLOBS" ]; then
    printf 'the protected set (unreadable)\n'
    return 0
  fi
  named_text="$(cat -- "$@" 2>/dev/null)"
  # A named path is a run of path characters holding a `/`, or a bare
  # CLAUDE.md or CLAUDE.local.md; a leading ./ and trailing dots are dropped.
  while IFS= read -r token; do
    token="${token#./}"
    while [ "${token%.}" != "$token" ]; do token="${token%.}"; done
    [ -n "$token" ] || continue
    if autonomy_protected_match "$token" "$PROTECTED_GLOBS"; then
      printf '%s\n' "$token"
      return 0
    fi
  done < <(grep -oE '[A-Za-z0-9._@+*-]*(/[A-Za-z0-9._@+*-]+)+/?|CLAUDE(\.local)?\.md' <<<"$named_text")
  # The token pass splits at whitespace, so an entry holding any is matched as
  # a fixed string instead, over the text with the ordinary other spellings of
  # a space made plain: a URL's %20, a shell's backslash-escaped space, and a
  # line wrap or run of whitespace. Glob entries are skipped: no root glob
  # holds a space, and the package registry refuses a package path holding
  # one. The pass is kept to entries holding whitespace because a fixed-string
  # match on any other would match inside a longer path (CLAUDE.md in
  # apps/web/CLAUDE.md).
  local entry needle text
  # A non-breaking space (U+00A0, outside [:space:] in the C locale) folds to a
  # space too and a URL's %2F to a slash, and the match ignores case because the
  # path resolves to the same file on a case-insensitive filesystem.
  text="$(sed -e 's/%20/ /g' -e 's/%2[Ff]/\//g' -e 's/\\ / /g' -e $'s/\xc2\xa0/ /g' <<<"$named_text" | tr -s '[:space:]' ' ')"
  gaia_safe_read_lines "$PROTECTED_GLOBS"
  for entry in ${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"}; do
    case "$entry" in
      *[[:space:]]*) ;;
      *) continue ;;
    esac
    # The entry's whitespace is squeezed as the text's is, or an entry holding
    # a tab or two spaces in a row could never match.
    needle="$(printf '%s' "$entry" | tr -s '[:space:]' ' ')"
    case "$needle" in
      *'*'* | *'?'* | *'['*) continue ;;
    esac
    if grep -qiF -- "$needle" <<<"$text"; then
      printf '%s\n' "$entry"
      return 0
    fi
  done
  return 1
}

# read_park_marker_name runs at the top level of pick, never inside $( ... ), so
# a failed read exits the script instead of only a subshell.
PARK_MARKER_NAME=""
read_park_marker_name() {
  PARK_MARKER_NAME="$(jq -r '.marker_file // empty' "$NEXT_PARK_REASONS_FILE" 2>/dev/null)"
  [[ "$PARK_MARKER_NAME" =~ ^[A-Za-z0-9._-]+$ ]] || next_fail "cannot read the parked marker name from $NEXT_PARK_REASONS_FILE"
}

# park_marker <branch>: prints the path of the branch's parked marker.
park_marker() {
  printf '%s\n' "$main_root/.gaia/local/runs/$(gaia_branch_normalize "$1")/$PARK_MARKER_NAME"
}

# parked_reason <branch>: prints the reason code of the branch's parked marker
# and returns 0 while the marker stands; returns 1 when there is none or a new
# commit on the branch released it.
parked_reason() {
  local branch="$1" marker marker_head reason branch_head
  marker="$(park_marker "$branch")"
  [ -e "$marker" ] || return 1
  # An unreadable marker still stands: only a readable head can release it.
  reason="$(jq -r '.reason // empty' "$marker" 2>/dev/null)" || reason=""
  marker_head="$(jq -r '.head // empty' "$marker" 2>/dev/null)" || marker_head=""
  branch_head="$(git -C "$tree_root" rev-parse --verify --quiet "refs/heads/$branch" 2>/dev/null)" || branch_head=""
  if [ -n "$marker_head" ] && [ -n "$branch_head" ] && [ "$marker_head" != "$branch_head" ]; then
    return 1
  fi
  printf '%s\n' "${reason:-unreadable marker}"
}

# OWN_PROCESS_CHAIN holds this script's pid and its ancestors, stopping before
# pid 1, read once.
OWN_PROCESS_CHAIN=""
own_process_chain() {
  local pid=$$
  while [ -n "$pid" ] && [ "$pid" -gt 1 ] 2>/dev/null; do
    OWN_PROCESS_CHAIN="$OWN_PROCESS_CHAIN $pid "
    pid="$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d '[:space:]')"
  done
}

# foreign_session_pid <branch>: prints the pid of another live Claude session
# that locks the branch's worktree (`locked claude session <branch> (pid N ...)`
# in `git worktree list --porcelain`) and returns 0. Returns 1 when there is no
# such lock, its pid is dead or reused (a stale lock), or the pid is this run's
# own process or one of its ancestors. A lock that records `start <date>` (UTC,
# C-locale `ps -o lstart` format) names the session's process; a pid whose own
# start time differs now names an unrelated process, so the lock is stale.
foreign_session_pid() {
  local lock pid recorded_start actual_start
  lock="$(git -C "$tree_root" worktree list --porcelain 2>/dev/null | awk -v ref="refs/heads/$1" '
    BEGIN { RS = ""; FS = "\n" }
    { found = 0; locked = ""
      for (i = 1; i <= NF; i++) {
        if ($i == "branch " ref) found = 1
        if ($i ~ /^locked claude session /) locked = $i
      }
      if (found && locked != "") { print locked; exit } }')"
  [ -n "$lock" ] || return 1
  pid="$(printf '%s' "$lock" | sed -n 's/.*(pid \([0-9][0-9]*\)[ )].*/\1/p')"
  [ -n "$pid" ] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  recorded_start="$(printf '%s' "$lock" | sed -n 's/.*(pid [0-9][0-9]* start \(.*\))[^)]*$/\1/p' | tr -s ' ')"
  if [ -n "$recorded_start" ]; then
    actual_start="$(LC_ALL=C TZ=UTC ps -o lstart= -p "$pid" 2>/dev/null | tr -s ' ' | sed 's/^ //; s/ $//')"
    [ -z "$actual_start" ] || [ "$actual_start" = "$recorded_start" ] || return 1
  fi
  [ -n "$OWN_PROCESS_CHAIN" ] || own_process_chain
  case "$OWN_PROCESS_CHAIN" in *" $pid "*) return 1 ;; esac
  printf '%s\n' "$pid"
}

pick() {
  local branch park_branch reason hit default_marker prs number head updated_at item holder stuck issue_body_file band_job
  band_job="$(gaia_next_band_handoff "$main_root")" && answer "$band_job"
  if [ "$skip_usage" = 0 ] || [ "$autonomous" = 1 ]; then
    band_job="$(gaia_next_usage_pause "$tree_root")" && answer "$band_job"
  fi
  read_park_marker_name
  # The default branch moves under every merge, so its marker's head never
  # releases it: the interactive run that settles the question removes the marker. A
  # detached-HEAD park has no branch to key it, so it sits in its session's run
  # folder and is released the same way.
  branch="$(gaia_usage_default_branch "$tree_root")"
  for default_marker in "$(park_marker "$branch")" \
    "$main_root"/.gaia/local/runs/session-*/"$PARK_MARKER_NAME"; do
    [ -e "$default_marker" ] || continue
    reason="$(jq -r '.reason // empty' "$default_marker" 2>/dev/null)" || reason=""
    reason="${reason:-unreadable marker}"
    park_branch="$branch" item="the park on $branch"
    case "$default_marker" in
      "$main_root/.gaia/local/runs/session-"*) park_branch="" item="the detached-HEAD park in $(basename "$(dirname "$default_marker")")" ;;
    esac
    if [ "$autonomous" = 1 ]; then
      skip "$item" "parked ($reason)"
    else
      answer "$(jq -cn --arg branch "$park_branch" --arg parked "$reason" --arg marker "$default_marker" \
        '{job: "parked", branch: (if $branch == "" then null else $branch end), parked: $parked,
          state_file: ($marker | sub("/[^/]*$"; "/STATE.md")), marker: $marker}')"
    fi
  done
  command -v gh >/dev/null 2>&1 || next_fail "gh is required and was not found on PATH"
  prs="$(cd "$tree_root" && gh pr list --author @me --state open --limit 200 --json number,headRefName,headRefOid,updatedAt \
    --jq 'sort_by(.number) | .[] | "\(.number)\t\(.headRefName)\t\(.headRefOid // "")\t\(.updatedAt // "")"' 2>/dev/null)" ||
    next_fail "gh pr list failed"
  while IFS=$'\t' read -r number branch head updated_at; do
    [ -n "$number" ] || continue
    git -C "$tree_root" show-ref --verify --quiet "refs/heads/$branch" || continue
    if holder="$(foreign_session_pid "$branch")"; then
      skip "pr #$number" "its worktree is locked by a live Claude session (pid $holder)"
      continue
    fi
    if gaia_next_give_up_skip "$main_root" "$branch" "$head" "$updated_at"; then
      skip "pr #$number" "$GAIA_NEXT_GIVE_UP_REASON"
      continue
    fi
    reason="$(parked_reason "$branch")" || reason=""
    if [ "$autonomous" = 1 ] && [ -n "$reason" ]; then
      skip "pr #$number" "parked ($reason)"
      continue
    fi
    answer "$(jq -cn --argjson pr "$number" --arg branch "$branch" --arg parked "$reason" --arg marker "$(park_marker "$branch")" \
      '{job: "pr", pr: $pr, branch: $branch} + (if $parked == "" then {} else {parked: $parked, marker: $marker} end)')"
  done <<<"$prs"

  # A debt fix that stopped before its pull request opened has no PR,
  # and the backlog pass excludes its claimed issue, so no other tier finds it.
  stuck="$(cd "$tree_root" && bash "$NEXT_SCRIPT_DIRECTORY/debt-stuck-fixes.sh" --dir "$tree_root")" ||
    next_fail "cannot read the stopped debt fixes"
  while IFS=$'\t' read -r number branch; do
    [ -n "$number" ] || continue
    item="debt fix #$number"
    if holder="$(foreign_session_pid "$branch")"; then
      skip "$item" "its worktree is locked by a live Claude session (pid $holder)"
      continue
    fi
    reason="$(parked_reason "$branch")" || reason=""
    if [ "$autonomous" = 1 ] && [ -n "$reason" ]; then
      skip "$item" "parked ($reason)"
      continue
    fi
    if [ "$autonomous" = 1 ]; then
      issue_body_file="$(mktemp "${TMPDIR:-/tmp}/gaia-next.XXXXXX")" || next_fail "cannot create a temporary file"
      (cd "$tree_root" && gh issue view "$number" --json body --jq '.body // ""') > "$issue_body_file" ||
        { rm -f "$issue_body_file"; next_fail "cannot read issue #$number"; }
      hit="$(protected_path_named "$issue_body_file")" || hit=""
      rm -f "$issue_body_file"
      if [ -n "$hit" ]; then
        skip "$item" "names $hit in the protected set"
        continue
      fi
    fi
    answer "$(jq -cn --argjson issue "$number" --arg branch "$branch" --arg parked "$reason" --arg marker "$(park_marker "$branch")" \
      '{job: "debt-resume", issue: $issue, branch: $branch} + (if $parked == "" then {} else {parked: $parked, marker: $marker} end)')"
  done <<<"$stuck"

  answer '{"job":"backlog"}'
}

debt() {
  local candidates number body_file hit
  if ! jq -e 'type == "array"' "$backlog_file" >/dev/null 2>&1; then
    next_fail "--backlog is not a readable JSON array: $backlog_file"
  fi
  # An empty file is what a refused backlog pass leaves. Slurped, because jq 1.6
  # exits 0 on no input, which would read as no candidates.
  jq -es 'length == 1 and (.[0].candidates | type == "array")' "$report_file" >/dev/null 2>&1 ||
    next_fail "--report has no candidates array: $report_file"
  candidates="$(jq -r '.candidates[]' "$report_file")" ||
    next_fail "--report has no candidates array: $report_file"
  body_file="$(mktemp "${TMPDIR:-/tmp}/gaia-next.XXXXXX")" || next_fail "cannot create a temporary file"
  trap 'rm -f "$body_file"' EXIT
  while IFS= read -r number; do
    [[ "$number" =~ ^[1-9][0-9]*$ ]] || continue
    if [ "$autonomous" = 1 ]; then
      jq -r --argjson number "$number" 'map(select(.number == $number)) | .[0].body // ""' "$backlog_file" > "$body_file" ||
        next_fail "cannot read issue #$number from --backlog"
      if jq -e --argjson number "$number" 'any(.[]; .number == $number and ((.labels // []) | map(if type == "object" then .name else . end) | index("footprint:unknown")))' "$backlog_file" >/dev/null; then
        skip "issue #$number" "footprint:unknown needs a design pass an unattended run cannot finish"
        continue
      fi
      if hit="$(protected_path_named "$body_file")"; then
        skip "issue #$number" "names $hit in the protected set"
        continue
      fi
    fi
    answer "$(jq -cn --argjson issue "$number" '{job: "debt", issue: $issue}')"
  done <<<"$candidates"
  answer '{"job":"none"}'
}

# How each review, review comment and reply of the audit's own finding threads
# opens. A copy of the CLI's THREAD_MARKER; a CLI test holds the two equal.
audit_thread_marker='<!-- gaia-audit-thread'

# How each audit run's summary opens, as a comment or a review body. A copy of the
# CLI's SUMMARY_MARKER; a CLI test holds the two equal.
audit_summary_marker='<!-- gaia-audit-summary -->'

# The audit posts under the developer's own account, so only the markers tell its
# texts from a person's feedback. The newest summary carries every finding still
# open, so an older one could only hand on a finding already fixed. A summary
# from somebody without write access is feedback like any other.
comments() {
  local raw logins login permission permissions='{}'
  command -v gh >/dev/null 2>&1 || next_fail "gh is required and was not found on PATH"
  raw="$(
    cd "$tree_root" || exit 1
    gh api --paginate "repos/{owner}/{repo}/issues/$pr/comments" \
      --jq '.[] | {kind: "comment", author: .user.login, created_at, url: .html_url, body}' || exit 1
    gh api --paginate "repos/{owner}/{repo}/pulls/$pr/comments" \
      --jq '.[] | {kind: "review-comment", author: .user.login, created_at, url: .html_url, body}' || exit 1
    gh api --paginate "repos/{owner}/{repo}/pulls/$pr/reviews" \
      --jq '.[] | select((.body // "") != "") | {kind: "review", author: .user.login, created_at: .submitted_at, url: .html_url, body}' || exit 1
  )" || next_fail "cannot read the comments on PR #$pr"
  raw="$(printf '%s\n' "$raw" | jq -cs --arg marker "$audit_thread_marker" '
    map(select(.kind == "comment" or ((.body // "") | startswith($marker) | not)))
    | sort_by(.created_at)')" || next_fail "the comments on PR #$pr are not JSON"
  logins="$(printf '%s' "$raw" | jq -r '[.[].author | select(type == "string")] | unique | .[]')"
  while IFS= read -r login; do
    [ -n "$login" ] || continue
    permission="$(cd "$tree_root" && gh api "repos/{owner}/{repo}/collaborators/$login/permission" --jq '.permission' 2>/dev/null)" ||
      permission=""
    [ -n "$permission" ] || permission=none
    permissions="$(jq -cn --argjson map "$permissions" --arg login "$login" --arg permission "$permission" '$map + {($login): $permission}')"
  done <<<"$logins"
  printf '%s' "$raw" | jq -c --argjson pr "$pr" --argjson permissions "$permissions" --argjson autonomous "$autonomous" --arg summary "$audit_summary_marker" '
    def can_write: .permission == "admin" or .permission == "write";
    map(. + {permission: ($permissions[.author // ""] // "none")})
    | . - (map(select(can_write and ((.body // "") | startswith($summary)))) | .[:-1])
    | (if $autonomous == 1 then map(select(can_write)) else . end) as $kept
    | {pr: $pr, comments: $kept,
       withheld: (if $autonomous == 1
         then map(select(can_write | not))
           | group_by(.author) | map({author: .[0].author, permission: .[0].permission, count: length})
         else [] end)}'
}

worktree() {
  local holder added=false
  holder="$(gaia_branch_worktree_holder "$branch_argument" "$tree_root")"
  if [ -n "$holder" ] && [ ! -d "$holder" ]; then
    next_fail "the worktree entry for $branch_argument at $holder is stale; run git worktree unlock $holder (when locked), then git worktree prune"
  fi
  [ -z "$holder" ] || gaia_is_linked_worktree "$holder" ||
    next_fail "the main checkout holds $branch_argument, so no worktree can be added for it"
  if [ -z "$holder" ]; then
    holder="$(gaia_add_branch_worktree "$branch_argument" "$tree_root" 2>&1)" ||
      next_fail "cannot add a worktree for $branch_argument: $holder"
    added=true
  fi
  jq -cn --arg branch "$branch_argument" --arg worktree "$holder" --argjson added "$added" \
    '{branch: $branch, worktree: $worktree, added: $added}'
}

case "$verb" in
  pick) pick ;;
  debt) debt ;;
  comments) comments ;;
  worktree) worktree ;;
esac
