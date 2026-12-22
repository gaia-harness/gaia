---
name: gaia-cleanse
description: Checks memory, CLAUDE.md files and rules for stale text and for duplication or contradiction with the wiki, asks once, then applies and publishes the fixes. With --cross-file it finds text repeated across instruction files instead. Use when the user asks to clean up memory, CLAUDE.md or rules. For the wiki itself, use /gaia-wiki.
argument-hint: "[--apply] [--cross-file] [scope-hint]"
---

Arguments: `$ARGUMENTS`

## Pre-flight

It starts in the main checkout and isolates its own work before its first write. Run this first; on a non-zero exit, show what it printed and stop:

```bash
. .gaia/scripts/main-only-lib.sh
gaia_refuse_if_worktree "/gaia-cleanse" || exit 1
```

Then:

```bash
. .gaia/scripts/main-only-lib.sh
gaia_pull_gate "/gaia-cleanse"
```

On a non-zero exit, read `.claude/skills/update-gaia/references/pull-gate.md` and follow it with `/gaia-cleanse`, this run's original arguments and the exit code.

Read `.claude/skills/gaia/references/cleanse.md` from the project root and follow it exactly, with the arguments above. Run it here, not in a subagent: only this conversation can ask the user.
