# 2.0.0 per-machine catch-up

`/setup-gaia` Phase 5 runs this for the `migrate-2-machine` feature: it clears what GAIA 1.x left on this machine.

## Detect

```bash
[ -e .gaia/cache ] && echo "LEFTOVER cache"
[ -e .gaia/local/handoff ] && echo "LEFTOVER handoff"
for ledger in .gaia/local/harden/declines.json .gaia/local/codify/declines.json; do
  [ -f "$ledger" ] && [ "$(jq -r '.version // empty' "$ledger" 2>/dev/null)" = 1 ] && echo "LEFTOVER ledger $ledger"
done
bash .gaia/scripts/notebook/move.sh check >/dev/null 2>&1; [ $? -eq 3 ] && echo "LEFTOVER notebook"
[ -d .claude/skills/react-doctor ] && echo "LEFTOVER react-doctor"
[ -e .serena ] && echo "LEFTOVER serena-folder"
command -v claude >/dev/null 2>&1 && claude mcp get serena >/dev/null 2>&1 && echo "LEFTOVER serena-server"
```

No line: record `not-applicable` and stop.

## Catch up

Say in one line that this machine is catching up to GAIA 2.0.0. Then take these in order, 2 to 5 only when `## Detect` printed their kind. Report a failed step and go on to the next.

1. **Dependencies.** `pnpm install`. When it stops with `ERR_PNPM_BAD_PM_VERSION`, tell the user to run `corepack disable pnpm`, then `npm install -g pnpm@latest`, then `/setup-gaia` again. Never bypass that check.
2. **Retired files** (`cache`, `handoff`, `ledger`). List the paths, then ask with `AskUserQuestion` (header `Old files`, `Delete the retired GAIA files listed above?`, `Delete them (Recommended)` / `Keep them`). On `Delete them`, from the repository root and spelled exactly so: `rm -rf .gaia/cache`, `rm -rf .gaia/local/handoff`, `rm -f <ledger path>`. For a ledger, say that each candidate declined in it comes up once more.
3. **Notebook.** `bash .gaia/scripts/notebook/move.sh run`, and show its report. It deletes nothing.
4. **React Doctor skill.** When `git ls-files .claude/skills/react-doctor` prints anything, say the migration owns it and skip. When `apps/web/.claude/skills/react-doctor` exists, delete the root copy: `rm <file>` for each file `find .claude/skills/react-doctor -type f` prints, then `find .claude/skills/react-doctor -depth -type d -empty -delete`. Otherwise `mkdir -p apps/web/.claude/skills && mv .claude/skills/react-doctor apps/web/.claude/skills/react-doctor`. Never `rm -rf` under `.claude/`.
5. **Serena** (`serena-server`, `serena-folder`). Ask (header `Serena`, `GAIA 2.0.0 removed Serena. Remove it from this machine?`, `Remove it (Recommended)` / `Keep it`). On `Remove it`: `claude mcp remove serena -s user`, where a not-found error is fine, then `rm -rf .serena`.
6. **Old variable names**, which 2.0.0 ignores without a warning:

   ```bash
   grep -nE 'GAIA_(LEDGER_LOCK_(TIMEOUT|STALE|POLL)_SECS|WIKI_FETCH_MIN_INTERVAL_MINUTES)\b' ~/.zshrc ~/.bashrc ~/.bash_profile ~/.profile ~/.zprofile .github/workflows/* 2>/dev/null
   ```

   Report each match with its new name: the three `_SECS` names end in `_SECONDS`, and the fourth is `GAIA_WIKI_FETCH_MINIMUM_INTERVAL_MINUTES`. Offer to edit a workflow. Leave shell profiles to the user, and ask them to check `apps/web/.env`, which you never open.
7. **claude-obsidian.** When `claude plugin list 2>/dev/null | grep -q claude-obsidian` passes, ask (`Do you use claude-obsidian outside GAIA?`, `No, uninstall it (Recommended)` / `Yes, keep it`). On `No`: `claude plugin uninstall claude-obsidian@agricidaniel-claude-obsidian --scope user`, for every project on this machine.
8. **Leftover files.** Follow `.claude/skills/gaia/references/work-lifecycle.md`, `### Leftover-file cleanup after an update merge`: list, ask once, delete on the yes.

## Record

`.gaia/cli/gaia setup record migrate-2-machine applied` once every step has run, declined answers included, or `.gaia/cli/gaia setup record migrate-2-machine not-applicable`. When a step failed, record nothing, so the next run retries.
