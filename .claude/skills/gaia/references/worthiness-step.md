# Worthiness step

Contents: Defer or park; The step (route, evaluate, fix, judge again, delete, file, report); The late pass.

Judges every test the branch changed, then fixes, deletes, defers or files the ones that fall short. The work lifecycle and `/gaia-debt` run it on the main thread: `## The step` once the draft pull request is open, before the pre-audit verification and `gaia audit run`, and `## The late pass` after a clean audit.

<!-- gaia:maintainer-only:start -->
In this repo the verification is `bash .gaia/tests/verify-harness.sh branch`. Its place in the order: `wiki/concepts/PR Merge Workflow.md` (`#### Before the first audit: verify your own work`).
<!-- gaia:maintainer-only:end -->

Which test to write and at which layer is `.claude/doctrine/testing.md`.

In the commands, `<RESOLVED_ROOT>` is the working root and `<RUN_FOLDER>` is the run folder `.claude/doctrine/execution.md` names, as an absolute path in the main checkout. The other values come from the test's element in the route list. Scratch files go in the session's scratchpad directory.

## Defer or park

A verdict on a test the branch wrote is never waived. Where a step below says "defer or park", first read the five criteria in `wiki/concepts/Audit Disposition and Debt Fix.md` (`## Findings on lines the branch wrote`), then:

- **Defer** the test when one of them holds for it. `<n>` is its number:

  ```bash
  bash .gaia/scripts/worthiness-step.sh defer --run-folder <RUN_FOLDER> --file <file> --full-name <fullName> --signal <signal> \
    --first-line <firstLine> --reason <artifact> --criterion <n>
  ```

  Never use `settle --as residual` for this: it records no criterion.
- **Park** when none holds. An interactive session stops and says why. An unattended one (the autonomy switch is live, or this is not an interactive terminal `claude` session) runs this once for all such tests, then stops:

  ```bash
  bash .gaia/scripts/autonomy-park.sh --reason question --pr <pr> --detail "<each test and why no criterion holds for it>"
  ```

## The step

### 1. Route

```bash
bash .gaia/scripts/worthiness-step.sh prune --root <RESOLVED_ROOT> --run-folder <RUN_FOLDER>
bash .gaia/scripts/worthiness-step.sh route --root <RESOLVED_ROOT> --run-folder <RUN_FOLDER> > <route file>
```

On exit 3, stop and show the reason from stderr. When the list is empty, or every route is `keep` or `settled`, the step is done. Otherwise each route names its step: `evaluate` 2, `fix` 3, `residual` 4, `delete` 5, `file` 6.

### 2. Evaluate

Remove any old verdict file with `rm -f`, then dispatch `Agent(subagent_type: "worthiness-evaluator")` for the tests routed `evaluate`. The prompt holds:

- `Verdict file: <path>`, and that the file is JSON
- one `Test: <file> › <fullName>` line per test
- only when the pull request title's type is `fix`: one `Fix defect: <one sentence>` line per distinct defect the issue or request states, and that each listed test that is new on the branch, beyond the one that reproduces each defect and the other cases of that defect's case table, is a `delete` with artifact `surplus-fix-test: <the test that reproduces its defect>`, under the evaluator's hard delete constraints

After the completion notification, check the file:

```bash
bash .gaia/scripts/audit-noop-detect.sh --shape agent-report-file --path <verdict file> --expect-count <number of tests>
```

On a no-op, dispatch once more. A second no-op is a HALT: stop and say why. Never judge the tests yourself: you wrote the code under judgment, and an absent verdict is not a keep. This departs from the general inline ending (`wiki/concepts/Workflow Doctrine.md`).

Then record the verdicts and run `route` again:

```bash
bash .gaia/scripts/worthiness-step.sh record --root <RESOLVED_ROOT> --verdicts <verdict file> --expect <route file>
```

### 3. Fix

A fix too large for this pull request: defer or park the test. Send the others to one fresh `general-purpose` agent on `model: "sonnet"`. Its prompt holds the working root, each test with its `artifact`, the test files it may edit (only those that hold the listed tests), that it runs no git command that changes state, and the path of a JSON array to write, one element per test: `fixed`, `cannot_fix` or `disputed`, with the reason. Check that file as in step 2.

1. Check that only listed files changed.
2. Run the Quality Gate, commit as `test(<scope>): ...` and push.
3. Run `route` again for the new signals, and record each fixed test with its new one:

   ```bash
   bash .gaia/scripts/worthiness-step.sh settle --run-folder <RUN_FOLDER> --file <file> --full-name <fullName> --signal <signal> --as fixed
   ```

4. Defer or park each `cannot_fix` and `disputed` test.

A second no-op of the fixer, a second failure of the Quality Gate or an edit outside the list stops the step with no commit.

### 4. Judge again, once

Run steps 1 and 2 for the tests the fix changed. A test now routed `residual` fell short a second time: defer or park it, never fix it again. A `delete` goes to step 5.

### 5. Delete

Never delete a test without a person's yes. Show the evidence and ask one `AskUserQuestion` per test, header `Test delete`: `Confirm the delete` (Recommended) or `Keep the test`.

- Confirmed: a fixer as in step 3 deletes it, then the Quality Gate, a commit and a push.
- Kept: run the `settle` command of step 3 with `--as refused`.
- Nobody present: keep the test, and defer or park it.

### 6. File

Run `route` again after the last commit, because a commit moves `firstLine`. Write each `file` element to a scratch file, then:

```bash
bash .gaia/scripts/worthiness-step.sh finding --entry <element file> > <finding file>
bash .gaia/scripts/file-tech-debt.sh file --finding <finding file> --outcome-file <RUN_FOLDER>/worthiness-filing-outcome.jsonl
```

Go by the word on stdout, also when the exit code is not zero:

- `filed`, `matched` or `diverted`: run the `settle` command of step 3 with `--as filed`.
- `refused-authored`: the branch wrote the test, so it is never filed. Take the Fix step for it. When the fix is too large, `defer --first-line <firstLine> --reason <artifact> --criterion <n>`, or park.
- `failed`, `absent` or `transient`: leave it, and name it in your report.

### 7. Report

Name every deferred test, refused delete and filing in your summary.

## The late pass

After `audit clean` and before the merge, run `route` again: the audit can leave a test unjudged. Every other verdict that is not a `keep` is already recorded. By route:

- `keep`, `settled`: nothing.
- `evaluate`: step 2, then go through this list again with the new routes.
- `file`: step 6.
- `residual`: defer or park it.
- `fix`, `delete`: a `delete` with `authored: false` takes the File step like a `file` element, never a residual. For the others, a repair moves the head of a clean audit, so the audit runs again.
  - Nobody present: an unattended run defers each test whose criterion holds and parks once for the rest. It repairs nothing.
  - With a person: print one review list (`.claude/rules/user-questions.md`), each test with its evidence and its recommendation: a residual when a criterion holds, else a repair. After a clean audit criterion 4 usually holds. Then ask `Accept all as recommended (Recommended)` or `Revise`. Each option that can include a repair says in its description that the audit then runs again. Never offer tech debt.

    After the answer, tests left at a residual are deferred, and those deferrals run first. Then the Fix step takes only the tests left at a repair or picked to repair, followed by step 4. A delete the person picked goes straight to the fixer of step 5. After any commit, go back to `wiki/concepts/PR Merge Workflow.md` `## Run the audit`.

Name each test deferred here in your report: with no further audit run, it reaches no summary comment.
