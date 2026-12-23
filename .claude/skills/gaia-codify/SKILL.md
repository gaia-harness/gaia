---
name: gaia-codify
description: Reviews recurring code-audit findings and, with approval, turns each into a guard. Publishes a path-scoped rule or an enforcement edit as a pull request, and outlines a deterministic check or a skill for the user to finish.
disable-model-invocation: true
---

Run the GAIA **codify** workflow.

## Pre-flight: Worktree check

This command works from a repo-wide finding tally and publishes the rules, enforcement edits and declines it writes through a pull request of its own. It starts from the main checkout and isolates its own work right before its first write, through `.claude/skills/gaia/references/isolation.md`, so it never writes onto the branch the checkout holds. A linked worktree holds someone else's work, so it refuses to run in one (`gaia_refuse_if_worktree`, `.gaia/scripts/main-only-lib.sh`).

Detection (run this first, before anything else):

```bash
. .gaia/scripts/main-only-lib.sh
gaia_refuse_if_worktree "/gaia-codify" || exit 1
```

```bash
. .gaia/scripts/main-only-lib.sh
gaia_pull_gate "/gaia-codify"
```

On a non-zero exit, read `.claude/skills/update-gaia/references/pull-gate.md` and follow it with `/gaia-codify`, this run's original arguments and the exit code, before anything below creates a branch, worktree or claim.

Read `.claude/skills/gaia/references/codify.md` from the project root and follow it exactly.
