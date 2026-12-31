### Wave A (batch minor/patch)

You are given the entries to install: `name`, `current`, `latest`, `is_pinned`. Discover nothing yourself. With none, go straight to the quality gate.

1. Install them in one `pnpm -C apps/web add <pkg>@<spec> ...`, plus one `pnpm add -w ...` for those the root `package.json` declares. The spec is `<latest>` when `is_pinned`, else `^<latest>`. When `msw` is among them, regenerate its worker file as `.claude/skills/update-deps/SKILL.md` `## Package layout` says.
<!-- gaia:maintainer-only:start -->
   An entry carrying `"workspace": ".gaia/cli"` follows the same section.
<!-- gaia:maintainer-only:end -->
2. Run `pnpm ls 2>&1` and look for peer-dependency errors. On one, try one targeted fix in `overrides:` in `pnpm-workspace.yaml` (such as `parent>child`), then `pnpm dedupe`. Still failing, or that `pnpm dedupe` failed: remove the override you tried, put those packages back to their earlier version, run `pnpm dedupe` again, and log them as **skipped** with the reason. Only a failed install or `pnpm dedupe` in this put-back stops the batch.
3. Run the quality gate in `override-audit.md`, unless the install in step 1, or an install or `pnpm dedupe` in step 2's put-back, failed: then go straight to item 1. If the gate fails:
   1. When you installed a batch, revert all of it, run no further gate, and return the failure. Each key Phase 0 removed is now **retained (quality gate failed)**, or **retained (batch install failed)** when an install or `pnpm dedupe` failed: the orchestrating session's revert puts them back.
   2. When you installed nothing and Phase 0 removed keys, restore every one of them, run `pnpm dedupe` and run the gate once more. Each of those keys is now **retained (quality gate failed)**. If the gate still fails, its result is `fails with every override back`, never `red before this run`: the dedupe may have moved the lockfile.
   3. When you installed nothing and Phase 0 removed no key, the result is `fails after the override audit` if Phase 0 ran `pnpm dedupe`, else `red before this run`.

### Return value

- each override **removed** or **retained**, with the reason
- each package updated or skipped
- each entry marked as a security chain-head bump: landed, skipped or reverted
- the quality gate's result, or the failed install or `pnpm dedupe` that stopped the batch
- the override audit's `Not run` note, when it gave one
