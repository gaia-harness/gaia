---
paths:
  - '.claude/skills/**'
  - '.claude/commands/**'
  - '.claude/agents/**'
  - 'apps/web/.claude/skills/**'
  - 'wiki/concepts/PR Merge Workflow.md'
  - 'wiki/concepts/Audit Disposition and Debt Fix.md'
  - 'wiki/concepts/Workflow Doctrine.md'
  - 'wiki/decisions/Quality Gate.md'
---

# User Questions

A question whose answer is a choice is an `AskUserQuestion`, confirmations and approvals included. Ask in plain text only when the answer is free text (a name, a description, a reason), and a skill that does so says why beside it. Unattended runs never prompt.

- **Recommended option first**, its label ending ` (Recommended)`. A gate that recommends nothing on purpose says so and keeps a fixed option order.
- **Never recommend widening your own authority**: a standing grant to act past a gate, clearing or waiving a failed gate, merging over residuals `.claude/skills/gaia/references/worthiness-step.md` asks about that no human has answered, or a claim that the human did something the next step does not check. Recommend the conservative option (stop, hold) instead, or recommend nothing and list it first.
- **An "I did it" option may lead when the next step checks it.** Rerun what failed; if it fails again, stop and offer no new way to continue.
- **A merge question follows the merge's state.** Recommend merging when the merge is ready, and holding only for a reason named in that option's description. A residual that waits on a person's decision and has no answer makes it not ready. After a clean audit, an interactive merge question may add `Fix these first` (`wiki/concepts/PR Merge Workflow.md`, **Fix these first**).
- **At most 4 options**, a `Discuss this` included. Never list `Other`: the tool adds it.
- **One question per decision**, up to 4 independent ones per call. Hold a question back only when it depends on an earlier answer.
- **A review list is one decision.** Print every finding with its recommendation, then ask `Accept all as recommended (Recommended)` or `Revise`, which asks what to change; the rest keep their recommendation. The lint-fix and consolidate stages of `/gaia-wiki` ask per finding instead.

## Printing a review list

Plain Markdown, never a blockquote or a code fence, in plain words with no internal ids. Start with `**<review name>: <N> findings need your decision**` and what was already applied, then print each finding in this shape, using `**The draft says:**` with the text quoted once in place of `**Evidence:**` when the finding is about wording:

```markdown
**1. <short plain title>** · <severity>

- **Where:** <file and line>
- **Problem:** <what is wrong>
- **Evidence:** `<file>:<line>`

**Recommendation:** <what happens and why>
```
