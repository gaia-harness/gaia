---
paths:
  - '.claude/hooks/**/*.sh'
  - '.claude/settings.json'
---

# Hook Registration

Adding a `.sh` under `.claude/hooks/**` or a hook registration in `.claude/settings.json` carries obligations no diff line shows. Whole-set checkers enforce them in CI, outside the Quality Gate, so run each one that applies before opening the pull request. Rationale: `.claude/rules/file-placement.md` for hook state paths, [[Claude Hooks]] for jq and rooting.

- **Hook state paths.** A hook reaches `.gaia/local` only by joining a root from `main-root-lib.sh` (or a caller-supplied root, in a lib under `.claude/hooks/lib/`), never by a bare literal: `bash .gaia/scripts/check-hook-scope-manifest.sh`.
- **jq availability.** A `PreToolUse` hook that parses its payload with `jq` needs the jq-availability arm from `.claude/hooks/lib/jq-availability.sh`: `bash .gaia/scripts/lint-hook-jq-availability.sh`.
- **Rooting.** Every `.claude/settings.json` command names its script as `"$(git rev-parse --show-toplevel 2>/dev/null || printf %s "${CLAUDE_PROJECT_DIR:-.}")/.claude/hooks/<name>.sh"`, with no leading interpreter word: `bash .gaia/scripts/check-hook-command-rooting.sh .`. It does not read `.claude/settings.local.json`; hold local registrations to the same form by hand.
