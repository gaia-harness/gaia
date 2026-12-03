# PR Merge

## Verify your own work before the first dispatch

**The audit gate is a merge gate, not an incremental check.** Read `wiki/concepts/PR Merge Workflow.md` (`#### Before the first dispatch: verify your own work`) before the first member dispatch: run the deterministic checks it describes, and prove every new guard can fail before relying on it; do not merge-gate from memory.
<!-- gaia:maintainer-only:start -->
In this repo that means `bash .gaia/tests/verify-harness.sh branch`, the last step before the first member or `audit-loop-unit` dispatch: commit first (exit 3 means uncommitted tracked changes or a detached HEAD), and run it in the background with output redirected to a log, since it takes minutes. The dispatch is refused until a pass record covers the current HEAD; a commit after the pass takes `bash .gaia/tests/verify-harness.sh delta`, not a new branch run. Each audit round's gate then runs `bash .gaia/tests/verify-harness.sh round`. Its bats steps run the way `.claude/rules/bats-assertions.md` prescribes, so local matches CI's bash 5.
<!-- gaia:maintainer-only:end -->

## Merging

Before any `gh pr merge`, **read `wiki/concepts/PR Merge Workflow.md` and complete its audit + marker handshake, then post the `GAIA-Audit` status yourself as its final step (`#### Posting the status last`); do not merge from memory.** Its `## Who audits: the dispatched member set` section owns which members owe a marker, and `## Dispatch the audit loop unit` owns dispatching the unit that runs them.

**The audit loop runs on its own until the branch checkpoint (a stop awaiting a human answer, not a saved state).** `.claude/hooks/audit-loop-bound.sh` enforces it, only a human's answer to its pinned question or a typed grant or accept line records a grant, and Claude never writes grants or loop state: `wiki/concepts/PR Merge Workflow.md`, `#### The branch checkpoint`.

<!-- gaia:maintainer-only:start -->
Maintainer-only: that workflow's **CHANGELOG gate** is mandatory. Decide whether the change needs a `## [Unreleased]` entry in `CHANGELOG.md` before the first audit dispatch and land any entry before the pre-dispatch verification. At every merge, including PRs resumed across sessions, confirm the entry is there and still true, and commit a correction only when the entry is missing or false. Write any entry at Keep a Changelog altitude: 1-3 sentences on what changed and why it matters, not implementation mechanics (no file/function/flag-internals narration). Keep action-required markers with their literal commands, breaking/migration substance plus a pointer, behavior-changing flag names, adopter-relevant version/engine bumps, and a truthful who/why; deep detail belongs in the PR/commit.
<!-- gaia:maintainer-only:end -->
