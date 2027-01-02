#!/usr/bin/env bash
# pr-merge-audit-check-approval.sh: the merge gate's last step, the person's
# approval a project can ask for before each merge.
#
# pr-merge-audit-check.sh sources it from its own directory; it is never run on
# its own. Every allow of a merge in this repository ends in gate_allow_merge, so
# a refusal always comes before the question. It uses what the parent and every
# other sibling but the review one define.
#
# The setting is two keys of .gaia/project.json. With merge_approval true,
# project_mode "solo" turns the question on for each merge. With "team" GitHub holds
# the merge for a teammate's review, so the gate asks only about a merge with
# --admin, which goes past that, and about one that GitHub neither holds for a
# review nor shows as approved. A file the gate cannot read asks too. Whatever
# the setting, a headless session is asked about a merge with --admin.
#
# What it does not catch: a merge through `gh api` or `gaia wiki chain
# finish`, which this gate never sees, and a default branch renamed on GitHub
# while this clone's origin/HEAD still names the old one and still has it: the
# old branch's copy then decides, until `git remote set-head origin --auto`.
#
# Bash 3.2 compatible (macOS-default bash).

# shellcheck disable=SC2154  # the gate globals cross files: the parent and the other siblings set them

# gate_approval_setting: print `solo`, `team`, `off` or `unreadable`. The
# committed file on the default branch decides, as last fetched, and never the
# checkout's own, so a pull request cannot turn off its own approval. Git names
# that branch origin/HEAD; a clone where that is unset, or names a branch that is
# gone, takes the file from GitHub instead of guessing a branch.
# A value of the wrong type counts as absent, as it does for every other reader.
gate_approval_setting() {
  local default_reference=refs/remotes/origin/HEAD listing content setting
  if git -C "$tree_root" rev-parse --verify --quiet "${default_reference}^{commit}" >/dev/null 2>&1; then
    listing="$(git -C "$tree_root" ls-tree "$default_reference" -- .gaia/project.json 2>/dev/null)" || { printf 'unreadable\n'; return 0; }
    [ -n "$listing" ] || { printf 'off\n'; return 0; }
    content="$(git -C "$tree_root" show "${default_reference}:.gaia/project.json" 2>/dev/null)" || { printf 'unreadable\n'; return 0; }
  else
    content="$(gate_project_config_on_github)" || { printf 'unreadable\n'; return 0; }
    [ -n "$content" ] || { printf 'off\n'; return 0; }
  fi
  setting="$(jq -r 'if type != "object" then error elif (.project_mode == "solo" or .project_mode == "team") and .merge_approval == true then .project_mode else "off" end' <<<"$content" 2>/dev/null)" || setting=''
  case "$setting" in
    solo | team | off) printf '%s\n' "$setting" ;;
    *) printf 'unreadable\n' ;;
  esac
}

# gate_project_config_on_github: print .gaia/project.json from the default branch
# on GitHub, and nothing when that branch has none. Returns 1 when GitHub does
# not say, or gives a file that is empty, binary or cut short.
gate_project_config_on_github() {
  local answer
  # shellcheck disable=SC2016  # GraphQL variables, not shell ones
  answer="$(gh api graphql -F owner='{owner}' -F name='{repo}' -f query='query($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      defaultBranchRef { name }
      object(expression: "HEAD:.gaia/project.json") { ... on Blob { text isTruncated } }
    }
  }' 2>/dev/null)" || return 1
  jq -er '.data.repository
    | if (.defaultBranchRef.name | type) != "string" then error
      elif .object == null then ""
      elif .object.isTruncated == false and ((.object.text // "") | test("\\S")) then .object.text
      else error end' <<<"$answer" 2>/dev/null
}

# gate_only_cancels_auto_merge: does the command cancel a queued merge and do
# nothing else? Only the bare spelling counts. With any other word beside it, or
# `--disable-auto=false`, the command is treated as a merge.
gate_only_cancels_auto_merge() {
  gate_merge_command_readable || return 1
  case "${GAIA_FIRST_COMMAND_WORDS[*]}" in
    'gh pr merge --disable-auto') return 0 ;;
    "gh pr merge --disable-auto ${GAIA_GH_MERGE_REFERENCE:-none}") return 0 ;;
    "gh pr merge ${GAIA_GH_MERGE_REFERENCE:-none} --disable-auto") return 0 ;;
  esac
  return 1
}

# gate_merges_without_approval: is this one of the maintenance merges a project
# that works alone lets through? Only for the current branch's own pull request,
# the one $pr_record_* describes. Those are the branches of /gaia-wiki,
# /gaia-fitness, /gaia-cleanse and /gaia-residue. Each ends in the minute its run
# started, which tells it from a branch a person named, such as wiki/docs or
# fitness/step-counter: the branch-name library asks for that only under wiki/. A
# dependency update counts only while it changes nothing but manifests.
gate_merges_without_approval() {
  gate_command_names_the_record_pr || return 1
  case "$pr_record_head_ref" in
    wiki/* | fitness/* | cleanse/* | residue/*)
      # shellcheck source=../../.gaia/scripts/branch-name-lib.sh
      . "$_repository_root_directory/.gaia/scripts/branch-name-lib.sh" 2>/dev/null
      case "$(gaia_branch_classify "$pr_record_head_ref" 2>/dev/null)" in
        'maintenance '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]-[0-9][0-9][0-9][0-9]) return 0 ;;
      esac
      ;;
  esac
  [ "$(bash "$tree_root/.gaia/scripts/chore-deps-skip.sh" "$pr_record_title" <<<"$pr_record_files" 2>/dev/null)" = true ]
}

# gate_review_holds_the_merge: does GitHub hold the merge until somebody other
# than the author approves it, or has somebody approved it? GitHub gives no review
# decision where neither a branch rule nor a ruleset requires a review. Requested
# changes do not count: GitHub reports them where nothing holds the merge too.
# Sets gate_review_decision.
gate_review_holds_the_merge() {
  gate_review_decision="$(gh pr view ${GAIA_GH_MERGE_REFERENCE:+"$GAIA_GH_MERGE_REFERENCE"} --json reviewDecision --jq .reviewDecision 2>/dev/null)"
  case "$gate_review_decision" in
    REVIEW_REQUIRED | APPROVED) return 0 ;;
  esac
  return 1
}

# gate_settle_approval: decide whether this merge goes to the person, and end the
# gate where that needs no question. It allows a command that only cancels a
# queued merge. It denies a merge that would be asked about but names no head: a
# prompt can stay open for hours, and this gate does not run again when the
# person answers it, so GitHub has to refuse the merge if a push moved the branch
# in the meantime. Otherwise it sets gate_approval to `none`, or to why the person
# is asked: `solo`, `admin`, `unheld`, `unreadable`, or `headless` for --admin in
# a headless session, which no setting turns off.
# A bypass calls it before it posts its status and marks a draft ready, so a
# command refused or ended here does neither. gate_allow_merge calls it too, for
# every merge that posts nothing.
#
# While the autonomy switch is live nobody can answer, so where the setting is
# `team` or cannot be read it denies a merge that GitHub neither holds for a
# review nor shows as approved. Every other merge goes on, because may_merge true
# let it come this far; one with --admin never does
# (pr-merge-audit-check-unattended.sh).
gate_approval=''
gate_settle_approval() {
  local setting=headless live=0 pull_request
  [ -z "$gate_approval" ] || return 0
  ! gate_only_cancels_auto_merge || exit 0
  gate_approval=none
  ! autonomy_active "$_gate_payload_cwd" || live=1
  # shellcheck disable=SC2154  # set in pr-merge-audit-check-unattended.sh
  [ "$_gate_headless_admin" -eq 1 ] || setting="$(gate_approval_setting)"
  case "$setting" in
    headless) ;;
    off) return 0 ;;
    solo) [ "$live" -eq 0 ] || return 0 ;;
    team)
      if [ "$GAIA_GH_MERGE_ADMIN" -eq 1 ]; then
        gate_approval="admin"
      else
        ! gate_review_holds_the_merge || return 0
        gate_approval=unheld
      fi
      ;;
    *) [ "$live" -eq 0 ] || ! gate_review_holds_the_merge || return 0 ;;
  esac
  # Only a new commit releases a park, and here an approval has to do it too.
  [ "$live" -eq 0 ] || [ "$gate_review_decision" != CHANGES_REQUESTED ] || gate_emit_deny "Unattended run: a reviewer asked for changes on this pull request and that review still stands, so only a person can decide this merge. Do not park this run for it: report that the pull request waits for a new review, and stop."
  [ "$live" -eq 0 ] || gate_emit_deny "Unattended run: this project can want a teammate's approval before a merge. GitHub shows none on this pull request and does not say that it holds the merge for one, so only a person can decide this merge. $(_gate_park_or_report "Park this run, with <n> the pull request this merge names: bash $_gate_tree/.gaia/scripts/autonomy-park.sh --reason merge-ready --pr <n> --root $_gate_tree, then stop.")"

  resolve_pr_record
  if [ "$setting" = solo ] && gate_merges_without_approval; then
    return 0
  fi
  [ "$gate_approval" != none ] || gate_approval="$setting"

  if gate_command_names_the_record_pr; then
    approval_number="$pr_record_number" approval_title="$pr_record_title" approval_url="$pr_record_url" approval_head="$pr_record_head"
  else
    approval_number="${GAIA_GH_MERGE_REFERENCE:-}"
    pull_request="$(gh pr view ${approval_number:+"$approval_number"} --json number,title,url,headRefOid 2>/dev/null)" || pull_request=''
    approval_title="$(jq -r '.title // ""' <<<"$pull_request" 2>/dev/null)" || approval_title=''
    approval_url="$(jq -r '.url // ""' <<<"$pull_request" 2>/dev/null)" || approval_url=''
    approval_head="$(jq -r '.headRefOid // ""' <<<"$pull_request" 2>/dev/null)" || approval_head=''
  fi
  [ -n "$GAIA_GH_MERGE_MATCH_HEAD" ] || gate_emit_deny "PR merge gate: this merge needs a person's approval, and a push while the prompt waits would change what gets merged, so the command must name the head. Run:
  ${command_line} --match-head-commit ${approval_head:-<the full head sha>}"
}

# gate_allow_merge: end the gate on a merge it allows, and exit.
# It prints nothing, or the `ask` that puts the merge to the person. When gh
# cannot describe the pull request, the question goes out without its title and
# link.
# With nobody present Claude Code refuses the call and Claude reads the same
# text, so the text names no button: their labels also differ between the
# terminal and Claude Desktop.
gate_allow_merge() {
  local question
  gate_settle_approval
  question="Merge pull request${approval_number:+ #$approval_number}${approval_title:+, \"$approval_title\"}?"
  case "$gate_approval" in
    none) exit 0 ;;
    solo) question="$question This project asks for your approval before each merge." ;;
    admin) question="$question This project wants a teammate's approval before a merge, and --admin merges without waiting for it." ;;
    unheld) question="$question This project wants a teammate's approval before a merge. GitHub shows none on this pull request and does not say that it holds the merge for one." ;;
    headless) question="$question --admin merges past the rules GitHub has for the branch." ;;
    *) question="$question GAIA could not read .gaia/project.json, so it cannot tell whether this project wants your approval before each merge." ;;
  esac
  question="$question${approval_url:+ Review it: $approval_url.} Without your approval it stays open."
  gate_emit_ask "$question"
}
