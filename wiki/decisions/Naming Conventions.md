---
type: decision
status: active
priority: 2
date: 2026-10-03
created: 2026-10-03
updated: 2027-01-03
tags: [decision, git, conventions]
---

# Decision: Naming Conventions

Commit subjects, PR titles, and branch names follow one convention, enforced as Enforcement below says. This page is where the convention is read; each file it points at owns the detail.

## Commits and PR titles

Conventional Commits 1.0.0: `type(scope)!: summary`, a lowercase imperative summary with no trailing period, and a header of at most 100 characters (aim for 72).

- **Types.** The permitted types live in `.gaia/conventional-commits.json`. `commitlint.config.mjs` reads that file.
- **Scope.** Optional, lowercase kebab, open vocabulary.
- **Breaking change.** `!` after the type or scope, plus a `BREAKING CHANGE:` footer.
- **Issue links.** `Closes #N` belongs in the PR body only, placed per `.claude/skills/gaia/references/work-lifecycle.md` `## 5. Commit and open the draft PR`. A squash merge concatenates commit bodies into the merge message, and GitHub closes issues from that message.
- **PR title.** The title becomes the squash subject on `main` with ` (#N)` appended, which is why the title is linted as that exact string. The suffix counts toward the 100: with a four-digit PR number a title has 92 characters, so a commit subject reused as the title can pass the commit-msg hook and still fail as a title.

## Type versus branch prefix

The type says what changed. The branch prefix says which workflow produced the branch. A `/gaia-debt` fix therefore commits with the type of what it changed, such as `fix:` or `refactor:`, on a `debt/` branch.

`legacyTypes` in `.gaia/conventional-commits.json` names types the GAIA CLI still reads in history and commitlint rejects for new commits.

## Branches

`<prefix>/<unit>[-<slug>]`, lowercase kebab, at most 64 bytes. The workflow prefixes and the `<type>/[<issue>-]<slug>` shape, which ad-hoc work mints too, are owned by the header of `.gaia/scripts/branch-name-lib.sh`.

## Worktree branches

The harness names a worktree branch `worktree-<name>` with each `/` in the name written as `+`. GAIA renames it to the canonical name right after creating the worktree, so the local branch, the remote branch, and the PR head match, and the post-merge cleanup deletes the renamed branch. The rename's commands are in `.claude/skills/gaia/references/isolation.md` under `## Worktree creation`; the deletion is `## 8. Cleanup` in `.claude/skills/gaia/references/work-lifecycle.md`.

## Enforcement

- `.githooks/commit-msg`: local, every commit; refuses a message that does not conform and names this page.
- `.claude/hooks/block-invalid-pr-title.sh`: local, before Claude opens or retitles a PR; runs the same commitlint on the title with its ` (#N)` suffix.
- `.gaia/scripts/branch-name-lib.sh validate <branch>`: the branch rules, callable by hand.

Nothing refuses a bad branch name, or a PR title set outside Claude, such as on github.com. GAIA ships no CI job for either: GitHub bills a private repository a full minute per run, for an advisory check.
<!-- gaia:maintainer-only:start -->
This repository keeps that job for itself: `.github/workflows/pr-conventions.yml` lints the PR title and validates the head branch. It is advisory, and it skips the title lint for Dependabot.
<!-- gaia:maintainer-only:end -->

## Repository merge settings

The convention assumes squash merges titled from the PR title.
<!-- gaia:maintainer-only:start -->
`gaia-harness/gaia` is configured squash-only, with the squash title taken from the PR title and the squash body from the commit messages.
<!-- gaia:maintainer-only:end -->

See [[Git Workflow]], [[PR Merge Workflow]], [[Pre-commit Hooks]], and [[Workflow Naming Convention]].
