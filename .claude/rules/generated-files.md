---
paths:
  - 'apps/web/.claude/settings.json'
  - 'apps/web/.claude/skills/gaia-usage/**'
  - 'pnpm-lock.yaml'
---

# Generated Files

These files are generated. A permission deny refuses an Edit of the settings file or the lockfile with no reason, and an edit made another way (`sed -i`, `jq > file`, a Write) is overwritten or refused later, so change their source instead.

- **`apps/web/.claude/settings.json`**: generated from the root `.claude/settings.json` plus `apps/web/.claude/settings.overlay.json`. Put a shared setting in the root file and a frontend-only permission rule or `env` key in the overlay, which accepts nothing else, then run `./.gaia/cli/gaia packages sync-settings`. Stage the result: the pre-commit hook refuses a commit that leaves it stale.
- **`apps/web/.claude/skills/gaia-usage/`**: a copy of the root `.claude/skills/gaia-usage/`. Edit the root folder, then run the same command. The same hook refuses a stale copy.
- **`pnpm-lock.yaml`**: written by pnpm. Change dependencies through pnpm (`pnpm add`, `pnpm remove`, `pnpm update`, `pnpm install`), never by hand.
