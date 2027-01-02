---
type: decision
status: active
priority: 1
date: 2026-04-20
created: 2026-04-20
updated: 2027-01-03
tags: [decision, ci, quality]
---

# Decision: Mandatory Quality Gate

Claude runs these steps before any `git commit`, less the ones that [[#What the hook and the audit run]] lets it leave out. Fix what a step reports before going on: every error and every warning. After a fix, run again every step the fix could affect, not the whole gate.

## Steps

Decide by [When to skip the gate](#when-to-skip-the-gate) whether steps 2 to 9 run. Steps 3 to 5 cover every workspace member (step 4 only where something changed), steps 6 to 8 the web app only.

1. **Value sets**: `.gaia/cli/gaia value-sets`, on every commit, whatever is staged. Exit 1 (findings) or 2 (cannot run) blocks the commit. How to fix a finding: [[Duplicate Value Set Check]].
2. **Localization check**: no user-facing string hardcoded, no key without a value.
3. `pnpm typecheck`: no errors in any member.
4. `bash .gaia/scripts/frontend-lint-delta.sh --root . --working-tree`: no errors, no warnings.
5. `pnpm test:ci`: all tests pass, with no console warnings (a missing key or `HydrateFallback` counts as a failure). Then `bash .gaia/scripts/gate-member-warnings.sh`: fix each `WARN` it prints; it exits 0 either way.
6. `pnpm pw`: all Playwright tests pass. It needs `apps/web/.env`. Never read, print or copy that file. When it is missing:
   - **In a worktree**: run `bash .claude/hooks/provision-worktree.sh <absolute-worktree-path>`, which links the main checkout's file.
   - **In the main checkout**, or when the main checkout has none to link: run `.gaia/cli/gaia setup bootstrap-env` in the main checkout, then link again. When `apps/web/.env.example` is gone too, stop and ask the user to create `apps/web/.env`; `apps/web/app/env.server.ts` lists the variables.
   - **When the web server fails on a variable**, handle it as step 7 does.
7. **Dev smoke test**: `bash .gaia/scripts/dev-smoke.sh`. It starts and stops the dev server itself, and first stops one that this session left running: do neither by hand. Only exit 0 passes, except as the first item below says; after any other exit no later step and no commit follows. With nobody to answer a question below, stop and name the reason.
   - **Exit 0 and the output says `skipped`**: no server was started or tested. Write `skipped` and its reason in the table, never a pass, and go on to step 8.
   - **The message says `is already in use`**: ask with `AskUserQuestion`, header `Port held`: `Hold the commit` (Recommended), because the server may belong to another session or a person, or `Stop it`. After `Stop it`, stop that server and run the step again.
   - **Any other exit 3**: it could not start. Do what the message says and run it again, or hold the commit.
   - **The server's error names a variable** that `apps/web/.env` lacks or holds wrongly: never read or edit `.env`. Name the line to add or correct, with the form of the value from `apps/web/.env.example`, and ask with `AskUserQuestion`, header `Env var`: `I added the line` (Recommended) or `Hold the commit`. After `I added the line`, run the step that failed again; a second failure holds the commit with no new question.
8. `pnpm build`: the production build passes.
9. **No known warning is left.**
10. **Stop and report**: stage what the gate changed, so the commit holds the fixes. Show the table, then ask with `AskUserQuestion`, header `Commit`: `Commit` (Recommended) or `Hold for review`. Commit without asking only inside a workflow whose own instructions commit: `gaia audit run`'s fix commits, the fix commit of a Copilot review when nobody is present (`.claude/skills/gaia/references/copilot-review.md`), `/gaia-debt`, `/gaia-residue`, `/gaia-codify`, `/gaia-wiki`, `/update-deps`, `/gaia-fitness` once the user chose `Publish` or `Open PR only`, `/gaia-cleanse` once the user chose `Apply` or passed `--apply`, `/setup-gaia`, and `/gaia-init`'s init commit.
    <!-- gaia:maintainer-only:start -->
    `/gaia-release` commits without asking too.
    <!-- gaia:maintainer-only:end -->

The table, which is due as well when a step holds the commit:

| Step          | Result |
| ------------- | ------ |
| Value sets    | ...    |
| Localization  | ...    |
| Type checking | ...    |
| Linting       | ...    |
| Unit tests    | ...    |
| E2E tests     | ...    |
| Dev server    | ...    |
| Build         | ...    |

## When to skip the gate

Stage the commit first: with nothing staged, this check always skips the gate.

Quick check:

```bash
(quick_check_list="$(mktemp)" && git diff --cached --name-only --no-renames -z >"$quick_check_list" && "$(git rev-parse --show-toplevel)/.gaia/cli/gaia" audit gate-paths <"$quick_check_list"; quick_check_status=$?; rm -f "$quick_check_list"; exit "$quick_check_status")
```

- **Exit 40**: nothing staged can change a result of steps 2 to 9. Go to step 10. The value-set step runs even then.
- **Any other exit**, an error included: run the gate.

<!-- gaia:maintainer-only:start -->
Run steps 6 to 8 only when a path is left after this filter on the Quick check's output.

Frontend filter:

```bash
grep -vE '^\.gaia/(cli|tests|scripts)/'
```
<!-- gaia:maintainer-only:end -->

## What the hook and the audit run

When `gaia audit run` will read this commit, leave out what the commit hook or that audit runs anyway.

**Will an audit read it?** Yes only when the commit is on a branch whose pull request you will take to the merge by [[PR Merge Workflow]], and that pull request is none of the three kinds that run no audit ([[PR Merge Workflow#Run the audit]]). Otherwise run every step: a commit on the default branch, work that ends without a pull request, a dependency bump that takes a review instead, or any commit you cannot tell about.

When an audit will read it:

- **Steps 3 to 5**, all but step 5's `gate-member-warnings.sh`, go to the commit hook when this check exits 0 and prints nothing. On any path it prints, or another exit, run them here.

  ```bash
  <the Quick check> | bash .gaia/scripts/gate-hook-gaps.sh
  ```

- **Steps 6 to 8** go to the audit's final tier. In their place, make sure `apps/web/.env` exists, by step 6's notes, and run each Playwright spec the work added or changed: `pnpm pw <spec files>`. Run step 7 too when the work, or a merge of the default branch into its branch, adds or changes a variable in `apps/web/app/env.server.ts`: the audit cannot ask the user for its value.
- **In the table**, write `commit hook` or `audit` for a step left out.
- **After a commit whose steps 3 to 5 went to the hook**, read the hook's whole output, so never cut it with `tail`. It has to show the type check, lint-staged and the tests running: run each one it does not show now. Fix each console warning the work added, in a new commit. A test of a failure can log an error on purpose.

## The audit's tiers

`gaia audit run` runs these steps itself: a fix tier after each of its fixes and a final tier once before its worthiness pass, both without step 2. A fix proven to change only comments skips steps 3 and 5, and makes no final tier that already passed run again. Where a specialist audit that does not take the lighter route ([[Audit Driver#Routes]]) reviews each fix, a full step 5 runs after every fix's commit, beside its review, and also before the commit of a fix that tightens a weak test; the run cannot end clean until the run beside the review passes.

The audit does not repeat the two slowest checks when CI runs them. A fix then runs only the tests related to it, by the `test:lint-staged` script, in place of step 5's full suite, and the final tier leaves out step 6's Playwright run. The run waits for CI on the commit it pushed, and takes a failure there as a finding to fix. It leaves a check to CI only when all of this holds, and else runs it locally:

- A required check of the pull request, or a job that check needs, has a workflow step whose whole `run` is that command: `pnpm test:ci` for the suite, and `pnpm pw` or the app's own `playwright test` for Playwright. The step runs at the repository root. Neither the step nor its job is marked `continue-on-error`, and the `if:` of each is absent or one the audit reads as holding on a pull request. A `matrix.<key> == '<value>'` test, or a test of a step output (`==`, `!=` or the bare output), is taken as open without knowing the value. So a step output that skips the suite for an app change leaves that suite unrun, and so does a matrix with no leg that has the tested value. A needed job counts only when the check's job runs after its failure and has a step that fails unless the needed job's result is `success`, whose `if:` is absent or certain to hold (no matrix or step-output test), in a form the audit reads: a `run` that is only `test "$RESULT" = success` (or the `[ ]` form), or a top-level `if [ "$RESULT" != "success" ]; then` block that exits non-zero outside any nested block, in a script where every `exit` names a non-zero number. A job with `needs` of its own counts only when its `if:` runs it after a failure.
- The pull request changes nothing under `.github/`. That workflow's `pull_request` trigger has no `paths`, `paths-ignore` or `branches-ignore` filter, any `types` it lists include `synchronize`, and any `branches` it lists name the base branch or `**`, with no `!` pattern. After a final tier, the audit runs Playwright before the run ends when these conditions do not leave it to CI and either holds: the tier left it to CI and it has not passed here, or code that can affect the final tier changed since it last passed here or, when the tier had no step to run, since the tier passed. When, after the suite was left to CI, a fix edits `.github/`, the audit runs the suite before the run ends.
- Every code change is inside a folder under `apps/` or `packages/`, and at least one changed file in such a folder is not a package manifest: for the suite a code change of the fix, for Playwright any file of the whole pull request, one that differs only in comments included.
- For the suite, each package with a `test:ci` script also has a `test:lint-staged` script that runs the same tests for the changed files only.

See [[Pre-commit Hooks]], [[Stories as Tests]], [[PR Merge Workflow]].
