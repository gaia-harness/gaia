---
type: decision
status: active
priority: 1
date: 2026-04-20
created: 2026-04-20
updated: 2026-12-08
tags: [decision, ci, quality]
---

# Decision: Mandatory Quality Gate

Every change must pass the Quality Gate. Pre-commit hooks enforce a subset; Claude runs the full pipeline below before any `git commit`, except that the audit runs its own tiers ([the audit's tiers](#the-audits-tiers)); **when the gate has nothing to check**, only the value-set step runs.

## Steps

**Value sets** runs on every commit, whatever is staged, before the skip decision below: `.gaia/cli/gaia value-sets`. Exit 1 (findings) or 2 (cannot run) blocks the commit. It reads the whole project, so a duplicate whose other half sits in a file the commit did not touch is still found. How to fix a finding and everything else about the check: [[Duplicate Value Set Check]].

The contract lives at the repo root. Steps 3 to 5 are root scripts that run across every workspace member that defines the script, so a library or a second app is checked with no gate edit. Steps 6 to 8 exercise the web app only; each root `pnpm <script>` there is a proxy that forwards to the `pnpm -C apps/web <script>` shown beside it, and either spelling runs the same command.

1. **Simplify**: run `simplify` skill; apply all endorsed changes. An audit fix round's commit skips it, and the Simplify row says `skipped: <reason>`, because only the fixer edits inside the loop.
2. **Localization check**: no hardcoded user-facing strings or unfilled keys.
3. `pnpm typecheck`: zero errors in every member. This is the sole enforcer for type-only tests (`expectTypeOf`/`assertType`/`@ts-expect-error`).
4. `pnpm lint`: zero errors in every member, zero warnings. In the web app it runs `eslint --fix`, so it auto-fixes every fixable lint rule **and** Prettier formatting (Prettier is wired in as an `eslint` rule via `prettier/prettier`); only non-auto-fixable issues need manual attention. Hand-formatting while authoring is wasted effort; this step normalizes it. Outside the `.gaia/cli` member, `pnpm lint` ignores `.gaia/**`.
   <!-- gaia:maintainer-only:start -->
   `.gaia/cli` is a recursive workspace member here, so the root `pnpm lint`, `pnpm typecheck` and `pnpm test:ci` already cover it; `pnpm lint:cli` (`pnpm -C .gaia/cli lint`) remains the CLI's own ESLint run for focused work. The CLI's ESLint and vitest runs do not type-check, which is why its `typecheck` script matters.
   <!-- gaia:maintainer-only:end -->
5. `pnpm test:ci`: all tests pass in every member, one member at a time, with **zero console warnings** (missing keys, HydrateFallback, etc. count as failures). Then run `bash .gaia/scripts/gate-member-warnings.sh`, which prints one `WARN` for each member that has test files but no `test:ci` script, or TypeScript sources but no `typecheck` script, and exits 0; fix each warning. Stories and hook tests run in headless Chromium, so `pnpm install:browsers` must have run once; a missing browser fails the step with an install command ([[Stories as Tests]]).
6. `pnpm pw` (`pnpm -C apps/web pw`): all Playwright E2E tests pass. Playwright reads the `.env` of its working directory, so the file is `apps/web/.env`; without it the web server never starts. Entering a worktree provisions it, which symlinks the main checkout's `apps/web/.env` into the worktree's `apps/web/`, so a worktree missing one was never entered by a session: run `bash .claude/hooks/provision-worktree.sh <absolute-worktree-path>`, which also installs dependencies and moves a plain `.gaia/local` aside to `.gaia/local.bak.<timestamp>` before linking the shared one. When the main checkout itself has no `apps/web/.env`, linking skips it; run `.gaia/cli/gaia setup bootstrap-env` in the main checkout, since it seeds only the tree it runs in (never a `cp`, which the `Edit(**/.env)` deny refuses), and link again. If `apps/web/.env.example` is gone too, stop and ask the human to create `apps/web/.env` (`apps/web/app/env.server.ts` lists the required variables). Never read, print, or copy `.env` contents: the link shares the file without exposing it. The linked `.env` is the real one, so an `MSW_ENABLED` that is off sends Playwright to the real `API_URL`, exactly as in the main checkout. A web server that fails to start on an error naming a variable `apps/web/.env` lacks takes step 7's missing-variable handling.
7. **Dev smoke test**: `bash .gaia/scripts/dev-smoke.sh`: exit 0 means the route, or the page its same-origin redirects end at, answered HTTP 200 and the server it started is stopped. It starts `pnpm -C apps/web dev` on this tree's dev port, requests `/` (`--path` names another route), follows up to five redirects within the dev server's own origin (an auth-gated `/` that redirects to a login page passes when that page answers 200), and stops the server it started. A dev server this Claude session launched in this tree and left running, a subagent's included, is not a held port: its launch record names this session's Claude process (its session id or its host, which survives `/clear` and `/resume`), so the script stops it, says so, and runs the smoke test. Do not start or stop the dev server by hand for this step. When the gate runs this step, it passes only on exit 0. Every other exit, each reason for exit 3 included, reports `Dev server` as not run or failed in the table below, and no later step or commit proceeds. Exit 1 and 2 report failed with the script's message. Exit 3 means the script refused to start; a held port is told from the other reasons by the script's message `is already in use`:

   - **Port held** (`is already in use`): attended, ask with `AskUserQuestion` (header `Port held`): `Hold the commit` (Recommended), because the holder may be another session's or a human's server (`apps/web/.claude/rules/ports.md`), or `Stop it`. `Stop it` stops the holder, reruns the step, and only exit 0 passes. `Hold the commit` is reported in the `Dev server` row.
   - **No `react-router.config.*` package**: the tree has no dev server to smoke test. Next step: run the gate from a tree that has the frontend package, or report the step as not run and hold the commit.
   - **No resolvable port**: `ports.sh` prints its own reason on stderr. Next step: act on that message, then rerun the step.
   - **No process backend**: neither `lsof` nor `ss` with `/proc` can tell who holds the port. Next step: install `lsof`, or `ss` with `/proc`, then rerun the step.

   An exit 1 whose server error names a variable `apps/web/.env` lacks, or holds an invalid value, is a missing or invalid environment variable: never read or edit `.env`. Attended, name the line to add or correct and the value form taken from `apps/web/.env.example`, so the human corrects an existing line rather than adding a duplicate, and ask with `AskUserQuestion` (header `Env var`): `I added the line` (Recommended), which reruns the step that failed (step 6's `pnpm pw` when it handed off here, else this dev smoke test), or `Hold the commit`. Only that step's own pass (exit 0 for the dev smoke test) passes; a second failure holds the commit with no new question.

   Unattended, the workflow halts naming the reason. The script's header documents the exit codes.
8. `pnpm build` (`pnpm -C apps/web build`): confirms production build.
9. **Fix all warnings before reporting**: never hand off with known warnings.
10. **Stop and report**: ask for approval with `AskUserQuestion` (header `Commit`, `Commit` (Recommended) or `Hold for review`), except inside a workflow whose own instructions commit without stopping: the audit's fix commits (`gaia audit run`, [[Audit Driver]]), the worthiness step's fix commit (`.claude/skills/gaia/references/worthiness-step.md`), `/gaia-debt`, and `/gaia-init`'s init commit.

| Step          | Result |
| ------------- | ------ |
| Value sets    | ...    |
| Simplify      | ...    |
| Localization  | ...    |
| Type checking | ...    |
| Linting       | ...    |
| Unit tests    | ...    |
| E2E tests     | ...    |
| Dev server    | ...    |
| Build         | ...    |

## When to skip the gate

Skip the gate entirely if no staged file is something typecheck / lint / tests / build can inspect. The gate runs only when at least one staged file matches:

- **Source**: `*.ts`, `*.tsx`, `*.js`, `*.jsx`, `*.mjs`, `*.cjs`, `*.css`
- **Gate-affecting config**: `package.json`, `pnpm-lock.yaml`, `tsconfig*.json`, `vite.config.*`, `vitest.config.*`, `playwright.config.*`, `eslint.config.*`, each at the repo root or at any depth under a member folder such as `apps/web/`
- **Package registry**: `.gaia/packages.json` and any member's `gaia.package.json`

Pure markdown, `.claude/**`, `wiki/**`, image, or other non-source-affecting commits skip straight to the commit step. The value-set step runs even then: skipping the gate skips every other step, never that one.

Quick check:

```bash
(quick_check_list="$(mktemp)" && git diff --cached --name-only -z >"$quick_check_list" && "$(git rev-parse --show-toplevel)/.gaia/cli/gaia" audit gate-paths <"$quick_check_list"; quick_check_status=$?; rm -f "$quick_check_list"; exit "$quick_check_status")
```

It prints the staged paths that affect the gate. Exit 40 means none did: skip to the commit step. Any other exit, 0 included, runs the gate, so an error never skips it. The paths pass through a file rather than a pipe because gate-paths exits 40 on empty input, so behind a pipe a failed `git diff` would read as a skip; here a failed `git diff` ends the command with its own status.

<!-- gaia:maintainer-only:start -->
Steps 3 to 5 run across the workspace, so any Quick check match runs them, and a `.gaia/cli/**` match is covered there because the CLI is a recursive member. Steps 6 to 8 exercise the web app only, so a match under `.gaia/cli/`, `.gaia/tests/`, or `.gaia/scripts/` does not select them: those paths are not the web app, which is also why `.gaia/scripts/precommit-packages.sh` runs no web check for them. Pipe the Quick check's output through the frontend filter and run steps 6 to 8 only when a path survives.

Frontend filter:

```bash
grep -vE '^\.gaia/(cli|tests|scripts)/'
```
<!-- gaia:maintainer-only:end -->

## The audit's tiers

`gaia audit run` runs this page's steps in two tiers, a fix tier after each of its fixes and a final tier once before its worthiness pass, and runs neither step 1 nor step 2.

## The smaller gate

Inside a fix round of the audit loop the merge workflow no longer runs (`gaia audit run` uses [[#The audit's tiers]]) whose `bash .gaia/scripts/audit-gate-owed.sh choose` prints `smaller`, run every step of this page, the value-set step included, except step 1, which a fix round skips, and steps 6, 7 and 8 (Playwright, the dev smoke test, the production build); the skip logic above still applies. Report each deferred step as owed in the result table, not as not run. Those three steps run once on the final tree before the audit status posts, and that run of step 7 passes and stops exactly as step 7 says. A Major, Critical or security fix, and a fix entry with no sidecar row, takes the full gate. `.gaia/scripts/audit-gate-owed.sh`'s header owns the owed record and the rule that picks the gate.

<!-- gaia:maintainer-only:start -->
The maintainer `bash .gaia/tests/verify-harness.sh round` step is unchanged: the smaller gate does not shorten it.
<!-- gaia:maintainer-only:end -->

## Behavior when the gate runs

- **Fix issues as you encounter them** rather than just reporting them.
- All warnings/issues (typecheck errors, lint errors/warnings, test console warnings like missing i18n keys or HydrateFallback, runtime errors) must be resolved before the commit; never commit with known warnings.
- After fixing, **STOP and report results to the user**; do not commit until the user reviews and approves. That step governs an ordinary commit. Inside a workflow step 10 names, the commit proceeds on a clean gate: that workflow's own checkpoint is where the human reviews.

Localization: all user-facing strings must be localized; no hardcoded strings in JSX, no keys without values.

## Source of truth

This page is the source of truth for quality gate steps, the full gate and the smaller gate alike; the audit owns only how its tiers group them. The always-loaded `.claude/rules/quality-gate.md` rule points commits at this page.

See [[Pre-commit Hooks]], [[Workflow Doctrine]] (the gate runs once per commit, on the main thread; a /gaia-debt budget batch runs it once over its combined staged diff before its per-part commits), [[PR Merge Workflow]], [[Claude Hooks]] (the source-edit and Bash safeguards keep `.env`, lockfile, secrets, and destructive-git footguns out of the staged surface before the gate ever runs).

<!-- gaia:maintainer-only:start -->
The Forensics Triage Workflow runs its own CI gate (`.github/forensics/run-quality-gate.sh`, whose header lists its steps) on every auto-fix branch; gate failure abandons the branch and demotes the issue to `needs-human` instead of opening a partial PR. That gate is distinct from the developer Quality Gate above: it adds `pnpm knip` because it runs post-task against a complete tree, whereas the dev gate omits knip (see `wiki/dependencies/knip.md`). In this repository `verify-harness.sh` runs both knip steps CI requires before the audit.
<!-- gaia:maintainer-only:end -->
