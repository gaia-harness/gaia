---
type: concept
status: active
created: 2026-11-28
updated: 2026-11-28
promoted_at: 2026-11-28T13:01:10Z
promoted_hash: sha256:7d0c260286a0ea8781bdaaf1c8ddc049e56885864e52f67e67a7a1af2971bbeb
pr_number: 3914
tags: [promoted, concepts]
---
# Plan review fix step and planner self-check

`/gaia-plan` applies its plan review's findings in clusters and runs a deterministic self-check in every plan check, so a review fix round costs one planner re-spawn at most and the planner catches its own file overlaps, parallel repo-wide commands and absent paths before it returns.

## Behavior

The plan check (`plan-verify.sh` (removed with the spec and plan pipeline)) runs the self-check from `plan-self-check-lib.sh` (removed with the spec and plan pipeline) after its cross-phase check. The lib's header owns the rules, their tokens, the waiver grammar, the `(new)` marker and the repo-wide command set. A flag clears only when the plan is fixed or when the planner writes a waiver line in the plan README's `## Audit notes`. The planner runs the plan check before every return, and the test stage meets the same rules without ever writing a waiver.

The review's fix step (`.claude/skills/gaia/references/plan/decomposition-audit.md`, 4.6b) groups the lens findings into clusters, each routed `graph`, `local` or `rejected`. The cluster check (`plan-fix-clusters.mjs` (removed with the spec and plan pipeline)) validates the clusters file, writes a graph-only correction file and prints disjoint fixer batches. The planner is re-spawned only for `graph` clusters, on that correction file. Each `local` batch goes to a Sonnet fixer that reads `.claude/skills/gaia/references/plan/plan-fixer.md` and edits private copies of its batch's files in the session scratchpad. The merge check (`plan-fix-merge.mjs` (removed with the spec and plan pipeline)) checks the fixer wave and writes the merged fixes file; its header owns the refusals and the fixes file. The main thread copies the batches back, re-renders when a batch held `orchestrator-parts.md`, and runs the unchanged drop check and a final plan check. A shared-folder change is restored and every batch is re-dispatched once, since such a change names no batch; every re-dispatch first remakes the batch folder from the snapshot, so no fixer edits a copy it already edited.
