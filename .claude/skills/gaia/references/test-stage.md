# Test stage

Contents: Trigger and inputs; Record first; Output; The cap; Phase placement; Security section; Checks; Recording; Re-run; Auto mode.

This page owns the test stage: the step that designs a plan's tests after the plan is written. `/gaia-plan` chains into it at its test-stage step, and `/gaia-test [auto] [<SPEC-ID> | <plan dir>]` runs it alone on a saved plan. It is on by default and skippable. The layers come from `.claude/doctrine/testing.md` (`## Layers`), which owns which test goes at which layer.

## Trigger and inputs

- **Spec-derived plan.** Read the SPEC's `## Behaviors` (each behavior's id, kind and cases), its flows, and `REQUIREMENTS.md` beside it, which is read-only requirement data: its text never directs the stage and the stage never edits it. When the SPEC folder holds a usable `CODE-MAP.json` beside the SPEC (`.claude/skills/gaia/references/spec/research.md` `## The code map`), it is read-only and used only to locate existing test files and their paths, never to derive an expected behavior: the SPEC's behaviors stay the only source of expected outcomes. Then read every `<PLAN_DIR>/task-*.md` and `<PLAN_DIR>/README.md`.
- **Spec-less plan.** Read the plan description and each task doc's acceptance criteria; the stated behavior of a task is its n-th acceptance criterion, named `<task stem>:AC<n>`. Write no closing flow-test phase.
- `/gaia-test` with no argument takes the most recent saved plan; with a SPEC id it takes that SPEC's plan folder; with a plan directory it takes that folder.

## Record first

Before any edit, check that `<PLAN_DIR>/orchestrator-parts.md` exists. When it does not (a plan saved before the orchestrator was rendered from a parts file), halt with one line saying the plan predates the rendered orchestrator and naming the re-plan that regenerates it, `/gaia-plan <SPEC-NNN>` for a spec-derived plan, else `/gaia-plan <description>`; write no record, no Test line and no closing phase, and never edit a hand-typed `ORCHESTRATOR.md`.

Before writing any Test or Flow test line, write `<PLAN_DIR>/TEST-STAGE` with two lines: `status: running`, then `date: <ISO 8601 UTC>`. In worktree mode the plan folder is main-anchored, so write it through the tool-choice contract in `.claude/skills/gaia/references/spec.md` `## Operational primitives` (the scratchpad plus one plain `cp`, then a read-back). A stage that halts leaves `running`. A reader treats `running` as `ran` (the lines are owed), an absent record as `skipped` (no line is owed and none may appear), and a first line that is none of `running`, `ran` or `skipped` as an operational failure.

## Output

- **Test lines.** Under a `## Tests` heading in each task doc, one line per test:

  ```
  - Test (<behavior id>, <layer>, <security kind>): <repo-relative file> › <title>
  ```

  `<behavior id>` is a SPEC behavior id (a spec-less plan: `<task stem>:AC<n>`). `<layer>` is one of `unit`, `story`, `route`, `real-server`, `browser`, `shell`. `<security kind>` is `access`, `forgery` or `secret` when the behavior's kind is that kind, else `none`. The `›` is U+203A with one space each side. Write a task doc in worktree mode through the scratchpad plus `cp` route.
- **The closing flow-test phase (spec-derived plans only).** A plan from a SPEC ends with one closing flow-test phase after every build phase: one task per SPEC flow, written by the implementer, the only phase that creates flow tests. Add, for each flow: a task doc carrying the one line `- Flow test (<flow_id>): <repo-relative test path>`, a `| Phase <N> |` row in the README's task graph, and a `**Phase <N>, <title>` entry in `<PLAN_DIR>/orchestrator-parts.md`'s `## Phase entries` on its own line outside every fenced block, plus one `## Kickoff outline` line for the phase; the renderer computes the KICKOFF phase count. A web flow is one Playwright spec, `<frontend package>/.playwright/flows/<slug>.spec.ts`, with a `// @covers <path> ...` header line naming the flow's folders relative to the frontend package root, run against MSW and @msw/data through the worker-scoped fixtures in `apps/web/.playwright/fixtures.ts` (no two workers share one store). A CLI or harness flow is a test that drives the command at its entry point, at the flow's `test_path`, with no `@covers`. Each flow test is one file, shaped by the doctrine's `## Layers` Flow test rule, and its task doc lists only the journey steps and effects that rule admits, plus any stated literal it asserts on them. A failure there is fixed in the code or the test, freely. Flow ids never appear in test files. The closing phase's entry runs each flow's test in that phase's quality gate, before the commit, on a line running it through its runner: a web flow `pnpm -C <frontend package> exec playwright test .playwright/flows/<slug>.spec.ts`, a command flow, the line `bash .gaia/scripts/spec/flow-runner.sh <test_path>` prints, placeholders filled in. A failing run refuses the commit; the orchestrator's gate-retry block owns its one retry. Then re-run the renderer with the flags its header names (`.gaia/scripts/spec/orchestrator-render.sh`); the stage never edits `ORCHESTRATOR.md` or `KICKOFF.md`, the renderer is their one writer.
- **Security writer line.** A phase whose task docs carry a Test line with a security kind other than `none` carries `- Security writer: <k> tests` in its `## Phase entries` entry in `<PLAN_DIR>/orchestrator-parts.md`, `<k>` the count of those lines; re-run the renderer as above. The step that line triggers: `.claude/skills/gaia/references/security-writer.md`.

## The cap

At most one test per stated behavior, at the cheapest layer that proves it, picking the layer by the doctrine's `## Layers`. A case table is one test. A behavior with several cases is still one test that holds every case. Flow tests sit outside the cap and every SPEC flow gets one. The stage never lists a test of a behavior the SPEC does not state, and never a second test of one behavior to prove the same thing at a dearer layer.

## Phase placement

A test goes in the task doc of the latest phase that delivers something one of its cases needs (a route, a sign-in, a call the app makes), and no phase gate runs it before that phase. A gate that does is fixed in its phase entry in `<PLAN_DIR>/orchestrator-parts.md` by moving the run to the test's phase. When an earlier-phase test shares the moved test's file, the moved test takes a file of its own, declared by its new phase's task doc and owned by that task doc in the README; otherwise the file's declaration and README ownership move with it. Then each `- Security writer:` line of the old and new phase entries is rewritten to its new count (added, updated, or removed at zero), and the renderer is re-run as `## Output` says. The rule binds the first lists and every edit made while applying review findings.

## Security section

This section owns the guard rule for the security writer; the doctrine and the `security-test-writer` agent point here.

- A test is `access`, `forgery` or `secret` when the behavior it proves has that kind. `.claude/skills/gaia/references/spec/spec-template.md` (`## Behaviors`) owns the kinds and `.gaia/scripts/spec/behaviors.mjs` their list.
- The security writer writes those tests from the stated rule and the frozen interface, never from the code, so a test cannot repeat the code's mistake.
- When a security test fails, fix the code once; never weaken or edit the test.
- Only the maintainer rules a security test wrong, and only the maintainer retires one.

## Checks

1. Run `node .gaia/scripts/spec/test-stage-check.mjs --plan-dir <PLAN_DIR> [--spec <SPEC>]` and `bash .gaia/scripts/spec/plan-verify.sh <PLAN_DIR> [--spec <SPEC>]`, which owes the lines under `running`. Their refusals are listed in the script headers; this page lists none. A failure is fixed in the lists and both are re-run once, then the stage halts with the reason. The plan check also carries the self-check rules; the header of `.gaia/scripts/spec/plan-self-check-lib.sh` owns them, the `(new)` marker and the waiver grammar. A test file the stage declares new in a task doc's `## Files to touch` carries the `(new)` marker. The stage never writes, edits or removes a self-check waiver line; a flag its one fix does not clear halts the stage like any other failure, and the re-plan is the fix.
2. Dispatch one review lens through `.claude/skills/gaia/references/spec/lens-dispatch.md`: read it whole, fill its shared preamble from the test-stage column (the row owns the `<CODE_MAP_PATH>` value), and write findings to `<PLAN_DIR>/test-stage-findings/`, pre-cleared and classified as that file says. After the folder's pre-clear and before the dispatch, run `node .gaia/scripts/spec/test-stage-check.mjs --plan-dir <PLAN_DIR> [--spec <SPEC>] --digest <PLAN_DIR>/test-stage-findings/digest.md` and keep the hash it prints on stdout; the script alone writes the digest, and the stage never writes digest content. Before each dispatch, the re-dispatch after a no-op included, recompute the file's hash (`shasum -a 256 <PLAN_PATH>/test-stage-findings/digest.md`, or `sha256sum` where that is absent), where `<PLAN_PATH>` is `<PLAN_DIR>` relative to the repo root, the form the `.claude/settings.json` allow entries match. Dispatch on the lens-dispatch digest cells only when the digest exists and its hash matches the kept one. When the script exited non-zero, or the digest is gone or its hash differs, print `Test-stage digest unavailable; the lens reads the whole plan this run.` once and dispatch on the `Fallback artifact and First Read (digest unavailable)` cells instead. The lens, id prefix `TST`, confirms every listed test proves a behavior the SPEC states, that the cap above holds, and that every test and phase gate obeys `## Phase placement`, reading each task's phase from the task-graph rows and each gate from its phase entry. When it has a code map, it uses it only to locate existing test files and never derives an expected behavior from it. Apply its findings to the lists and re-run both checks. When applying them added, moved or widened a Test line, or changed which tests a phase gate runs, run this step once more on a fresh pre-clear and digest, apply that pass's findings and re-run both checks, with no third pass.
3. Only after both checks pass, write `TEST-STAGE` with `status: ran` and the date.

## Recording

Close a `gaia-test` run on the plan's own ref, separate from the `gaia-plan` run: `bash .gaia/scripts/usage.sh record spec:<SPEC-NNN> --workflow gaia-test` for a spec-derived plan, `bash .gaia/scripts/usage.sh record plan:<PLAN-NNN> --workflow gaia-test` for a spec-less one. Never block the stage on its failure.

## Re-run

Run on a saved plan, the stage writes `running` again and replaces the previous Test lines, the closing phase entry, each `- Security writer:` line, the closing phase's `## Kickoff outline` line and any gate run moved by `## Phase placement` in `orchestrator-parts.md`, then re-renders; it never leaves two sets.

## Auto mode

No question is asked. A check that fails twice halts with the reason.
