#!/usr/bin/env bash
# pr-merge-audit-check-review.sh: the PR review an out-of-scope or chore(deps) pull request owes before its merge.
#
# pr-merge-audit-check.sh sources it from its own directory; it is never run on
# its own. It reads the parent's globals ($root, $tree_root, $_library_directory),
# the libraries the parent loaded, and resolve_pr_record and gate_resolve_base
# from the bypass sibling. An audited pull request owes no review here: the
# audit driver runs its own on the routes that have one. An exempt one, which
# changes only comments, docs or class names, owes none at all.
#
# Bash 3.2 compatible (macOS-default bash).

# shellcheck disable=SC2034,SC2154  # the gate globals cross files: the parent and the other siblings set and read them

# gate_require_pr_review: deny unless the pull request's review record is
# complete (.claude/hooks/lib/pr-review-verdict.sh). Called on the out-of-scope and
# chore(deps) allows, before the bypass stamp, so an unreviewed pull request never gets
# one: the stamp is a GAIA-Audit success, which reads as a reviewed head.
# The record lives under the main
# checkout's run folder, found through the PR's head branch name. Only
# presence and completeness are read, never a finding's content. The verdict
# also checks the commits after the reviewed head against the base tip, which
# is the remote-tracking ref of the base branch the pull-request record names,
# empty (so no merge is exempt) when that ref does not verify.
gate_require_pr_review() {
  local review_reason review_record base_tip="" release_merge_base=""
  resolve_pr_record
  # shellcheck source=lib/pr-review-verdict.sh
  if [ ! -f "$_library_directory/pr-review-verdict.sh" ] || ! . "$_library_directory/pr-review-verdict.sh"; then
    gate_emit_deny "PR merge gate: cannot load .claude/hooks/lib/pr-review-verdict.sh, so it cannot check the PR review record. Restore it (it ships with the framework) and retry."
  fi
  if [ -z "$pr_record_number" ] || [ -z "$pr_record_head" ] || [ -z "$pr_record_head_ref" ]; then
    gate_emit_deny "BLOCKED: PR review: the pull request record could not be read, so the review record cannot be checked."
  fi
  # A release pull request needs no review record. The base is the merge base
  # of the record's own base and head, never a local ref, so a branch cannot
  # pick the base its release claim is measured against. The title test keeps
  # the merge-base lookup and the waiver check off every other pull request.
  case "$pr_record_title" in
    "chore(release): v"*)
      gate_resolve_base
      if [ "$gate_anchor" = pr-record ] && [ -n "$gate_base" ] \
         && [ -f "$_library_directory/pr-review-waiver.sh" ] && . "$_library_directory/pr-review-waiver.sh" \
         && release_merge_base="$(git -C "$tree_root" merge-base "$gate_base" "$pr_record_head" 2>/dev/null)" \
         && pr_review_release_waived "$tree_root" "$pr_record_title" "$release_merge_base" "$pr_record_head"; then
        return 0
      fi
      ;;
  esac
  review_record="$(pr_review_load_record "$root" "$pr_record_head_ref")"
  gate_resolve_base
  if [ "$gate_anchor" = pr-record ] && [ -n "$pr_record_base" ]; then
    base_tip="$(git -C "$tree_root" rev-parse --verify --quiet "refs/remotes/origin/${pr_record_base}^{commit}" 2>/dev/null)" || base_tip=""
  fi
  if ! review_reason="$(pr_review_verdict "$review_record" "$pr_record_number" "$pr_record_body" 1 "$tree_root" "$pr_record_head" "$base_tip")"; then
    case "$review_reason" in
      "no review record for PR #"*)
        gate_emit_deny "BLOCKED: PR review: no review record for PR #${pr_record_number}. A pull request that bypasses the audit still owes one independent review: run it (.claude/skills/gaia/references/pr-review.md), dispose every finding, then retry gh pr merge."
        ;;
      "commits after the review on PR #"*)
        gate_emit_deny "BLOCKED: PR review: ${review_reason}. The review covers only the head it ran on. Run the audit on this head, \`<main checkout>/.gaia/cli/gaia audit run --pr ${pr_record_number}\` (wiki/concepts/PR Merge Workflow.md, ## Run the audit): its clean record clears the merge in place of the review."
        ;;
      *)
        gate_emit_deny "BLOCKED: PR review: ${review_reason}."
        ;;
    esac
  fi
}
