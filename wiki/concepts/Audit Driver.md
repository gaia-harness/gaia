---
type: concept
status: active
created: 2026-12-07
updated: 2026-12-28
tags: [concept, audit, review]
---

# Audit Driver

`gaia audit run --pr <n>` is the pre-merge audit. [[PR Merge Workflow]] owns when to run it, what to do with each result, and the merge.

## Routes

- **Default**: one review with the test judge beside it, one fix round, the final gate, then side by side a judgment of each test a fix changed or was meant to tighten, a review of what the audit itself committed ([[#The audit's own fixes]]) and the CI wait. A test that a later fix changes, such as the fix of a CI failure, is judged once more, for the record only. The round takes the Critical and Major findings, the Minors and weak tests on the pull request's own lines, and a Minor on any line that breaks a stated requirement of the pull request. Other Minors are only recorded. The run can end clean with a Minor that breaks a requirement and could not be fixed: the summary comment quotes the requirement and says why.
- **`--specialist`**: adds challengers, a PR review and the advisory tools (react-doctor, knip, the dependency advisories). A small change wholly inside the web app may take a lighter route without the challengers and the PR review. An unattended run with the autonomy switch on starts this route by itself when the specialist-audit signal fires. With a person present, the session asks before the run when the changed paths alone fire it ([[PR Merge Workflow#Run it]]).
- **`--loop`**: for evaluating the audit only. Never use it as a pull request's merge gate.
- **`--wording`**, beside any of these: also checks the wording the audit's own fixes wrote, and fixes what it finds. Add it only when a person asks for it.

When the whole branch changes only wiki wording, a default run, the first one included, checks the wording instead of running the code review. It runs the final gate, checks every change since the merge base, then waits for CI. Anything it cannot prove gets the usual audit:

- **What may change**: prose in a wiki page the merge base already has, with a new `updated:` date; any Markdown under `wiki/meta/`; and the values of keys `wiki/.state.json` already has. A changed code block or inline code span is not wording.
- **What never takes it**: an instruction file (a `CLAUDE.md` under `wiki/`), or a page on the `executedWiki` list in `.gaia/audit/path-classes.json`, whose steps Claude executes. Add your own such pages there. A file without the list turns this route off.
- **Earlier runs**: none may have left a finding that is not about wording, standing or marked fixed, unless a later run reviewed code and ended clean. For a finding marked fixed, the run that fixed it can be that run. The finding still counts after a later run at the same commit replaces its record. The pull request may have no security finding in its history.
- **When it parks**: a sentence the pull request wrote is false or contradicts another, and no fix settled it, even when the fixer disputes the finding and a requirement agrees. A contradiction found in an older sentence also parks when the pull request added any text, because the check does not name the other side. So does a finding whose quoted sentence cannot be matched to its line. A finding about style, or an older sentence that is false but contradicts nothing, is only recorded. When a person accepts a park that came before the wording check, the next run does that check over the whole branch.

Any other later run on the same pull request reviews only what changed since an earlier reviewed run when it safely can, and the whole branch otherwise. A wording check of the whole branch is never that earlier run, because it reviews no code. When everything that changed since a clean run is proven wording, the later run checks only that wording, except that a change to an instruction file, a wiki page that an instruction file names (other than `wiki/index.md` and the reports under `wiki/meta/`), or a page on the `executedWiki` list is always reviewed. A changed protected or enforcement path means the whole branch, with one exception: once a run has reviewed the whole branch, a change to protected instruction prose (rules, skills, commands and `CLAUDE.md` files) is reviewed like any other change.

<!-- gaia:maintainer-only:start -->
The exception also covers the committed CLI bundles, when the merge base's `.gaia/scripts/verify-cli-bundle-fresh.sh` passes on the audited head. A failed or timed-out check means the full audit; the run parks only when git cannot put the committed bundles back. The kinds are `narrowableKinds` in `.gaia/cli/src/audit/tier-paths.ts`; a new kind is scored on the [[Audit Reliability Floor]] first.

Inside a `--specialist` or `--loop` run, a fix review other than the one under [[#The audit's own fixes]] reads the whole branch when the fix changed a protected or enforcement path. A rebuilt CLI bundle alone does not cause that when the same check passes: the review then reads the fix, and in full every file any fix of the run edited, and is handed the findings the run already settled in those files, except in a file that holds a security finding. Protected instruction prose gets no such exception there.
<!-- gaia:maintainer-only:end -->

## What the run trusts

The run uses the merge base's prompts, checklists, scripts, conventions and `.gaia/audit/path-classes.json`, so a branch's own edits to them take effect only after it merges. These come from the audited branch instead:

- the `CLAUDE.md` files the code review and the PR review check the changed files against, and the rule files the PR review checks them against too
- the severity meanings the PR review reads, in `.claude/hooks/lib/audit-member-protocol.md`
- the testing pages in `.claude/doctrine/`
- the scripts and commands that the checks after a fix and the final gate run, such as `push-knip.sh`
- the finding class definitions, because a class only labels a finding and gates nothing

<!-- gaia:maintainer-only:start -->
## Why code reviews have no context cap

A review may fill as much context as it needs, because every cap simulated costs more than it saves. Capping means compaction: read the whole context, write a summary, then write the smaller context to the cache again. A cache read costs 0.05 times the input price, so the reads this avoids are cheap, and it comes late: a review that passes 367K tokens has a median of 3 requests left, of 17.

Measured over 409 review calls of 274 audit runs, by each review's largest single request ("C+M" is Critical and Major findings):

| Largest request | Reviews | Median minutes | Median cost | Median diff lines | Mean C+M | With any C+M |
| --- | --- | --- | --- | --- | --- | --- |
| under 150K | 124 | 4.0 | $1.23 | 162 | 1.72 | 51% |
| 150 to 250K | 146 | 8.7 | $3.26 | 1,040 | 1.89 | 66% |
| 250 to 292K | 29 | 5.1 | $2.57 | 3,018 | 1.25 | 53% |
| 292 to 367K | 37 | 5.3 | $2.87 | 1,877 | 0.86 | 45% |
| 367 to 500K | 57 | 6.1 | $3.67 | 3,015 | 0.70 | 36% |
| over 500K | 16 | 6.0 | $4.79 | 2,289 | 0.88 | 56% |

Simulated over the same reviews, with 60K tokens left after a compaction, a cap adds this much cost in total:

| Cap | Added cost |
| --- | --- |
| 500K | $3 |
| 367K | $23 ($50 with 120K left) |
| 250K | $44 |
| 167K | $117 |

- **Time**: requests slow down as context grows (median 2.0 seconds under 100K, about 10 over 300K), so with 3 requests left a cap saves seconds. The compaction call's own time is not measured.
- **Not known**: what a compaction would lose, because none of these reviews had one; whether the findings counted are real; and whether size itself costs findings. At 2,000 to 5,000 diff lines, reviews over 367K report fewer Critical and Major findings (0.61 against 1.96), but what fills the context, such as big or generated files, may also be what has fewer defects.
<!-- gaia:maintainer-only:end -->

## CI

An audit starts as soon as the head is pushed, on every route, whatever the required checks say, as long as they can be read. The one exception is a run that only ends an accepted park: it waits for no CI of its own, so every required check must already have passed.

- **Collected before the first fix.** The run waits for every required check on the reviewed head to finish, because a fix pushed sooner would cancel them. Each failure becomes a Critical finding in the same fix round as the review's findings.
- **Rerun first.** A failed GitHub Actions check is rerun before it counts, unless it also fails on the base branch.
- **Not the pull request's failure.** A check that also fails on the base branch, or whose failed jobs have no failed step because the CI service broke, is not fixed. The run parks at its end, and the reason names the check. The base branch is judged by its tip, or by the merge base when the check has no result on the tip; with no result on either, the failure counts as the pull request's.
- **Green at the end.** No run ends clean unless CI passed on the commit it leaves. A run that committed nothing does not wait twice.
- **A ready pull request goes back to draft** before the run's first push, so CI that skips drafts does not run on each push. A clean verdict marks it ready again. After any other verdict it stays a draft, and the end of the run says so.

## The checks after a fix

Each fix passes the Quality Gate's fix tier ([[Quality Gate#The audit's tiers]]) before it is committed, with two more steps. A failure of either goes back to the fixer like any other step's, except that the fix is abandoned when git cannot list the untracked files.

- **Undeclared files**, first: an untracked file that the fixer's result does not declare by its own path fails it, even one inside a folder it declares, because the checks would read a file the commit leaves out. It does not see a file the clone excludes locally, as every file untracked when the fix starts is: a fix that imports one passes, and the commit leaves that file out.
- **Unused exports**, beside the typecheck: the audited branch's own `.gaia/scripts/push-knip.sh --working-tree`, not the merge base's copy, makes the pre-push check's comparison on the uncommitted fix. A failure runs once more after the steps beside it end, and that result counts, because the typecheck rewrites generated files knip reads. The event log lists it as skipped when it checked nothing, such as in a project without knip.

The fix's commit then runs the commit hook, which skips the typecheck and the changed tests of a package that the run proves it already passed ([[Pre-commit Hooks#What the audit already checked]]).

## The audit's own fixes

A default audit reviews every commit it makes, the final gate's repair and the CI fix included. The lighter specialist route does the same for its first fix. The reviewer is a new read-only session that never sees what the fixer said. It reads only those commits, the tests with the code, also when they changed a protected path. A run whose fixes changed only comments and docs, or that fixed nothing, makes no such call.

- **Something that worked before the fix and no longer does** is repaired whatever its severity. Only a case that is both rare and harmless is not: it is listed as a note ([[#Notes]]), or recorded when the review did not name the rare case and its worst outcome.
- **A finding the fix did not repair** is open again and goes into the same repair. A test the finding asked for that proves nothing counts as not repaired, and a changed expectation nobody asked for counts as a break.
- **Faulty code the fix wrote** that is Critical, Major or a security defect is repaired, also when nothing worked there before.
- **Any other defect**, such as one older than the fix, or a weak test or false sentence the fix added, is normally only recorded.

A run makes at most two of these reviews, with one repair between them. A break the second review finds, one in a CI fix included, is not repaired: it parks the run and is named. In a default audit, a CI failure found in the wait at the end gets one fix, in that repair when both are known. A repair of what a review found also takes the CI failures still there. The run parks when CI is red after its fix with no such repair to make, or red once both reviews are spent. A finding still unrepaired after the second review parks the run when it is Critical or Major, and is recorded when it is a Minor.

On the lighter specialist route the bound holds to the end of the run: the review of a later fix that changes code, such as the final gate's repair, and a judge's redirect count against it. Once the one repair is taken or both reviews are spent, the run parks instead of fixing a red CI or a failing final gate.

A break still there when the run parks is not forgotten by the next run, whatever its severity. On the same head that run holds it open and gives it to its first fix; after newer commits its first review checks whether it still stands. The run parks, naming the file, when an earlier record that may name such a break cannot be read, and keeps parking until a person moves or deletes that file. Such a record is ignored only when its own `written_at` can still be read and is older than that of a run that reviewed the code.

**Known limits**

- No other parked finding is held this way when the next run audits in full: it counts again only when the new review raises it.
- A break the run holds as a security finding is not either, since no record a later run reads names it.

## Notes

A **Note** is the one level below Minor: a finding that is true but rare and harmless, so not worth a change. `.gaia/audit/prompts/note.md` says what may be one and what never is, and takes what rare and harmless means from the `rare_and_harmless` line of `.gaia/audit/prompts/review-own-fix.md`.

- **Who may give it**: the first review, the PR review and the reviews of fixes. No later step lowers a Minor to a Note, a challenger's downgrade ends at Minor, and a finding reported again under its id keeps its level.
- **What happens to it**: the summary comment lists it in one line that names the rare case and its worst outcome. It is never fixed, starts no review, asks nobody, parks nothing and blocks no merge. It gets no thread, and `/gaia-residue`, `/gaia-debt` and the `/gaia-codify` tally never see it.
- **How many**: the comment lists five and counts the rest. One in a file with a security finding, or that states the same problem, is only counted.
- **What is not taken as one**: a Note that does not name both its rare case and its worst outcome is handled as a Minor. One marked as security is handled as a security finding.
- **Later runs**: a Note is not kept in the run's record. Each run lists its own.

A run whose merge base lacks the prompt offers its reviews no Note.

## A call that fails

A model call that fails in a way a second try can clear is tried once more. No call is tried more than twice. A failed or cut-off review is never read as one that found nothing.

| Failure | What the run does | When it fails again |
| --- | --- | --- |
| A call that hangs (past its deadline, or silent for 12 minutes; a `/code-review` call prints only at its end, so only its deadline stops it) or ends with no result | Stops it if it still runs and starts it again. A fixer's or test writer's half-done edits are undone first, with its untracked files moved to `set-aside` in the run's audit folder, and the fix verifier's own retry stays unspent. When a command that a stopped or dead fixer or test writer started may still be running, after either try, the run parks instead. A stopped call that had already printed a successful result keeps it | Abandons the fix, or treats the step as failed: a review parks |
| Rate limit or overloaded API | Waits until the limit ends, or a minute when none is named, then tries again. A limit ending more than 15 minutes later is not waited for. A `/code-review` call normally names none | Stops as interrupted (exit 4); run the audit again. The test value check is skipped with a note instead, and the run parks when the limit stops the pre-existing security check or leaves a requirement conflict unsettled |
| A read-only call left new files in the tree | Moves them to `set-aside` in the run's audit folder and tries again, with no other read-only call running. When a step running beside the call failed, as a PR review does when the files appear during it, the run parks at once | Parks |
| A PR review cut off before its report is whole, or whose call failed | Starts a second review from the first one's report | Parks, and keeps the findings either report holds, or only the second one's when that report was finished |
| Required checks still unfinished at the end of the CI wait | Cancels and reruns the GitHub Actions runs behind them once (for a required check GitHub does not list on the head yet, every run still going there, an unrelated one included), then waits again. A run that finished by itself first is not started again | Parks. When GitHub did not start a cancelled run again, the reason names that run, as does the reason of an audit interrupted before starting it again |

The driver never deletes an untracked file it did not make. When it undoes a call, resets or drops a fix, reverts an edit or clears what a read-only call left, it moves the file to `set-aside` in the run's audit folder. The summary comment and the end of the run say so, and `events.jsonl` lists each file. The cleanup after the merge deletes that folder: copy out what you need before then. A file that HEAD's ignore rules cover, such as `.env`, stays in place, whatever a fix did to `.gitignore`. When a file cannot be moved, it stays in the checkout and the run parks.

No call may commit, and nobody else should while the audit runs. Once HEAD is not at the commit the run left it at, or another branch is checked out, no later fix starts and the run parks at its end, even when it would have been clean. The reason names both commits. No review is sure to have read what differs, so look at it before the next audit. The run does not move HEAD back, and its park pushes nothing. A required check that was only cancelled on the commit the run left is not blamed on a fix. When the merge base's `autonomy-park.sh` has no `--unpushed-branch` option, or the audited branch was renamed or deleted, the run leaves no park marker, and an unattended one puts the steps in its summary comment instead of a park comment. A run a rate limit interrupts stays interrupted, and its reason says that HEAD moved. One you interrupt (Ctrl-C or SIGTERM) is not checked.

An unexpected error in the driver itself parks with its class in the reason (`driver error: TypeError, ...`).

## Finding threads

The findings show on the pull request while the audit still runs. Once a step that finds has ended, and before the fix of what it found, the run posts one GitHub review with a comment for each finding on its line. In a specialist audit the first one comes after the challengers have looked at the Critical and Major findings. The first review of a run names the model that did the finding. No fix waits for an answer.

- **Which findings get a thread:** each one on a line GitHub shows in the pull request's diff, unchanged context lines included. A finding on any other line, on no line or on the description is in the summary comment alone. A security finding gets no thread. One marked security after its thread was posted stays public: the audit writes nothing more about it there, and resolves the thread when a run ends clean.
- **What the audit replies:** the commit for a fixed finding, once that commit is pushed, and the reason for a refuted, disputed or accepted one. It then resolves the thread. An accept is answered by the next run. A fix whose own run could not reply is answered, without its commit, when a later run ends clean. A finding left in the code gets its reason, and its thread is resolved, only when the run ends clean.
- **The next run goes on in the same threads.** It finds them through `threads-<pr>.json` in `.gaia/local/protected/audit/` in the main checkout, and reopens the thread of a finding it raises again. When a clean run read the code of an open thread and did not raise its finding again, it says so and resolves the thread. While that file cannot be read, or GitHub cannot say whether an earlier run's failed review landed after all, a run posts nothing on the threads.
- **No thread decides a verdict or a fix.** A reply, an edit or a thread someone resolved changes no verdict and accepts nothing: see [[#Accepting a parked finding]].
- **A post, reply or resolve that fails** changes no verdict and stops no fix. It is logged as a `finding-threads-failed` event in `events.jsonl` in the run's audit folder. A failed reply or resolve is tried again the next time the run updates the threads, if it does. A reply GitHub cannot say it took, in a review it does not delete either, is held, and checked by this run or a later one before it is sent again. A failed review is not sent again in that run, since GitHub may hold it after all. The next run checks, and opens a thread for each finding it raises again that has none.

## The verdict

A run writes `record-<head>.json` in `.gaia/local/protected/audit/` in the main checkout, one summary comment on the pull request, and the `GAIA-Audit` status.

- A clean run can still leave security findings unfixed. The comment gives only their count. Their detail is in `security-<pr>.json` beside the record: tell the person, and keep it off the pull request.
- [[#The audit's own fixes|The review of the audit's own fixes]] can record a security defect it reports as older than those fixes, with no proof against the merge base, when the run held no security finding before that review. The end-of-run line below does not count it.
- A Critical or Major security finding left open does not park the run when the merge base is proven to have the behavior already. It is one of the unfixed findings above: the end of the run prints how many there are (those that cite one file and line and state one problem count once) and the path of `security-<pr>.json`. An interrupted run, or one whose publish failed, prints the path of the proof files instead. When that run was a rerun on accepts, the count leaves out what the parked run recorded, so the line can be missing: open `security-<pr>.json`. A rerun on accepts that finds an earlier `security-<pr>.json` it cannot read leaves it as it is, writes any unfixed findings of its own to `security-<pr>.<time>.json`, and counts only its own: open each file that exists. Each proof is also kept, with the finding as it then stood, in its own `security-preexisting-<pr>-<time>-<random>.json`, which no later run replaces. Never file one as a public issue.
  - **The proof**: one model call writes a check script and a small edit that removes the behavior. The run executes the script on the merge base, the audited head, an empty tree and the merge base with the edit. Only present, present, absent, absent is proof. Any other answer, an error or a timeout parks the run, and so does a finding no script can check.
  - **What it never covers**, each of which parks the run: a security test that fails after a fix, the finding of an abandoned fix that discarded such a test, a requirement conflict, a finding whose fix was abandoned because it would change approved wording or a path no specialist audit was offered for, and a finding no reviewer flagged as security itself, such as one marked security only because it shares a file with a security finding.
  - **What it needs**: the script runs only in the operating system's sandbox, with no network and no credentials: Seatbelt on macOS, bubblewrap (`bwrap`) on Linux and WSL2. It also needs git 2.41 or newer. Where git is older, or the sandbox, or `git` or `node` inside it, cannot start, nothing is checked and the run parks. That includes a Linux machine that does not allow unprivileged user namespaces, which Ubuntu 24.04 and later restrict by default.
- **The run record**: `runs.jsonl` beside the record keeps an entry for each run, where a rerun on the same head replaces `record-<head>.json`. A run writes its entry as it starts and completes it as it publishes, so one that is still running, was killed or could not write its end stays as interrupted, with no cost, and the tally counts it as having no recorded end. A clean run whose publish did not finish stays as parked, with its cost. A run refused before it starts gets none. A run whose history cannot be written still audits and warns `the run history was not written` on stderr; it is then known only from its verdict record, or not at all if it is killed first. A record folder that cannot be written stops the run before any model call. Rows with the same `audit_folder` are one run, and the last one counts.
  - `gaia audit runs --pr <n>` prints the pull request's tally, each run's time with and without its own CI wait, the time from the first run's start to the clean verdict (with and without the CI wait), and the estimates, and a run prints its own estimate first. It counts only runs on this machine. A total it cannot know in full starts with `at least`: a run has no recorded cost or time, a call could not be priced, or a run is known only from its verdict record.
  - The estimate is the median and the middle half of past runs on any pull request that were asked for as the same audit and audited the whole pull request. A default audit that escalated counts as a default one, at its full cost, unless only its verdict record is left: that counts as a specialist one. Left out are runs of a narrower tier, reruns of only the stages an accepted park cut short, runs that stopped partway (a driver error, a failed step, a stage cut short or HEAD moved, and an older verdict record that is not clean), interrupted runs, runs that called no model, and runs whose tier, cost or time is not fully known. A run that parked on its findings with only the CI wait left counts. The estimate needs at least five runs that count. A rerun that reads only what changed can cost less than it says.
  - In the line from the first run's start to the clean verdict, the time without the CI wait leaves out what each run itself waited and, for every run after the first, the time since the run before it in which checks ran on the head it starts from, between the first start and the last end of the required ones, or the run's own start when one was still running then. When one of these is missing, as after a killed run or for a required commit status, which carries no times, the line says the CI wait is not known.
- **The progress status**, `GAIA-Audit progress`, names the stage and the model at work in it, such as `Fixing (Sonnet) · 6 min · $3.10`. It is posted at each new stage and again every few minutes while one lasts, so its minutes can lag a little behind.
- The detail of a driver error, or of a failed command behind a park, is in `events.jsonl` in the run's audit folder (`audit_folder` in the record).

## When a fix is dropped

A run may take one of its own fixes back out of the tree, because the gate kept failing or the fix reached past its finding's scope budget, for example.

- **The fix is kept as a patch.** Before it goes, it is saved as `dropped-fix-<round>-<n>.patch` in the run's audit folder. The end of the run prints the path of each one whose finding nothing fixed later or that is recorded for no finding, and the commit to apply it on with `git apply`. The pull request never shows the path. A fix that the fixer itself took back after a failed check has no patch.
- **One fix past its budget does not cost the others.** When it separates cleanly, only that fix goes, with any fix that lists a file it changed, and the rest go on to the gate and the commit. When it does not, no fix would be left, or the round then fails in any way that does not park the run, the whole round is reset, and runs once more without that finding if another is left to fix. A finding left out this way still parks the run at its end when it is Critical or Major.

<!-- gaia:maintainer-only:start -->
For a fix that makes a file too long, see [[Claude Integration Fitness]], `### The harness line limit`.
<!-- gaia:maintainer-only:end -->

## Accepting a parked finding

A person types `audit-accept <pr> <n>: <reason>` as the whole prompt, in a session on the audited branch. The numbers are in `stopping-<pr>.json` beside the record. `<n>` is one number, or several findings that share the reason: a list (`1,3,5`), a range (`1-8`) or a mix (`1-3,7`), with no spaces.

- One line records all its findings or none: a number the park does not list, a reversed range or a number named twice refuses the whole line.
- A line typed in a checkout of another branch is refused, and the refusal names the folder that holds the audited branch, or the command that makes one.
- To clear the park, accept every finding it lists, then run again on the same head. The rerun still runs a full test suite a fix owes, and parks when it does not pass: no accept waives it. After a new commit, a moved merge base, or only some accepts, each accept is just a ruling the next audit weighs. An accept of a security finding is not even that: the next audit's reviewers never see it, so they can raise the finding again.
- A park on a requirement conflict lists only the conflicts: accepting them settles those, and the next run audits again and fixes or parks on the rest.
- No accept counts when the pull request changes `.claude/settings.json`, `apps/web/.claude/settings.json`, `.claude/hooks/audit-loop-grant.sh`, `.claude/hooks/block-scheduled-audit-line.sh`, or a library either hook loads.
