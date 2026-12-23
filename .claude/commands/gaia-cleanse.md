---
name: gaia-cleanse
description: Checks memory, CLAUDE.md files and rules for stale text and for duplication or contradiction with the wiki, asks once, then applies and publishes the fixes. With --cross-file it finds text repeated across instruction files instead. Use when the user asks to clean up memory, CLAUDE.md or rules. For the wiki itself, use /gaia-wiki.
argument-hint: "[--apply] [--cross-file] [scope-hint]"
---

Run the GAIA **cleanse** workflow with these arguments: `$ARGUMENTS`

## Pre-flight: Worktree check

This command applies a repo-wide report, opens a pull request, and merges it. It starts from the main checkout (the clone's primary working directory, on any branch) and isolates its own work right before its first write, through `.claude/skills/gaia/references/isolation.md`, so it never writes onto the branch the checkout holds. A linked worktree holds someone else's work, so it refuses to run from one. Run this first, before anything else; a non-zero exit is the refusal: relay it and stop.

```bash
. .gaia/scripts/main-only-lib.sh
gaia_refuse_if_worktree "/gaia-cleanse" || exit 1
```

Anchor for the next pre-flight step: a check that must pass before this command starts goes here, after the worktree check and before the workflow dispatch line.

```bash
. .gaia/scripts/main-only-lib.sh
gaia_pull_gate "/gaia-cleanse"
```

On a non-zero exit, read `.claude/skills/update-gaia/references/pull-gate.md` and follow it with `/gaia-cleanse`, this run's original arguments and the exit code, before anything below creates a branch, worktree or claim.

Read `.claude/skills/gaia/references/cleanse.md` from the project root and follow it exactly, with the arguments above as its input (none: its default research-then-gate path). Its Apply / Discuss / Decline gate MUST run here in the main conversation, not in a subagent, because only this layer can prompt the user.
