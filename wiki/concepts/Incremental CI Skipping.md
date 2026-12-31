---
type: concept
status: active
created: 2026-06-02
updated: 2026-12-26
tags: [concept, ci]
---

# Incremental CI Skipping

The expensive required checks skip their work when the **delta since that check
last passed green** touches no files relevant to it, even when earlier,
already-green commits in the same PR touched relevant files. A code commit that
passes followed by a prose-only commit (wiki, CHANGELOG, instruction files)
re-reviews an empty relevant delta and skips, instead of re-running the whole
suite on a tree it has already cleared.

## Scope

<!-- gaia:maintainer-only:start -->
`main`'s ruleset requires the checks `REQUIRED_CONTEXTS` names in
`.gaia/scripts/verify-required-checks.sh`, among them the `GAIA-Audit` status,
which the local audit posts.
<!-- gaia:maintainer-only:end -->
GAIA's expensive required checks are **job-level**: the required context equals
the job `name:`. A job that runs but gates its expensive steps off still
completes and posts a green check under that name, so a required-check rule
stays satisfied with no external check stamping. The suite itself runs in a
job matrix, one leg for Vitest and one for Playwright, so the two run at the same
time, and the job that carries the required name only reads its result: anything
but success from every leg fails it. A leg named `pinned` runs on the Node
`.node-version` pins.
<!-- gaia:maintainer-only:start -->
In GAIA's own repository a further Vitest leg covers the other end of the
supported Node range; the release scrub removes it from the shipped workflow.
<!-- gaia:maintainer-only:end -->

Incremental skipping applies to the expensive check, `Vitest and Playwright`
(`.github/workflows/tests.yml`). The audit is not a CI job: it runs locally
as `gaia audit run` ([[Audit Driver]]), which reviews the branch's range
from its merge base, or on a rerun only the changes since an earlier
reviewed head.

`Run Chromatic` is not gated on the delta since its last green run (TurboSnap
`onlyChanged` already skips unchanged snapshots). It skips its build and upload on
a manifest-only `chore(deps)` push and on a change set that matches none of its
`paths-filter` entries, still reporting the check green
(`.github/workflows/chromatic.yml`).

## Mechanism

The gated workflow does two things before its expensive steps:

1. **Resolve the last-green base.** `.github/audit/resolve-check-base.sh
   --pull-request <n> --head-commit <sha> --print commit "Vitest and Playwright"` reads the pull
   request's commits, newest first, and returns the most recent ancestor of
   HEAD, other than this run's own head commit, on which that check succeeded
   and recorded what it tested, in a run that came from this repository.
2. **Diff `<base>...HEAD` against a path allowlist.** The workflow lists the
   changed files in the un-passed delta and matches them (ERE) against the
   files that affect it. No match → gate the expensive steps off; the job still
   reports its required check green.

The record is a notice annotation titled `Tested commit` that the required job
writes when every leg tested the commit, or found nothing to test in the change
since their base. A run that skips the suite for another reason,
such as a dependency bump, is green and records nothing, so no later commit
rests on it.

When the suite does run, its lint step reuses the same base: it lints only the
JavaScript and TypeScript files under `apps/web/` that `<base>...HEAD` adds or
modifies, not the whole tree, because the commit hook or the [[Quality Gate]] already
linted what the branch changed and CI is the backstop. A change to a lint input (the ESLint
or Prettier config and what it imports from the app, the CSS under `app/styles/`,
`.editorconfig`, the app's `.prettierignore` or `.gitignore`, a tsconfig, a manifest or the lockfile) can turn an untouched
file red, so it lints everything instead, as does a change to the lint cache
wrapper.

When no such ancestor exists (the first run on a PR, or every prior run failed
or was cancelled, leaving no green signal), on a manual run, when GitHub's API
is unreachable or the lookup takes over 60 seconds, on a fork PR (its own workflow writes the record, so the
helper does not trust it), on a re-run of the only commit that passed, or when the PR changes `tests.yml` or the helper
(a base they choose could hide the change under test), the run takes the
branch the PR merges into and the diff covers the full PR scope. That branch is `GITHUB_BASE_REF`, read under
Actions only, where the event sets it rather than the caller: a value that
resolves near HEAD would shrink what a check reads, so the helpers take it
only where it is trustworthy. A PR stacked on a branch other than `main`
therefore falls back to its own base rather than to the repository default,
whose divergence it never introduced; `origin/main` is the answer outside
Actions and whenever no base ref is declared. The helpers never anchor on an un-passed commit, so they
never skip code the check has not cleared.

<!-- gaia:maintainer-only:start -->
`Audit CI Tests` and `Vitest (.gaia/cli)` use the same record with `--print
tested`: `.gaia/tests/ci-change-base.sh` fetches the merge commit that run tested
and compares it with the one under test. What main gained since is part of that
comparison, and the whole pull request is the upper limit, so a push never runs
more than a first run of the same commit would. A bats leg runs the suites both
changes select ([[Sharded CI Test Matrix]]), and the CLI suite runs when both
match its paths filter. A pull request that changes a script that chooses the commit to compare with
runs every bats leg whole, and its CLI suite compares the whole pull request; one
that changes `audit-ci-tests.yml` or `cli-tests.yml` does so for that workflow only. The sandbox, concurrency, commitlint and protected-test
legs always read the whole pull request, and the fitness lint keeps its own base
for the line limits and the suppressions. Each job that can narrow logs what it compared with and why.
<!-- gaia:maintainer-only:end -->

## Why "last green", not "last run"

Only a `success` conclusion anchors a base. A failed or cancelled run on a
commit leaves no green signal, so the walk continues past it. A later
prose-only commit then diffs back to the last truly-green tree and re-runs,
catching any code introduced in the failed commit in between. Anchoring on the
last _run_ (rather than the last _green_ run) would let a broken commit hide
behind a subsequent prose commit.

## Permissions

`resolve-check-base.sh` reads the check runs of the pull request's commits,
and the workflow run that wrote each record, so `tests.yml` declares
`contents`, `actions`, `checks` and `pull-requests` as `read` and exports
`GH_TOKEN` to the resolve step. Without a readable token the helper falls back to
full scope.

## Source-of-truth links

- Generic last-green resolver: `.github/audit/resolve-check-base.sh` (tests +
  any future check).

## See also

- [[Chromatic]]: its Opt-out section covers removing the Chromatic check.
- [[PR Merge Workflow]]: the local audit and the merge gate that reads its verdict.
