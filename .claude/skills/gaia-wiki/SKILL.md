---
name: gaia-wiki
description: Runs GAIA wiki maintenance (sync, consolidate, lint with fixes) in one command and lands it as one commit and PR. Trigger on `/gaia-wiki` or natural-language asks like "sync the wiki", "run wiki maintenance", "consolidate the wiki", or "lint the wiki".
---

Arguments: `$ARGUMENTS`

## Pre-flight

It starts in the main checkout and isolates its own work before its first write. Run this first; on a non-zero exit, show what it printed and stop:

```bash
. .gaia/scripts/main-only-lib.sh
gaia_refuse_if_worktree "/gaia-wiki" || exit 1
```

Then:

```bash
. .gaia/scripts/main-only-lib.sh
gaia_pull_gate "/gaia-wiki"
```

On a non-zero exit, read `.claude/skills/update-gaia/references/pull-gate.md` and follow it with `/gaia-wiki`, this run's original arguments and the exit code.

Read `.claude/skills/gaia/references/wiki.md` from the project root and follow it exactly.
