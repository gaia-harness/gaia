#!/usr/bin/env bash
# pr-merge-audit-check-approval.sh: the merge gate's last step, the person's
# approval a project can ask for before each merge.
#
# pr-merge-audit-check.sh sources it from its own directory; it is never run on
# its own. Every allow of a merge in this repository ends in gate_allow_merge, so
# a refusal always comes before the question. It uses what the parent and every
# other sibling but the review one define.
#
# The setting is two keys of .gaia/project.json: only project_mode "solo" with
# merge_approval true turns the question on. A file the gate cannot read asks too.
#
# What it does not catch: a merge through `gh api`, which this gate never sees,
# and a default branch renamed on GitHub while this clone's origin/HEAD still
# names the old one and still has it: the old branch's copy then decides, until
# `git remote set-head origin --auto`.
#
# Bash 3.2 compatible (macOS-default bash).

# shellcheck disable=SC2154  # the gate globals cross files: the parent and the other siblings set them

# gate_approval_setting: print `on`, `off` or `unreadable`. The committed file on
# the default branch decides, as last fetched, and never the checkout's own, so a
# pull request cannot turn off its own approval. Git names that branch
# origin/HEAD; a clone where that is unset, or names a branch that is gone, takes
# the file from GitHub instead of guessing a branch.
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
  setting="$(jq -r 'if type != "object" then error elif .project_mode == "solo" and .merge_approval == true then "on" else "off" end' <<<"$content" 2>/dev/null)" || setting=''
  case "$setting" in
    on | off) printf '%s\n' "$setting" ;;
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

# gate_allow_merge: end the gate on a merge it allows, and exit.
# It prints nothing, or the `ask` that puts the merge to the person. When gh
# cannot describe the pull request, the question goes out without its title and
# link. A prompt can stay open for hours, and this gate does not run again when
# the person answers it, so a merge that would be asked about is denied until it
# names its head: GitHub then refuses it if a push moved the branch in the
# meantime.
# In a headless session Claude Code refuses the call and Claude reads the same
# text, so the text names no button: their labels also differ between the
# terminal and Claude Desktop.
gate_allow_merge() {
  local setting pull_request number title url head question
  # While the autonomy switch is live a person has already decided: may_merge
  # true let this merge come this far.
  ! autonomy_active "$_gate_payload_cwd" || exit 0
  ! gate_only_cancels_auto_merge || exit 0
  setting="$(gate_approval_setting)"
  [ "$setting" != off ] || exit 0

  resolve_pr_record
  if [ "$setting" = on ] && gate_merges_without_approval; then
    exit 0
  fi

  if gate_command_names_the_record_pr; then
    number="$pr_record_number" title="$pr_record_title" url="$pr_record_url" head="$pr_record_head"
  else
    number="${GAIA_GH_MERGE_REFERENCE:-}"
    pull_request="$(gh pr view ${number:+"$number"} --json number,title,url,headRefOid 2>/dev/null)" || pull_request=''
    title="$(jq -r '.title // ""' <<<"$pull_request" 2>/dev/null)" || title=''
    url="$(jq -r '.url // ""' <<<"$pull_request" 2>/dev/null)" || url=''
    head="$(jq -r '.headRefOid // ""' <<<"$pull_request" 2>/dev/null)" || head=''
  fi

  if [ -z "$GAIA_GH_MERGE_MATCH_HEAD" ]; then
    gate_emit_deny "PR merge gate: this merge needs a person's approval, and a push while the prompt waits would change what gets merged, so the command must name the head. Run:
  ${command_line} --match-head-commit ${head:-<the full head sha>}"
  fi

  question="Merge pull request${number:+ #$number}${title:+, \"$title\"}?"
  if [ "$setting" = on ]; then
    question="$question This project asks for your approval before each merge."
  else
    question="$question GAIA could not read .gaia/project.json, so it cannot tell whether this project wants your approval before each merge."
  fi
  question="$question${url:+ Review it: $url.} Without your approval it stays open."
  jq -n --arg reason "$question" '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: $reason
    }
  }' || gate_emit_deny "PR merge gate: this merge needs a person's approval, and the gate could not print the question, so it denies. Retry the merge."
  exit 0
}
