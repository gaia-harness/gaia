---
type: concept
title: Release Workflow
status: active
created: 2026-04-22
updated: 2026-12-30
tags: [release, claude, maintainer, versioning]
---

# Release Workflow

How GAIA cuts a public release. Two surfaces (the template repo (`gaia-harness/gaia`) and the bootstrapper (`gaia-harness/create-gaia`)) ship in version lockstep: each GAIA release also releases `create-gaia` at the same version.

> [!note] Audience
> Maintainer-only. This page is excluded from adopter distribution by `.gaia/release-exclude`. Adopter-facing background on what each release contains and how `/update-gaia` consumes it lives in [[Update Workflow]].

## Primitives

| File                                     | Role                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `.gaia/VERSION`                          | Plain `X.Y.Z`. Single source of truth for the installed version. Survives `/gaia-init`.                       |
| `.gaia/manifest.json`                    | Maps GAIA-shipped files to a class (`owned` / `shared` / `wiki-owned`). Consumed by [[Update Workflow]]. |
| `.gaia/release-exclude`                  | Tar-exclude format. Paths listed here are stripped from the release tarball.                                  |
| `gaia-maintainer release manifest` (CLI) | Maintainer-only. Walks `git ls-files` + classifier globs; writes `.gaia/manifest.json` only once every newly-shipping file has an explicit ship-or-withhold answer, or when the caller passes `--allow-undecided`. |
| `CHANGELOG.md`                           | Keep-a-Changelog format. `## [Unreleased]` at top; `/gaia-release` graduates it to a versioned section.       |
| `.github/workflows/release.yml`          | Tag-triggered (`v*.*.*`). Builds scrubbed tarball, creates GitHub Release with a body taken from the CHANGELOG. A manual dispatch against an existing tag is a dry run that publishes nothing. |

## Versioning

GAIA numbers releases `X.Y.Z` but does not follow Semantic Versioning strictly: any release can carry features, and a breaking change can ship without a major version. Its CHANGELOG entry says what the adopter has to do. The maintainer picks the bump.

## Cutting a release

Run `/gaia-release` on a clean `main`; `.claude/skills/gaia-release/SKILL.md` owns the steps. The parts that need explaining:

- Verify `wiki/.state.json` is current: either `last_evaluated_sha == HEAD`, or the only drift commits are wiki-sync squash artifacts (subjects starting with `wiki:`). Substantive non-wiki drift STOPs the release; the wiki is stale and would ship out-of-date adopter docs. Maintainer runs `/gaia-wiki` first (sync, consolidate, and lint, landing through its own PR). The `wiki:`-prefix bypass exists because PR squash-merging always rewrites the SHA, so the standard flow (`/gaia-wiki` → merge → `/gaia-release`) leaves the state pointer one squash-commit behind even when content is current; without the bypass the gate is unsatisfiable. When a squash orphans `last_evaluated_sha` outright (`reachable:false`), `gaia wiki state` reports a hardcoded `commits_ahead:0`, a silent zero that would hide the un-evaluated window. Preflight catches this: it reads `drift_count` from `gaia wiki state`, counted from the orphaned recorded SHA while its commit object is still present, otherwise from `suggested_base` (the recovery baseline), and excluding wiki bookkeeping commits, so an orphaned state still blocks on substantive drift instead of green-lighting on the zero. See [[Wiki Sync]].
- Bump the root `package.json`, `apps/web/package.json` (its `version` must equal the root's: `env.server.ts` reads it through `npm_package_version`, and a bats case fails on drift), and `.gaia/VERSION`.
- Auto-draft a CHANGELOG block from `git log` since last release and present it for review; it is an aid, so fold anything the hand-written `## [Unreleased]` block is missing into that block by hand. Then graduate `## [Unreleased]` in place to `## [X.Y.Z] - YYYY-MM-DD` (no `v` prefix; `release.yml` extracts the section by the bare version), seeding a new empty `## [Unreleased]` above it. The hand-written entries are the released block; the drafted one is never written to the file, and an empty `## [Unreleased]` is refused rather than dated. The graduator also keeps the Keep-a-Changelog reference-link block current: it repoints the `[Unreleased]` compare link at the new version and inserts a `[X.Y.Z]` release-tag definition, deriving the repo base URL from the existing `[Unreleased]` link.
- Regenerate `.gaia/manifest.json` via `gaia-maintainer release manifest --allow-undecided`. The release path takes the escape hatch deliberately: a release cut from a tree containing a new file must not start failing.
- Commit on the release branch: `chore(release): vX.Y.Z`. The pre-commit dance sets `wiki/.state.json`'s `last_evaluated_sha` to the pre-amend commit's SHA, then amends the release commit to include it (a commit cannot contain its own hash).
- Push branch, open PR via `gh`. The release PR is subject to the same CI gate and pre-merge audit as any other PR; see [[PR Merge Workflow]]. `.gaia/scripts/verify-required-checks.sh` (`REQUIRED_CONTEXTS`) lists the required contexts. `.gaia/scripts/verify-main-green.sh` gates the release at preflight, before the merge, and before the tag: it refuses while an open `ci-red-main` issue exists or the push-to-main run of `GAIA: Audit CI Tests` on the commit is not `success`, because a pull request runs only the bats suites its change can affect and the full run on main is the backstop. The tag step runs it with `--sha` on the squash commit and waits for that commit's own run. There is no bypass. A release PR whose whole change is bookkeeping (version strings, the CHANGELOG graduation, the wiki state pointer, the regenerated manifest), cut from main's green head, takes the release fast path: each required job that uses `.github/actions/gaia-release-fast-path` runs `release manifest --check` in place of its suite (`Shellcheck (tracked *.sh + *.bats)` still lints the whole tree), the label resolver prints no label, and the out-of-scope bypass clears the merge. `.gaia/scripts/release-bookkeeping-check.sh` is the one predicate behind all three, and any change it does not accept runs every gate. The squash commit's own push run takes the same fast path, so the tag step's wait is short. `gh pr merge --squash --auto --match-head-commit <HEAD>` is the normal path: the repository allows squash merges only, base-branch protection rejects a merge without `--auto`, `--auto` lets GitHub complete the merge once checks pass, and the merge hook denies an `--auto` that does not name the head it may merge ([[PR Merge Workflow]]).
- Once the PR shows `MERGED`, pull `main`, tag the release PR's squash commit (`v<NEW_VERSION>`), push the tag. `/gaia-release` pushes the branch and the tag without asking. `commit-and-tag --tag` refuses (`REFUSED:`) a tag whose major is below the highest existing `vX.Y.Z` release tag's major, read from local tags and origin's, because a 1.x `/update-gaia` resolves the newest-created release.
- Lockstep `create-gaia` and the website. The website update includes setting `softwareVersion` in the site's structured data, invoking the `release-notes` skill to generate the public changelog entry (`<version>.ts`) for the site, and overwriting the GitHub release body with adopter-facing notes rendered from that file via `render-release-md.mjs` (so the GitHub release and the website changelog stay in sync).
- Lockstep the docs site (`../docs` sibling checkout): update the sidebar version constant and commit directly to `main`.

The tag push triggers [`release.yml`](../../.github/workflows/release.yml), which produces the scrubbed tarball. Its build job runs with a read-only token and hands the tarball, its sha256 and the release body to a publish job, the only one holding `contents: write`, which runs `gh release create` on a tag push only.

To prove a runner-image change before the next tag, run the workflow by hand against an existing tag: `gh workflow run release.yml -f tag=vX.Y.Z`. That dry run checks out the tag, runs every build-job gate through the composed release body, and publishes nothing. It exercises the runner image and the workflow's own steps against the tag's tree, so toolchain pins committed after the tag (`.node-version`, the `gaia-setup-node` action) are first exercised by the next real tag. GitHub honors a dispatch only for a workflow whose copy on `main` declares the trigger.

> [!note] Abbreviated SHAs are resolved before range queries
> `gaia wiki state --json` reports `state_sha` and `suggested_base` in short form. A caller that feeds either into a git range query (`<sha>..HEAD`) resolves it to a full SHA first via `git rev-parse --verify`; the `release preflight` subcommand does this before its wiki-sync drift scan, for both the reachable `state_sha` range and the orphaned-recovery `suggested_base` range. Skipping the resolution makes the range query fail or silently return the wrong set on repos where the short SHA is ambiguous.

## Tarball scrubbing

`release.yml` builds the tarball in five phases:

1. **Stage**: drive the file set from `git ls-files` (not a raw `tar .`) and subtract `.gaia/release-exclude` patterns. `git ls-files` already ignores anything in `.gitignore` (no `.DS_Store`, `node_modules`, build output, `.idea/`); `.gaia/release-exclude` strips the tracked-but-maintainer-only content. The staging filter compiles `.gaia/release-exclude` into the anchored regexes it feeds to `grep -vE -f` by invoking `gaia-maintainer release exclude-regex`, the single compiler every release surface calls. `rsync` materializes the include list into `/tmp/gaia-vX.Y.Z/`. `.gaia/scripts/assert-no-release-leak.sh` then re-scans the materialized tree against the same exclude regex and fails closed: a leak exits 1, a scan that could not complete (an unreadable directory, a dead enumeration) exits 2, and either halts the release rather than shipping an unverified tree.
2. **Bundle-time scrub**: `gaia-maintainer release scrub /tmp/gaia-vX.Y.Z` applies the transforms in `.gaia/release-scrub.yml`: marker-delimited section strips, JSON key strips, removal of the maintainer-only CLI member from the shipped pnpm workspace file and lockfile, and a leak-check pass. Build fails closed on any leak or on a pnpm pair it cannot strip consistently. See [[Bundle-time Scrub]] for rationale.
3. **Runtime-deps verification**: `gaia-maintainer release runtime-deps --staging /tmp/gaia-vX.Y.Z` walks shipped shell scripts and verifies every explicit path constant resolves on an adopter's machine ([[Bundle-time Scrub]] lists what counts). Catches runtime references the scrub's `excluded-refs` check misses, such as a path behind a `$VAR/` prefix.
4. **Distribution test gate**: `bash .gaia/tests/distribution/run-all.sh` runs Layers 0+1 against an independently-staged tree (`build-staging.sh` re-runs the same `git ls-files` + scrub + runtime-deps phases above). Layer 0 confirms an adopter scaffold typechecks, lints, tests, and builds; Layer 1 confirms the bootstrap path survives in a PATH-stripped subshell. If any scenario fails the release halts; the tarball is never built and `gh release create` never runs, so a broken release cannot publish. When the scrub or this gate fails on a pushed tag, nothing is published: delete the tag locally and on the remote. When nothing has to change, tag again by `/gaia-release` Step 11, from its first block. When a fix has to merge, cut a new release that contains it: Step 11 tags only the release pull request's squash commit, so re-tagging cannot pick up the fix.
5. **Tar**: `tar -czf gaia-bundle-vX.Y.Z.tar.gz -C /tmp gaia-vX.Y.Z`, plus `gaia-bundle-vX.Y.Z.tar.gz.sha256` (`shasum -a 256`). The asset is `gaia-bundle-<tag>.tar.gz`, not `gaia-<tag>.tar.gz`, deliberately: v1.6.1's `/update-gaia` downloads with `--pattern "gaia-${tag}.tar.gz"`, and the 2.x manifest is keyed on paths under the moved app folder a 1.6.1 merge would read as deletions of the adopter's app. Under the new name that download fails at its fetch step, before any write. The release body is the version's CHANGELOG section as extracted, or a short link to `CHANGELOG.md` when that section is too long for a release page; the workflow's `Extract CHANGELOG section` step owns the limit. `.gaia/tests/lib/release-asset-name.bats` pins the asset name against `release.yml` and the `/update-gaia` download step (SKILL.md Step 3c). The same release-exclude list drives `gaia-maintainer release manifest`, so the manifest never references files an adopter cannot have. What the list withholds, and why, is covered in the next section.

Staleness gates in `.github/workflows/release.yml` run ahead of the tarball build so a stale committed artifact cannot ship silently; among them, a binary rebuild-freshness check byte-compares the committed `.gaia/cli/gaia`/`gaia-maintainer` against a fresh bundle from source. Any gate failing halts the release before the tarball builds.

### Bundle-time enforcement

Marker-delimited maintainer-only blocks let the source repo carry content useful to maintainers (entity pages, internal cross-references, audit-decision rationale) without leaking into adopter scaffolds. Wrap a block in `<!-- gaia:maintainer-only:start -->` / `<!-- gaia:maintainer-only:end -->`; `gaia-maintainer release scrub` strips the block before tar.

New leak patterns become explicit `.gaia/release-scrub.yml` entries: visible, reviewable, deterministic.

## Distribution Boundary

GAIA is a template repository that also carries its own maintainers' tooling: release machinery, test and audit harnesses, CI that gates only GAIA's own pull requests, dev-tool configs, and project governance. None of that has a counterpart on an adopter's clone, so the release withholds it, and the source tree carries it on purpose.

`.gaia/release-exclude` is the single authoritative list of what is withheld. Its numbered categories each carry their rationale beside the paths they cover, and this page does not restate them. Everything git tracks that no line there masks ships in the adopter tarball and is classified in `.gaia/manifest.json`. An audit that flags a withheld path as "missing from manifest" should read that path's category in `.gaia/release-exclude` first: the absence is intentional, not a bug.

GAIA's root `LICENSE` is withheld with the rest of its governance, so a generated project's root stays free for the adopter's own license. GAIA's license notice ships instead as `.gaia/LICENSE`: the MIT License, prefaced by a scope statement that it covers every file GAIA provides, wherever that file sits in the project.

### Adopter-owned sentinels

These ARE distributed but excluded from `.gaia/manifest.json` by the classifier (not by `.gaia/release-exclude`) because adopters take ownership at first install and `/update-gaia` must never touch them:

- `.gaia/VERSION`, `.gaia/manifest.json`: bumped only by `/update-gaia`.
- `.gaia/packages.json`: the package registry; an adopter adds a package by editing it.
- `.gaia/finding-classes.json`: the project's own finding classes and oracle prefixes, shipped empty.
- `pnpm-lock.yaml`, `wiki/.state.json`: the project's resolved dependencies and its position in its own history. A new project starts from the shipped copies, and an update changes the lockfile only by running pnpm.
- `<package>/.claude/settings.json` (`apps/web/.claude/settings.json`): generated by `gaia packages sync-settings`, shipped so a scaffold starts drift-clean, and regenerated after every `/update-gaia` merge instead of merged. Any `.claude/settings.json` below the root is matched by the classifier's generated-settings rule.
- `<package>/.claude/skills/gaia-usage/`: the copy of the root's usage mod that the same command makes, shipped and regenerated in the same way.

The classifier is in `.gaia/cli/src/release/manifest.ts`, `ADOPTER_OWNED_SENTINELS` constant.

### Scaffold-only files

`.claude/skills/gaia-init/SKILL.md` ships but is not in the manifest (`SCAFFOLD_ONLY_PATHS` in `.gaia/cli/src/wiki/dead-paths.ts`). `/gaia-init` deletes itself when it finishes, and a manifest entry would make the next `/update-gaia` add it to a project that is already initialized.

## create-gaia bootstrapper

Separate repo, separate npm package (`create-gaia`). Zero runtime deps. When an adopter runs `npx create-gaia@latest my-app`:

1. Unless `--no-install`, installs pnpm when it is missing, before writing anything: `corepack disable pnpm` if corepack is present, then `npm install -g pnpm@latest`.
2. Resolves the target version (flag, or latest GitHub release).
3. Downloads the release tarball from `github.com/gaia-harness/gaia/releases/download/vX.Y.Z/`: `gaia-bundle-vX.Y.Z.tar.gz` for 2.x and later, `gaia-vX.Y.Z.tar.gz` for a 1.x version.
4. Extracts into `my-app/`.
5. `git init` + initial commit (unless `--no-git`).
6. `pnpm install`, unless `--no-install`. pnpm switches itself to the version `packageManager` in `package.json` pins.
7. Launches Claude Code on `/gaia-init`; with `--no-claude`, or when `claude` is not on `PATH`, prints a welcome pointing at `/gaia-init` instead.

The CLI is deliberately thin; heavy lifting happens inside Claude Code, where `/setup-gaia` installs the plugins. It runs as the continuation of `/gaia-init`, which handles i18n and the branding strip. See the `create-gaia` repo for the implementation.

## Distribution boundary vs. source tree presence

A file's presence in the GAIA source tree (`gaia/.claude/skills/`, etc.) does **not** mean it ships to end users. The release pipeline filters via `.gaia/release-exclude` (and related classifiers). Maintainer-only tools live in the source tree intentionally and are excluded at release time.

**How to apply:** Before recommending or executing the removal of any file from `gaia/`, check `.gaia/release-exclude` and the release pipeline first. If the file is already excluded from distribution, leave it alone; the boundary is working. Only act when the file is actually leaking through to end users.

**Note:** `gaia/.claude/skills/gaia-release/SKILL.md` is a working maintainer tool already excluded from distribution by `.gaia/release-exclude`, so its presence in the source tree is not grounds for deletion.

## See also

- [[Update Workflow]]: how adopters pull later releases into an initialized project without clobbering drift.
- [[PR Merge Workflow]]: the audit and `--auto` merge pattern the release PR follows like any other.
- [[Quality Gate]]: must pass before `/gaia-release` will let you tag.
- [[Wiki Sync]]: drift gate in `release preflight`; release is blocked until `wiki/.state.json` matches HEAD.
- [[Bundle-time Scrub]]: rationale for the scrub transforms, the leak checks, and runtime-deps; what the system catches, what it does not.
- [[Git Workflow]]: destructive-on-main hook that `/gaia-release` coexists with.
- [[Worktrees]]: the per-tree state model behind `.claude/worktrees/`, generated at runtime and excluded from the release tarball.
