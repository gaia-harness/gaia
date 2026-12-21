---
type: concept
status: active
created: 2026-04-20
updated: 2026-12-17
tags: [concept, ci, review]
---

# PR Merge Workflow

The main thread reads this page: the merge runbook, from the fork-PR refusal through the pre-audit verification, the audit, the merge and the post-merge cleanup. What the audit does inside is [[Audit Driver]]; the bypass stamp and the gate's accepted limits are [[#The bypass stamp]] and [[#Accepted limits of the gate]].

Mandatory before any `gh pr merge`. Machine-enforced by `.claude/hooks/pr-merge-audit-check.sh`, which allows `gh pr merge <n>` only when the audit driver's verdict record for pull request n's current head, as `gh pr view <n>` reports it, exists, parses, says `clean` and names n. Every read error denies, and a push after the audit moves the head, so it needs a new audit. The hook's header owns the order of its checks: the unattended `may_merge` check, the fork refusal, then the two bypasses ([[#Run the audit]]) before the record check.

The gate is **repo-scoped** via `.claude/hooks/lib/repo-scope.sh`: it enforces this repo's audit contract only. A `gh pr merge` positively aimed at a different repo (`-R owner/other`, or `cd <other> &&`) is allowed; this repo's audit records have no bearing on a sibling repo's merge. The verdict covers the whole tool call, so a call that also holds a command acting on this repository, even a read-only one, is enforced: run the sibling command as its own call. Scoping is fail-closed: any ambiguity still enforces.

## First step: refuse a fork PR

Before any checkout of the PR head and before any script on this page runs, ask whether the pull request comes from a fork:

```bash
gh pr view <N> --json isCrossRepository --jq .isCrossRepository
```

`true` means a cross-repository pull request. Stop, run nothing else on this page, and give the operator the manual path: review the harness diff by hand (`.claude/`, `.gaia/`, `.github/`), push the branch to origin so it becomes a same-repo pull request, and run this workflow on that one. A `gh` call that cannot answer (no authentication, no network) is a stop as well, never a "not a fork". `false` continues.

The order matters because every script step here (the verification, the checks) runs from the checked-out tree. A fork head in the working tree turns those scripts into the fork's own code running with the operator's credentials. The merge hook (`pr-merge-audit-check.sh`) and the audit driver's preflight both refuse a cross-repository pull request and fail closed when `gh` cannot answer. The pre-checkout guard `.claude/hooks/block-fork-pr-checkout.sh` denies `gh pr checkout <n>` and a `git fetch` of `pull/<n>/head` for a fork pull request before its head reaches the working tree. The residual: once a fork head is checked out by any other route, every guard runs fork-controlled code and cannot be trusted to refuse, so the pre-checkout guard and this step are the only controls that act in time.

## Run the audit

The audit is one command, `gaia audit run`, which reviews, fixes, gates, waits for CI and publishes one verdict ([[Audit Driver]]). Two kinds of pull request run no audit, because the merge hook clears them with no record and posts their `GAIA-Audit` stamp itself ([[#The bypass stamp]]):

- **Out of audit scope**: `bash .gaia/scripts/resolve-audit-members.sh` prints no label ([[Code Audit Team#Labels]]): every changed path is outside audit scope. The resolver lists changed files without rename detection, so a rename counts both its old and its new path. The merge hook re-classifies by the merge base's `.gaia/audit/path-classes.json` and the two owners it reads ([[Code Audit Team#Path classes]]), so a branch's own edit to any of them never moves its change out of scope; such a pull request runs the audit.
- **A `chore(deps)` manifest-only bump**: the resolver prints no label or exactly `app`, the title is `chore(deps):` or `chore(deps-dev):`, and the change is confined to a dependency manifest (`.gaia/scripts/chore-deps-skip.sh`).

Either kind takes the PR review before its merge instead (`.claude/skills/gaia/references/pr-review.md`); the merge hook denies either bypass until the review record is complete. A commit after the reviewed head that is neither a recorded review fix nor a catch-up merge from the base needs this audit after all: the hook accepts the driver's clean record for the new head in place of the review. Every other pull request runs the steps below, in order.

#### Before the first audit: verify your own work

The audit is the most expensive feedback in the workflow, and it is a **merge** gate. Its review, challengers and fix reviews each cost minutes whatever the diff size. Spending that to learn something a local check would have reported is a straight loss, because it consumes the review that should be finding what the author cannot see, and each fix it makes buys a fix review.

The failure shape is specific and worth naming, because it does not look like a mistake while it is happening. New parsing, matching, or extraction logic is written; it handles the shapes the author thought of; the review finds a shape it mishandles; the fix ships; the next audit finds another. Each audit is individually productive, so the cycle feels like progress while it is really a debugging session billed at audit rates. Several audits to converge on one hand-rolled parser is the canonical case.

So before `gaia audit run`, not after its first park:

- **Absorb the default branch first.** The fence resolves it the way `.claude/skills/gaia/references/work-lifecycle.md` `## 8. Cleanup` does, never assuming `main`.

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

The deterministic checks below are worth more against the merged tree than against the pre-merge one, because main's incoming content is exactly what the branch has not been checked against, and a red found here costs a repair commit rather than an audit.
<!-- gaia:maintainer-only:start -->
The same is true of the verification command's branch mode run just after (`bash .gaia/tests/verify-harness.sh branch`): several of its checks read the whole tree, main's incoming content included, and that content goes unchecked until this merge lands.
<!-- gaia:maintainer-only:end -->

The verdict is keyed to the head the audit ran on, so a catch-up merge after it moves the head and needs a new audit; absorbing the base first avoids that.

- **Before each commit, check the prose that names what you changed.** `node .gaia/scripts/prose-neighbours.mjs --root . --range HEAD` lists the Markdown lines, comments and help text elsewhere naming the literals your uncommitted changes add or remove; fix each one the change made false. It reads tracked files' diffs, so a new file counts once it is staged.
- **Land the pre-audit commits first.** The worthiness step (`.claude/skills/gaia/references/worthiness-step.md`) can commit a fix to a judged test. It runs before the verification below and before `gaia audit run`, because a commit that lands later moves the head the verdict covers.
<!-- gaia:maintainer-only:start -->
- **Land the CHANGELOG entry with them.** Run the first moment of the [[#CHANGELOG gate (maintainer-only)]] here, so any entry lands before the verification, and correct it when a review fix below makes it false; after the last audit only a merge-time correction commits.
<!-- gaia:maintainer-only:end -->
- **Review the branch the way the audit will.** Commit, then run `/code-review high --max-findings all origin/<base branch>...HEAD` after the catch-up merge above (run `git fetch origin <base branch>` first when it is not the default branch), walk each stated requirement against the diff, check the diff against each checklist in `.gaia/audit/checklists/` whose `globs:` match a changed file, and hold a security or fail-open finding on machinery to [[Machinery Threat Model]]. Fix every real finding in scope by `## 2. Surgical Changes` in `.claude/rules/coding-guidelines.md`, except on lines a catch-up merge brought in unchanged (a conflict you resolved is your own change), and file a real finding outside that scope through the `file-tech-debt` skill. When a fix changes a test, run the worthiness step again. Keep `--max-findings all`: without it the review caps its findings. Before a later audit run, when you have committed since the last one, do the same over `<last audited head>...HEAD` only, before any catch-up merge so the lines it brings in stay out; that head is the one on the last run's `audit <verdict> head <sha>` line and already holds the audit's own commits. After that merge, review the conflicts you resolved (`git show --remerge-diff <merge commit>`) and any commit you made since it (`<merge commit>...HEAD`). Leave alone a finding the audit already settled or a person accepted. The summary comment and the verdict record list the accepted ones and those left in the code; after a clean run, a refuted or disputed one has no row in either, and its full detail is only in that run's audit folder, `.gaia/local/runs/<branch>/audit/<start time>/` in the main checkout (each call's answer under `calls/`, each ruling in `events.jsonl`). Neither the comment nor the record shows a security finding's detail, so treat one your review raises as unsettled unless a person accepted that same finding ([[Audit Driver#Accepting a parked finding]]), and keep its detail out of the PR.
- **Run the deterministic checks that cover the change.** The test suites for the paths touched, the linters for the languages involved, the [[Quality Gate]] when its skip logic says it applies, and any suite that consumes what changed. Green locally comes before the push for the first audit, not a milestone passed once: re-run it after the **last** edit before that push. Verifying, then editing prose or docs, then pushing without re-running is the same defect as never running it, and it is the easier one to commit because the green output is still on screen. Every audit, the first included, also needs the head pushed and every required check on it green (`#### Run it`).
<!-- gaia:maintainer-only:start -->
- **Run `bash .gaia/tests/verify-harness.sh branch` once per pull request, after the catch-up merge and the last planned edit, as the step before pushing for the first audit.** It runs shell-lint, the harness line-limit lint and the three distribution checks (the release-scrub leak check, `01-files-present`, `02-marker-strip`), and no bats: the bats suites run in required CI (`GAIA: Audit CI Tests`) on the pushed head. No required check runs bats on macOS, so a macOS-only bats regression (stock bash 3.2, BSD tools) goes unrun. Branch mode refuses to start with exit 3 on uncommitted tracked changes or a detached HEAD: commit first, then run it. A failure that also fails on the merge base is reported as pre-existing (main is red) and does not block. A missing tool skips the steps that need it with a loud `WARN`, never a `PASS`. After that pass, run no local verify before a later audit. The audit's own fix tier runs `verify-harness.sh round` after each fix (`.gaia/cli/src/audit/gate.ts`). Every branch and round run appends one record to a run history the runner's header describes. Before starting branch mode, write the resume point `#### Run it` describes (**Checkpoint before the wait**), with this run as what is running and what to do on its pass and on its failure.
<!-- gaia:maintainer-only:end -->
- **Read the whole `gh pr checks <N>` output.** CI is a deterministic check that has already run; it happens to have run remotely, and it covers exactly the complement the path-scoped selection above deliberately skips. That complement is where the one failure shape the author cannot see from their own chair lives: a change to one file reds a guard that lives in another, with nothing in the diff pointing at it. Fold any red into the same repair batch as everything else found before the audit, and read the rows beside it too, a silent pass next to the red is often the same coupling not yet caught. Three things this reading has to carry, or it misfires. It reports on the **pushed head**, so with commits still local it describes older bytes; read it as what has landed, not as a verdict on the tree about to be audited. **Red is not always a code change**: a flake, an infra hiccup, or a rotated secret wants a re-run, so read the failing job's log before folding a repair into the batch. And a branch that is unpushed has nothing to read; skip cleanly rather than treating the absence as an error. A red or pending required check holds the audit (`#### Run it`). One note if this call is ever restructured to branch on its result: `gh pr checks` exits non-zero when a check fails, so a version that tests the exit code has to capture the output first and test `$?` on the `gh` invocation itself, not on the tail of a pipeline.
<!-- gaia:maintainer-only:start -->
- In this repository pre-merge CI is change-scoped: `GAIA: Audit CI Tests` runs each bats leg on the suites the change selects plus the whole-tree-marked tests, and a whole shard only for harness machinery, a shared shell library or a change it cannot read. A green pre-merge row is therefore not a full-suite pass; the full suite runs on every push to main, and a red there opens the red-main issue ([[Sharded CI Test Matrix#Main is re-tested on every push]]).
<!-- gaia:maintainer-only:end -->
- **Write tests only for what a stated requirement names.** `.claude/doctrine/testing.md` (`## What to test`) owns which tests to write. For anything that parses a real format, prefer the format's own parser over a hand-rolled scrape: a scrape loses one audit per shape the review finds.
- **Prove each new guard can fail, then restore it; never commit the proof.** A guard whose assertions cannot be made to fire reports green in exactly the case it exists to catch. Mutate the guard's own logic, not only the thing it watches (drop a term from its formula, weaken a comparison), run its suite, watch a test go red, restore. Do this per outcome: for each distinct outcome the new logic can produce, mutate it to each of the others, which for a predicate means both return values plus the fall-through wherever all three are reachable. The first mutant that comes to mind is the direction already defended, so it alone proves little. A mutant survives while reading as covered when an assertion **recomputes the production formula in its own body** (extract the formula into a helper both call), or when the fixtures are uniform in the dimension the new rule discriminates on. What to commit instead: `.claude/doctrine/testing.md`, `## Guards and security rows`.
- **Commit before you mutate, or mutate a copy.** Restoring a mutant means putting the file back, and `git checkout -- <path>` restores from the index: it discards *every* uncommitted change to that file, not only the mutation. The moment you are about to mutate is also the moment you are most likely to be mid-edit, so what the restore takes is usually work that has nothing to do with the guard, and it goes without a diagnostic. Commit first, or run the mutation in a scratch copy (a directory under the session scratchpad, or a scratch `git worktree`), leave the tree under review untouched, and remove the copy when done (`rm -rf` the directory, `git worktree remove` the worktree).
- **A comment making a falsifiable claim about this repository is a query, so run it.** "This pathspec covers every surface", "widening this glob turns X red", "no other caller does this": each has an answer, and getting it costs seconds against the price of an audit. Run it, or delete the sentence. A **replacement** comment earns the same treatment as the one it replaces: a correction is new unverified text, and it is the likeliest place for the next wrong claim, because the scrutiny went to the thing being corrected.

None of this substitutes for the audit. It means the audit's first review finds what the author could not see, not what the author did not look at.

<!-- gaia:maintainer-only:start -->
When this PR newly ships files, run `/distribution-vet` and land its manifest-answer commit first, before the verification command's branch mode and before `gaia audit run`: like every pre-audit commit, one that lands after the pass waits on CI before the audit (`#### Run it`). Every branch push also runs the distribution checks through the pre-push hook, and a push it refuses names the check and the path. The manifest answer commits `.gaia/manifest.json` and any `.gaia/release-exclude` change, and it moves HEAD, so a manifest commit after the audit needs a new audit.
<!-- gaia:maintainer-only:end -->

#### Run it

Push first, then wait for every required check on the pushed head to pass with `gh pr checks <N> --required --watch`: the driver refuses a local HEAD that is not the pull request's head, a dirty tree, a detached HEAD, a bundle that is not the main checkout's own, and a required check that is red, cancelled, still running or unreadable on the head (its own `GAIA-Audit` aside; one with no run on the head is not waited for, except on an accepted park that ends the run), each with one sentence on stderr and exit 2. Before starting it, run `bash .gaia/scripts/rate-limits.sh read`, and open `.claude/doctrine/rate-limit-checkpoint.md` only when a reader line prints `warning` or `critical`.

Run the main checkout's bundle, never the audited branch's: the bundle is the driver itself, and the branch's copy is code under review. `<main-checkout>` is the main checkout's absolute path, the first line of `git worktree list`. `--root <worktree>` is the absolute path of the checkout that holds the PR branch; omitted, it resolves from the working directory. `--progress` prints each stage to stderr; the PR's pending `GAIA-Audit progress` status shows the stage either way.

**Checkpoint before the wait.** Idle compaction can summarize a session that waits on the run, and the summary can drop what it needs to act on the result. Before starting the run, rewrite the run's `STATE.md` (`.gaia/local/runs/<branch>/STATE.md`, or `.gaia/local/runs/session-<session id>/STATE.md` from the default branch) in place as a resume point: what is running and its log path, the head sha, the rulings and decisions in force, and what to do on each outcome (clean, parked, interrupted, exit 1 or 2, the specialist-audit offer). After a compaction `.claude/hooks/workflow-doctrine-inject.sh` puts that file back in context; read it before acting.

```bash
<main-checkout>/.gaia/cli/gaia audit run --pr <N> --root <worktree> > <log> 2>&1
```

Put text a maintainer approved word for word in a `## Approved wording` section of the PR body before the run: the fixer receives it verbatim, and a fix that would remove it is reset and parks the run, except a fix of authored Minors alone ([[Audit Driver#Authored Minors]]).

Put each choice you made on purpose and expect a reviewer to question in a `## Design choices` section of the PR body before the run, one bullet per choice: the reviews raise no Minor that only argues against one. What a choice cannot hold back: [[Audit Driver#The brief]].

Run it in the background with its output redirected to a log, and wait for the notification that it exited: it takes a while, CI wait included, so never poll it by hand. Then read the log's last line, `audit <verdict> head <sha>`:

- **`audit clean`** (exit 0): the driver has posted the `GAIA-Audit` status and marked the PR ready for review. After the offer below, go on to [[#4. Merge]], whose interactive merge question decides whether to ask or merge. A clean verdict is final for its head: recorded findings and other residuals go to a follow-up (a new issue or `/gaia-residue`), never a new commit on the audited PR, unless the interactive merge question's `Fix these first` (below) fixes the rows it offers there. `/gaia-residue` cannot offer a residual whose row shows no usable file or line number: before the merge, name each one to the person and ask them to decide on it on the pull request. Any commit after a clean verdict, that one included, moves the head and needs another run.
- **`audit parked`** (exit 3) or **`audit interrupted`** (exit 4): do not merge. Report the park with its reason, read from the verdict record's `reason` (`<main checkout>/.gaia/local/protected/audit/record-<head>.json`). A parked PR stays open and any claimed issue keeps its `in-progress` label; an interrupted run publishes no `GAIA-Audit` status, leaves only an `error` on `GAIA-Audit progress`, and can be run again. The summary comment of an interactive park records the park but says nothing about what to do next: this session asks, only when a person is present: a `/loop` with nobody there reports the park and ends without asking.
  - **The question.** When the park stopped on findings, read them and their numbers from the stopping file (`stopping-<pr>.json` beside the record, [[Audit Driver#Accepting a parked finding]]); the summary comment of an interactive park does not number them. Ask one `AskUserQuestion`, header `Parked`, naming each finding (a security finding by its severity only), with three options, `Fix it` first and marked `(Recommended)`: `Fix it` (fix the findings on the branch, push, and run the audit again), `I disagree` (ask the person why, write their reason into the pull request description, push, and run the audit again; the next audit reads the description, though a model still decides whether the reason covers the finding) and `Accept as by design` (below).
  - **`Accept as by design`.** Ask for the reason, then hand over the filled-in `audit-accept <pr> <n>: <reason>` line, each in its own fence, for the person to type as the whole prompt. Claude never types or schedules it, and only the typed line records an accept. With several findings, first ask which to accept (multi-select), then hand over one line per chosen finding, each with its own reason, so a partial accept stays possible.
  - **Accepting is unavailable** when the pull request changes the files that record an accept, or the park lists more findings than the line can number: leave `Accept as by design` out of the question and say why.
  - **No finding to accept** (a failed model call, CI still red, a gate park, a PR head that moved during the run): ask no three-way question. Report the reason and offer to run the audit again.
  - **The rerun** runs only after the person picks, with the `--loop` or `--specialist` flag the parked run used, so it takes the same audit. The session never edits a finding or the stopping file.

  An unattended park asks nobody: its park comment carries the steps instead ([[Audit Driver#The verdict]]).
- **Exit 2** printed a refusal and ran no model; fix what it names and run again. **Exit 1** is a driver or publish failure: report the stderr line. A driver error is still published as a park: with a person present, offer to run the audit again. A failed publish ends `audit publish-failed`: do not merge, since the PR may carry no verdict, or a clean status while still a draft.

**The specialist-audit offer.** After the audit, the line before the verdict line reads `specialist audit offered: <reasons>` or `specialist audit not offered`. After every clean audit, an interactive session asks one `AskUserQuestion`, header `Specialist`, question "Run a specialist audit?", before the merge, with the `(Recommended)` option first: `Run specialist audit` and `Skip (merge on the audit result)`. On `specialist audit offered: <reasons>`, `Run specialist audit` is marked `(Recommended)` and its description names the reasons; on `specialist audit not offered`, `Skip` is marked `(Recommended)` and its description says nothing fired. No option names a price. `Run specialist audit` runs the same command again with `--specialist`, and its verdict replaces the first one; `Skip` goes on to the merge. This question never follows an audit that parked or escalated, nor a `--loop` audit, which prints no offer line and has already run every specialist stage. An unattended run never asks, since nobody is there to answer; [[Audit Driver#The specialist-audit signal]] says when the driver runs the specialist flow itself.

**The oracle results.** When a specialist or `--loop` audit ends, whatever its verdict, read `oracles/results.md` in the run's audit folder (the verdict record's `audit_folder`) when it exists, since only an unattended run's summary comment mentions them. Tell the person about each high or critical advisory it lists and any oracle that failed or did not finish.

**Fix these first.** The interactive merge question ([[#4. Merge]]) after a clean verdict offers `Fix these first` beside `Merge it` and `Hold` when the summary comment's `Residuals (found, not fixed)` list holds a row tagged `Would need another audit run` whose `gaia-debt-key` class is `audit-recorded`, `audit-polish` or `audit-deferred`. No row with any other tag or class is offered: a worthiness row is left to `/gaia-residue`. The option's description gives this run's cost and time, from the comment's closing `Cost and time` line, as the estimate, and calls it a lower bound when this run was ended by a person's accepts or ran a narrow tier (delta or prose), since the fix's own run reviews more. `Fix these first` fixes those rows on the pull request, commits, and runs the audit once more; that run's verdict replaces this one. `Merge it` stays Recommended when no offered row shows a **Critical** or **Major** label, and those rows go to `/gaia-residue`; when one does, `Fix these first` is Recommended.

### The bypass stamp

Branch protection that requires `GAIA-Audit` waits on that context for every pull request, a bypassed one included. A bypassed pull request that needs the audit after all ([[#Run the audit]]) gets the audit's status. For every other bypass no audit run posts one, so whichever of these classified the pull request as a bypass posts the status itself:

- **The merge hook.** `pr-merge-audit-check.sh` posts `GAIA-Audit` success on local HEAD immediately before it allows the merge, with description `skipped: out of scope` or `skipped: chore(deps) manifest-only`. It posts only on an allow it classified itself, never when the head already carries a cleared `GAIA-Audit` status for an out-of-scope pull request, never when the pull request's recorded head differs from local HEAD (both bypasses require the two to match, and a mismatch falls to the record check), and never when local HEAD carries the driver's clean record, which goes to the record check with no review. Before the stamp it denies until the PR review record is complete ([[PR Review Step]]).
- **The CLI wiki flows.** `gaia wiki chain finish` merges its own wiki-only pull requests with `gh pr merge --auto`, outside the hook, so it posts the `skipped: out of scope` stamp itself before queuing the merge, only when the head carries no `GAIA-Audit` status: a success (the audit driver's own, for one) is kept, and any other state, or a status lookup that fails, refuses the post. It reads the subject from the pull request, never the local checkout, and posts nothing unless the pull request lists only `wiki/` paths, its recorded head equals local `HEAD`, and `bash .gaia/scripts/resolve-audit-members.sh --base origin/<base>`, run after fetching that base, prints no label. A record, fetch or resolver that cannot answer refuses too, since "could not answer" is not "nobody is owed". Any refused or failed stamp queues no merge. Before the stamp and the merge, a driver record for the head decides when one exists (it passes only when it is clean and passes the merge hook's record check), and otherwise an incomplete review stops the flow.
- **A pull request merged from the GitHub UI** without the local hook, a raw Dependabot PR for one, is never stamped and waits on `GAIA-Audit` indefinitely. Run one local merge of it through Claude Code: the hook classifies it, posts the stamp, and allows the merge.

The merge hook's stamp is best-effort: a failed POST prints one stderr line naming the manual `gh api` command and never turns the allow into a failure. In the CLI wiki flow a failed POST stops the land, as the bullet above says. The `chore(deps)` bypass mirrors the skip narrowing `tests.yml` and `chromatic.yml` apply in CI, so a manifest-only bump from `/update-deps` is turnkey and one carrying a migration edit or a rebuilt bundle is not; `tests.yml` still runs its suite on a bump that changes the `msw` version, since that changes the committed worker script.

Both bypasses bind to the pull request the command names. The hook reads the reference through the shared command scanner (`.claude/hooks/lib/repo-scope.sh`), and every abstention denies: a merge that is not the first command in its tool call, a flag shape the scanner does not model, a branch name or URL in place of a number, or a second command beside the merge. A command naming no pull request means the current branch's, the one the record describes. Failing the binding on a bypass falls back to the record check.

### Accepted limits of the gate

A hand-posted `GAIA-Audit` status and an admin bypass of the repository ruleset each pass branch protection without the audit; they are limits of a gate that reads statuses, not defects this workflow closes. The PR review's record and the PR body's `## PR review` section are writable by any actor that can write the tree and the pull request: the record's findings digest catches an edit of its findings, not a replaced record.

The merge hook takes a `clean` verdict record only when its `driver` names the main checkout's own bundle ([[Audit Driver#The verdict]]). `block-audit-loop-write.sh` stops only Claude's own file tools and the Bash write targets it models, so a process Claude launches, a script Claude wrote and ran included, can still write a record naming any driver. Nothing the driver attaches can prove otherwise, since the driver is itself a process Claude launches; running the main checkout's bundle ([[#Run it]]) is an instruction the agent follows, not a check.

### 4. Merge

<!-- gaia:maintainer-only:start -->
Two steps come first, in this order. Any commit either makes moves the head, so it needs a new audit before the merge:

1. Run the **CHANGELOG gate**'s merge check below: confirm the entry the pre-audit moment decided is on the branch and still true.
2. **Read the advisory checks on the final head.** A check whose name ends in `(advisory)` is not a required context, so neither the merge hook nor a `--auto` merge waits on it, and no other step on this page reads one. A red one can still be reporting a real defect, the shipped-surface leak check above all, whose leak otherwise surfaces only when the release's bundle-time scrub fails. After the last push, list every advisory check that has not passed:

   ```bash
   gh pr checks <N> --json name,bucket \
     --jq '.[] | select(.name | endswith("(advisory)")) | select(.bucket != "pass" and .bucket != "skipping") | "\(.bucket)\t\(.name)"'
   ```

   Empty output clears the step. A `pending` row has not concluded yet: wait for it with `gh pr checks <N> --watch` rather than merging past it. That wait ends once every check concludes, so it cannot spin on a conflict the way a hand-rolled loop can, and `.claude/hooks/block-handrolled-pr-poll.sh` denies such a loop; a conflict still surfaces in the merge wait below. For every other row, either fix what the check flagged on this branch (a new commit moves HEAD, so the audit must cover it again), or record it in the PR body under `## Red advisory checks at merge`, one line per check naming it and why it stays red. Keep the checks advisory: `.github/workflows/shipped-surface-leak-check.yml` states the leak check must not become a required context.
<!-- gaia:maintainer-only:end -->

Once `gaia audit run` has ended `audit clean` on the current head, or the PR is one the merge hook bypasses, run `gh pr merge`. The hook allows the call, and for a bypassed PR with no driver record posts its stamp first.

**The interactive merge question.** An interactive session at a clean verdict whose summary comment offers a row under **Fix these first** ([[#Run the audit]]) asks one `AskUserQuestion`, header `Merge`, before any `gh pr merge` and in place of a stop-and-report, whether or not the request asked to merge. Options, the recommended one first and marked `(Recommended)`: `Merge it`, `Hold`, `Fix these first`; `Fix these first` moves to the front and takes the mark when it is Recommended under that section's rule.

- `Merge it` runs `gh pr merge` as above.
- `Hold` reports the PR URL and stops with the PR open.
- `Fix these first` runs as **Fix these first** says; a clean rerun asks this question again, a park asks the parked question ([[#Run it]]).

With no offered row, a session asked to merge runs `gh pr merge`, and a session not asked stops and reports the PR as ready. An unattended run never asks, and takes that no-row path whatever the comment offers. `/gaia-codify` and `/gaia-residue` carry the option in their own `Merge` / `Leave open` questions. `/gaia-debt`, `/update-deps`, `/gaia-cleanse` and `/gaia-fitness` never ask: the person chose the work up front, so each takes the no-row path and `/gaia-residue` triages the rows.

**An unattended run merges only when the human allowed it.** While the autonomy switch is live, `pr-merge-audit-check.sh` reads its `may_merge` before the record check. With `may_merge` not `true` it denies every `gh pr merge`, `--auto` included, and the run parks with `autonomy-park.sh --reason merge-ready --pr <n>`, leaving the audited PR for the human. With `may_merge` `true` the record check decides as above, and each merge it allows goes to the decision log first. The switch is checkout-wide, so a human who wants to merge while it is live merges outside Claude or turns it off.

<!-- gaia:maintainer-only:start -->
## CHANGELOG gate (maintainer-only)

Does this PR's change belong in `CHANGELOG.md` under `## [Unreleased]`? The gate runs at two moments, both on the main thread; the audit edits `CHANGELOG.md` only to correct an `## [Unreleased]` line its own fix made false. GAIA's `CHANGELOG.md` is release-excluded, so this gate and every entry it produces are GAIA-team-only and reach no adopter clone.

**Before `gaia audit run`: decide and land.** Judge worthiness by the lists below and, when worthy, write the entry and commit it before the verification, beside the worthiness step ([[#Before the first audit: verify your own work]]). The draft PR is already open, so its number is known for the `(#<PR>)` reference.

**At merge: verify only.** Confirm the entry exists and is still true at the merge head. An entry promised in an earlier session may never have landed, and a fix that spanned sessions may have changed what's worth noting, so run this check on every merge, including a PR resumed days later. When the audit committed fixes (its own commits on the branch), re-read the entry against the final diff, since a fix may have changed what it describes. Commit a correction only when the entry is missing or false: that commit moves HEAD and costs one CI run and a new audit before merging.

**Worthy, add an entry.** Default to yes for anything that moves the GAIA product surface: a new or changed skill, command, hook, rule, agent, or wiki concept page; a behavior or default change; a bugfix in any shipped or maintainer surface; a dependency bump that crosses a security or compatibility floor; an adopter-action change (author it per the Adopter-action convention at the top of `CHANGELOG.md`). The changelog tracks the whole product, maintainer-only tooling included.

**Not worthy, merge as-is.** Typo, formatting, or comment-only edits; a pure internal refactor with no behavior or surface change; test-only changes that alter no shipped behavior; and anything already covered by an existing `## [Unreleased]` line.

Writing the entry:

1. Add it to the right `### Added | Changed | Removed | Fixed` subsection under `## [Unreleased]`, present tense with the trailing `(#<PR>)` reference. Write it at Keep a Changelog altitude: 1-3 sentences on what changed and why it matters, not implementation mechanics (no file/function/flag-internals narration). Preserve any **Action required:** marker and its literal command, breaking/migration substance plus a pointer to the steps, behavior-changing flag names, adopter-relevant version/engine bumps, and a truthful who/why clause; deep detail belongs in the PR and commit.
2. Commit it onto the PR branch, in the last pre-verify commit or on its own as `docs(changelog): add the entry for #<N>`, and push so it merges with the change. A merge-time correction uses `docs(changelog): correct the entry for #<N>`.
<!-- gaia:maintainer-only:end -->

## Post-merge verification before cleanup

`gh pr merge` can fail without aborting the rest of a script: branch protection ("base branch policy prohibits the merge"), pending CI checks, missing `--auto` for queued merges, or auth issues. Proceeding to local cleanup (`git checkout main`, `git branch -D <pr-branch>`, `git fetch --prune`) before confirming the merge actually succeeded leaves the local branch deleted while the PR is still OPEN. Recoverable via `git checkout -b <branch> origin/<branch>` while the remote ref still exists, but it's avoidable churn.

Verification is identical under both isolation modes: poll the PR until it reports `MERGED`, and stop early on any state that means it never will.

```bash
gh pr merge <N> --squash --delete-branch [--auto --match-head-commit <HEAD>]
```

**`--auto` names the head it may merge.** Auto-merge lands whatever head the pull request holds when its checks pass, so the merge hook denies `--auto` unless `--match-head-commit <HEAD>` names the head the audit record (or the out-of-scope or `chore(deps)` bypass) cleared. `<HEAD>` is the pull request's full head sha, which `git rev-parse HEAD` prints after the last push; paste it literally, since the hook refuses `$` and quotes in the merge command.

Then wait. The wait is the reusable part, and it ships as a script: a caller that already issued its own `gh pr merge` runs only this line.

```bash
bash .gaia/scripts/pr-wait-merge.sh --pr <N>
```

It prints one verdict token on stdout and exits on it: `MERGED` (0), `CONFLICTING` (3), `CHECK_FAILED` (4), `TIMEOUT` (5), `CLOSED` (6). `--attempts` changes the default bound of five and `--interval` the default thirty-second spacing, about two and a half minutes together. A caller waiting on a merge it queued with `--auto` passes `--attempts 20`, as a release does: the required checks restart when the pull request leaves draft, and even on a docs-only change they often finish well past the default bound. `--repo owner/name` waits on another repository's pull request; omitted, `gh` resolves the repository from the working directory.

<!-- gaia:maintainer-only:start -->
`/gaia-release`'s `create-gaia` lockstep wait uses `--repo`.
<!-- gaia:maintainer-only:end -->

**Exit 2 is a refusal rather than a verdict, and a caller must not read it as "still pending".** It covers a usage error, a `gh` that is not on PATH, and a `gh` that is present but never answered across the whole bound: expired auth, a rate limit, a network outage, or a pull-request number that does not exist. That last case is the one worth naming, because a `gh` that cannot answer returns the same blank state a live pending merge does; without the distinction the wait would report `TIMEOUT` and assert the pull request is still open, having established neither that pull request nor any state of it. A refusal prints no verdict token at all, so nothing on stdout reads as an answer. One transient failure still keeps waiting; the refusal needs every read in the bound to have failed.

The script issues no `gh pr merge` of its own, which is what lets the same invocation serve a caller that queued its merge with `--squash`, one that queued it with `--squash --auto`, and one resuming the wait after a conflict repair, where re-merging would be wrong.

That wait is the whole verification. A local error printed by `gh pr merge` after the state reads `MERGED` does not revise the answer; see [[#Local-sync failure mode]] below.

**Act on the verdict.** Every caller that runs the wait follows these arms, with `<branch-name>` its own branch, and adds only what is its own (a cost record, a cleanup to print for later). Keeping the branch means deleting neither the local branch nor its worktree, and naming the worktree path when the branch lives in one, so a kept worktree never goes unreported.

- **`MERGED`** (exit 0): clean up per `.claude/skills/gaia/references/work-lifecycle.md` `## 8. Cleanup`, its arm picked by how the session holds the branch, then print the merged PR URL. The cleanup also removes the merged branch's own audit, run and PR-cache state through `state-cleanup.sh --branch`, which each arm runs after its branch delete.
- **`CONFLICTING`** (exit 3): repair per [[#Conflict found mid-wait]] and run the wait again.
- **`CHECK_FAILED`** (exit 4): print the PR URL and name the failing required check, which must be fixed before the merge can land. Keep the branch.
- **`TIMEOUT`** (exit 5): the bound ran out with the pull request still open. Print the PR URL and say the queued merge has not landed yet and lands once the required checks pass. Keep the branch, and do not switch off it.
- **`CLOSED`** (exit 6): the pull request was closed without merging, so no wait can clear it. Report the closure, print the PR URL, and keep the branch.
- **Exit 2**: the wait refused rather than answered. Report what it could not read, print the PR URL, keep the branch, and assert no state for the pull request, since nothing about it was read; a merge queued earlier may still land.

Rules the script preserves, each of which exists to stop the wait abandoning a merge that is about to land. `mergeable` reads `UNKNOWN` for a short while after any push, while GitHub recomputes it, so that counts as still waiting rather than as clean. Only required checks count: a failed optional check does not block a queued merge, so exiting on one would give up on a live merge. `gh pr checks` prints nothing and exits non-zero while no check has registered yet, which is also still waiting.

**Do not hand-roll this loop, and `.claude/hooks/block-handrolled-pr-poll.sh` denies it when you do.** A loop that waits only for `MERGED` cannot end once the base branch lands a conflicting change: `mergeable` turns `CONFLICTING`, the queued `--auto` merge never lands, and nothing left in the loop can fire, so it spins until a human notices while the in-flight required checks are spent either way. The pressure to hand-roll one is specific rather than hypothetical. A compound `gh pr view --jq 'if .state == "MERGED" …'` is refused outright by the worktree-isolation guard, which cannot verify that a `gh` call wrapped in a construct that complex stays inside the worktree, and whoever holds that refusal is one keystroke from `until [ "$(gh pr view <N> --json state --jq .state)" != "OPEN" ]`. A single `bash .gaia/scripts/pr-wait-merge.sh --pr <N>` is plain enough for that guard to read, so the blessed path is not the one the guard refuses. The hook stands down for a command that reads `mergeable`, and for one naming the script, and its own header carries what it does not catch.

**`--auto` vs `--admin`:** when `gh pr merge` rejects with "base branch policy prohibits the merge", the right escape is `--auto --match-head-commit <HEAD>` (see `--auto` names the head it may merge, above); it queues the merge and GitHub completes it once checks pass. Never reach for `--admin` to bypass branch protection without explicit permission; it removes the safety the policy exists to provide.

**When `--auto` is refused:** "Auto merge is not allowed" means the repository's `allow_auto_merge` setting is off, which `/setup-gaia` offers to change. Wait for the required checks instead, then merge: `bash .gaia/scripts/pr-wait-merge.sh --pr <N> --until-green --attempts 20`, and on `GREEN` run `gh pr merge <N> --squash --delete-branch` and the ordinary wait. It stops on `CONFLICTING`, `CHECK_FAILED` and `CLOSED` as the ordinary wait does, and it counts required checks only, so a non-required check never holds it. A repository with no required check has nothing to prove green, so it ends in `TIMEOUT`.

Cleanup runs from `.claude/skills/gaia/references/work-lifecycle.md` `## 8. Cleanup`, whose arm depends on how the session holds the branch; [[Worktrees#Choosing isolation]] covers how that choice is made.

**Read what the main checkout is holding before you pick an arm.** The cleanup arms in `.claude/skills/gaia/references/work-lifecycle.md` run from a shell in the main checkout, and only the feature-branch arm can move that checkout's HEAD, so isolation mode alone does not decide which is safe:

```bash
git -C <main-checkout> rev-parse --abbrev-ref HEAD
```

Anything other than the default branch and other than the merged branch itself means another session holds the main checkout on its own branch. Run no `git checkout` at all in that case; the reference's `### Feature branch` arm skips the checkout and the pull then. `.claude/hooks/block-main-destructive-git.sh` enforces this read: it denies a checkout or switch that would move the main checkout's HEAD off a branch with an open pull request, unless this session opened that pull request, and its source describes the kinds of spelling it cannot see. This is not a hypothetical: several worktree rows can merge while a separate main-checkout row is mid-audit on its branch, and the reference's `### Feature branch` arm, run without that read, then yanks HEAD out from under it. Nothing is lost when that happens, the branch, the pull request and the working tree all survive, but an audit running in that checkout reads a tree that moved under it, and its run is spent for nothing. The sharper half is quieter: with the main checkout sitting on the default branch, `resolve-audit-members.sh` returns an empty label set because the default branch has no diff, not because anything cleared. A row is clear only when its verdict record for the PR's current head says `clean` ([[#Run the audit]]).

### Cleanup under worktree isolation

This section holds the rationale for the worktree arms in `.claude/skills/gaia/references/work-lifecycle.md`; the commands live there, in `### Worktree entered by name in this session` and `### Worktree entered by path or in an earlier session`.

A `git checkout main` from inside a linked worktree fails with `fatal: 'main' is already used by worktree at '<path>'` whenever the main checkout is on `main`. That is a property of linked worktrees, not a merge failure, and it makes the reference's `### Feature branch` arm unusable from a worktree. The worktree is reaped centrally from the main checkout instead.

**The worktree arms carry no `git checkout`, and that is load-bearing rather than incidental.** Removing the worktree followed by `git branch -D` leaves the main checkout's HEAD exactly where it was, and the pull runs only on a HEAD already at the default branch, so nothing in them moves HEAD to another branch. That is what makes them safe to run while a peer session holds that checkout on its own branch. Do not prepend the feature-branch arm's checkout of the default branch and pull to them: they are not missing a step, and adding one is the precise move the precondition above exists to prevent.

`--force` on the worktree removal covers a worktree that still holds uncommitted or untracked state; the squash-absorbed commits that are not ancestors of the default branch are why the branch is dropped with `git branch -D` rather than `-d`. On a `gh` below 2.99.0 the `git branch -D` step is what actually drops the local branch on this path. `--delete-branch` deletes the local branch first and the remote branch second, and its local half checks out the default branch before deleting, which is precisely the step that fails here; because that step fails, `gh` returns before reaching its own remote delete. The remote branch still disappears on a repository configured to delete head branches on merge, so that setting rather than `gh` is what removes it here. From `gh` 2.99.0 on, the local delete is skipped with a warning naming this cleanup, and `gh` does delete the remote branch itself. If the branch is already gone, the command reports `branch not found` and nothing is wrong.

**Every worktree arm runs a pre-removal check before it removes anything.** `--force` and `discard_changes: true` destroy whatever the tree still holds, and the merged pull request carries only what was committed, so a tree with unsaved work is kept and the removal commands are printed instead. `.gaia/scripts/worktree-removal-check.sh` stops on two conditions:

- A dirty tree: a `git status --porcelain` line, with untracked files counted and ignored files never counted.
- Commits ahead of the branch's upstream. The half runs only while the upstream ref exists. After a squash merge that deletes the remote branch, a fetch prune removes that ref, and the branch's commits are then indistinguishable from unpushed ones; counting them would stop every such cleanup.

`.gaia-backup/` never stops cleanup. After the merge, its pre-image is the worktree's base commit, which git still holds. A stop is relayed whole and reported: the run's final report names the kept worktree, so unattended runs never leave kept worktrees behind unseen. The check is a literal-path script because the by-name arm runs it from inside the tree, where the runtime refuses a captured substitution on the command line.

**Each arm also removes the merged branch's local state, after the branch delete.** `state-cleanup.sh --branch <branch-name>` prunes the branch's audit, run and PR-cache entries from `.gaia/local`, and it refuses while the branch still has a local ref or a worktree holds it, so it can only run once the delete has landed; a cleanup that stops earlier leaves the state to the daily backstop reaper. It never removes anything from the `protected/` folder, which only the hook-launched reaper prunes.

**The worktree arms install dependencies in the main checkout only when the pull changed the lockfile.** A merged worktree pull request that changes `pnpm-lock.yaml` leaves the main checkout's `node_modules` stale after its pull. The arms compare `pnpm-lock.yaml` between the pre-pull and post-pull HEAD and install only on a difference, because a pull that changed no lockfile costs nothing to skip. The install is `pnpm install --frozen-lockfile`, so it can never rewrite the lockfile and dirty the main checkout. A failed install is reported with its next step and never undoes the cleanup: the worktree and branch stay removed. A failed pull (dirty overlapping files, a diverged default branch) or a skipped one (a peer session holds the main checkout on another branch) runs no install, because the lockfile on disk is not the merged one; the arm prints the pull and the install as the next steps. The feature-branch arm is unchanged, since its own checkout already installed the branch's lockfile.

See [[Audit Disposition and Debt Fix]] and [[Worktrees]].

### Conflict found mid-wait

A queued `--auto` merge, and any wait on CI, can go dead while it runs: the default branch lands a change that conflicts with the PR, `mergeable` turns `CONFLICTING` within minutes, and GitHub never completes the merge. A file most branches edit makes this common, and running several worktree branches at once makes it more so. The merge wait, `bash .gaia/scripts/pr-wait-merge.sh`, exits 3 on `CONFLICTING` for that reason instead of running out its full bound. A `gh pr checks --watch` CI wait does not read `mergeable` and runs out its bound on a dead PR, which is why the hand-rolled poll guard covers `gh pr checks`; the check run in flight is spent either way, because the repair moves HEAD and starts a fresh one.

The repair is the catch-up merge from [[#Before the first audit: verify your own work]]:

1. `git fetch origin <default branch>` and `git merge --no-edit origin/<default branch>`, resolve the conflict, run the self-review (after an audit run, only what that section reviews after a catch-up merge) and the deterministic checks, and push. On a PR the merge hook bypasses, read the hunks you resolved in place of the self-review, and do that and the checks before committing the merge: a fix committed after it needs the audit.
2. The verdict record is keyed to the head, which the merge commit moved, so run the audit again on the new head ([[#Run the audit]]); a PR the merge hook bypasses needs none.
3. Resume the poll, re-running `gh pr merge` first if `gh pr view <N> --json autoMergeRequest` shows the merge is no longer queued.

A conflict found this way is not a merge failure.

## Local-sync failure mode

This failure mode belongs to `gh` below 2.99.0. When `gh pr merge` exits non-zero with `fatal: 'main' is already used by worktree at '<path>'`, **the GitHub-side merge has already succeeded**. The local checkout step is what failed, not the merge itself. Under worktree isolation this is the expected outcome rather than an anomaly, and it appears even in runs that perform no manual cleanup at all: `--delete-branch` runs its own local branch delete, which begins by checking out the default branch that the main checkout already holds. Driving the same merge from the main checkout fails one step later instead, at the delete itself, with `error: cannot delete branch '<branch>' used by worktree at '<path>'`; the merge has equally already succeeded. From `gh` 2.99.0 on, `gh` skips the local delete with a warning, deletes the remote branch, and exits 0, so the merge reports success under both isolation modes and this section describes nothing a reader on that version will see. Confirm with the wait from [[#Post-merge verification before cleanup]]:

```bash
bash .gaia/scripts/pr-wait-merge.sh --pr <N>
```

If it prints `MERGED`, do NOT retry the merge. Treat it as merged, run any post-merge steps (wiki-sync, etc.), and clean up through the worktree arms in `.claude/skills/gaia/references/work-lifecycle.md` `## 8. Cleanup` rather than the feature-branch arm (the rationale is in [[#Cleanup under worktree isolation]]). Retrying compounds the problem and can produce a duplicate squash on a non-existent branch.

**With `--auto`, the exit status depends on the merge state at call time**, so it is not a property of the isolation mode alone. When GitHub queues the merge behind remaining checks, `gh` deletes neither branch and exits 0, and the repository's own head-branch deletion setting is then the only thing that removes the remote branch once the merge lands. When the pull request is immediately mergeable, `gh` merges on the spot and takes the same local delete path a plain merge takes, so a worktree run on a `gh` below 2.99.0 sees the failure above. Neither case revises what the poll reports.

## Second merge gate: the worthiness presence gate

`gh pr merge` passes through a second, independent PreToolUse hook,
`.claude/hooks/worthiness-presence-check.sh`. It denies the merge when a
test the PR changed that the worthiness selection names (the package's `emergentTests` and `unitTests` globs in its `gaia.package.json`, as
the [[Determinism Classifier]] labels it) has no worthiness-ledger line matching
its current content. The pre-audit worthiness step normally satisfies this gate; the hook backs up a missing or stale line only. It checks presence and signal match only, never the
keep/fix/delete verdict, and scopes to the in-scope tests this PR changed (a no-op
when none changed). It is a separate denial
from the first gate, `pr-merge-audit-check.sh`, which checks the audit's verdict record ([[#Run the audit]]); both hooks must clear.
See [[Worthiness Presence Gate]] for the full contract.

## No exceptions

- Never merge without a `clean` verdict record for the PR's current head. The hook denies it.
- Never write or edit a verdict record by hand; only `gaia audit run` writes one, and Claude's tools are denied the folder that holds it.
- A PR the merge hook bypasses (wholly out of audit scope, or a `chore(deps)` manifest-only bump) needs no record; the hook posts its stamp.
- Never audit or merge a fork PR locally; follow [[#First step: refuse a fork PR]].

See [[Audit Driver]], [[Code Audit Team]], [[Quality Gate]], [[Git Workflow]].
