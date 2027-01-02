#!/usr/bin/env bash
# pr-merge-audit-check-approval.sh: the merge gate's last step, the person's
# approval a project can ask for before each merge.
#
# pr-merge-audit-check.sh sources it from its own directory; it is never run on
# its own. Every allow of the gate ends in gate_allow_merge, so a refusal always
# comes before the question. It reads the parent's globals ($tree_root,
# $_repository_root_directory, $_gate_payload_cwd, $GAIA_GH_MERGE_REFERENCE) and
# calls its gate_emit_deny, the libraries it loaded, the github sibling's
# bounded gh and the bypass sibling's pull-request record.
#
# The setting is two keys of .gaia/project.json (.gaia/cli/src/schemas/project-config.ts):
# project_mode "solo" with merge_approval true asks here. In a team GitHub's own
# required review holds the merge, so this file leaves it alone.
#
# What it does not catch: a merge through `gh api`, which this gate never sees.
#
# Bash 3.2 compatible (macOS-default bash).

# shellcheck disable=SC2154  # the gate globals cross files: the parent and the other siblings set them

# gate_approval_setting: print `on`, `off` or `unreadable`. The committed file on
# the default branch decides, as last fetched, so a pull request cannot turn off
# its own approval. Only a checkout without that ref falls back to its own file.
# A value of the wrong type counts as absent, as it does for every other reader.
gate_approval_setting() {
  local default_reference listing content setting
  default_reference="refs/remotes/origin/$(gaia_default_branch "$tree_root")"
  if git -C "$tree_root" rev-parse --verify --quiet "${default_reference}^{commit}" >/dev/null 2>&1; then
    listing="$(git -C "$tree_root" ls-tree "$default_reference" -- .gaia/project.json 2>/dev/null)" || { printf 'unreadable\n'; return 0; }
    [ -n "$listing" ] || { printf 'off\n'; return 0; }
    content="$(git -C "$tree_root" show "${default_reference}:.gaia/project.json" 2>/dev/null)" || { printf 'unreadable\n'; return 0; }
  else
    [ -e "$tree_root/.gaia/project.json" ] || { printf 'off\n'; return 0; }
    content="$(cat "$tree_root/.gaia/project.json" 2>/dev/null)" || { printf 'unreadable\n'; return 0; }
  fi
  setting="$(jq -r 'if type != "object" then error elif .project_mode == "solo" and .merge_approval == true then "on" else "off" end' <<<"$content" 2>/dev/null)" || setting=''
  case "$setting" in
    on | off) printf '%s\n' "$setting" ;;
    *) printf 'unreadable\n' ;;
  esac
}

# gate_merges_without_approval: is this one of the maintenance merges a project
# that works alone lets through? Only for the current branch's own pull request,
# the one $pr_record_* describes. Those are the branches of /gaia-wiki,
# /gaia-fitness, /gaia-cleanse and /gaia-residue, and the branch-name library
# tells them from a branch a person named, such as wiki/docs. A dependency
# update counts only while it changes nothing but manifests.
gate_merges_without_approval() {
  gate_command_names_the_record_pr || return 1
  case "$pr_record_head_ref" in
    wiki/* | fitness/* | cleanse/* | residue/*)
      # shellcheck source=../../.gaia/scripts/branch-name-lib.sh
      . "$_repository_root_directory/.gaia/scripts/branch-name-lib.sh" 2>/dev/null
      case "$(gaia_branch_classify "$pr_record_head_ref" 2>/dev/null)" in
        'maintenance '*) return 0 ;;
      esac
      ;;
  esac
  [ "$(bash "$tree_root/.gaia/scripts/chore-deps-skip.sh" "$pr_record_title" <<<"$pr_record_files" 2>/dev/null)" = true ]
}

# gate_allow_merge: end the gate on a merge it allows, and exit. It prints
# nothing, or the `ask` that puts the merge to the person. When gh cannot
# describe the pull request, the question goes out without its title and link.
# In a session with nobody to answer, Claude Code refuses the call and Claude
# reads the same text, so the text names no button: their labels also differ
# between the terminal and Claude Desktop.
gate_allow_merge() {
  local setting pull_request number title url question
  # While the autonomy switch is live a person has already decided: may_merge
  # true let this merge come this far.
  ! autonomy_active "$_gate_payload_cwd" || exit 0
  setting="$(gate_approval_setting)"
  [ "$setting" != off ] || exit 0

  resolve_pr_record
  if [ "$setting" = on ] && gate_merges_without_approval; then
    exit 0
  fi

  if gate_command_names_the_record_pr; then
    number="$pr_record_number" title="$pr_record_title" url="$pr_record_url"
  else
    number="${GAIA_GH_MERGE_REFERENCE:-}"
    pull_request="$(gh pr view ${number:+"$number"} --json number,title,url 2>/dev/null)" || pull_request=''
    title="$(jq -r '.title // ""' <<<"$pull_request" 2>/dev/null)" || title=''
    url="$(jq -r '.url // ""' <<<"$pull_request" 2>/dev/null)" || url=''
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
