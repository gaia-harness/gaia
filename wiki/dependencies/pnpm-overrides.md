---
type: dependency
status: active
package: pnpm
role: override-application
created: 2026-06-22
updated: 2026-12-24
tags: [dependency, pnpm, overrides, security, lockfile]
---

# pnpm-overrides

The `overrides:` map in `pnpm-workspace.yaml` pins transitive dependency versions, most often to enforce a **security floor**: hold a transitive at or above a patched version to clear a known advisory. A change to that map only takes effect once it reaches `pnpm-lock.yaml` as a top-level `overrides:` block.

## Applying a change

`pnpm install` and `pnpm dedupe` both apply a change that touches only the `overrides:` map: adding, changing or removing a key re-resolves what the key covers and rewrites the lockfile's `overrides:` block.

A frozen install applies nothing. `pnpm install` freezes the lockfile under `CI=true`, so a map the lockfile does not record fails there with `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`. Commit the lockfile the change produced.

GAIA's procedures run `pnpm dedupe`, which also collapses duplicates elsewhere in the tree.

## Verify a floor is applied

A floor is applied only when both hold:

1. The lockfile's top-level `overrides:` block lists every key from the `overrides:` map in `pnpm-workspace.yaml`.

   ```bash
   # the block must exist and match config
   grep -A20 '^overrides:' pnpm-lock.yaml
   ```

2. No version below the floor survives in the tree.

   ```bash
   pnpm why qs        # every path resolves to the pinned floor, no older copy
   ```

If the config declares a key the lockfile block omits, or `pnpm why` shows a version under the floor, the floor is unapplied: run `pnpm dedupe` and re-run the quality gate.

## Tradeoff

`pnpm dedupe` re-optimizes the entire tree, so applying one override can produce a wider lockfile diff than the single key warrants (it also removes transitives that deduplicate away). That broader diff is expected and correct.

## Override audit

The `update-deps` skill's override audit (Phase 0 and Phase 6) toggles each override key out, re-resolves, and tests whether removal regresses a peer dependency or adds an advisory finding. The audit re-resolves with `pnpm dedupe`, from its baseline capture on, so that a duplicate a first dedupe moves does not read as something a removed key caused. Before it finishes, the audit asserts the lockfile `overrides:` block matches config.

See [[pnpm]], [[pnpm-audit]].
