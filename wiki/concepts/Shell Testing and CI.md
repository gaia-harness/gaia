---
type: concept
title: Shell Testing and CI
status: active
created: 2026-10-27
updated: 2026-12-31
tags: [concept, testing, shell, ci]
---

# Shell Testing and CI

GAIA gives a project two things for the shell it writes: a shell checklist in the pre-merge audit and a bats stack for tests. No workflow GAIA ships lints shell or runs `tests/shell/`.

## What GAIA gives an adopter for shell

- **The shell checklist.** The pre-merge audit's review ([[Audit Driver]]) applies `.gaia/audit/checklists/shell.md` whenever the reviewed range touches a path its `globs:` name: the shell you author, bats suites, Claude hooks, git hooks and `.claude/settings.json`, the file that registers the hooks.
- **The bats stack.** `pnpm test:shell` runs suites under `tests/shell/` with the pinned npm `bats` package.

## Running bats

```bash
pnpm test:shell
```

With no arguments the runner runs `tests/shell/`; with arguments it passes them to bats, so a single file runs while you iterate. It refuses to run, with one line naming the bash version it found, when the first `bash` on `PATH` is older than 4. `.claude/doctrine/testing-shell.md` owns the steps for putting bash 5 first on `PATH`, plus the suite layout and fixture conventions.

## Assertions that can fail

A bare `[[ ]]` or arithmetic test inside a bats test passes silently on some bash versions even when false, so write assertions that fail loudly. `.claude/rules/bats-assertions.md` owns the pattern.

## Running shell checks in CI

A project that wants them adds a workflow of its own that calls `pnpm test:shell`, or shellcheck. A new file under `.github/workflows/` stays the project's across updates; a job added to `tests.yml`, a shared file, is merged with GAIA's changes on each one. The runner's image decides the shellcheck version, so pin the release and its digest.

<!-- gaia:maintainer-only:start -->
GAIA maintainers: `.github/workflows/shell-lint.yml` lints this repository's own shell through `.gaia/tests/shell-lint.sh`.
<!-- gaia:maintainer-only:end -->

## Keeping suites fast

- Build fixtures in `$BATS_TEST_TMPDIR`, which bats cleans up after each test.
- Keep one suite per script, so a change runs one small file.
- Avoid network calls; stub the command instead.
- Run a single file while iterating, and the whole directory before you push.
- When a suite that runs in CI grows slow, shard by file across jobs so each job runs a slice of the suite files.

## Audit scope

Shell files are in the `audited` class of `.gaia/audit/path-classes.json`, so a shell change is in audit scope and never takes the light route, except a shell file GAIA ships on a branch that applies a GAIA release (`releaseSkip`) ([[Code Audit Team#Labels]]).

## Pairs with

- [[Code Audit Team]]
- [[Customizing GAIA]]
- [[Audit Driver]]
- [[Update Workflow]]
