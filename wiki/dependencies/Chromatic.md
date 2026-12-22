---
type: dependency
status: active
package: chromatic
role: visual-regression
created: 2026-04-20
updated: 2026-12-22
tags: [dependency, testing, visual]
---

# Chromatic

Visual regression service that consumes Storybook stories. Runs in CI via `.github/workflows/chromatic.yml`.

- `pnpm chromatic`: uploads stories from a local run (flags in `apps/web/package.json`); CI uses `chromaui/action` with the inputs in `chromatic.yml`
- `CHROMATIC_PROJECT_TOKEN`: env var on CI

## Modes: one snapshot per theme

`parameters.chromatic.modes` in `apps/web/.storybook/preview.ts` takes the modes `apps/web/.storybook/modes.ts` defines: `light` and `dark`, both at a 1280px viewport. Chromatic renders the story once per mode, so a story's `play` runs unchanged in each, and the dark mode's `theme` global puts `dark` on `<html>` through the Chromatic decorator (see [[Storybook Stories]]). A `.test()` is a behavior check and adds no snapshot; [[Stories as Tests]] owns the doctrine.

Each mode is its own snapshot with its own baseline, so every snapshotted story costs two snapshots against the Chromatic quota, one per theme. `disableSnapshot: true` removes a story from both.

A story changes a mode by its key, because Storybook merges parameters object by object:

- `chromatic: {modes: {dark: {disable: true}}}` snapshots light only.
- `chromatic: {modes: {dark: {viewport: 375}, light: {viewport: 375}}}` snapshots both themes at another width.

Chromatic rejects the legacy `chromatic.viewports` parameter alongside modes, so a width goes on the mode, never in `viewports`.

## CI gating

The `.github/workflows/chromatic.yml` workflow triggers on a push to `main` and on pull requests, and skips a draft: marking a pull request ready for review runs it. Chromatic bills each story TurboSnap skips at a fifth of a captured snapshot, so every build costs a share of the whole story count, and the number of builds drives spend. Within a run it does not always run Chromatic:

- A commit whose subject matches `chore(deps):` or `chore(deps-dev):` short-circuits only when its changed-path set is also confined to a dependency manifest (the pushed range on the default branch, the whole branch against the default branch otherwise): dep-bump PRs run the quality gate locally before pushing, but that pre-verification covers the manifest bump only.
- A `paths-filter` allowlists Storybook-affecting paths; see the `code:` filter block in `.github/workflows/chromatic.yml` for the current list. Pushes touching nothing on the list report the required check green without running Chromatic.

## TurboSnap and dependency changes

TurboSnap (`onlyChanged`, on by default since Chromatic 19) re-tests only the stories whose import graph a change reaches. When a commit touches `apps/web/package.json` or `pnpm-lock.yaml`, TurboSnap pairs `apps/web/package.json` with the root `pnpm-lock.yaml`, reads the `apps/web` importer's resolved dependencies at HEAD and at the baseline, and re-tests only the stories that import a package whose version changed.

pnpm writes `pnpm-lock.yaml` as two YAML documents. Only a Chromatic CLI at 18.10.0 or later parses that, so the `chromaui/action` pin in `.github/workflows/chromatic.yml` must stay at or above it. On an older CLI the build log prints `Could not retrieve dependency changes from lockfiles; checking package.json`, and any edit to `package.json`, a script change included, disables TurboSnap for a full build. That line in a build log means the lockfile trace failed.

The trace fails as a whole when any changed `package.json` cannot be resolved. TurboSnap pairs each changed manifest with a lockfile beside it, else with the root one, so a manifest the root `pnpm-lock.yaml` has no importer for breaks it. `untraced: '.gaia/**'` keeps any manifest under the harness, which holds no story code, out of the pairing; untrace any other directory that holds such a manifest and no story code.

<!-- gaia:maintainer-only:start -->
In the GAIA source repo, `.gaia/` holds such manifests: the CLI's `package.json` and the update-gaia test fixtures. Neither ships, so on an adopter the untrace line is inert.
<!-- gaia:maintainer-only:end -->

Do not list `package.json` under `untraced` to suppress those full builds: it also hides the visual effect of a real dependency bump.

## Preview publishes no environment values

Before uploading, the workflow builds Storybook once with sentinel values standing in for every key `apps/web/app/env.server.ts`'s `schema` declares except `NODE_ENV` (which needs its real value for the build itself), then fails if any sentinel survives into `storybook-static/`. The published preview is a static Vite artifact with no build-time `define` substitution wired to it, and this step guards against a regression: a substitution re-added to any Storybook config or plugin that inlines an env value fails the build instead of silently shipping a secret or deployment value in the preview.

## Opt-out

Removing Chromatic means uninstalling `chromatic`, deleting its GitHub workflow, the `apps/web/.storybook/chromatic/` folder and `apps/web/.storybook/modes.ts`, dropping `parameters.chromatic` from `apps/web/.storybook/preview.ts`, the `chromatic` scripts from `package.json` and `apps/web/package.json`, the `chromatic/isChromatic` entry from `apps/web/vitest.config.ts`, and the `isChromatic` check from the moved decorators. First move the decorators and dark-mode handling in `apps/web/.storybook/chromatic/` into the preview, keeping `ToastDecorator` and the `theme` global the `storybook-dark` Vitest project sets. Ask Claude to walk through the steps.
