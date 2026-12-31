#!/usr/bin/env bash
# The PR review gate: the verdict, the section and the report of a pull
# request's review record, and the writer of the PR body's `## PR review`
# section. The decision itself is .claude/hooks/lib/pr-review-verdict.sh.
#
#   pr-review-gate.sh check   --root <R> --pr <N> [--out-of-scope]
#   pr-review-gate.sh section --run-folder <D>
#   pr-review-gate.sh report  --run-folder <D>
#   pr-review-gate.sh publish --root <R> --pr <N> [--body-in <file> --body-out <file>] [--branch <name>]
#
# check: exit 0 when the review is complete, or with --out-of-scope the pull
# request is exempt from it (.claude/hooks/lib/audit-exempt.sh), and the audit
# driver holds no record for the pull request's current head, or when that record clears it by the
# merge hook's own record check (gate_require_clean_record,
# .claude/hooks/pr-merge-audit-check-binding.sh); exit 1 printing one or two
# `PR review: <reason>.` lines (a line naming a record that does not clear comes
# first, and for a clean record it ends with the merge hook's own reason; a
# commits-after-the-review reason goes on, after its period, to name the
# audit to run: `PR review: <reason>. Run <command> on this head: its clean
# record clears this check.`); exit 2 when the root, `gh` or the pull request
# cannot be read, or the merge hook's record check cannot be loaded for a clean
# record, never a pass. Every `gh`
# call runs in a subshell at --root, so the repository never comes from the
# caller's directory.
#
# publish rewrites the section between its markers, or appends it after one blank
# line, and keeps every byte outside the markers. The body travels through
# `gh pr view` and `gh pr edit --body-file`, never a command line; the offline
# pair --body-in/--body-out (both or neither) replaces both gh calls, and then
# the record's branch is --branch, else the current branch of --root.
#
# Exit: 0 done, 1 refusal (a record or marker problem), 2 usage or unreadable input.
# Bash 3.2 compatible.

# driver_record_clears sets `root` inside its own subshell, on purpose; the
# script's $root is unaffected.
# shellcheck disable=SC2031
set -u

script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../../.claude/hooks/lib/pr-review-verdict.sh
. "$script_directory/../../.claude/hooks/lib/pr-review-verdict.sh" || {
  printf 'pr-review-gate: cannot load .claude/hooks/lib/pr-review-verdict.sh\n' >&2
  exit 2
}
# shellcheck source=main-root-lib.sh
. "$script_directory/main-root-lib.sh" || {
  printf 'pr-review-gate: cannot load main-root-lib.sh\n' >&2
  exit 2
}

usage() {
  printf 'usage: pr-review-gate.sh check|section|report|publish (see the header)\n' >&2
  exit 2
}

[ "$#" -ge 1 ] || usage
action="$1"
shift
root="" pr="" run_folder="" body_in="" body_out="" branch="" out_of_scope=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --out-of-scope)
      out_of_scope=1
      shift
      ;;
    --root | --pr | --run-folder | --body-in | --body-out | --branch)
      [ "$#" -ge 2 ] || usage
      case "$1" in
        --root) root="$2" ;;
        --pr) pr="$2" ;;
        --run-folder) run_folder="$2" ;;
        --body-in) body_in="$2" ;;
        --body-out) body_out="$2" ;;
        --branch) branch="$2" ;;
      esac
      shift 2
      ;;
    *) usage ;;
  esac
done
case "$pr" in
  *[!0-9]*) usage ;;
esac
command -v jq >/dev/null 2>&1 || {
  printf 'pr-review-gate: jq is required\n' >&2
  exit 2
}

read_run_folder_record() {
  local record_file="$run_folder/pr-review.json"
  [ -n "$run_folder" ] || usage
  if [ ! -f "$record_file" ]; then
    printf 'pr-review-gate: no review record at %s\n' "$record_file" >&2
    exit 1
  fi
  cat "$record_file"
}

# driver_record_clears <main-root> <pr> <head-sha> <base-ref>: exit 0 only when
# the merge hook's record check passes for that head. The hook's function runs in
# a subshell with the hook-only pieces stubbed: there is no merge command to
# read or bind here, and any deny, abort or unloadable file is a non-zero exit.
# A deny prints its first line, the hook's reason; of the record denies, only
# the base-branch one names a command to run there (a `git fetch`). Exit 3 when
# the record check cannot be loaded, which is not a deny.
# shellcheck disable=SC2329  # the stubs are invoked by the sourced function
driver_record_clears() (
  # The record check reads the path classes through it.
  # shellcheck source=../../.claude/hooks/lib/audit-scope.sh
  . "$script_directory/../../.claude/hooks/lib/audit-scope.sh" || exit 3
  # shellcheck source=../../.claude/hooks/pr-merge-audit-check-binding.sh
  . "$script_directory/../../.claude/hooks/pr-merge-audit-check-binding.sh" || exit 3
  command -v gate_require_clean_record >/dev/null 2>&1 || exit 3
  gate_merge_command_readable() { return 0; }
  gate_merge_flags_bind_head() { return 0; }
  gate_gh_failure_hint() { :; }
  gate_emit_deny() {
    printf '%s\n' "${1%%$'\n'*}"
    exit 1
  }
  resolve_pr_record() { :; }
  # gate_require_clean_record reads these globals; they stay in this subshell.
  # shellcheck disable=SC2030,SC2034
  root="$1" GAIA_GH_MERGE_REFERENCE="$2" pr_record_read=yes pr_record_number="$2" pr_record_head="$3" pr_record_base="$4"
  gate_require_clean_record
)

# review_is_exempt: whether the pull request at $head_sha changes only comments,
# docs or class names since it left $base_tip, and so owes no review.
# shellcheck disable=SC2329  # called in a condition below
review_is_exempt() {
  local base
  [ -n "$base_tip" ] || return 1
  # shellcheck source=../../.claude/hooks/lib/audit-exempt.sh
  . "$script_directory/../../.claude/hooks/lib/audit-exempt.sh" 2>/dev/null || return 1
  base="$(git -C "$root" merge-base "$base_tip" "$head_sha" 2>/dev/null)" || return 1
  audit_change_is_exempt "$root" "$base" "$head_sha"
}

case "$action" in
  section)
    pr_review_render_section "$(read_run_folder_record)"
    exit $?
    ;;
  report)
    pr_review_render_report "$(read_run_folder_record)"
    exit $?
    ;;
  check | publish) ;;
  *) usage ;;
esac

[ -n "$root" ] && [ -n "$pr" ] || usage
main_root="$(gaia_resolve_main_root "$root" 2>/dev/null)" || {
  printf 'pr-review-gate: cannot resolve the main checkout root for %s\n' "$root" >&2
  exit 2
}

if [ "$action" = publish ] && { [ -n "$body_in" ] || [ -n "$body_out" ]; }; then
  [ -n "$body_in" ] && [ -n "$body_out" ] || usage
  [ -f "$body_in" ] || {
    printf 'pr-review-gate: --body-in file not found: %s\n' "$body_in" >&2
    exit 2
  }
  [ -n "$branch" ] || branch="$(git -C "$root" branch --show-current 2>/dev/null)"
  pr_view_json=""
else
  pr_view_json="$( (cd "$root" && gh pr view "$pr" --json headRefName,headRefOid,baseRefName,body) 2>/dev/null)" || pr_view_json=""
  if ! printf '%s' "$pr_view_json" | jq -e '.headRefName and .headRefOid' >/dev/null 2>&1; then
    printf 'pr-review-gate: gh could not read PR #%s\n' "$pr" >&2
    exit 2
  fi
  branch="$(printf '%s' "$pr_view_json" | jq -r '.headRefName')"
fi

record_path="$(pr_review_record_path "$main_root" "$branch")" || {
  printf 'pr-review-gate: cannot derive the review record path for branch %s\n' "$branch" >&2
  exit 2
}
record=""
[ ! -f "$record_path" ] || record="$(cat "$record_path")"

if [ "$action" = check ]; then
  head_sha="$(printf '%s' "$pr_view_json" | jq -r '.headRefOid')"
  body="$(printf '%s' "$pr_view_json" | jq -r '.body // ""')"
  base_name="$(printf '%s' "$pr_view_json" | jq -r '.baseRefName // ""')"
  base_tip=""
  [ -z "$base_name" ] || base_tip="$(git -C "$root" rev-parse --verify -q "refs/remotes/origin/$base_name" 2>/dev/null)" || base_tip=""
  # As in the hook's gate_deny_unclean_bypass_record: a driver record for this
  # head decides, whatever the review says. It must pass the full record check,
  # so a parked, interrupted, unparseable or mismatched one stands.
  audit_record="$main_root/.gaia/local/protected/audit/record-$head_sha.json"
  if reason="$(pr_review_verdict "$record" "$pr" "$body" "$out_of_scope" "$root" "$head_sha" "$base_tip")" \
    || { [ "$out_of_scope" -eq 1 ] && review_is_exempt; }; then
    [ -f "$audit_record" ] || exit 0
    reason=""
  fi
  clears_status=0
  refusal="$(driver_record_clears "$main_root" "$pr" "$head_sha" "$base_name")" || clears_status=$?
  [ "$clears_status" -ne 0 ] || exit 0
  audit_verdict=""
  if [ -f "$audit_record" ]; then
    audit_verdict="$(jq -r 'if type == "object" and (.verdict | type) == "string" then .verdict else "" end' "$audit_record" 2>/dev/null)" || audit_verdict=""
  fi
  # Only a clean record is the record check's to decide; any other refusal has
  # its own reason below.
  if [ "$clears_status" -eq 3 ] && [ "$audit_verdict" = clean ]; then
    printf 'pr-review-gate: cannot load .claude/hooks/pr-merge-audit-check-binding.sh or .claude/hooks/lib/audit-scope.sh\n' >&2
    exit 2
  fi
  if [ -f "$audit_record" ]; then
    if [ "$audit_verdict" = clean ]; then
      refusal="${refusal#PR merge gate: }"
      printf "PR review: the audit record of head %s does not pass the merge hook's record check, and a PR review does not override it.%s\n" "${head_sha:0:12}" "${refusal:+ $refusal}"
    else
      printf 'PR review: the audit of head %s ended %s, and a PR review does not override that verdict.\n' "${head_sha:0:12}" "${audit_verdict:-with a record that does not parse}"
    fi
  fi
  # shellcheck disable=SC2016  # the backticks are literal Markdown around the command
  case "$reason" in
    "") [ -f "$audit_record" ] || printf 'PR review: the review verdict gave no reason, so the review does not pass.\n' ;;
    "commits after the review"*) printf 'PR review: %s. Run `<main checkout>/.gaia/cli/gaia audit run --pr %s` on this head: its clean record clears this check.\n' "$reason" "$pr" ;;
    *) printf 'PR review: %s.\n' "$reason" ;;
  esac
  exit 1
fi

# publish
if [ -z "$record" ]; then
  printf 'pr-review-gate: no review record to publish for PR #%s\n' "$pr" >&2
  exit 1
fi
work="$(mktemp -d "${TMPDIR:-/tmp}/pr-review-gate.XXXXXX")" || exit 2
trap 'rm -rf "$work"' EXIT
if [ -z "$pr_view_json" ]; then
  cp "$body_in" "$work/body.md"
else
  printf '%s' "$pr_view_json" | jq -j '.body // ""' >"$work/body.md"
fi

read -r start_count end_count start_line end_line fenced alone <<EOF
$(pr_review_marker_scan "$work/body.md")
EOF
if [ "$fenced" -gt 0 ]; then
  printf 'pr-review-gate: refusing: a PR review marker sits inside a fenced code block\n' >&2
  exit 1
fi
if [ "$alone" -gt 0 ]; then
  printf 'pr-review-gate: refusing: a PR review marker is not alone on its line\n' >&2
  exit 1
fi
if [ "$start_count" -gt 1 ] || [ "$end_count" -gt 1 ]; then
  printf 'pr-review-gate: refusing: duplicate PR review markers\n' >&2
  exit 1
fi
if [ "$start_count" -ne "$end_count" ]; then
  printf 'pr-review-gate: refusing: unbalanced PR review markers\n' >&2
  exit 1
fi
if [ "$start_count" -eq 1 ] && [ "$end_line" -lt "$start_line" ]; then
  printf 'pr-review-gate: refusing: the PR review end marker comes before the start marker\n' >&2
  exit 1
fi

pr_review_render_section "$record" >"$work/section.md" || exit 1

# head/tail keep the outside bytes exactly. BSD head rejects `-n 0`, so a
# section starting on line 1 skips head.
if [ "$start_count" -eq 1 ]; then
  {
    [ "$start_line" -le 1 ] || head -n "$((start_line - 1))" "$work/body.md"
    cat "$work/section.md"
    tail -n "+$((end_line + 1))" "$work/body.md"
  } >"$work/body.new"
else
  {
    if [ -s "$work/body.md" ]; then
      cat "$work/body.md"
      if [ "$(tail -c 1 "$work/body.md" | od -An -tx1 | tr -d ' \n')" = "0a" ]; then
        printf '\n'
      else
        printf '\n\n'
      fi
    fi
    cat "$work/section.md"
  } >"$work/body.new"
fi

if [ -n "$body_out" ]; then
  cat "$work/body.new" >"$body_out" || {
    printf 'pr-review-gate: could not write %s\n' "$body_out" >&2
    exit 1
  }
  exit 0
fi
if cmp -s "$work/body.md" "$work/body.new"; then
  exit 0
fi
(cd "$root" && gh pr edit "$pr" --body-file "$work/body.new" >/dev/null 2>&1) || {
  printf 'pr-review-gate: gh could not write the PR body of #%s\n' "$pr" >&2
  exit 2
}
exit 0
