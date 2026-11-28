---
name: gaia-plan
description: Plans a complex feature with GAIA's task-orchestration pattern, structuring the work into fresh-context subagent phases for approval. Does not implement. Use when the user asks to plan a feature, break work into phases, or turn a SPEC into an execution plan.
argument-hint: "[auto] [feature description]"
---

Run the GAIA **plan** workflow with these arguments: `$ARGUMENTS`

Read `.claude/skills/gaia/references/plan.md` from the project root and follow it exactly. Treat the arguments above as the reference's `$ARGUMENTS`.

`plan.md` routes a run to these. Read one only when a line in `plan.md` says to, and then read the whole file:

- `.claude/skills/gaia/references/spec/lifecycle.md`: step 0's pre-flight sweep.
- `.claude/skills/gaia/references/plan/decomposition-audit.md`: step 4.6, the three review lenses and how their findings are applied.
- `.claude/skills/gaia/references/spec/lens-dispatch.md`: step 4.6, with the audit.
- `.claude/skills/gaia/references/plan/planner.md`: never read on this thread; the planner sub-agent spawned at step 4 reads it first.
- `.claude/skills/gaia/references/plan/plan-fixer.md`: never read on this thread; each plan fixer step 4.6b dispatches reads it first.
- `.claude/skills/gaia/references/plan/orchestrator-template.md`: never read on this thread or by the planner; only `orchestrator-render.sh` and `plan-verify.sh` read it.
- `.claude/skills/gaia/references/test-stage.md`: read only when step 5's Run fires, through the `gaia-test` skill.
- `.claude/skills/gaia/references/spec/wiki-promote.md`: never read on this thread; the orchestrator template routes the orchestrator to it at the step that needs it.
- `.claude/skills/gaia/references/simplify-pass.md`: never read on this thread; the orchestrator the renderer writes reads it after the last phase commits.
