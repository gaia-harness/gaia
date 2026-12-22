### Wave A (batch minor/patch)

You are given the entries to install: `name`, `current`, `latest`, `is_pinned`. Discover nothing yourself. With none, go straight to the quality gate.

1. Install them in one `pnpm -C apps/web add <pkg>@<spec> ...`, plus one `pnpm add -w ...` for those the root `package.json` declares. The spec is `<latest>` when `is_pinned`, else `^<latest>`. When `msw` is among them, regenerate its worker file as `.claude/skills/update-deps/SKILL.md` `## Package layout` says.
<!-- gaia:maintainer-only:start -->
   An entry carrying `"workspace": ".gaia/cli"` follows the same section.
<!-- gaia:maintainer-only:end -->
2. Run `pnpm ls 2>&1` and look for peer-dependency errors. On one, try one targeted fix in `overrides:` in `pnpm-workspace.yaml` (such as `parent>child`), then `pnpm dedupe`. Still failing: put those packages back to their earlier version and log them as **skipped** with the reason.
3. Run the quality gate in `override-audit.md`. If it fails, revert the whole batch.

### Return value

- each override **removed** or **retained**, with the reason
- each package updated or skipped
- each entry marked as a security chain-head bump: landed, skipped or reverted
- the quality gate's result
