# /gaia-wiki

Sync the wiki with the code, consolidate it, lint and fix it, and land everything as one commit and one pull request.

Contents: The run; Sync; Consolidate; Lint; Cost record (run end).

It takes no arguments. When some were given, whatever they say, print this once and run everything as usual:

```
Note: /gaia-wiki takes no arguments; ignoring "<arguments>" and running sync, consolidate, and lint.
```

## The run

The stages commit nothing. Every commit, push and pull request goes through `gaia wiki chain`, never through `git commit` or `gh pr` by hand.

1. **Isolate.** Take the branch name:

   ```bash
   bash .gaia/scripts/branch-name-lib.sh name wiki
   ```

   Then Read `.claude/skills/gaia/references/isolation.md` and apply it with that name as the branch, `{{SUBJECT}}` = "this wiki run", `{{WORKER}}` = "the run", `{{OWNER}}` = "this wiki run" and `{{SIBLING}}` = "another task". Remember `RESOLVED_MODE` and `RESOLVED_ROOT`: everything up to step 7 runs in `RESOLVED_ROOT`. Then run `.gaia/cli/gaia wiki chain begin`. When it fails, show its error and end the run.

2. **Sync**, by `## Sync`.

3. **Read how sync ended.** Only these lines in its summary decide what comes next:
   - `SYNC_COMPLETE: true`: go on with step 4.
   - `SYNC_PARTIAL: true`: skip steps 4 and 5. Do steps 6 to 8, and tell the user what sync said, any commits left for the next run included.
   - Neither: skip steps 4, 5 and 6, and never commit: sync stopped, or its result cannot be trusted. Do step 7, and tell the user what sync said.

4. **Consolidate**, by `## Consolidate`.

5. **Lint**, by `## Lint`.

6. **Commit.** `.gaia/cli/gaia wiki chain commit`, with no label. It does nothing when no stage changed anything. When it fails, show its message and end the run. When it refused because of changes outside the wiki, tell the user to commit or stash those and run `/gaia-wiki` again.

7. **Finish.** `.gaia/cli/gaia wiki chain finish` pushes and opens the pull request. What it prints decides:
   - `PR review: no review record for PR #<N>.`, with a non-zero exit: expected the first time. Do the review in `.claude/skills/gaia/references/pr-review.md`, then run `chain finish` again. When the review ends in `needs-human`, stop there for the user; once a page that an instruction file names is repaired, `wiki/index.md` and `wiki/meta/` aside, the pull request also needs `gaia audit run`.
   - `CI on PR #<N>: `, with exit 1: CI has not passed, or could not be read, where GitHub may not hold the merge for it. On `CHECK_FAILED`, `CONFLICTING` or `CLOSED`, give the user the line and end the run. On `TIMEOUT`, run the wait it prints in the background, then run `chain finish` again when it prints `GREEN` or `NOT_NEEDED`. When that wait prints `TIMEOUT` while a job is still running, run it again. When it prints `NO_CHECKS`, first wait as `wiki/concepts/PR Merge Workflow.md` `### 4. Merge` says for it. On any other verdict, give the user that verdict and end the run.
   - `chain finish: opened PR #<N> for <branch>; auto-merge queued, merge not yet confirmed`: go on with step 8. Nothing has merged yet. Push nothing more to the branch, except a conflict repair that step 8 sends you to.
   - Any other line with a zero exit: no pull request was opened, and the run ends. On `nothing to land` in a worktree, release it by isolation.md's `## Releasing an isolation that holds nothing`. When it left uncommitted changes or commits in place, tell the user their path and branch.
   - Any other failure: show its error, which names the next step, and end the run.

8. **Wait for the merge and clean up.** Do not run the lifecycle's audit and do not merge: `chain finish` posted the audit status and queued the merge. Run `bash .gaia/scripts/pr-wait-merge.sh --pr <N> --attempts 30` in the background, and act on its verdict when it ends:

   - **`MERGED`**: clean up by `## 8. Cleanup` in `.claude/skills/gaia/references/work-lifecycle.md`: `### Worktree entered by name in this session` for a worktree, `### Feature branch` for a feature branch. Then run `.gaia/cli/gaia wiki chain refresh-nudge` from the main checkout, and give the pull request's URL. When the session keeps its worktree, do not run `refresh-nudge`: put `<main checkout path>/.gaia/cli/gaia wiki chain refresh-nudge` under the cleanup command in the closing message.
   - **Anything else**: the wiki has not landed, so never say it has. Give the URL and the verdict, do what `wiki/concepts/PR Merge Workflow.md` `## Post-merge verification before cleanup` says for it, and keep the branch. On `AWAITING_REVIEW`, also say that another `/gaia-wiki` run before this pull request merges does the same work again. For a feature branch, tell the user to check out the base branch when they are done with the pull request; the next session start then removes the wiki branch. For a worktree, give its path and branch, and say that `## 8. Cleanup` removes it once the pull request has merged.

## Sync

Dispatch a `general-purpose` agent, model `sonnet`, description `Wiki sync`:

> You are running the GAIA wiki sync. Work in `<RESOLVED_ROOT>`. Read `.claude/skills/gaia/references/wiki/sync.md` there and follow it. Reply only with the final summary it describes, its last line included.

Relay the summary word for word.

## Consolidate

1. Dispatch a `general-purpose` agent, model `sonnet`, description `Wiki consolidate (detection)`:

   > You are running the detection stage of the GAIA wiki consolidate. Work in `<RESOLVED_ROOT>`. Read `.claude/skills/gaia/references/wiki/consolidate.md` there and follow its `## Detect`, nothing after it. Write the JSON it describes to `<output file>` with the Write tool, and reply only with the number of findings.

2. Check the file with `--report-key findings`. Without a usable file, never go on as if there were no findings: `## Apply` would record the wiki as consolidated. With one, read `.claude/skills/gaia/references/wiki/consolidate.md` and follow its `## Apply` in this conversation, with the findings in the file.

## Lint

1. Dispatch a `general-purpose` agent, model `haiku`, description `Wiki lint`:

   > You are running the GAIA wiki lint. Work in `<RESOLVED_ROOT>`. Read `.claude/skills/gaia/references/wiki/lint.md` there and follow it. Fix nothing. Reply only with the report path and the summary lines it describes.

   Relay its summary lines word for word.

2. Read `.claude/skills/gaia/references/wiki/lint-fix.md` and follow it in this conversation, then relay its summary.

## Cost record (run end)

Every ending of a run, an error or a stop included, writes one record just before its last printed line: follow `.claude/skills/gaia/references/cost-record.md` with `{{COMMAND}}` = `gaia-wiki`. The number for `--pr` is the one step 8 waited on.
