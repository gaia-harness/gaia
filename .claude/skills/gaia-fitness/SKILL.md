---
name: gaia-fitness
description: Lints this project's Claude integration (skills, commands, agents, rules, hooks, settings, CLAUDE.md files, wiki) and reports an F-to-A+ grade, then offers a fix for each project-owned file and publishes what the user accepts.
disable-model-invocation: true
---

## Pre-flight

It starts in the main checkout and isolates its own work before its first write. Run this first; on a non-zero exit, show what it printed and stop:

```bash
. .gaia/scripts/main-only-lib.sh
gaia_refuse_if_worktree "/gaia-fitness" || exit 1
```

Then:

```bash
. .gaia/scripts/main-only-lib.sh
gaia_pull_gate "/gaia-fitness"
```

On a non-zero exit, read `.claude/skills/update-gaia/references/pull-gate.md` and follow it with `/gaia-fitness`, this run's original arguments and the exit code.

Read `.claude/skills/gaia/references/fitness.md` from the project root and follow it exactly.
