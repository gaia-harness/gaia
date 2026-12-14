# PR review

Contents: Placeholders; 1. Skip a review that already ran; 2. Read the required checks once; 3. Build the bundle and open the record; 4. Dispatch the reviewer; 5. Dispose every finding; 6. Route each fix; 7. Publish and confirm; Unattended runs.

This page owns the PR review's procedure for a pull request `gaia audit run` does not audit: one read-only, unanchored `pr-reviewer` dispatch per pull request, the record of its outcome, the main thread's disposition of each finding and the route each fix takes. Never run this page for a pull request `gaia audit run` audits: a specialist audit on its specialist route runs its own PR review, and the audit and the light route by design run none (`wiki/concepts/Audit Driver.md`, `## Routes`). The merge hook's bypasses and `gaia wiki chain finish` refuse until this page's review is complete or a clean audit of the head stands in (step 7). The reviewer's judgment is `.claude/agents/pr-reviewer.md`. Each script's header owns its arguments, output lines and exit codes; this page names the calls and their order.

## Placeholders

`<RESOLVED_ROOT>` is the checkout that holds the PR branch. `<RUN_FOLDER>` is the branch's run folder at its main-checkout absolute path (`.claude/doctrine/execution.md`, `## Run folder`). `<N>` is the PR number. Scratch files (the reviewer's output, the guard's snapshots) live in the session's scratchpad directory, never under `.gaia/local/`: a file there reads as a change to the audit state the guard watches. When the session lists no scratchpad, `<scratchpad>` is a folder made once with `mktemp -d "${TMPDIR:-/tmp}/pr-review-scratch.XXXXXX"`. The `rm -rf` guard refuses paths there, so remove the bundle directory at step 3's times with `find <bundle dir> -depth -delete`, and the folder itself when the run ends with `find <folder> -depth -delete`.

## 1. Skip a review that already ran

The review runs once per pull request and never re-runs on its own fixes or on a later HEAD. A later commit that is not a recorded fix needs an audit of that head (`wiki/concepts/PR Merge Workflow.md`, `## Run the audit`). Read the record first:

```bash
bash .gaia/scripts/pr-review-record.sh read --run-folder <RUN_FOLDER>
```

A record whose `pr` is `<N>` and whose `outcome` is `ran` means no dispatch: go to step 5 and continue from the first finding with no disposition, or the first `fix` finding not yet `fixed`. A record whose `outcome` is `not-run` is a stop a human decides (step 4's question). Exit 5 (unreadable, or findings changed after the outcome) stops `needs-human` with the printed line. No record, a record keyed to another PR, or one with no outcome yet (a session that ended mid-dispatch) continues at step 2. The PR body's section is never read as the record: the merge hook's bypasses and `gaia wiki chain finish` refuse a pull request with neither a local record nor a clean audit of its head, so a run from a clone that lacks both runs the review there (`wiki/decisions/PR Review Step.md`).

## 2. Read the required checks once

```bash
gh pr checks <N> --required
```

Read it once, before the dispatch. A failing required check is handled first, the way `wiki/concepts/PR Merge Workflow.md` `#### Before the first audit: verify your own work` handles a red row (read the failing job's log: a flake wants a re-run, a defect a repair). A pending check does not hold the review: dispatch without waiting for it.

## 3. Build the bundle and open the record

Build the bundle into a new, empty directory from `mktemp -d <scratchpad>/pr-review-bundle.XXXXXX` (`<scratchpad>` is this session's scratchpad directory), never under `.gaia/local/`. Remove it with `rm -rf <bundle dir>` once step 4 ends, or at once when this step stops or `open` prints `exists`; the record keeps no path to it, and a retry builds a fresh one:

```bash
bash .gaia/scripts/pr-review-bundle.sh --root <RESOLVED_ROOT> --pr <N> --out <bundle dir>
```

Exit 1 is the fork refusal: stop, run nothing else but the bundle removal, and follow `wiki/concepts/PR Merge Workflow.md` `## First step: refuse a fork PR`. Exit 2 stops `needs-human` with the printed line.

Then open the record, with `<head>` the full sha of `git -C <RESOLVED_ROOT> rev-parse HEAD`:

```bash
bash .gaia/scripts/pr-review-record.sh open --root <RESOLVED_ROOT> --run-folder <RUN_FOLDER> --pr <N> --head <head> --bundle <bundle dir>
```

`opened` continues at step 4. `exists` means a review for this PR already has an outcome: no dispatch, go to step 5.

<!-- gaia:maintainer-only:start -->
In this repo, on a PR wholly out of audit scope, the CHANGELOG gate's merge-time check and the advisory-check read (`wiki/concepts/PR Merge Workflow.md` `### 4. Merge`, the two maintainer steps) run before this step, so any commit they make precedes the reviewed head and the out-of-scope commit check never counts it.
<!-- gaia:maintainer-only:end -->

## 4. Dispatch the reviewer

Each attempt runs in this order, and no `pr-review-record.sh` call runs between `snapshot` and `compare`, so the record's own writes never read as a change:

1. Pre-clear the output path: `rm -f <scratchpad>/pr-review-<N>.json`.
2. `bash .gaia/scripts/pr-review-record.sh attempt-open --run-folder <RUN_FOLDER>` prints the attempt number `<n>`.
3. `bash .gaia/scripts/pr-review-guard.sh snapshot --root <RESOLVED_ROOT> --run-folder <RUN_FOLDER> --pr <N> --out <scratchpad>/pr-review-before.json`. Exit 1 (a dirty tree) stops `needs-human` with the printed line, before any dispatch.
4. Dispatch, with exactly two lines in the prompt:

   ```text
   Agent(
     subagent_type: "pr-reviewer",
     prompt: "Bundle: <bundle dir>
     Output: <scratchpad>/pr-review-<N>.json"
   )
   ```

5. Wait on the output file and never classify when the `Agent` call returns (`.claude/rules/subagent-dispatch.md`).
6. `bash .gaia/scripts/pr-review-guard.sh compare --before <scratchpad>/pr-review-before.json --after <scratchpad>/pr-review-after.json --output-file <scratchpad>/pr-review-<N>.json`. Exit 1 stops `needs-human` with the printed line: no `attempt-close`, no disposition and no commit is made, and the human decides what the reviewer's change means.
7. Classify the file: `bash .gaia/scripts/audit-noop-detect.sh --shape agent-report-file --path <scratchpad>/pr-review-<N>.json`, with no count, since the finding count is unknown.
8. `bash .gaia/scripts/pr-review-record.sh attempt-close --run-folder <RUN_FOLDER> --n <n> --classifier-exit <the classifier's exit>`.
9. On classifier exit 0, `bash .gaia/scripts/pr-review-record.sh outcome --run-folder <RUN_FOLDER> --findings <scratchpad>/pr-review-<N>.json`. Exit 0 records the findings: go to step 5. Exit 3 is a schema refusal, recorded on the attempt as a no-op.

A no-op (classifier exit 1) or a schema refusal on attempt 1 re-dispatches once, from item 1. The same on attempt 2 records the review not run, publishes the section (step 7) and stops `needs-human`:

```bash
bash .gaia/scripts/pr-review-record.sh not-run --run-folder <RUN_FOLDER> --reason "reviewer silent twice"
```

This departs from `.claude/rules/subagent-dispatch.md`'s inline ending on purpose: a review written by the main thread would be anchored on the audit ledger, so a human decides instead. An interactive run asks one `AskUserQuestion` with header `PR review`, naming the not-run line, with options `Hold (Recommended)` (leave the PR open and stop) and `Retry review` (rebuild the bundle, reopen the record with `open --retry`, and dispatch again from item 1). The merge hook's bypasses and `gaia wiki chain finish` stay refused while the record says not run and no clean audit covers the head.

An `Agent` call refused because `pr-reviewer` is not a loaded agent dispatched nothing and is not a no-op. Record it and stop `needs-human`, telling the human to relaunch the session (Ctrl+C, then `claude`) so the agent definition loads:

```bash
bash .gaia/scripts/pr-review-record.sh attempt-close --run-folder <RUN_FOLDER> --n <n> --dispatch-failed
bash .gaia/scripts/pr-review-record.sh not-run --run-folder <RUN_FOLDER> --reason "reviewer agent not loaded"
```

The relaunched session reopens the record with `open --retry` and dispatches from item 1.

## 5. Dispose every finding

The main thread, which may read the audit ledger, decides each finding, recording it with:

```bash
bash .gaia/scripts/pr-review-record.sh dispose --run-folder <RUN_FOLDER> --id pr-<n> --disposition <d> [--reason <text>] [--issue <n>] [--basis <b>]
```

- Fix by default. The disposition set and its rules (the reason, basis and Critical or security-class rules) are the dispositions section of `.gaia/scripts/pr-review-record-lib.sh`, `dismiss` among them, whose reason cites the evidence that makes the finding not a defect. The record script refuses a disposition its rule forbids, prints the line, and leaves the finding undecided.
- Every review finding counts as branch-authored, so `divert` and the audit's outside-branch exceptions never apply. Never pass `--severity` or `--security` to change a finding's class: the class is the reviewer's.
- A finding that repeats one the audit already disposed is new only when it carries evidence that disposition did not weigh, such as a failing input the audit's reason did not consider; then it is disposed like any new finding, `fix` by default. Without such evidence it takes `dismiss` with the reason `audit already disposed this: <the audit's reason>`.
- `file` goes through `.gaia/scripts/file-tech-debt.sh` (the `file-tech-debt` skill says how to call it), and its `--issue` is the issue number that prints. With no issue number (a refusal, a failure, no issue backend) the finding is not filed: dispose it another way.

Fixes go ahead without a question. Once every finding has a disposition, print the report:

```bash
bash .gaia/scripts/pr-review-gate.sh report --run-folder <RUN_FOLDER>
```

It prints the tally line, then one line per finding left unfixed with its reason. A security-class finding's file, line, summary and failure scenario stay in the local record: what the main thread prints, publishes, files or puts in a park detail about one is only the redacted line the report and the section carry.

## 6. Route each fix

For each finding disposed `fix`:

```bash
bash .gaia/scripts/pr-review-record.sh route-fix --root <RESOLVED_ROOT> --run-folder <RUN_FOLDER> --id pr-<n>
```

It prints the route:

- `audit <label>`: the audit's path classes put the path in scope, so the repair needs an audit this page cannot give. Stop `needs-human` with the route line: the human repairs it, then the PR runs `gaia audit run` (`wiki/concepts/PR Merge Workflow.md`, `## Run the audit`).
- `body`: correct the claim in the PR body with `gh pr edit <N> --body-file`, keeping its `## PR review` section and every `Closes`, `Refs` and `Part of` line, then record `fixed` with no `--commit`.
<!-- gaia:maintainer-only:start -->
- `changelog`: fix the entry with the CHANGELOG gate's correction commit (`wiki/concepts/PR Merge Workflow.md` `## CHANGELOG gate (maintainer-only)`), then record `fixed --commit <sha>`, which lists the commit as a review fix so the out-of-scope commit check never counts it.
<!-- gaia:maintainer-only:end -->
- Exit 4, printing `PR review: fix needs a human on an unowned path: <path>`: no path class puts the path in scope. Stop `needs-human` with that line. A human repairs it and the main thread records `fixed --commit <sha>` with the repair commit, which keeps it out of the out-of-scope commit check. A further repair commit is cleared by an audit (step 1).

The record accepts a `--commit` only when it comes after the reviewed head and changes the finding's own file. A repair that lands only in another file (a caller, a config) is not recorded: run `gaia audit run` on the new head, whose clean record clears the merge (`wiki/concepts/PR Merge Workflow.md`, `## Run the audit`).

## 7. Publish and confirm

After every disposition change, and always before `gh pr merge`, rewrite the PR body's section from the record:

```bash
bash .gaia/scripts/pr-review-gate.sh publish --root <RESOLVED_ROOT> --pr <N>
```

Then confirm, with `--out-of-scope` on a PR the merge hook's out-of-scope bypass or `chore(deps)` waiver clears (`wiki/concepts/PR Merge Workflow.md`, `## Run the audit`):

```bash
bash .gaia/scripts/pr-review-gate.sh check --root <RESOLVED_ROOT> --pr <N> [--out-of-scope]
```

Exit 0 ends the step. `check` also exits 0 when the audit driver's clean record covers the PR's current head, which is how a commit after the review is cleared (step 1). A driver record for that head that does not pass the merge hook's record check (not clean, or clean for another pull request, head, base or driver) refuses even a complete review. When the printed line names a `git fetch` to run first, run it and rerun `check`; otherwise report it to the user and do not merge. Exit 1 prints one or two `PR review:` lines, a line about the audit record first when there is one; resolve each from the step that owns it. Exit 2 (root, `gh` or the PR unreadable, or a clean record whose record check is not loadable) stops `needs-human` with the printed line. The merge hook's bypasses and `gaia wiki chain finish` refuse until the review is complete or that clean record exists.

## Unattended runs

An unattended run follows every step above, minus printing to a human:

- It records every disposition: a finding it does not fix it files or dismisses. The report's lines go into the run's final report.
- Every `needs-human` stop on this page (a dirty tree, a guard change, an unreadable record, a not-run review, an unowned-path fix) parks instead of asking, before any question, with the printed line as the detail; for a security-class finding the detail is the report's redacted line:

```bash
bash <RESOLVED_ROOT>/.gaia/scripts/autonomy-park.sh --reason question --pr <N> --detail "<the printed line>"
```

- It merges only once `pr-review-gate.sh check` passes, and never past a stop.
