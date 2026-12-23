---
name: gaia-residue
description: Triages the keyed audit residue of merged pull requests. Enumerates candidates, resolves each one's cited line, and takes one disposition per entry (promote to a tech-debt issue, dismiss, or keep). Never fixes anything.
disable-model-invocation: true
---

## Pre-flight

It starts in the main checkout and isolates its own work before its first write. Run this first; on a non-zero exit, show what it printed and stop:

```bash
. .gaia/scripts/main-only-lib.sh
gaia_refuse_if_worktree "/gaia-residue" || exit 1
```

Then:

```bash
. .gaia/scripts/main-only-lib.sh
gaia_pull_gate "/gaia-residue"
```

On a non-zero exit, read `.claude/skills/update-gaia/references/pull-gate.md` and follow it with `/gaia-residue`, this run's original arguments and the exit code.

Read `.claude/skills/gaia/references/residue.md` from the project root and follow it exactly.
