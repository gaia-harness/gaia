# Worthiness step

For a merge that `.claude/hooks/worthiness-presence-check.sh` refused: a test the branch changed has no ledger line at its current content. `gaia audit run` judges the changed tests itself, so run this only after that refusal, on the main thread. It records verdicts and changes no test: a repair would move the head of a clean audit and cost another one.

In the commands, `<RESOLVED_ROOT>` is the working root and `<RUN_FOLDER>` is the run folder `.claude/doctrine/execution.md` names, as an absolute path in the main checkout. Scratch files go in the session's scratchpad directory.

## 1. Route

```bash
bash .gaia/scripts/worthiness-step.sh route --root <RESOLVED_ROOT> --run-folder <RUN_FOLDER> > <route file>
```

On exit 3 or 4, stop and show the reason from stderr: exit 4 names each story file whose tests cannot be read, and the merge stays refused until that file is rewritten or migrated. The tests to judge are the elements with `route: "evaluate"`.

## 2. Evaluate

Remove any old verdict file with `rm -f`, then dispatch `Agent(subagent_type: "worthiness-evaluator")`. The prompt holds `Verdict file: <path>`, that the file is JSON, and one `Test: <file> › <fullName>` line per test.

After the completion notification, check the file:

```bash
bash .gaia/scripts/audit-noop-detect.sh --shape agent-report-file --path <verdict file> --expect-count <number of tests>
```

On a no-op, dispatch once more. A second no-op is a HALT: stop and say why. Never judge the tests yourself: you wrote the code under judgment, and an absent verdict is not a keep. This departs from the general inline ending (`wiki/concepts/Workflow Doctrine.md`).

## 3. Record

```bash
bash .gaia/scripts/worthiness-step.sh record --root <RESOLVED_ROOT> --verdicts <verdict file> --expect <route file>
```

Then retry the merge. Name each `fix` and `delete` verdict in your report with its `artifact`, because it reaches no audit summary. Never tighten or delete the test on this pull request.
