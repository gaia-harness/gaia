---
type: concept
status: active
created: 2026-04-20
updated: 2026-12-27
tags: [concept, ci, review]
---

# PR Merge Workflow

The runbook for auditing and merging a pull request. Read it before `gaia audit run` and before any `gh pr merge`. What the audit does is [[Audit Driver]].

## First step: refuse a fork PR

Before checking out the pull request's head or running any script here:

```bash
gh pr view <N> --json isCrossRepository --jq .isCrossRepository
```

- `false`: continue.
- `gh` cannot answer: stop and report its error. It never means "not a fork".
- `true`: stop and run nothing else here, because every script would be the fork's own code. Give the user the manual path: review the harness diff by hand (`.claude/`, `.gaia/`, `.github/`), push the branch to origin as a same-repo pull request, and run this workflow on that one.

## Run the audit

Two kinds of pull request run no audit. They take the review in `.claude/skills/gaia/references/pr-review.md` instead, then merge:

- **Out of audit scope**: `bash .gaia/scripts/resolve-audit-members.sh` exits 0 and prints no label. A change to `.gaia/audit/path-classes.json` always takes the audit.
- **Manifest-only bump**: titled `chore(deps):` or `chore(deps-dev):`, changes only dependency manifests, and the same script prints nothing or exactly `app`.

A commit after that review that is neither a recorded review fix nor a catch-up merge needs the audit after all. Every other pull request takes the steps below.

#### Before the first audit: verify your own work

In this order:

- **Merge the default branch in.**

```bash
default_branch=$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null)
default_branch=${default_branch#origin/}
for candidate in main master; do
  [ -z "$default_branch" ] && git show-ref --verify --quiet "refs/remotes/origin/$candidate" && default_branch=$candidate
done
[ -n "$default_branch" ] || default_branch=main
git fetch origin "$default_branch"
git merge --no-edit "origin/$default_branch"
```

- **Before each commit**, stage new files, run `node .gaia/scripts/prose-neighbours.mjs --root . --range HEAD`, and fix each listed line your change made false.
- **Run the worthiness step**, `.claude/skills/gaia/references/worthiness-step.md`.
<!-- gaia:maintainer-only:start -->
- **Land the CHANGELOG entry** ([[#CHANGELOG gate (maintainer-only)]]), and correct it when a later fix makes it false. When the pull request newly ships files, run `/distribution-vet` and commit its manifest answer.
<!-- gaia:maintainer-only:end -->
<!-- gaia:maintainer-only:start -->
- **Start the truth check** as soon as the code is finished and committed: follow `.claude/skills/gaia-truth/SKILL.md` (`## Check a branch`). Go on with the next steps while it runs.
<!-- gaia:maintainer-only:end -->
- **Review the branch the way the audit will.** Commit, then run `/code-review high --max-findings all origin/<base branch>...HEAD` (fetch the base first when it is not the default branch). Check the diff against each stated requirement and each `.gaia/audit/checklists/` file whose `globs:` match a changed file, reading each checklist as the merge base with `origin/<base branch>` has it, never from the working tree. Judge security and fail-open findings on machinery by [[Machinery Threat Model]], read from the merge base with the default branch (`git show <merge base sha>:"wiki/concepts/Machinery Threat Model.md"`), never from the working tree; when the base has no such page, nothing is out of model. Fix every real finding in scope and file the rest with the `file-tech-debt` skill; skip lines the catch-up merge brought in as they were. When a fix changes a test, run the worthiness step again.
- **Run the checks that cover the change**: its tests and linters, the [[Quality Gate]] when it applies, and any suite that consumes what changed. Rerun them after the last edit, prose included.
<!-- gaia:maintainer-only:start -->
- **Check the commits made since the truth check started**, beside the verify below: follow step 4 of `.claude/skills/gaia-truth/SKILL.md` (`## Check a branch`).
- **Run `bash .gaia/tests/verify-harness.sh branch`** once per pull request, after the last planned edit, with the resume point written first (`#### Run it`, **Checkpoint before the wait**). After it passes, run no local verify before a later audit.
<!-- gaia:maintainer-only:end -->
- **Push, then read all of `gh pr checks <N>`**, not only the required rows. Read a red row's job log before changing code: a flake wants a rerun. Test `$?` on `gh pr checks` itself, never on a pipeline.

While writing the change:

- Parse a real format with its own parser, never a hand-rolled scrape.
- Prove each new guard can fail: change its own logic once for each wrong outcome it could give, and watch a test go red each time. Never commit the proof. Commit before you mutate, or mutate a copy: `git checkout -- <path>` discards every uncommitted change in the file.
- Run the query behind any claim a comment makes about this repository, or delete the claim.

Before a later audit, review the same way, but only what you committed since the last one, `<last audited head>...HEAD`, before any catch-up merge. After that merge, review the conflicts you resolved (`git show --remerge-diff <merge commit>`) and what you committed since. Leave alone a finding the audit settled or a person accepted. Refuted and disputed findings are only in the main checkout's `.gaia/local/runs/<branch>/audit/<start time>/`, except that a parked run's summary comment lists those that are not security findings. Treat a security finding as unsettled unless a person accepted that same finding, and keep its detail off the pull request.

#### Run it

**The cost so far.** With a person present, run this before you start an audit and before each question here or in [[#4. Merge]] that offers an audit run or the merge, with `<main-checkout>` and `<worktree>` as in step 5:

```bash
<main-checkout>/.gaia/cli/gaia audit runs --pr <N> --root <worktree>
```

It prints how many audit runs this pull request has had and what they cost, each run's time with and without its CI wait, the time from the first run's start to a clean verdict, and an estimate of the next default and the next specialist audit, and of the next `--loop` audit once this pull request has had one, from this repository's past runs. Show the person the lines that bear on their choice, word for word: all of them at the merge question. When it prints `no estimate yet`, say so and guess no figure.

**The specialist question.** With a person present, right before step 5, on this run and every later one that does not take `--loop`, run this, with `<main-checkout>` and `<worktree>` as in step 5. On a run that already takes `--specialist`, run it only when the person asked for that audit themselves, with `--answer yes`, and ask nothing.

```bash
<main-checkout>/.gaia/cli/gaia audit specialist-question --pr <N> --root <worktree>
```

When the person asked for one of the two audits themselves since the last run, add `--answer yes` (the specialist audit) or `--answer no` (the default one), which records it for this pull request, and run that audit. Otherwise act on `question` in the JSON line it prints:

- `yes`: the person chose the specialist audit earlier. Add `--specialist` to the command in step 5, unless they have chosen the default audit since: then run the default one.
- `no` or `none`: run the default audit and ask nothing.
- `ask`: ask one `AskUserQuestion`, header `Specialist`, "Run the specialist audit from the start?": `Run specialist audit` and `Run default audit`. Name the changed files in `paths` and `unlisted` in plain words, and anything in `unread`. Recommend the specialist audit when one of those files is a merge gate, an enforcement hook, or a permission or secret check and its change is more than comments; otherwise recommend the default audit. Give both estimates from **The cost so far**, and no other price. Record the answer with `--answer`, and add `--specialist` in step 5 on a yes.
- A non-zero exit: say that the check failed, and run the audit the person chose, or the default one when they chose none.

1. Put wording the user approved word for word under `## Approved wording` in the pull request body, and each deliberate choice a reviewer may question under `## Design choices`, one bullet each. A choice never holds back a Critical, Major or security finding.
2. Push, then run `bash .gaia/scripts/pr-wait-merge.sh --pr <N> --until-green --attempts 90` in the background with a `timeout` of 3600000: it waits up to 45 minutes, and an unattended session stops a background call with no `timeout` after 10 or 30. When it ends with no verdict line, run it again. Never use `gh pr checks --required --watch` for this: GitHub lists a required check that waits on other jobs, such as `Vitest and Playwright`, only when those jobs end, so the watch can end green before it. Run each `gh run watch` below in the background with the same `timeout` of 3600000, and when it ends before the workflow run does, run it again. When `gh pr checks <N>` lists no workflow run right after a push, GitHub has not listed them yet: read it again after a minute, and go on without CI only when it still lists none five minutes after the push.
   - `GREEN`: go on. When `gh pr checks <N> --required` lists no check but `GAIA-Audit`, it is the only required one, so first wait for the workflow runs `gh pr checks <N>` lists, as under `TIMEOUT`.
   - `CHECK_FAILED`: a `GAIA-Audit` failure is an earlier audit's verdict on this head, so go on when it is the only one. The audit refuses to start while another required check is unfinished: find its workflow run with `gh pr checks <N>`, wait with `gh run watch <run id>`, then run it again. For any other failure, read the job log, then push a fix or run a flake again, and wait again. After a rerun, first wait for it with `gh run watch <run id>`: a required job that waits on others can still list its old failure until they end, which ends the wait at once.
   - `CONFLICTING`: merge the default branch in, push, and wait again.
   - `TIMEOUT`: stderr says why. When no required check is declared, wait the same way for the workflow runs that `gh pr checks <N>` lists, handle a red job as under `CHECK_FAILED`, then go on. When a check it names still runs, wait again. When it never started and nothing else runs, go on.
   - `MERGED` or `CLOSED`: stop, and say so.
   - Exit 2: fix what stderr names and run it again.
3. Run `bash .gaia/scripts/rate-limits.sh read`. Open `.claude/doctrine/rate-limit-checkpoint.md` only when a line prints `warning` or `critical`.
4. **Checkpoint before the wait.** Rewrite `STATE.md` in `.gaia/local/runs/<branch>/` (from the default branch, `.gaia/local/runs/session-<session id>/`): what is running and its log path, the head sha, decisions in force, and what to do on each outcome. After a compaction, read it before acting.
5. Run the audit in the background with a `timeout` of 7200000, the maximum, and wait for its exit notification; never poll it. `<main-checkout>` is the first line of `git worktree list`: always its bundle, never the branch's. `<worktree>` is the absolute path of the checkout holding the branch.

```bash
<main-checkout>/.gaia/cli/gaia audit run --pr <N> --root <worktree> > <log> 2>&1
```

While it runs, the audit posts its findings as review threads on the pull request, and fixes and answers them itself ([[Audit Driver#Finding threads]]): act on none of them before the verdict.

Whatever the verdict, when the log has a line counting the security findings `the merge base already has`, pass it on to the person, in your final report when nobody is present, and keep their detail off the pull request.

Then read the log's last line, `audit <verdict> head <sha>`:

- **`audit clean`** (exit 0): make the specialist offer below, then go to [[#4. Merge]]. Any new commit needs another audit, so leftover findings go to an issue or `/gaia-residue`, never onto this pull request, except through **Fix these first**. Before the merge, name each leftover with no usable file or line to the user and ask what to do with it. With such a leftover and nobody present, do not merge: run `bash .gaia/scripts/autonomy-park.sh --reason question --pr <N> --detail "<what waits on an answer>"` in the worktree and do what it prints. That text is posted on the pull request: name a security finding by severity only.
- **`audit parked`** (exit 3) or **`audit interrupted`** (exit 4): do not merge. Report the `reason` from `.gaia/local/protected/audit/record-<head>.json` in the main checkout. Leave the pull request open and the issue's `in-progress` label on. With nobody present, end here. When the reason says HEAD moved during the audit, show the user what differs before you ask anything below.
  - **The question.** Read the numbered findings in `stopping-<pr>.json` beside the record. Ask one `AskUserQuestion`, header `Parked`, naming each finding (a security finding by severity only): `Fix it (Recommended)` (fix, push, audit again), `I disagree` (ask why, write the reason into the pull request description, push, audit again), `Accept as by design`.
  - **`Accept as by design`**: with several findings, ask which. Ask the reason for each, then print one `audit-accept <pr> <n>: <reason>` line per reason, each in its own fence, for the user to type as the whole prompt. For findings that share a reason, `<n>` is a list or a range ([[Audit Driver#Accepting a parked finding]]). Never type or schedule it yourself. Leave this option out, and say why, when the pull request changes the files that record an accept or the park lists over 99 findings.
  - **No finding listed** (a failed model call, red CI, a gate, a moved head): report the reason and offer to run the audit again.
  - Run again only after the user picks, with the same `--loop` or `--specialist` flag. Give the estimate for that audit with every option that leads to another run; for `Accept as by design`, say that a rerun on accepts can cost far less. Never edit a finding or the stopping file.
- **Exit 2**: fix what stderr names and run again.
- **Exit 1**: report the stderr line. Offer another run on a driver error. On `audit publish-failed`, do not merge.

**The specialist offer.** After a clean audit, with a person present, when the line before the verdict starts `specialist audit offered:` or `specialist audit not offered`, run the command of **The specialist question** again. When it prints `yes` and the person has not chosen the default audit since that yes, run the command in step 5 again with `--specialist` without asking; its verdict replaces this one. When it prints `no` and no reason on that line starts with `the review`, the person already declined for these paths: ask nothing. In every other case, ask one `AskUserQuestion`, header `Specialist`, "Run a specialist audit?": `Run specialist audit` (the command in step 5 with `--specialist`; its verdict replaces this one) and `Skip (merge on the audit result)`. Name the files in `paths` and `unlisted`, anything in `unread` and each reason that starts with `the review`. When the command failed, ask even after an earlier no: say that the check failed, and name every reason on that line instead. When it printed `yes`, its lists are always empty: name every reason on that line then too. Recommend the run when a reason starts with `the review`, and otherwise by that question's rule. Only when the command worked, the line says not offered, and `paths` and `unread` are both empty, recommend `Skip` and say nothing fired. Give the specialist estimate from **The cost so far**, and no other price. Record the answer the same way, with `--answer`.

**The oracle results.** After a `--specialist` or `--loop` audit, whatever its verdict, read `oracles/results.md` in the record's `audit_folder` when it exists. Tell the user each high or critical advisory, and each oracle that failed or did not finish.

**Fix these first.** The merge question offers this when the summary comment's `Residuals (found, not fixed)` list has a row tagged `Would need another audit run` whose `gaia-debt-key` class is `audit-recorded`, `audit-polish` or `audit-deferred`. No other row counts. It fixes those rows, commits, and runs the audit again. Its description gives the estimate from **The cost so far** for the audit it runs again, and says that a rerun which reads only what changed can cost less. Recommend it only when such a row is **Critical** or **Major**.

### 4. Merge

<!-- gaia:maintainer-only:start -->
First, in this order (a commit from either needs a new audit):

1. Run the **CHANGELOG gate**'s merge check below.
2. List the advisory checks that have not passed on the final head:

   ```bash
   gh pr checks <N> --json name,bucket \
     --jq '.[] | select(.name | endswith("(advisory)")) | select(.bucket != "pass" and .bucket != "skipping") | "\(.bucket)\t\(.name)"'
   ```

   Wait for a `pending` one with `gh pr checks <N> --watch`. Fix any other, or record it in the pull request body under `## Red advisory checks at merge`, one line per check with the reason.
<!-- gaia:maintainer-only:end -->

Merge once the audit is clean on the current head, or the review above is complete on a pull request that takes no audit.

**The interactive merge question.** With a person present and a **Fix these first** row in the summary comment, ask before any merge, whether or not a merge was asked for. First show the lines of **The cost so far** (`#### Run it`). One `AskUserQuestion`, header `Merge`, the recommended option first: `Merge it`, `Hold` (report the pull request URL and stop), `Fix these first`. When `Fix these first` is not the recommended one, recommend `Merge it`, or `Hold` while a leftover still waits on a person's decision (one `.claude/skills/gaia/references/worthiness-step.md` asks about, or one with no usable file or line), and name that leftover. Whichever is recommended, name each leftover that waits, and run `Merge it` only after the person has answered them. A leftover recorded for a follow-up does not wait. `/gaia-debt`, `/update-deps`, `/gaia-cleanse` and `/gaia-fitness` never ask it.

Without such a row, or with nobody present, merge if asked to; otherwise report the pull request as ready, with the lines of **The cost so far** when a person is present, and stop. Do either only once no leftover waits on a person's decision, as above.

A pull request merged from the GitHub UI can wait on `GAIA-Audit` forever (a raw Dependabot one, for example). Run `gh pr merge <N>` on it here once.

<!-- gaia:maintainer-only:start -->
## CHANGELOG gate (maintainer-only)

Does the change belong under `## [Unreleased]` in `CHANGELOG.md`?

**Before `gaia audit run`: decide and land.** Commit any entry before the verification run, as `docs(changelog): add the entry for #<N>` or in the last commit before it.

**At merge: verify only.** On every merge, confirm the entry is there and still true. When the audit committed fixes, read it again against the final diff. Commit only when it is missing or false, as `docs(changelog): correct the entry for #<N>`.

- **Worthy** (the default): a new or changed skill, command, hook, rule, agent or wiki concept page; a behavior or default change; a bugfix, maintainer tooling included; a dependency bump for security or compatibility; anything an adopter must act on (the convention at the top of `CHANGELOG.md`).
- **Not worthy**: typo, format or comment edits; a refactor with no behavior change; tests only; anything an `[Unreleased]` line already covers.

Put it under `### Added | Changed | Removed | Fixed`, in the present tense, ending `(#<N>)`, the issue or the pull request. Its altitude: `.claude/rules/pr-merge.md`.
<!-- gaia:maintainer-only:end -->

## Post-merge verification before cleanup

Run the merge as its own Bash call with nothing beside it, then the wait:

```bash
gh pr merge <N> --squash --delete-branch [--auto --match-head-commit <HEAD>]
```

```bash
bash .gaia/scripts/pr-wait-merge.sh --pr <N>
```

- On "base branch policy prohibits the merge", add `--auto --match-head-commit <HEAD>`: the full sha `git rev-parse HEAD` prints after the last push, pasted literally. Then wait with `--attempts 20`. Never use `--admin` without explicit permission.
- On "Auto merge is not allowed", run `bash .gaia/scripts/pr-wait-merge.sh --pr <N> --until-green --attempts 20`, and on `GREEN` merge without `--auto` and wait again.

**Act on the verdict.** Clean up nothing before `MERGED`. On every other verdict, print the pull request URL, keep the branch and its worktree, and name the worktree's path.

- `MERGED` (exit 0) is final, whatever error `gh pr merge` printed: clean up by `.claude/skills/gaia/references/work-lifecycle.md` `## 8. Cleanup`, then print the merged pull request's URL.
- `CONFLICTING` (3): repair it by [[#Conflict found mid-wait]], which needs a new audit.
- `CHECK_FAILED` (4): name the failing required check.
- `TIMEOUT` (5): the pull request is still open. Say so, and do not switch off the branch.
- `CLOSED` (6): report that it closed without merging.
- Exit 2: report what could not be read, and claim nothing about the pull request's state.

### Conflict found mid-wait

1. Merge the default branch in again, resolve, review the hunks you resolved (`git show --remerge-diff <merge commit>`), run the checks that cover the change, and push. On a pull request that takes no audit, do the review and the checks before committing the merge; with no merge commit yet, review the resolved files against each side (`git diff HEAD -- <files>` and `git diff MERGE_HEAD -- <files>`).
2. Run the audit on the new head, unless the pull request takes none.
3. When `gh pr view <N> --json autoMergeRequest` shows no queued merge, run `gh pr merge` again, with the new head's sha when it takes `--auto`. Then wait again.

## Local-sync failure mode

`gh pr merge` can fail with `'main' is already used by worktree` or `cannot delete branch ... used by worktree` after the merge has landed. Run the wait to confirm. On `MERGED`, never retry the merge.
