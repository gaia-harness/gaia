# PR review

Contents: 1. Skip a review that already ran; 2. Read the required checks once; 3. Build the bundle and open the record; 4. Dispatch the reviewer; 5. Dispose every finding; 6. Route each fix; 7. Publish and confirm; Stop for a human.

One read-only review of a pull request that `gaia audit run` does not audit. Never run it for one that it audits, nor for one that is exempt from both (`wiki/concepts/PR Merge Workflow.md`, `## Run the audit`).

`<ROOT>` is the checkout that holds the branch, `<RUN_FOLDER>` the branch's run folder as an absolute path in the main checkout (`.claude/doctrine/execution.md`, `## Run folder`), `<N>` the pull request, and `<scratch>` this session's scratchpad directory. Write no file of your own under `.gaia/local/`: the guard reads it as a change by the reviewer.

A script's exit code that a step does not name is a stop for a human, with the line it printed.

## 1. Skip a review that already ran

A pull request is reviewed once, and not again after its fixes. A later commit that is not a recorded fix needs `gaia audit run` instead.

```bash
bash .gaia/scripts/pr-review-record.sh read --run-folder <RUN_FOLDER>
```

- A record for `<N>` with the outcome `ran`: dispatch nothing. Go on at step 5 with the first finding that has no disposition or whose fix is not `fixed`.
- A record for `<N>` with the outcome `not-run`: do `### No review` without its first command.
- Exit 1 with `no review record`, a record for another pull request, or one without an outcome: go on with step 2.

A `## PR review` section in the pull request's body does not count as a record.

## 2. Read the required checks once

```bash
gh pr checks <N> --required
```

When it lists no check, run `gh pr checks <N>` and treat GAIA's own CI jobs there as the required ones: the names this prints.

```bash
bash .gaia/scripts/required-ci-checks.sh jobs --owner <owner> --repo <repo> --pull-requests-into <base branch>
```

A failing required check is handled first: read its log, run a flake again, repair a defect. A pending check does not hold the review: dispatch without waiting for it.

## 3. Build the bundle and open the record

Make a new folder with `mktemp -d <scratch>/pr-review-bundle.XXXXXX`. Remove it with `rm -rf <bundle folder>` when step 4 ends, or as soon as this step stops or prints `exists`.

```bash
bash .gaia/scripts/pr-review-bundle.sh --root <ROOT> --pr <N> --out <bundle folder>
```

Exit 1 means the pull request comes from a fork: stop, and follow `wiki/concepts/PR Merge Workflow.md` `## First step: refuse a fork PR`.

```bash
bash .gaia/scripts/pr-review-record.sh open --root <ROOT> --run-folder <RUN_FOLDER> --pr <N> --head <full sha of HEAD in ROOT> --bundle <bundle folder>
```

`opened`: go on. `exists`: this pull request already has an outcome, so go to step 5.

<!-- gaia:maintainer-only:start -->
In this repo, on a pull request wholly out of audit scope, do the two maintainer steps of `wiki/concepts/PR Merge Workflow.md` `### 4. Merge` (the CHANGELOG check and the advisory check) before this step, so that a commit they make is part of the reviewed head.
<!-- gaia:maintainer-only:end -->

## 4. Dispatch the reviewer

Do these in order, and call `pr-review-record.sh` nowhere between items 3 and 6:

1. `rm -f <scratch>/pr-review-<N>.json`
2. `bash .gaia/scripts/pr-review-record.sh attempt-open --run-folder <RUN_FOLDER>` prints the attempt's number `<n>`.
3. `bash .gaia/scripts/pr-review-guard.sh snapshot --root <ROOT> --run-folder <RUN_FOLDER> --pr <N> --out <scratch>/pr-review-before.json`. Exit 1 means uncommitted changes: stop for a human.
4. Dispatch, with exactly these two lines as the prompt:

   ```text
   Agent(
     subagent_type: "pr-reviewer",
     prompt: "Bundle: <bundle folder>
     Output: <scratch>/pr-review-<N>.json"
   )
   ```

5. Wait until the output file is there, or the agent has ended without writing it. The return of the `Agent` call is neither: the agent may still be working.
6. `bash .gaia/scripts/pr-review-guard.sh compare --before <scratch>/pr-review-before.json --after <scratch>/pr-review-after.json --output-file <scratch>/pr-review-<N>.json`. Exit 1 means something changed during the review: stop for a human, and record, dispose and commit nothing.
7. `bash .gaia/scripts/audit-noop-detect.sh --shape agent-report-file --path <scratch>/pr-review-<N>.json`
8. `bash .gaia/scripts/pr-review-record.sh attempt-close --run-folder <RUN_FOLDER> --n <n> --classifier-exit <the exit code of item 7>`
9. When item 7 exited 0: `bash .gaia/scripts/pr-review-record.sh outcome --run-folder <RUN_FOLDER> --findings <scratch>/pr-review-<N>.json`. Exit 0: go to step 5.

When item 7 exited 1 or item 9 exited 3, there is no usable review: do items 1 to 9 once more. After a second time, do `### No review` with the reason `reviewer silent twice`. Never write the review yourself.

When the `Agent` call is refused because `pr-reviewer` is not loaded, close the attempt with `--dispatch-failed` in place of `--classifier-exit <n>`, then do `### No review` with the reason `reviewer agent not loaded`.

### No review

```bash
bash .gaia/scripts/pr-review-record.sh not-run --run-folder <RUN_FOLDER> --reason "<reason>"
```

Publish it by step 7. An unattended run then asks nothing and parks with the command in `## Stop for a human`. With the reason `reviewer agent not loaded`, in a session that still lacks `pr-reviewer`, ask nothing: tell the user to restart the session (Ctrl+C, then `claude`) so that the agent loads, and stop. Otherwise ask with `AskUserQuestion`, header `PR review`, with the reason in the question: `Hold (Recommended)` leaves the pull request open and stops; `Retry review` starts again at step 3, with `--retry` added to `open`. Nothing merges while the record says this and no clean audit covers the head.

## 5. Dispose every finding

```bash
bash .gaia/scripts/pr-review-record.sh dispose --run-folder <RUN_FOLDER> --id pr-<n> --disposition <fix | file | waive-out-of-scope | dismiss> [--reason <text>] [--issue <n>] [--basis <triage-threshold | cross-remit>]
```

- `fix` is the default, without a question. A Critical or security finding always takes it, unless its fix was dropped. When step 6 has routed a finding's fix, of any severity, and evidence shows it is not a defect, run `bash .gaia/scripts/pr-review-record.sh dropped --run-folder <RUN_FOLDER> --id pr-<n> --by <who> --evidence <text>`, then dispose it `dismiss`. When the script refuses a disposition (exit 1), the finding is still undecided: choose one the printed line allows. The severity and the security flag are the reviewer's: never change them.
- `dismiss` needs the evidence that it is not a defect as its reason.
- `file` needs a reason and the number of an issue filed with `.gaia/scripts/file-tech-debt.sh` (the `file-tech-debt` skill). When no number comes back, dispose the finding another way.
- `waive-out-of-scope` needs a reason and a basis. An unattended run never takes it: a finding it does not fix, it files or dismisses.
- A finding that repeats one the audit already disposed is new only when it carries evidence that disposition did not weigh; then it is disposed like any new finding, `fix` by default. Without such evidence it takes `dismiss` with the reason `audit already disposed this: <the audit's reason>`.

When every finding has a disposition, print the report:

```bash
bash .gaia/scripts/pr-review-gate.sh report --run-folder <RUN_FOLDER>
```

Of a security finding, print, publish, file or park only the line the report has for it: its file, line, summary and scenario stay in the local record.

## 6. Route each fix

For each finding with `fix`:

```bash
bash .gaia/scripts/pr-review-record.sh route-fix --root <ROOT> --run-folder <RUN_FOLDER> --id pr-<n>
```

- It prints `audit <label>`: stop for a human. They repair it, and the pull request then needs `gaia audit run`.
- It prints `body`: correct the pull request's body with `gh pr edit <N> --body-file <file>`, and keep its `## PR review` section and every `Closes`, `Refs` and `Part of` line. Then record it as `fixed`, without a commit.
<!-- gaia:maintainer-only:start -->
- It prints `changelog`: correct the entry by `wiki/concepts/PR Merge Workflow.md` `## CHANGELOG gate (maintainer-only)`, then record it as `fixed` with that commit.
<!-- gaia:maintainer-only:end -->
- Exit 4: stop for a human. Once they have repaired it, record it as `fixed` with their commit.

```bash
bash .gaia/scripts/pr-review-record.sh fixed --root <ROOT> --run-folder <RUN_FOLDER> --id pr-<n> [--commit <sha>]
```

The commit has to change the finding's own file. A repair that is only in another file is not recorded: run `gaia audit run` on the new head.

## 7. Publish and confirm

After every change to a disposition, and always before a merge:

```bash
bash .gaia/scripts/pr-review-gate.sh publish --root <ROOT> --pr <N>
bash .gaia/scripts/pr-review-gate.sh check --root <ROOT> --pr <N> --out-of-scope
```

The check also exits 0, with no complete review, on a pull request that `gaia audit exempt` proves changes only comments, docs or class names, unless an audit record for its head exists and does not pass the merge hook's record check.

Exit 0 ends the review: go back to the step that sent you here or, when none did, to `wiki/concepts/PR Merge Workflow.md` `### 4. Merge`. Exit 1 prints what is missing: do the step it belongs to, run a `git fetch` it names and check again, or tell the user and do not merge.

## Stop for a human

Tell the user the printed line and leave the pull request open. In an unattended run, ask nothing and park it instead, with every absolute path on this machine cut from the line:

```bash
bash <ROOT>/.gaia/scripts/autonomy-park.sh --reason question --pr <N> --detail "<the printed line>"
```

An unattended run puts the report of step 5 in its final report.
