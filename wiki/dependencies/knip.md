---
type: dependency
status: active
package: knip
role: dead-code-detection
created: 2026-05-04
updated: 2026-12-10
tags: [dependency, quality]
---

# knip

Reports unused files, exports, types, and dependencies across the codebase. Devtime-only.

## Conventions

- Config: `apps/web/knip.config.ts`
- Run: `pnpm knip` (manual) or `pnpm knip --reporter json` (machine-readable, used by the audit's oracle script)
- Blocks merge: the Tests workflow runs `pnpm knip` after lint on every pull request that changes app code, and any finding fails the check. A pull request is the finished state, so the in-progress noise concern below doesn't apply.
- Runs pre-merge too, as one of the specialist audit's advisory oracles ([[Audit Driver#Routes]]) alongside `react-doctor`; its findings are advisory there and sort into the buckets below.
- Not part of the [[Quality Gate]] (pre-commit): in-progress work routinely flags exports that haven't been wired up yet, which drowns the signal.
- Runs before each push instead: the pre-push hook ([[Pre-commit Hooks#The pre-push hook]]) runs it when the pushed branch changes `apps/web/`, so a finding the merge base does not already have fails the push before CI spends a run on it. `gaia audit run` makes the same check on each of its fixes before committing it ([[Audit Driver#The checks after a fix]]).
<!-- gaia:maintainer-only:start -->
- The CLI has its own config, `.gaia/cli/knip.config.ts`, run by `pnpm -C .gaia/cli knip`, before a push that changes `.gaia/cli/`, and as a blocking step in the `GAIA: CLI Tests` workflow.
<!-- gaia:maintainer-only:end -->

## Template-aware config

GAIA ships as a template, so `apps/web/app/` carries components, hooks, utilities, services, and types that the template itself does not consume yet. `apps/web/knip.config.ts` lists those folders as `entry` globs, alongside the test and tooling roots, so a fresh project does not open with a wall of unused-export findings for scaffolding it has not reached. The cost is a blind spot: knip never reports an unused export from an entry file, including one your app used and then dropped. Once your app consumes a folder, remove its glob from `entry` so knip reports that folder's dead exports again. Deps knip cannot trace from code, the stylelint presets and the CSS-only Tailwind packages, are listed in `ignoreDependencies`.

## When to run

- After a refactor that removes or restructures modules
- After deleting a feature, route, page, or component
- After removing or replacing a dependency
- Before opening a release-candidate PR

## Acting on output

Output falls into three buckets:

1. **Real dead code**: unused file/export/type with no callers. Delete.
2. **Unconsumed template surface**: exported on purpose though nothing in this repo imports it yet. Cover it with an `entry` glob in `apps/web/knip.config.ts`, as narrow as the case allows, and remove the glob once the app consumes it.
3. **Implicit dependency**: package used via config plugin, CSS, or runtime resolution that knip can't trace. Add to `ignoreDependencies` in `apps/web/knip.config.ts`.

See [[Quality Gate]].
