---
name: gaia-debt
description: Fixes open tech-debt issues on a fresh branch, through the audit and the merge, taking the issues the user numbers or the top of the backlog. Use when the user asks to fix, drain or work the tech-debt backlog or a tech-debt issue, not to list issues.
argument-hint: "[<issue-number>...] [[use] worktree|branch]"
---

Run the GAIA **debt** workflow with these arguments: `$ARGUMENTS`

## Pre-flight: Worktree check

This command claims a backlog issue, cuts its own isolated branch, and drives that branch's pull request to merge. It refuses to run from a linked worktree: `gaia_refuse_if_worktree` (`.gaia/scripts/main-only-lib.sh`) detects one through the shared resolver and prints a refusal that names the main checkout. When it refuses, relay the refusal and stop.

Detection (run this first, before anything else):

```bash
. .gaia/scripts/main-only-lib.sh
gaia_refuse_if_worktree "/gaia-debt" || exit 1
```

```bash
. .gaia/scripts/main-only-lib.sh
gaia_pull_gate "/gaia-debt"
```

On a non-zero exit, read `.claude/skills/update-gaia/references/pull-gate.md` and follow it with `/gaia-debt`, this run's original arguments and the exit code, before anything below creates a branch, worktree or claim.

Read `.claude/skills/gaia/references/debt.md` from the project root and follow it exactly, treating the arguments above as its input: zero or more issue numbers (one fixes that issue, several name your own batch) and an optional trailing isolation mode. The reference's argument parser owns the grammar, and an unrecognized argument stops the run with the accepted form; no argument runs the top-of-backlog flow.

`debt.md` routes each run to at most a few of these sub-references, all under `.claude/skills/gaia/references/debt/`. Read one only when a "Read ... now" line sends you there, and then read the whole file:

- `recommend.md`: the no-argument offer.
- `named.md`: validating named issue numbers and fixing one issue or a named set.
- `design-pass.md`: settling a `footprint:unknown` issue's approach before fixing it.
- `resume.md`: resuming a fix that stopped before its pull request opened.
