---
name: gaia-truth
description: Maintainer-only. Finds statements in GAIA's own text that the code no longer makes true, and wording that can work better for Claude, then fixes both, one pull request per area. Run before a release; `## Check a branch` runs before a pull request's first audit.
disable-model-invocation: true
---

# /gaia-truth

Contents: Check a branch; Run; Fix; Finish; Calibrate.

Maintainer-only. Thin orchestrator over `.gaia/cli/gaia-maintainer truth`, which judges, counts the money and decides when to stop. `truth --help` lists every step and flag.

It covers statements the code no longer makes true, and word choice. `/gaia-fitness` owns structural lint, and `/gaia-cleanse` owns duplication and contradiction with the wiki: a true statement repeated across files is left to `/gaia-cleanse --cross-file`.

A run can cost about its cap, $1,000 unless `--cap` says otherwise. Before `start`, show the maintainer the projection in calibration's report (`checks/report.md` in the `truth-ledger` research folder) and get their explicit go. With no such report, offer `## Calibrate` first.

## Check a branch

When to run it: `wiki/concepts/PR Merge Workflow.md` (`#### Before the first audit: verify your own work`). Run it in the pull request's worktree with everything committed, in the background, with the output in a log, because it can pass the 10-minute limit of a foreground command. It reads the commit it started on from a copy of its own, so you can edit and commit while it runs:

```bash
.gaia/cli/gaia-maintainer truth check
```

It judges the text the branch wrote and the recorded claims whose evidence the branch changed, and lists the paths and flags the branch removed that GAIA's text still names. It reads the ledger and never writes it. With no ledger on this machine, it checks only the branch's own text and the removed names.

1. To see what it would judge and the expected cost first, add `--plan`: that makes no model call. Its cap is $15 unless `--cap <usd>` says otherwise, and it needs no go from the maintainer at that cap.
2. It blocks nothing. Fix each confirmed false statement, then read each line under `Removed names still in the text`: a script found those, so one that speaks of the past on purpose stays.

   A line under `Behavior bugs` is a right sentence over wrong code: fix the code, file an issue or waive it, by `.claude/maintainers/harness-triage-threshold.md`. Then give each one a line in the pull request's body, as soon as the pull request exists: what is wrong, and `fixed`, the issue's number, or `waived` with the reason. Put a waived one under the heading that file names, and the others under `## Behavior bugs`. Of a security finding, give only the count there, never what it says.
3. Exit 3 means it stopped early; the last lines give the reason. While the commits are the same, the same command goes on from there. After a `budget` or `projection` stop it needs a higher `--cap`, and that needs the maintainer's go. Handle `tree` and `failures` as `## Run` step 2 says before you run it again, but a check's run folder is `branch-checks/<head>-<base>` in the `truth-ledger` research folder.
4. Once it has finished and every later change is committed, its own fixes included, check only the commits made since it started, before you merge the default branch in again: a merge would add its text to what is judged. Skip this when there are none. When the first check stopped early and you have committed since, run it again whole instead.

   ```bash
   .gaia/cli/gaia-maintainer truth check --base <the commit the first check read>
   ```

   When too few statements are left to be worth judging, it prints `Skipped, nothing was judged` and exits 0. That is no clean result, so never report it as one. Read the removed names it still lists, and go on without another check. If you commit again later, give `--base` the same commit as this time, not the one the skipped check read.

It misses a claim the branch made false while the claim's recorded evidence still holds and it names nothing removed. It knows a flag by how the code parses it, so it can also miss a removed flag, and it does not report one removed from a command while other code still declares or quotes it. Only a sweep opened with `truth start --full` judges all of those again.

## Run

1. Open the run:

   ```bash
   .gaia/cli/gaia-maintainer truth start
   ```

   It reads only what changed since the last finished run, and everything when there is none. `--full` forces everything.

2. Run the stages in the background, with the output in a log:

   ```bash
   .gaia/cli/gaia-maintainer truth run
   ```

   It waits out a five-hour usage window by itself. Exit 3 means it stopped early; the reason is on stdout:

   - `usage`: run the same command after the time it names, or once the limit resets when it names none.
   - `signal`: run the same command again.
   - `budget` or `projection`: a `projection` stop comes once the text is extracted, when finding (extraction, judging and the wording read) would pass its share of the cap, the limit the output names. Run `truth report`, show the maintainer what was judged, what was not and the cost to finish, and ask. Only they choose `--cap <usd>` or `--past-projection`.
   - `failures`: find the cause in the run folder's `events.jsonl` before you run it again. It may not ask again for ranges whose claims were all `outside the range`: the report names them as still not read, and the next `truth start` after `truth finish` takes them up.
   - `tree`: the output names the tree and the batch. Find what changed with `git -C <tree> status`, and put the tree back before you run it again: the next run takes the tree as it finds it.

3. Write the report and give the maintainer its counts by area, the catch rate it states, the claims it left unsettled, and its behavior bugs:

   ```bash
   .gaia/cli/gaia-maintainer truth report
   ```

   File each behavior bug as an issue. Never reword a correct sentence to match wrong code.

## Fix

Every confirmed false is fixed, trivial ones included. Propose the split to the maintainer before the first branch: one pull request per area, an area with more than about 60 fixes split again.

In the worktree of each area's branch:

1. Apply and commit the false statements, then the wording, as separate commits:

   ```bash
   .gaia/cli/gaia-maintainer truth fix --area <area>
   ```

   ```bash
   .gaia/cli/gaia-maintainer truth fix --area <area> --wording
   ```

   For an area split over several pull requests, run them in each worktree and restore the files that belong to the others before you commit.

2. Finish each `by-hand` row yourself, then record it with `truth fixed --ids <id,id>`. Before you record it, do all that its line asks for:
   - A problem first (such as old text that is missing or repeated): the script edited nothing, so make the fix in the row's own file too, unless it stands there already.
   - `copies to fix by hand:` names each copy of the false text nobody has fixed. Fix every one (other copies the line lists are already fixed).
   - `places to check:` names text that may state the same false: it is short, one line of several, or wrapped differently. Read each place, and change it only where it states the same false.
3. Take the pull request through the normal audit, and count what that cost with `truth charge --usd <n> --for "<pull request>"`.

## Finish

Once every fix pull request is merged, or the maintainer drops the rest:

```bash
.gaia/cli/gaia-maintainer truth finish
```

It writes the ledger the next run starts from and removes the run's worktrees. A sentence the run did not judge keeps its old verdicts while its line is unchanged. When the line changed and the quoted words still stand, the next run judges its claims again.

To drop an open run and keep none of its answers, such as one the maintainer declines at a `projection` stop, close it without writing the ledger:

```bash
.gaia/cli/gaia-maintainer truth abandon
```

## Calibrate

Checks the sweep against text whose answers are known, under its own $60 limit, and projects the cost of a full run. It spends money, so it needs the maintainer's explicit go too. Run it in the background:

```bash
.gaia/cli/gaia-maintainer truth calibrate --sample <file>
```

After an early stop, the same command without `--sample` goes on. When it ends:

1. Show the maintainer every `FAIL` in the report, the catch rate, and each new find. No bar applies to the catch rate. `truth report` states the rate the maintainer accepted, `CATCH_RATE` in `.gaia/cli/src/truth/report.ts`. That rate leaves out each known false whose old label was wrong or that nothing in the tree could settle, and this report counts them. Before you compare, check each `known false not confirmed` it lists against the code at the commit its case judged (`commit` in the `run.json` of `checks/2` or `checks/3`, whichever one's `start.json` holds the claim, not today's main), take those of the two kinds out of the total, and ask whether to change `CATCH_RATE` when the two still differ.
2. Have them open the page it names and mark the findings. Give no opinion on any finding: their taste is what the page tests.
3. Write the lines they paste back to a file, and run `truth calibrate --answers <file>`. Each "cannot tell" brings another finding, so repeat until the last check is no longer `OPEN`. Several "cannot tell" answers are a fault in the page's explanations: say so.

To check only today's main again, add `--again-main` to the first call, which then pays for none of the other cases. After an early stop, go on without it; that call also asks for whatever the other cases still owe. The catch rate comes from the other cases, so a check of main does not measure it again:

```bash
.gaia/cli/gaia-maintainer truth calibrate --again-main
```

To calibrate all of it again after changing a brief, first rename the truth ledger's `checks` folder.
