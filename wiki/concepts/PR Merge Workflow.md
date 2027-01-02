---
type: concept
status: active
created: 2026-04-20
updated: 2027-01-03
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

**First, ask whether the pull request is exempt.** One that changes only comments, docs or class names merges with no audit and no review. With the branch committed, `<base-branch>` the pull request's own base branch, and `<main-checkout>` and `<worktree>` as in step 5 of `#### Run it`:

```bash
git merge-base HEAD origin/<base-branch>
```

```bash
git rev-parse HEAD
```

```bash
<main-checkout>/.gaia/cli/gaia audit exempt --root <worktree> --base <merge-base> --head <head>
```

- **Exit 0**, `exempt <head>`: go to [[#4. Merge]]. The merge gate runs the same check itself, so there is nothing to record. Ask again after any later commit.
- **Any other exit**: go on below. One file that is not proven sends the whole pull request there, and a comment that instructs a tool counts as code.

Two more kinds of pull request run no audit. They take the review in `.claude/skills/gaia/references/pr-review.md` instead, then merge:

- **Out of audit scope**: `bash .gaia/scripts/resolve-audit-members.sh` exits 0 and prints no label. A change to `.gaia/audit/path-classes.json` always takes the audit.
- **Manifest-only bump**: titled `chore(deps):` or `chore(deps-dev):`, changes only dependency manifests, and the same script prints nothing or exactly `app`.

A commit after that review that is neither a recorded review fix nor a catch-up merge needs the audit after all. Every other pull request takes the steps below.

#### Before the first audit: verify your own work

The audit's review is the one review of the branch. Run no code review of your own before a first or a later audit: reviewing the same work again was most of what a change cost, and it left no fewer defects. The one exception is the Copilot review in step 2 of [[#Run it]], where the project turned it on.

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
<!-- gaia:maintainer-only:start -->
- **Land the CHANGELOG entry** ([[#CHANGELOG gate (maintainer-only)]]), and correct it when a later fix makes it false. When the pull request newly ships files, run `/distribution-vet` and commit its manifest answer.
<!-- gaia:maintainer-only:end -->
<!-- gaia:maintainer-only:start -->
- **Start the truth check** as soon as the code is finished and committed: follow `.claude/skills/gaia-truth/SKILL.md` (`## Check a branch`). Go on with the next steps while it runs.
<!-- gaia:maintainer-only:end -->
- **Run each suite that covers the change and that the [[Quality Gate]] does not name.** Rerun one only after an edit that could affect it, prose included. Do not repeat a check that a commit ran or that the gate leaves to the audit.
<!-- gaia:maintainer-only:start -->
- **Check the commits made since the truth check started**, beside the verify below: follow step 4 of `.claude/skills/gaia-truth/SKILL.md` (`## Check a branch`).
- **Run `bash .gaia/tests/verify-harness.sh branch`** once per pull request, after the last planned edit, with the resume point written first (`#### Run it`, **Checkpoint before the wait**). After it passes, run no local verify before a later audit.
<!-- gaia:maintainer-only:end -->

While writing the change:

- Parse a real format with its own parser, never a hand-rolled scrape.
- Prove each new guard can fail: change its own logic once for each wrong outcome it could give, and watch a test go red each time. Never commit the proof. Commit before you mutate, or mutate a copy: `git checkout -- <path>` discards every uncommitted change in the file.
- Run the query behind any claim a comment makes about this repository, or delete the claim.

#### Run it

**The cost so far.** With a person present, run this before you start an audit and before each question here or in [[#4. Merge]] that offers an audit run or the merge, with `<main-checkout>` and `<worktree>` as in step 5:

```bash
<main-checkout>/.gaia/cli/gaia audit runs --pr <N> --root <worktree>
```

It prints how many audit runs this pull request has had and what they cost, a table with each run's outcome, findings, cost and time, the time from the first run's start to a clean verdict, and an estimate of the next default and the next specialist audit, from this repository's past runs. Show the person the lines that bear on their choice, word for word: all of them at the merge question. When it prints `no estimate yet`, say so and guess no figure.

**The specialist question.** With a person present, right before step 5, on this run and every later one, run this, with `<main-checkout>` and `<worktree>` as in step 5. On a run that already takes `--specialist`, run it only when the person asked for that audit themselves, with `--answer yes`, and ask nothing.

```bash
<main-checkout>/.gaia/cli/gaia audit specialist-question --pr <N> --root <worktree>
```

When the person asked for one of the two audits themselves since the last run, add `--answer yes` (the specialist audit) or `--answer no` (the default one), which records it for this pull request, and run that audit. Otherwise act on `question` in the JSON line it prints:

- `yes`: the person chose the specialist audit earlier. Add `--specialist` to the command in step 5, unless they have chosen the default audit since: then run the default one.
- `no` or `none`: run the default audit and ask nothing.
- `ask`: ask one `AskUserQuestion`, header `Specialist`, "Run the specialist audit from the start?": `Run specialist audit` and `Run default audit`. Name the changed files in `paths` and `unlisted` in plain words, and anything in `unread`. Recommend the specialist audit when one of those files is a merge gate, an enforcement hook, or a permission or secret check and its change is more than comments; otherwise recommend the default audit. Give both estimates from **The cost so far**, and no other price. Record the answer with `--answer`, and add `--specialist` in step 5 on a yes.
- A non-zero exit: say that the check failed, and run the audit the person chose, or the default one when they chose none.

1. Put wording the user approved word for word under `## Approved wording` in the pull request body, and each deliberate choice a reviewer may question under `## Design choices`, one bullet each. A choice never holds back a Critical, Major or security finding.
2. Push, and start the audit at once: it reviews while CI runs, and its first fix waits for the required checks and takes the ones that failed ([[Audit Driver#CI]]).
   - Before the first audit, when `copilot_review` is `true` in `.gaia/project.json`, do not start it at once: first follow `.claude/skills/gaia/references/copilot-review.md` steps 1 to 3.
   - When the pull request conflicts with the default branch, merge that branch in first: GitHub starts no CI on a conflicting one.
   - When `gh pr checks <N>` already shows a red check that is not required, read its job log and fix or rerun it first: the audit reads only the required ones.
   - When the base branch requires no check but `GAIA-Audit`, and no ruleset requires a workflow, the audit has no CI to read. The same holds in a private repository on GitHub's free plan when the base branch has none of the jobs that `required-ci-checks` lists in `.gaia/setup-features.json`, or `.github/workflows/tests.yml` there does not run for pull requests into it. First wait in the background with `gh run watch <run id>` for each workflow run `gh pr checks <N>` lists, and fix a red one. When it lists none, read it again after a minute, and go on without CI only when it still lists none five minutes after the push. When the audit then commits fixes, wait in the same way for the runs on the new head before the merge.
   - Before you push new commits by hand to a pull request that is out of draft and will be audited again, run `gh pr ready <N> --undo`, so CI that skips drafts does not run on every push. A clean audit marks it ready again.
3. Run `bash .gaia/scripts/rate-limits.sh read`. When a line says `at its <n>% line`, follow `.claude/doctrine/rate-limit-checkpoint.md` `## Before an audit` before you go on.
4. **Checkpoint before the wait.** Bring the run's `STATE.md` up to date by `.claude/doctrine/execution.md` `## Run folder`, or write one, and add what is running and its log path, the head sha, and what to do on each outcome.
5. Run the audit in the background with a `timeout` of 7200000, the maximum, and wait for its exit notification; never poll it. `<main-checkout>` is the first line of `git worktree list`: always its bundle, never the branch's. `<worktree>` is the absolute path of the checkout holding the branch.

```bash
<main-checkout>/.gaia/cli/gaia audit run --pr <N> --root <worktree> > <log> 2>&1
```

While it runs, the audit posts its findings as review threads on the pull request, and fixes and answers them itself ([[Audit Driver#Finding threads]]): act on none of them before the verdict.

Whatever the verdict, when the log has a line counting the security findings `the merge base already has`, pass it on to the person, in your final report when nobody is present, and keep their detail off the pull request.

Then read the log's last line, `audit <verdict> head <sha>`:

- **`audit clean`** (exit 0): make the specialist offer below, then go to [[#4. Merge]]. Any new commit needs another run, though often only a follow-up check ([[Audit Driver#Routes]]), so leftover findings go to an issue or `/gaia-residue`, never onto this pull request, except through **Fix these first**. Before the merge, name each leftover with no usable file or line to the user and ask what to do with it. With such a leftover and nobody present, do not merge: run `bash .gaia/scripts/autonomy-park.sh --reason question --pr <N> --detail "<what waits on an answer>"` in the worktree and do what it prints. That text is posted on the pull request: name a security finding by severity only.
- **`audit parked`** (exit 3) or **`audit interrupted`** (exit 4): do not merge. Report the `reason` from `.gaia/local/protected/audit/record-<head>.json` in the main checkout. Leave the pull request open and the issue's `in-progress` label on. With nobody present, end here. When the reason says HEAD moved during the audit, show the user what differs before you ask anything below.
  - **With a person present, when the log says that the next run needs a person's word**, follow **The stop** below first, and ask the question here only after `Run the audit again`.
  - **The question.** Read the numbered findings in `stopping-<pr>.json` beside the record. Ask one `AskUserQuestion`, header `Parked`, naming each finding (a security finding by severity only): `Fix it (Recommended)` (fix, push, audit again), `I disagree` (ask why with a question, since the next audit reads the answer, then audit again), `Accept as by design`.
  - **`Accept as by design`**: with several findings, ask which. Ask the reason for each, then print one `audit-accept <pr> <n>: <reason>` line per reason, each in its own fence, for the user to type as the whole prompt. For findings that share a reason, `<n>` is a list or a range ([[Audit Driver#Accepting a parked finding]]). Never type or schedule it yourself. Leave this option out, and say why, when the pull request changes the files that record an accept or the park lists over 99 findings.
  - **No finding listed** (a failed model call, red CI, a gate, a moved head): report the reason and offer to run the audit again.
  - Run again only after the user picks, with the same `--specialist` and `--wording` flags. Give the estimate for that audit with every option that leads to another run; for `Accept as by design`, say that a rerun on accepts can cost far less. Never edit a finding or the stopping file.
- **Exit 5**: the audit did not start, because this pull request's runs keep parking on findings. Follow **The stop** below.
- **Exit 2**: fix what stderr names and run again.
- **Exit 1**: report the stderr line. Offer another run on a driver error. On `audit publish-failed`, do not merge.

**The stop.** After three audit runs in a row that parked on findings to fix, the next one starts only on a person's word. A clean verdict starts the count again. A run that ended for another reason, such as CI, a conflict, a question for a person or a usage limit, does not count.

- **With a person present**, show the table that the command of **The cost so far** prints, word for word. Then ask one `AskUserQuestion`, header `Stopped`, "Three audits in a row parked on findings. Go on?":
  - `Stop here (Recommended)`: leave the pull request open and the issue's `in-progress` label on, and end here. When the last park lists findings and **`Accept as by design`** above is not left out for it, say that they can still accept those findings, and that a run on accepts of all of them needs no word.
  - `Run the audit again`: add `--after-stop` to the command in step 5, for that one run. It is the first of a new three.
- **With nobody present**, first read `bash .gaia/scripts/gaia-next.sh comments --pr <N>`. A go-ahead there from someone with write access, posted after the last audit run ended, allows `--after-stop` in the step 5 command for that one run. The run ended at the newest `ended_at` among this pull request's lines in `.gaia/local/protected/audit/runs.jsonl` in the main checkout. The audit summary's own time is earlier: it is when that run posted its first findings. A comment that opens with a `<!-- gaia` marker is one GAIA wrote and is never a go-ahead. Without one, run this in the worktree, do what it prints, and end here. Keep the quoted heredoc: inside double quotes the shell expands the table's dollar amounts and posts wrong costs.

  ```bash
  bash .gaia/scripts/autonomy-park.sh --reason question --pr <N> --detail "$(cat <<'EOF'
  <why it stopped, then the table>
  EOF
  )"
  ```

- **Never add `--after-stop` on your own.** A person has to say that the audits go on, in this session or in a pull request comment from someone with write access. A comment does not release an unattended park, so it takes effect only once a new commit releases the park or an attended session takes the pull request up.

**The specialist offer.** After a clean audit, with a person present, when the line before the verdict starts `specialist audit offered:` or `specialist audit not offered`, run the command of **The specialist question** again. When it prints `yes` and the person has not chosen the default audit since that yes, run the command in step 5 again with `--specialist` without asking; its verdict replaces this one. When it prints `no` and no reason on that line starts with `the review`, the person already declined for these paths: ask nothing. In every other case, ask one `AskUserQuestion`, header `Specialist`, "Run a specialist audit?": `Run specialist audit` (the command in step 5 with `--specialist`; its verdict replaces this one) and `Skip (merge on the audit result)`. Name the files in `paths` and `unlisted`, anything in `unread` and each reason that starts with `the review`. When the command failed, ask even after an earlier no: say that the check failed, and name every reason on that line instead. When it printed `yes`, its lists are always empty: name every reason on that line then too. Recommend the run when a reason starts with `the review`, and otherwise by that question's rule. Only when the command worked, the line says not offered, and `paths` and `unread` are both empty, recommend `Skip` and say nothing fired. Give the specialist estimate from **The cost so far**, and no other price. Record the answer the same way, with `--answer`.

**The oracle results.** After a `--specialist` audit, whatever its verdict, read `oracles/results.md` in the record's `audit_folder` when it exists. Tell the user each high or critical advisory, and each oracle that failed or did not finish.

**Fix these first.** The merge question offers this only when the `Residuals (found, not fixed)` list of the newest audit summary on the pull request has one of these rows:

- one whose tag starts `Breaks a stated requirement:`
- a **Critical** or **Major** one tagged `Would need another audit run`, `Older than the audit's fix` or `Written by the audit's fix`

No other row counts. It fixes those rows, commits, and runs the audit again. Its description says that it costs another run, usually one review of the new changes ([[Audit Driver#Routes]]), and gives the estimate from **The cost so far** as the cost of a whole audit. Recommend it only when such a row is **Critical** or **Major**.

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

Merge once one of these holds on the current head: `gaia audit exempt` proved it exempt, the audit is clean, or the review above is complete on a pull request that takes that review instead of an audit. When `copilot_review` is `true` in `.gaia/project.json`, first do `## Before the merge` of `.claude/skills/gaia/references/copilot-review.md` on a pull request that had an audit.

**The interactive merge question.** With a person present and a **Fix these first** row in the audit summary, ask before any merge, whether or not a merge was asked for. First show the lines of **The cost so far** (`#### Run it`). One `AskUserQuestion`, header `Merge`, the recommended option first: `Merge it`, `Hold` (report the pull request URL and stop), `Fix these first`. When `Fix these first` is not the recommended one, recommend `Merge it`, or `Hold` while a leftover still waits on a person's decision (one with no usable file or line), and name that leftover. Whichever is recommended, name each leftover that waits, and run `Merge it` only after the person has answered them. A leftover recorded for a follow-up does not wait. `/gaia-debt`, `/update-deps`, `/gaia-cleanse` and `/gaia-fitness` never ask it.

Without such a row, or with nobody present, merge if asked to, or where **Approval before a merge** below says to; otherwise report the pull request as ready, with the lines of **The cost so far** when a person is present, and stop. Do either only once no leftover waits on a person's decision, as above.

**Approval before a merge.** When `project_mode` is `solo` and `merge_approval` is `true` in the default branch's `.gaia/project.json` as last fetched (`git show origin/<default branch>:.gaia/project.json`), whatever this pull request changes in it, the merge hook puts a merge it would allow to the person, in Claude Code's own permission prompt. It lets these through without asking: every merge without `--admin` while the [[Autonomy Switch]] is live, where `may_merge` decides, and `gh pr merge <N> --disable-auto` with no other flag, which only cancels a queued merge. It also lets through the pull request of a `/gaia-wiki`, `/gaia-fitness`, `/gaia-cleanse` or `/gaia-residue` run, and a `chore(deps)` one that changes only dependency manifests, but only when the merge runs from that pull request's own branch, and not with `--admin` outside the terminal CLI ([[Autonomy Switch#The merge]]). When it cannot read the setting, it asks about those too. For every other merge in a project with this setting on:

- **The prompt is the question.** With a person present, go on to the merge without waiting to be asked for it, and ask no merge question of your own. The exceptions come first, as above: a **Fix these first** row, and a leftover that waits on a person's decision.
- **Report before the merge command**: the pull request URL, what changed, and the lines of **The cost so far**. A refusal ends your turn, so nothing after it gets said.
- **Make the first merge command the one GitHub accepts**, because each new one asks again. Always give it `--match-head-commit <HEAD>`: the hook refuses a merge without it, because a push while the prompt waits would change what gets merged. When `gh api 'repos/{owner}/{repo}' --jq .allow_auto_merge` prints `true`, add `--auto`. Otherwise run `bash .gaia/scripts/pr-wait-merge.sh --pr <N> --until-green --attempts 20` first, and merge without `--auto` on `GREEN`. A `TIMEOUT` whose reason is `no required check is declared` can never turn `GREEN`: wait with `gh run watch` as step 2 of `#### Run it` describes, then merge without `--auto`, and never say that CI passed.
- **A refusal is final.** Do not run the merge again, and do not merge another way, until the person asks for it. In a headless session Claude Code refuses it, and you read the prompt's text as the reason: report the pull request as open and waiting for approval, and stop.

**Approval by a teammate.** Where GitHub requires a review before a merge, it holds the pull request until somebody other than the author approves it. `gh pr view <N> --json reviewDecision` then prints `REVIEW_REQUIRED`. Merge as usual: with `--auto`, GitHub merges once the approval is there. Never add `--admin`, which merges without the approval, unless the person asked for it. With `project_mode` `team` and `merge_approval` `true`, the merge hook puts two merges to the person, and needs `--match-head-commit <HEAD>` on them: one with `--admin`, and one whose `reviewDecision` is neither `REVIEW_REQUIRED` nor `APPROVED`. The **Report before the merge command** and **A refusal is final** bullets of **Approval before a merge** hold for these two prompts too. The merge hook never sees the merge a `/gaia-wiki` run queues: without a review rule on GitHub, that one lands unapproved. Whenever you stop on a pull request that GitHub holds for a review, with its checks passed, report it in these words:

> Pull request #<N> is ready for review: <url>. The audit is clean and the checks passed. Somebody other than the author has to approve it on GitHub.

On a pull request that took no audit, leave the audit out, and where the branch requires no check, leave the checks out. Then add `GitHub merges it after that. Ask me to clean up once it is merged.` when `gh pr view <N> --json autoMergeRequest` shows a queued merge, and otherwise `Ask me to merge it after that.`

**CI on a pull request that takes no audit.** An audit waits for CI, and a review does not. On a private repository on GitHub's free plan GitHub holds no merge either, so run this right before each merge of a pull request that takes no audit:

```bash
bash .gaia/scripts/pr-wait-merge.sh --where-unenforced --pr <N> --attempts 20
```

- `NOT_NEEDED` or `GREEN` (exit 0): merge.
- `NO_CHECKS` (8): GAIA has no CI job to read here. Wait with `gh run watch` as step 2 of `#### Run it` describes, then merge, and never say that CI passed.
- `CHECK_FAILED` (4): report the failed job and do not merge.
- `TIMEOUT` (5): do not merge. Run it again while a job is still running; otherwise report the reason it prints.
- Any other: do not merge, and follow **Act on the verdict** in [[#Post-merge verification before cleanup]].

The merge hook makes the same check and denies a merge that it does not allow.

A pull request merged from the GitHub UI can wait on `GAIA-Audit` forever (a raw Dependabot one, for example). Run `gh pr merge <N> --match-head-commit <its full head sha>` on it here once.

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
gh pr merge <N> --squash --delete-branch --match-head-commit <HEAD> [--auto]
```

```bash
bash .gaia/scripts/pr-wait-merge.sh --pr <N>
```

- `<HEAD>` is the full sha `git rev-parse HEAD` prints after the last push, pasted literally.
- On "base branch policy prohibits the merge", add `--auto`, unless GitHub already refused it: then only wait. Wait with `--attempts 20`. Never use `--admin` without explicit permission; who the merge hook then asks or refuses: [[Autonomy Switch#The merge]].
- On "Auto merge is not allowed", run `bash .gaia/scripts/pr-wait-merge.sh --pr <N> --until-green --attempts 20`, and on `GREEN` merge without `--auto` and wait again.

**Act on the verdict.** Clean up nothing before `MERGED`. On every other verdict, print the pull request URL, keep the branch and its worktree, and name the worktree's path.

- `MERGED` (exit 0) is final, whatever error `gh pr merge` printed: clean up by `.claude/skills/gaia/references/work-lifecycle.md` `## 8. Cleanup`, then print the merged pull request's URL.
- `CONFLICTING` (3): repair it by [[#Conflict found mid-wait]], which needs a new audit.
- `CHECK_FAILED` (4): name the failing check, or the workflow the script names.
- `TIMEOUT` (5): the pull request is still open. Say so, and do not switch off the branch.
- `CLOSED` (6): report that it closed without merging.
- `STALE_CHECK` (7): GitHub lost track of a finished CI job, so no wait can succeed. Run the command the script prints, for one job of each run, then wait again; GitHub refuses a second job of a run that is going, so it comes back stale after the first finishes. When a check you restarted comes back stale, stop and report it.
- `AWAITING_REVIEW` (9): nothing the branch requires of CI is missing, and GitHub requires a review. Report it as **Approval by a teammate** (`### 4. Merge`) says, and stop: neither another wait nor another merge command changes it. When the script says that a reviewer asked for changes, report instead who asked for what, and offer to make what is not done yet.
- Exit 2: report what could not be read, and claim nothing about the pull request's state.

### Conflict found mid-wait

1. Merge the default branch in again, resolve, check that each hunk you resolved keeps both sides' changes (`git show --remerge-diff <merge commit>`), which is no code review, run the checks that cover the change, and push. On a pull request that takes no audit, check the hunks and run the checks before committing the merge; with no merge commit yet, compare the resolved files with each side (`git diff HEAD -- <files>` and `git diff MERGE_HEAD -- <files>`).
2. Run the audit on the new head, unless the pull request takes none.
3. When `gh pr view <N> --json autoMergeRequest` shows no queued merge, run `gh pr merge` again, with the new head's sha. Then wait again.

## Local-sync failure mode

`gh pr merge` can fail with `'main' is already used by worktree` or `cannot delete branch ... used by worktree` after the merge has landed. Run the wait to confirm. On `MERGED`, never retry the merge.
