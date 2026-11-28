---
type: concept
status: active
created: 2026-11-28
updated: 2026-11-28
promoted_at: 2026-11-28T13:01:10Z
promoted_hash: sha256:917373163753ee4a6163e324b9e1e636330a7ad346f78502ae7cc8d6717f39d6
pr_number: 3914
tags: [promoted, concepts]
---
# Plan review fix step and planner self-check

`/gaia-plan` applies its plan review's findings in clusters and runs a deterministic self-check in every plan check, so a review fix round costs one planner re-spawn at most and the planner catches its own file overlaps, parallel repo-wide commands and absent paths before it returns.

## Behavior

The plan check (`.gaia/scripts/spec/plan-verify.sh`) runs the self-check from `.gaia/scripts/spec/plan-self-check-lib.sh` after its cross-phase check. The lib flags three things: two tasks of one phase declaring the same file (`same-phase-overlap`), a repo-wide command in the acceptance criteria of a task that runs beside a sibling (`repo-wide-check`), and a path a task doc cites that is absent and not marked `(new)` (`absent-path`). A flag clears only when the plan is fixed or when the planner writes a waiver line in the plan README's `## Audit notes`; the lib's header owns the rule tokens, the waiver grammar, the `(new)` marker and the repo-wide command set. The planner runs the plan check before every return, and the test stage meets the same rules without ever writing a waiver.

The review's fix step (`.claude/skills/gaia/references/plan/decomposition-audit.md`, 4.6b) groups the lens findings into clusters, each routed `graph`, `local` or `rejected`. The cluster check (`.gaia/scripts/spec/plan-fix-clusters.mjs`) validates the clusters file, writes a graph-only correction file and prints disjoint fixer batches. The planner is re-spawned only for `graph` clusters, on that correction file. Each `local` batch goes to a Sonnet fixer that reads `.claude/skills/gaia/references/plan/plan-fixer.md` and edits private copies of its batch's files in the session scratchpad. The merge check (`.gaia/scripts/spec/plan-fix-merge.mjs`) refuses an entry outside its batch, a fixer route other than `spec`, a changed waiver line, and any change to the shared plan folder during the fixer wave, then writes the merged fixes file, recording the findings of a cluster a fixer lists as `unapplied` as route `rejected` with no edits, since no planner re-spawn applies them. The main thread copies the batches back, re-renders when a batch held `orchestrator-parts.md`, and runs the unchanged drop check and a final plan check. A shared-folder change is restored and every batch is re-dispatched once, since such a change names no batch; every re-dispatch first remakes the batch folder from the snapshot, so no fixer edits a copy it already edited.
