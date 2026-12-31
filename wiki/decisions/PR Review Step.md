---
type: decision
status: active
created: 2026-11-25
updated: 2026-12-31
promoted_at: 2026-11-25T09:37:31Z
promoted_hash: sha256:66d8ac0316c37212db97f0ce6aa9bc5f3db1f1bc2b65d8f0c9202695dc6d7bb5
pr_number: 3841
tags: [promoted, decisions]
---

# PR Review Step

A pull request that is out of audit scope, or a manifest-only `chore(deps)` bump, is owed one independent, read-only review of the whole PR before it merges, by the `pr-reviewer` agent; of audited pull requests, the specialist route runs its own and the audit and the light route run none ([[Audit Driver]]). A pull request that changes only comments, docs or class names owes neither. [[PR Merge Workflow]] `## Run the audit` owns when it runs, `.claude/skills/gaia/references/pr-review.md` owns the procedure, and `.claude/hooks/lib/pr-review-verdict.sh` owns what a complete review record is. This page records the choices behind that design and why each was made.

## Decisions

- **Why a whole-PR reviewer at all.** A bypassed pull request runs no audit, so nothing else reads it as one artifact against what it was meant to do. A completion criterion with no coverage, a body that overstates the change, a test that proves nothing, or a stale CHANGELOG line would reach the human merge reviewer with every gate green, and a PR wholly outside audit scope would reach the human with no reader at all.
- **Unanchored by construction.** The reviewer gets only a bundle built by `.gaia/scripts/pr-review-bundle.sh`: the changed files, the closed issues' requirements, the PR body with the audit-written sections stripped, the relevant rules, and the CHANGELOG and PR template. A hook denies its reads of audit state. A reviewer that saw the audit's conclusions would re-find what the audit already found and miss the PR-level gaps it exists to catch.
- **It gates the bypass and the wiki chain.** The merge hook denies the out-of-scope and `chore(deps)` bypasses until the local record is complete (`.claude/hooks/pr-merge-audit-check-review.sh`), before it posts the bypass stamp, unless the driver's clean record for local HEAD sends the merge to the record check instead. `gaia wiki chain finish` refuses on the same test (`.gaia/scripts/pr-review-gate.sh check`), because GitHub auto-merge completes on the `GAIA-Audit` status alone and the wiki chain posts its own stamp. In both, the driver's record for the head decides when one exists, passing only when it is clean and passes the full record check, with or without a complete review. Of the review record itself, both read only completeness (a record, a disposition per finding, fixes recorded fixed, a current PR-body section), never a finding's content or severity. Where GitHub offers no required checks, both also check CI before the stamp, because nothing else would hold the merge for it ([[PR Merge Workflow#4. Merge]]).
- **The record is local.** The PR body section must match the local record but never serves as a substitute for it, because it can be edited independently. From another clone, or without the original review data, both refuse until the review runs again on that machine.
- **Fixes go through a human and the audit, never the reviewer.** A `fix` on a path the audit's path classes put in scope ([[Code Audit Team#Labels]]) stops for a human, who repairs it, and the PR then runs `gaia audit run`, whose review covers the repair. A `fix` on an out-of-scope path stops for a human as well. PR-body findings go to the body-truth rewrite.
- **Once per PR.** The review runs at the merge step and never re-runs on its own fixes, so it cannot loop. A later commit that needs the audit ([[PR Merge Workflow#Run the audit]]) is cleared by `gaia audit run` on the new head, not by a second review: the driver writes its record where Claude's tools cannot, and the main thread writes the review record itself. A second silent dispatch stops for a human rather than being done inline, because an inline review by the main thread would be anchored on the ledger.
- **Severity and class are the reviewer's.** A Critical or security-class finding takes only `fix` (`dismiss` only after its fix was dropped with evidence), and neither the main thread nor the reviewer can change its class after the reviewer writes it. A security-class finding leaves the local record only by severity and class.
- **Cost.** One reviewer dispatch per bypassed PR, plus one `gaia audit run` when a finding on an in-scope path is disposed `fix` or a commit after the review needs it ([[PR Merge Workflow#Run the audit]]). A small PR does not skip it, since those are the ones that reached the human unread. The exception is a PR in which every change is proven to be to comments, docs or class names: a review of one costs more than it can find, and commit checks and CI still run.
<!-- gaia:maintainer-only:start -->
- **Release version PRs are waived, by diff.** A `chore(release): v<x.y.z>` PR needs no review only when `release-bookkeeping-check.sh` also passes on its diff (`.claude/hooks/lib/pr-review-waiver.sh`), so a forged title on any other change still owes the review; there is no code in a pure release for a reviewer to read. The shipped copy never waives. The `@gaia-harness/lint` version PR lives in a sibling repository the merge gate does not cover.
<!-- gaia:maintainer-only:end -->

## Divergence

- The create-gaia lockstep merge is unchanged: the merge hook deliberately does not gate the sibling repository.
