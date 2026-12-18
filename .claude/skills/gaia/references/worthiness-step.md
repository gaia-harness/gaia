# Worthiness step

Contents: When it runs; The step (route, evaluate, fix, judge again, delete, file, report); The late pass.

This page owns the worthiness audit's dispatch and verdict routing. The work lifecycle and `/gaia-debt` follow it. Which test to write and at which layer is `.claude/doctrine/testing.md`. The evaluator's judgment is `.claude/agents/worthiness-evaluator.md`; the merge-time presence check that backs this step up is `wiki/decisions/Worthiness Presence Gate.md`.

## When it runs

The work lifecycle and `/gaia-debt` run this step. When `route` returns an empty result (no in-scope test changed on the branch), the step ends there with no evaluator dispatch; the merge-time presence gate allows such a branch.

The caller's main thread runs the step once the draft PR is open, before the pre-audit verification and `gaia audit run`, so a fix the step makes lands before the audit. The audit runs its own worthiness pass, which records verdicts and fixes nothing (`wiki/concepts/Audit Driver.md`).

<!-- gaia:maintainer-only:start -->
In this repo a fix commit lands first.
The self-review (`**Review the branch the way the audit will.**`) and the verification (`bash .gaia/tests/verify-harness.sh branch`) run next, in the order `wiki/concepts/PR Merge Workflow.md` (`#### Before the first audit: verify your own work`) sets, then the first audit (`#### Run it`).
<!-- gaia:maintainer-only:end -->

A residual this step records defers a Minor on the branch's own test (`finding` builds every verdict as a Minor) by `wiki/concepts/Audit Disposition and Debt Fix.md` (`## Findings on lines the branch wrote`). `settle --as residual` takes no criterion and is the audit driver's leftover record, never this step's. When no criterion holds, the test takes the Fix step, or, when the fix is too large, the step parks it. Every park on this page ("park it", "parked", "parks") means: in an unattended run (the autonomy switch is live, or the session is not an interactive terminal `claude` session), run `bash .gaia/scripts/autonomy-park.sh --reason question --pr <pr> --detail "<each test and why no criterion holds for it>"` and then stop, so the PR shows the park; an interactive run stops and says why. Otherwise each one goes through `defer`, passing `--criterion <n>`, the rubric criterion that holds for that test; the script refuses a missing one or a value outside 1 to 5, and records it in the residual's reason:

```bash
bash .gaia/scripts/worthiness-step.sh defer --run-folder <RUN_FOLDER> --file <file> --full-name <fullName> --signal <signal> \
  --first-line <firstLine> --reason <artifact> --criterion <n> --pr <pr>
```

`<RESOLVED_ROOT>` is the working root. `<RUN_FOLDER>` is the run folder `.claude/doctrine/execution.md` names, at its main-checkout absolute path. Scratch files live in the session's scratchpad directory.

## The step

### 1. Route

Run `prune` first, then `route` into a scratchpad file:

```bash
bash .gaia/scripts/worthiness-step.sh prune --root <RESOLVED_ROOT> --run-folder <RUN_FOLDER>
bash .gaia/scripts/worthiness-step.sh route --root <RESOLVED_ROOT> --run-folder <RUN_FOLDER> > <route file>
```

Exit 3 stops the step: surface the reason on stderr. An array whose every element is `keep` or `settled`, or an empty array, ends the step with no dispatch and no commit.

### 2. Evaluate

For the tests whose route is `evaluate`: pre-clear a scratchpad verdict file with `rm -f`, then dispatch `Agent(subagent_type: "worthiness-evaluator")`. The prompt holds a `Verdict file: <path>` line, says the file is JSON, and lists one `Test: <file> › <fullName>` line per test. When the PR title's type is `fix`, the prompt also holds one `Fix defect: <one sentence>` line per distinct defect the issue or request states, and says each listed `Test:` new on the branch beyond the one that reproduces each listed defect is a `delete` with artifact `surplus-fix-test: <the test that reproduces its defect>`, under the evaluator's hard delete constraints. Wait for the completion notification, then classify the file:

```bash
bash .gaia/scripts/audit-noop-detect.sh --shape agent-report-file --path <verdict file> --expect-count <n>
```

A second no-op is a HALT: stop and say why, because the caller wrote the code under judgment and an absent verdict is not a keep. This departs from the general inline ending (`wiki/concepts/Workflow Doctrine.md`, `### The terminal action`) deliberately: the caller cannot legitimately do the work itself. Then record against the route file and route again:

```bash
bash .gaia/scripts/worthiness-step.sh record --root <RESOLVED_ROOT> --verdicts <verdict file> --expect <route file>
```

### 3. Fix

Tests routed `fix` go to one fresh `general-purpose` fixer on `model: "sonnet"`. Its prompt carries the working root, the expected-tree check, the editable list, each test's `artifact`, and the audit fixer's prohibitions: no state-changing git, no edit outside the list. The editable list is the listed test files. It writes a JSON result array to a scratchpad file and returns a short summary. `audit-fix-verify.sh` does not apply, because no dispositions file exists.

The caller then confirms every changed path is in the list, runs the Quality Gate, commits with a `test(<scope>):` subject, pushes, and runs `settle --as fixed` for each fixed test at its new signal. A fixer entry of `cannot_fix` or `disputed` is deferred when a criterion holds, else parked. A second fixer no-op, a second Quality Gate failure or an edit outside the list stops the step with no commit.

### 4. Judge again once

Return to route and evaluate what it now names, so the changed tests are judged a second time after the fix commit; the latest verdict at a signal wins, so the new one replaces the stored `fix`. A `residual` route is deferred when a criterion holds, else parked. A `delete` from this judgment takes the Delete step.

### 5. Delete

With a human, ask one `AskUserQuestion` (header `Test delete`) per test: `Confirm the delete` (Recommended) or `Keep the test`, rendering the cited evidence inline. An approved delete goes to the same fixer, then the Quality Gate, a commit and a push. A refused delete runs `settle --as refused` and records no residual. With no human, keep the test and defer it when a criterion holds, else park it.

### 6. File

This step runs from a route read after the last fix commit, because a `file` element read earlier carries a stale `firstLine`. For each `file` element, write it to a scratchpad file, build the finding, and run the filer with an outcome file in the run folder:

```bash
bash .gaia/scripts/worthiness-step.sh finding --entry <element file> > <finding file>
bash .gaia/scripts/file-tech-debt.sh file --finding <finding file> --outcome-file <RUN_FOLDER>/worthiness-filing-outcome.jsonl
```

Read the stdout word; a non-zero exit does not stop the step. One arm per word:

- `filed` or `matched`: `settle --as filed`.
- `diverted`: `settle --as filed`, so the test never re-files and never writes a second local record.
- `refused-authored`: the site proved branch-authored, so the verdict is never filed. Take the Fix step for it when the rubric fixes it. Otherwise, when a criterion holds, `defer --first-line <firstLine> --reason <artifact> --criterion <n>`, from the element; else park it.
- `failed`, `absent` or `transient`: list it in the caller's summary and leave it unsettled.

### 7. Report

Residuals, refused deletes and filings go in the caller's summary.

## The late pass

After `gaia audit run` ends `audit clean` and before the merge, the main thread runs `route` again, because a test can still reach it unjudged: one the audit's worthiness pass left at `evaluate` (its evaluator failed) or never routed (`route` did not answer). The audit already recorded every other non-`keep` verdict as a residual. The late pass recommends a residual where a criterion holds. Each route value has one arm:

- `keep`, `settled`: nothing.
- `evaluate`: the Evaluate step. It moves no HEAD. Route again afterwards.
- `file`: the File step.
- `residual`: defer it, from the element, when a criterion holds, else park it.
- `fix`, `delete`: a `delete` element with `authored: false` is not the branch's test, so it takes the File step like a `file` element, never a residual, and stays off the list. With a human, print the other tests as one review list (`.claude/rules/user-questions.md`), each with its evidence and its recommendation: a residual when a criterion holds, else a repair; then ask `Accept all as recommended (Recommended)` or `Revise`. Each option whose answer can include a repair states in its description that a repair moves the head, so the audit runs again. The question never offers tech debt. A test left at a residual is deferred as above, and those deferrals run first; an unattended run defers each test whose criterion holds and parks once for the rest, naming every one of them in that park's `--detail`, since no human can approve moving a clean audit's head. Then the Fix step takes only the tests left at a repair or picked to repair, followed by the Judge again step; a picked delete goes straight to the Delete step's fixer, Quality Gate, commit and push. Either moves the head, so the audit runs again per `wiki/concepts/PR Merge Workflow.md` `## Run the audit`.

A residual decided here is recorded in the run folder (`recorded-residuals.jsonl`), which the next `gaia audit run` on this pull request reads: its summary comment lists each recorded test under `Residuals (found, not fixed)` with its reason, and `/gaia-residue` takes it from there. A residual deferred after the last audit run, with no head move to run another, reaches no summary comment, and neither does one recorded in another clone's run folder.
