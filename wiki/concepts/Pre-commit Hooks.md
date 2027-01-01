---
type: concept
status: active
created: 2026-04-20
updated: 2027-01-01
tags: [concept, ci, quality]
---

# Pre-commit Hooks

GAIA runs ESLint, Prettier, Stylelint, and Vitest on staged files before every commit through a native git hook that calls [[lint-staged]]. The Vitest step launches headless Chromium for stories and hook tests, so `pnpm install:browsers` is a prerequisite ([[Testing]]).

## The hook

The hook is `.githooks/pre-commit`: executable, POSIX `sh`. Git runs it directly through `core.hooksPath`. The hook arms `set -e` itself and puts the workspace `node_modules/.bin` on `PATH`, so it does not depend on the invoking shell.

`pnpm install` runs the root `prepare` script, which sets `core.hooksPath` to `.githooks` in the clone's local git config. `prepare` does nothing when `CI` is set or when the package directory has no `.git` of its own (a Docker build, an extracted tarball, or a GAIA directory nested inside another repository, whose config it leaves alone).

Any non-empty `CI`, including `CI=false` or `CI=0`, skips hook setup. A shell that exports `CI=false` gets no hook until it runs `git config core.hooksPath .githooks`.

## What it runs

The hook decides which package a staged path belongs to from the registry and descriptors in [[Package Descriptor]], and refuses to commit when that registry cannot be read. A package is affected when a staged path matches its `preCommitSource` globs, or sits anywhere in it when that list is empty. For each affected package it runs typecheck, lint-staged, and `test:lint-staged`, each only if the package defines it, so a library with just `typecheck` does not fail on a missing script. It also guards generated settings drift, retired root frontend paths, and duplicate react-doctor configs, and refuses a commit that would hold a duplicated value set, before those steps ([[Duplicate Value Set Check#The commit hook]]). The hook file is the source of truth for the arms.

## What the audit already checked

`gaia audit run` commits its fixes through this hook. For such a commit the hook skips a package's typecheck or its `test:lint-staged` when the audit just passed that check itself, and prints a line saying so. Everything else always runs.

- **The skip rests on proof, never on a flag or an environment variable.** Just before its commit, the audit writes the git tree it is about to commit and the checks that passed on it to a file in its protected folder, which Claude's own tools cannot write, and removes it after. The hook works out the tree being committed and skips a check only when the file names both. One changed byte is another tree, so every check runs.
- **A comment-only or docs-only change since the checks passed keeps the proof**, because it cannot change their answer.
- **A check the audit cannot prove it covered runs in the hook.** The audit runs the root `typecheck` script and, unless it leaves the suite to CI ([[Quality Gate#The audit's tiers]]), the root `test:ci`, so they must still run in every workspace member as GAIA ships them, and the package's `test:ci` and `test:lint-staged` must be plain `vitest --run` commands with none but the usual flags. `.gaia/scripts/audited-commit-check.sh` is the hook's side of this.

## Machine-local references

Before any gate step, `pre-commit` scans the lines the commit adds, and `.githooks/commit-msg` scans the message before commitlint. Both refuse a SPEC, FLOW or plan number, or a concrete path under `.notebook/` or `.gaia/local/`, since each names a document only one machine has; the refusal names the line and says to write out what the reference means. One detector, `.gaia/scripts/machine-local-ref-lib.sh`, serves both hooks, and its header owns the patterns, what it skips and what else runs it. Each hook reads the detector beside its own tree and refuses the commit when the detector cannot run. A merge, cherry-pick or revert being concluded is not scanned: its lines were already scanned when first committed. What the rule bans: `.claude/rules/working-doc-ids.md`.
<!-- gaia:maintainer-only:start -->

When a commit stages CLI source, the CLI package manifest or its lockfile, the hook rebuilds both CLI bundles and stages them. It refuses when CLI source has unstaged or untracked changes, and warns and continues when the CLI has no install. The rules live in `.gaia/scripts/cli-autobundle.sh`.
<!-- gaia:maintainer-only:end -->

## The pre-push hook

`.githooks/pre-push` runs on branch pushes only, through the same `core.hooksPath`. It hands the pushed commits to `.gaia/scripts/push-knip.sh`, which runs knip in `apps/web` when the pushed branch changes it, so an unused export the merge base does not already have fails the push rather than a CI run; the script's header owns what runs, what is skipped, and the exit codes. Knip stays out of the commit-time [[Quality Gate]] ([[knip]] says why), and CI's knip step remains the fail-safe. Tag pushes and ref deletions exit at once, and a push that mixes a tag with a branch verifies the branch. `git push --no-verify` is the only bypass.
<!-- gaia:maintainer-only:start -->

In GAIA's own repository the hook hands the commits to the verification runner's `push` mode (`.gaia/tests/verify-harness.sh`) instead, which runs the distribution checks and then `push-knip.sh`; the runner's header names them. The distribution checks verify the pushed commit, not the working tree: a pushed sha that is not the clean HEAD is checked out in a temporary detached worktree. A distribution-check failure that also fails on the merge base with `origin/main` prints as pre-existing and lets the push through. A missing tool fails open with a warning, leaving CI as the remaining check.

A branch or worktree cut before the hook landed has no pre-push hook until it merges main, because the relative `core.hooksPath=.githooks` reads the checkout's own `.githooks/`.

<!-- gaia:maintainer-only:end -->

## Repairing a clone

A clone whose hook does not run reports nothing. Check `git config --get core.hooksPath`: it must print `.githooks`. If it does not, run `pnpm install` or `git config core.hooksPath .githooks`.

See [[Quality Gate]], [[Vitest]].
