---
type: meta
title: Index
status: active
created: 2026-04-20
updated: 2026-11-08
tags: [meta]
---

# Index

Master catalog of every page in the wiki. Newly created pages must be added here.

> **Domain isolation:** Technical work fetches from `wiki/modules/`, `wiki/concepts/`, `wiki/decisions/`, `wiki/flows/`, `wiki/dependencies/`. Only pull from other domains when the task genuinely spans both.

## Top-level

- [[overview]]: executive summary
- [[README]]: vault schema, conventions

## Modules (architecture)

- [[Folder Structure]]
- [[Routing]]
- [[Pages]]
- [[Components]]
- [[Form Components]]: the star feature
- [[Services]]
- [[Sessions]]
- [[State]]
- [[Middleware]]
- [[Hooks]]
- [[Utils]]
- [[Styles]]
- [[i18n]]: translations and language files, and how to add or remove a language (its "Adding or removing a language" section)
- [[Testing]]
- [[Storybook Stories]]
- [[MSW Handlers]]
- [[Claude Integration]]: the inventory of commands, rules, hooks and skills, and the statusline and how to change its left side
- [[CLI Scaffolding]]: component/hook/route/service generators

## Flows

- [[Theme Flow]]
- [[Language Flow]]
- [[Form Submit Flow]]

<!-- gaia:maintainer-only:start -->

## Entities

- [[GAIA]]
- [[Steven Sacks]]
<!-- gaia:maintainer-only:end -->

## Dependencies

- [[React Router]]
- [[fs-routes]]
- [[remix-i18next]]
- [[remix-toast]]
- [[remix-utils]]: per-helper adopt-vs-hand-roll decision map.
- [[Conform]]
- [[Zod]]
- [[node-html-parser]]
- [[Ky]]
- [[i18next]]
- [[Tailwind]]
- [[lucide-react]]
- [[shadcn]]
- [[gaia-lint]]
- [[knip]]
- [[react-doctor]]: React security/perf/a11y scanner (`npx`); advisory, single canonical `apps/web/doctor.config.ts`, duplicate-config guard.
- [[pnpm-audit]]: dependency-CVE advisory oracle (`pnpm audit --json`); read-only, advisory, baseline-scoped.
- [[pnpm-overrides]]: applying `overrides`/security-floor changes needs `pnpm dedupe`; `pnpm install` short-circuits "Already up to date".
- [[Vitest]]
- [[Playwright]]
- [[playwright-cli]]: global `@playwright/cli` install, the scoped `npx` fallback, the deprecated unscoped package trap, and which invocation wins over the vendored skill's own advice.
- [[Chromatic]]
- [[Storybook]]
- [[MSW]]
- [[lint-staged]]

## Decisions (ADRs)

- [[Audit Convergence On Minor-only Fix Churn|Audit convergence on Minor-only fix churn]]
- [[per-call-bash-hook-cost-cut|Per-call Bash hook cost cut]]: what each registered hook costs every matched tool call
- [[PR Review Step|PR Review Step]]
- [[shadcn Component Layer]]: GAIA's component layer, the vendored-ui policy.
- [[React Compiler]]: React Compiler runs by default in build, dev, Vitest and Storybook from one shared module; thresholds, adopter steps and rollback.
- [[TypeScript Language Files]]
- [[Test Layering]]: the reasons behind the testing trophy's layering (rationale page; the rules live in `.claude/doctrine/testing.md`); the route surface, the stack mapping and which layer fails for which authorization bug.
- [[Testing Trophy Doctrine|Testing Trophy Doctrine]]: the reasons for placing tests by the testing trophy (rationale page; the rules live in `.claude/doctrine/testing.md`).
- [[TypeScript 7 Readiness]]: tsconfig pre-adopts the TS7 strict baseline; the 7.1 upgrade is a dep swap gated on typescript-eslint's programmatic API.
- [[Thin Routes]]
- [[Co-located Tests Folder]]
- [[Spec And Plan Without Test Design]]: why the SPEC states behaviors and plans no tests, the review is one wave plus a case-preserving fixer, and test design runs as its own stage
- [[Stories as Tests]]: the story doctrine owner: a story is a visual state, a behavior is a `.test()` on it, and a play only reaches the state; the CSF4 shape, how `.test()` runs, where the format is enforced, the Vitest projects, and the `languages` prop and router stub conventions.
- [[Dark Mode Modernization]]
- [[Content Security Policy]]: per-request nonce CSP, enforced; documents the `unsafe-inline` and no-`report-uri` trade-offs.
- [[Cross-file Instruction Duplication In Gaia-cleanse|Cross-file instruction duplication in /gaia-cleanse]]
<!-- gaia:maintainer-only:start -->
<!-- gaia:maintainer-only:end -->
- [[Workflow Naming Convention]]: how to name a workflow file, its `name:` and its jobs, including any workflow you add: Title Case workflow names, sentence-case `Tool (scope)` job names, `(advisory)` on non-blocking pull request jobs.
- [[Composite Action Step Timeouts]]: Node-provisioning steps are bounded by their owning job's `timeout-minutes`; a step-level cap is a per-workflow choice, not a rule.
- [[Code Audit Team]]: config-driven auditor roster + dispatch resolver; AND-aggregation across dispatched members at the merge gate.
- [[Local Bundle Sync (Decision)|Local Bundle Sync]]: a local build is recorded in a sidecar file and a prerelease `-dev` tag, never a version suffix, so every version-file reader stays untouched.
- [[Rendered Plan Orchestrator And Test-stage Lens Digest|Rendered plan orchestrator and test-stage lens digest]]
- [[Shared Codify Declines]]: a `/gaia-codify` decline is one committed file per decline, published through the codify pull request; it lapses by age, a teammate overrides it by approving, and the folder is the adopter's own data.
- [[Deliberate Configuration Asymmetries]]: config that differs from its siblings on purpose; the `.claude/hooks/` Edit carve-out, the skill `model:` pinning criterion, the non-opt-outable update check, and why the agent-teams flag is not enabled.
- [[Flow Machinery For A Test-after Testing Layer|Flow machinery for a test-after testing layer]]: the SPEC flows reader, the flow-coverage check, flow-aware worthiness and the flows Playwright folder; the spec stage, SPEC lint, planner and plan check call them.
- [[Flow-based Test-after Pipeline|Flow-based test-after pipeline]]: SPECs name critical flows, plans build first and test each flow in a closing phase, Test What Matters is the testing principle, and the RED hooks are unregistered.
<!-- gaia:maintainer-only:start -->
- [[CLI-Binary-Split]]
- [[Folding Shell Scripts into the CLI Binary]]: considered and declined; the manifest is a never-merged sentinel and the fold is a delete, so it cannot deliver simpler diffs.
- [[Forensics Triage Workflow]]
- [[GAIA Next Give-Up Skip And Loop Pacing|GAIA Next Give-Up Skip and Loop Pacing]]: why `/gaia-next` skips a pull request this session gave up on until its head or last-updated time moves, and why a self-paced loop wakes 60 or 300 seconds out and stops on a failure.
- [[GAIA Next Red-Band Handoff]]: why `/gaia-next` hands off at the red band in every run, at the next pick only, with a bare restart prompt and the human's `/clear` as the launcher.
- [[GAIA Next Usage Pause]]: why `/gaia-next` pauses between jobs at a human-set usage line from the protected autonomy file, on the session's own reading only, with one one-shot resume after the reset.
- [[Sharded CI Test Matrix]]: the `GAIA: Audit CI Tests` workflow as a matrix fan-out plus a thin aggregator; the job caps, how to measure this workflow without the two traps, and the levers already weighed.
- [[Shell Guard Fixture Discrimination]]: fixture-region discrimination plus a suppression pragma so the shell guards can read `*.bats` without flagging their own suites' deliberately broken fixtures.
- [[Local Test Runtime]]: `shell-lint.sh`'s own concurrency budget; the full bats corpus as a decided non-goal; the awk interpreter resolver's stated non-claim.
<!-- gaia:maintainer-only:end -->
- [[Quality Gate]]
- [[Duplicate Value Set Check]]: the `gaia value-sets` check that fails a commit and CI when two TypeScript or shell value sets repeat or hand-narrow each other; scope, exclusions, exit codes, output forms and how to fix a finding.
- [[Naming Conventions]]: Conventional Commits for commits and PR titles, canonical branch names, and the worktree branch rename; where the convention is read and what enforces it.
- [[pnpm]]
- [[Vendored Third-Party Skills]]: third-party skills are vendored byte-identical with a GAIA-owned version marker; GAIA guidance lives outside the vendored folder; updates re-vendor.
- [[Wiki Management]]: wiki primitives, state file, deterministic classification
- [[Claude Integration Fitness]]: why `/gaia-fitness` is a deterministic linter, what it grades, and its ownership-checked heal protocol.
- [[Determinism Classifier]]: per-file AST signal labelling a source file strict, emergent or route; it picks the worthiness judgment arm and evidence; versioned DOM-API allowlist, file-granular.
- [[Workspace Standard For Apps And Packages]]
- [[Worthiness And Wiki Before The Audit]]: wiki promotion and the worthiness step run before the first audit round; `file-tech-debt.sh file` refuses a non-security finding on branch-authored code.
- [[Worthiness Audit]]: advisory review of every changed test the worthiness selection names (honesty + worth for every changed test, strict included); fresh-context reviewer proposes keep/fix/delete, deletes human-gated, per-tree audit ledger; stories audited as emergent tests; capped end-of-task surfacing on the tdd path.
- [[Worthiness Presence Gate]]: merge-time `gh pr merge` hook requiring each changed test the worthiness selection names to carry a worthiness-ledger line matching its current content; presence + signal match only (never the verdict), scoped to the PR's changed in-scope tests, fail-open.
<!-- gaia:maintainer-only:start -->
- [[Dependabot as a Data Source]]: Dependabot alerts feed `/update-deps`, which resolves advisories through the local quality gate; GAIA renders no Dependabot config and keeps automated security fixes off.
- [[Bundle-time Scrub]]: marker-strip + leak-check + runtime-deps; closes the audit-round loop with build-time enforcement.
<!-- gaia:maintainer-only:end -->

## Concepts

- [[Audit Loop Continues On Its Own Unless A Human Decision Is At Stake|Audit loop continues on its own unless a human decision is at stake]]
- [[GAIA Philosophy]]
- [[Coding Guidelines]]
- [[Design System]]
- [[Component Testing]]
- [[Per-session Rate-limit Reading And Dispatch Checkpoint|Per-session rate-limit reading and dispatch checkpoint]]
- [[Plan Review Fix Step And Planner Self-check|Plan review fix step and planner self-check]]
- [[Autonomy Switch]]: the human-written file that turns a checkout unattended until it expires, its fields, the one reader, and the guard's accepted residuals
- [[GAIA Next]]: `/gaia-next` and `.claude/loop.md`: the one-job-per-run queue a `/loop` drives, its skips under autonomy, untrusted review comments, how the loop ends, and the permission mode an unattended run needs
- [[Shell Testing and CI]]: the shell audit member, the bats stack (`pnpm test:shell`), and the default-on `Shellcheck and bats` CI job for a project's own shell
- [[Spec Code Map Handoff]]
- [[API Service Pattern]]
- [[Data Loading]]: server loader vs `clientLoader` vs `clientLoader` + TanStack Query, the service and QueryClient wiring, security and cost gaps, and turning Query on later.
- [[Accessibility]]
- [[ESLint Fixes]]
- [[Forensics]]: read-only bug-report bridge with redaction and classification
- [[Pre-commit Hooks]]: the native commit hooks: per-package gate, generated-settings and retired-path guards, and the machine-local reference scan on staged lines and commit messages
- [[Git Workflow]]
- [[PR Merge Workflow]]: the main-thread merge runbook: fork-PR refusal, pre-dispatch verification, dispatching the audit loop unit, the branch checkpoint, the status post, the merge and the post-merge cleanup.
- [[Audit Round Procedure]]: the audit loop unit's only procedure source: member dispatch, light routing, the fix round, dispositions, cross-remit findings and the marker key.
- [[Audit Gate Reference]]: the marker handshake reference: merge-hook signals, the bypass stamp, the re-run carry-forward ledger, the findings block and the accepted limits of a status-based gate.
- [[Single-session First-time Onboarding|Single-session first-time onboarding]]
- [[Task Orchestration]]
- [[Workflow Doctrine]]: the one execution doctrine (roles, git ownership, checkpoint and resume, model choice) and the hook that injects it on a branch.
- [[Code Review Audit Agent]]
- [[Code Review In The Audit Loop]]: the once-per-branch built-in review in a child that cannot move the tree, its hand-over to members and its report.
- [[Registering a Code Audit Team Member]]: how-to for adding a new roster member: agent def, roster entry, machinery wiring, finding_class bucket, recurrence-tally integration, and the local-gate checklist.
- [[Audit Disposition and Debt Fix]]: forced disposition of out-of-scope audit findings as deduped tech-debt issues; security-class divert; the /gaia-debt fix loop (single issue, recommended related batch, optional budget batch, or operator-named batch, isolated per the team's git isolation policy) and statusline nudge; /gaia-residue drains the accepted-residual record the same audit leaves unfiled.
- [[Issue Writing]]: how Claude writes any GitHub issue body, for a fresh-context agent first and a skimming human second; principles and per-kind prompts, not a form.
- [[GitHub Labels]]: the label registry at `.gaia/labels.json`, the palette rule, the generated page, and `gaia labels sync`, and where project labels go.
- [[Policy-Memory Loop]]: prune-first self-improvement; recurring finding_class -> statusline nudge -> `/gaia-codify` -> path-scoped rule -> `/gaia-cleanse` prunes only on obsolescence/redundancy/supersession/duplication.
- [[Incremental CI Skipping]]: required checks skip when the delta since they last passed green has no relevant files; `resolve-check-base.sh` / `resolve-audit-base.sh`.
- [[Claude Hooks]]
- [[GAIA Scripts]]: the families of `.gaia/scripts/` by name prefix with what each does and where it is invoked, the subdirectories, and why the directory stays flat.
- [[OS Sandbox]]: two-tier sandbox-enablement preference (owner recommends, each machine resolves) and the honest `.env` deny-merge boundary.
- [[Project Config]]: `.gaia/project.json`, the committed team-shared settings file (sandbox recommendation, isolation policy, setup decisions), its writers and readers, and why `/update-gaia`'s merge never overwrites it while its setup drift step records decisions into it.
- [[Migration Notes]]: the authoring guide for `.gaia/migrations/`: the note format, how `/update-gaia` selects notes from the verified bundle, and what the blocking and after-merge modes oblige an author to do.
- [[Setup Features]]: the shipped setup feature list `.gaia/setup-features.json`, the project and machine decision records, and how `/gaia-init`, `/setup-gaia`, `/update-gaia` and the statusline use them.
- [[Package Descriptor]]: the package registry `.gaia/packages.json` and per-package `gaia.package.json`; who reads them, the fail-closed rule, launch scope, and the one procedure for adding an app or package.
- [[Customizing GAIA]]: where each adopter customization lives, which files are safe to edit, and the check to run after; start here to customize, extend, turn off or change GAIA.
- [[Claude Integration Conventions]]: Conventions for Claude's config surface: extension points, monorepo retrofit, service swaps, domain isolation.
- [[Local Working State]]: the gitignored `.gaia/local/` working-state folder and its pointer to the state registry; the SessionStart janitor's wiki-landing catch-up.
- [[Notebook]]: the gitignored, main-anchored `.notebook/` that holds specs, plans and research, its catalog, lifecycle and one-time move.
- [[Worktrees]]: the worktree model a feature author needs: tree identity from the acting event's working directory, the single main-checkout resolver, the single `.gaia/local` symlink, and the state registry's four scopes.
- [[Claude Skills]]
- [[Update Workflow]]: `/update-gaia` three-way diff, manifest classes (`owned` / `shared` / `wiki-owned`), conflicts answered during the run.
- [[Local Bundle Sync (Concept)|Local Bundle Sync]]: `/update-gaia --local <tarball>` merges a locally built bundle through the release updater; the build record, dev tags, and the baseline after a local sync.
- [[Generated Regions]]: marker-delimited spans inside shipped files a shipped command regenerates; the region-aware merge oracle, the regeneration runner, and the trust model they operate inside.
<!-- gaia:maintainer-only:start -->
- [[Maintainer-only Debt Source Record|Maintainer-only debt source record]]: the branch digest on line 2 of every maintainer tech-debt filing and the report that reads it back.
- [[Per-dispatch Audit Cost Telemetry|Per-dispatch audit cost telemetry]]: one cost event per Code Audit Team and light reviewer dispatch, the recorder the audit loop unit runs, and the per-member median report.
- [[Release Workflow]]: Maintainer flow: `/gaia-release`, `release.yml`, tarball scrubbing, `create-gaia` bootstrapper.
- [[Release-Notes]]
<!-- gaia:maintainer-only:end -->
- [[GAIA Spec]]: `/gaia-spec`: GAIA's script-driven Socratic discovery workflow; produces an immutable SPEC artifact and then plans it in the same session and stops at the plan's KICKOFF prompt.
- [[GAIA Plan]]: `/gaia-plan`: feature plan + orchestrator scaffolding, a three-lens plan review, an offered test stage, clipboard handoff to a fresh session.
- [[Test Stage]]: the default-on step after the plan that lists each task's tests, adds the closing flow-test phase and checks both against the SPEC's behaviors; why test design is separate from the plan.
- [[GAIA Cleanse]]: `/gaia-cleanse`: two-stage knowledge-store hygiene sweep.
- [[Wiki Sync]]: the sync stage of `/gaia-wiki` and the statusline drift nudge: keep the wiki convergent with code without spawned sub-Claudes.
- [[Wiki Consolidate]]: the consolidate stage of `/gaia-wiki`: cross-SPEC redundancy and contradiction audit; surfaces supersession candidates, reversed decisions, near-collision slugs, and subject-orphans.
- [[GAIA Init Workflow]]: `/gaia init` subcommands, one section each.
- [[Toolchain Floors]]: the tools GAIA needs, who checks them, and how a miss is told to the user.
- [[GAIA CLI]]: the `.gaia/cli/` workspace, the `.gaia/cli/gaia` bundled binary, and the adoption ping (`gaia ping`) sent on `/gaia-init`, `/setup-gaia`, and `/update-gaia` completion.
- [[Token Cost Readout]]: read-time token-to-dollar pricing off one shared pricing lib; the distributed rate table, the optional local price override, the unpriced and unparseable-override markers, and the pinned `Cost:` line.
- [[Usage Ledger]]: the only cost store, an append-only per-message usage ledger under `.gaia/local/telemetry/`; start and close bindings with latest-start-wins pairing, agent fields on segments, `usage.sh record` and `represented`, read-time attribution through a lineage graph, the per-PR block with its Code Audit Team line, and initiative readouts.
- [[React Perf Diagnostic]]: `/gaia-react-perf`: measure-only runtime render-performance diagnostic built on bippy; capture -> reduce CLI -> ranked `memoDefeated` findings with a structural-fix cross-reference.
