# PR Merge

## Verify your own work before the first audit

**The audit is a merge gate, not an incremental check.** Read `wiki/concepts/PR Merge Workflow.md` (`#### Before the first audit: verify your own work`) before `gaia audit run`: run the deterministic checks and the review it describes, and prove every new guard can fail before relying on it; do not merge-gate from memory. Before starting the run, write its resume point (the same page, `#### Run it`).
<!-- gaia:maintainer-only:start -->
In this repo the deterministic checks include `bash .gaia/tests/verify-harness.sh branch`, run once per pull request as the last step before pushing for the first audit: commit first (exit 3 means uncommitted tracked changes or a detached HEAD). Nothing refuses `gaia audit run` when the verify was skipped, so a skipped run goes unnoticed until CI. It takes a resume point before it starts too (`#### Run it`, **Checkpoint before the wait**).
<!-- gaia:maintainer-only:end -->

## Merging

Before any `gh pr merge`, **read `wiki/concepts/PR Merge Workflow.md` and run its audit, `## Run the audit`; do not merge from memory.** The merge hook allows a merge only on the audit's `clean` verdict record for the PR's current head, or for a PR it bypasses.

<!-- gaia:maintainer-only:start -->
Maintainer-only: that workflow's **CHANGELOG gate** is mandatory. Decide whether the change needs a `## [Unreleased]` entry in `CHANGELOG.md` before `gaia audit run` and land any entry before the pre-audit verification. At every merge, including PRs resumed across sessions, confirm the entry is there and still true, and commit a correction only when the entry is missing or false. Write any entry at Keep a Changelog altitude: 1-3 sentences on what changed and why it matters, not implementation mechanics (no file/function/flag-internals narration). Keep action-required markers with their literal commands, breaking/migration substance plus a pointer, behavior-changing flag names, adopter-relevant version/engine bumps, and a truthful who/why; deep detail belongs in the PR/commit.
<!-- gaia:maintainer-only:end -->
