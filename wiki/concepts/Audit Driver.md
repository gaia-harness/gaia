---
type: concept
status: active
created: 2026-12-07
updated: 2027-01-02
tags: [concept, audit, review]
---

# Audit Driver

`gaia audit run --pr <n>` is the pre-merge audit. [[PR Merge Workflow]] owns when to run it, what to do with each result, and the merge.

## Routes

- **Default**: one review and one fix round. It fixes the Critical and Major findings. Of the Minors not held as security, it fixes each one on the pull request's own lines that is not listed because no user would notice it ([[#Minors the audit only lists]]), and each one on any line that breaks a stated requirement of the pull request. Other Minors are only recorded.
- **`--specialist`**: adds challengers, a PR review and the advisory tools (react-doctor, knip, the dependency advisories). A small change wholly inside the web app may take a lighter route without the challengers and the PR review. An unattended run with the autonomy switch on starts this route by itself when the specialist-audit signal fires. With a person present, the session asks before the run when the changed paths alone fire it ([[PR Merge Workflow#Run it]]).
- **`--wording`**, beside either of these: also checks the wording the audit's own fixes wrote, and fixes what it finds. Add it only when a person asks for it.

On a branch that changes only wiki wording, a default run checks that wording instead of running the code review. A page whose steps Claude executes must never take that route: add your own such pages to the `executedWiki` list in `.gaia/audit/path-classes.json`. A file without the list turns the route off.

A later run on the same pull request reviews only what changed since an earlier reviewed run when it safely can. A changed protected or enforcement path normally makes it review the whole branch. So does a catch-up merge that conflicted since that run, unless only `CHANGELOG.md` or GAIA's own CLI bundles conflicted.

After a clean run, a later run is a **follow-up check** when it safely can be. It fixes nothing:

- **No model call** when the branch's own changes since are none, or only `CHANGELOG.md`, JavaScript or TypeScript comments, and docs that no tool reads and Claude does not read as instructions. A catch-up merge that git made by itself is no change of the branch's own.
- **One review** of the branch's own new changes otherwise, which lists a Minor. With `--specialist`, the normal later run takes its place.
- A Critical, Major or security finding, a failing final gate step or a red required check turns it into the normal later run above, in the same run.
- The normal later run takes its place when a protected or enforcement path changed, unless only the base branch changed it, once a person has accepted a finding on the pull request, or when such a conflict makes the later run review the whole branch.

<!-- gaia:maintainer-only:start -->
The kinds of protected path that a normal later run may still review narrowly are `narrowableKinds` in `.gaia/cli/src/audit/tier-paths.ts`. Score a new kind on the [[Audit Reliability Floor]] before you add it. A changed CLI bundle proven to be a rebuild of its source neither rules out a follow-up check nor needs its review. For what starts one and what ends one, read `follow-up.ts` and `follow-up-flow.ts` in `.gaia/cli/src/audit/`.
<!-- gaia:maintainer-only:end -->

## What counts as a requirement

The run holds the change to the requirements the user stated in prompts and answers, in decisions other sessions relayed, and in the linked issues whose authors can write to the repository. A session often writes the pull request description, so it states requirements only when none of those states any, and its `## Design choices` section never does.

The first review of the whole branch still reads the whole description, and reports code that does not do what it says. It grades that by what a user of the change would meet. When only the sentence is wrong and it is no security matter, the finding is a Minor about the `PR body`, which the run lists and never fixes.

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

An audit reviews while CI runs, but waits for every required check before its first fix, because a fix pushed sooner would cancel them. The failures join the review's findings in the same fix round.

- A run that only ends an accepted park does not wait: every required check must already have passed when you start it.
- A check that also fails on the base branch, or that failed because the CI service broke, is not the pull request's to fix. The run parks, and the reason names the check.
- When a run parks because GitHub still lists a check as running although its Actions run has ended, the audit has already started the job again once, or GitHub refused. Run the command the reason gives, then audit again.
- A check that turns red on a commit the audit pushed gets up to two fixes in a run. When it is still red, the run parks and names it.

## The checks after a fix

A fix passes the Quality Gate's fix tier ([[Quality Gate#The audit's tiers]]), and a fix that changes code also passes `.gaia/scripts/push-knip.sh` before it is committed. A fix that changes a story file must also leave its tests readable to the merge gate.

Commit every file the branch needs before the audit. The checks read a file that was untracked when the fix started, or that the clone excludes locally, but the commit leaves it out, so a fix that imports one passes.

## The audit's own fixes

A default audit reviews what it committed, unless that changed only comments and docs. The lighter specialist route does the same for its first fix. The reviewer is a new read-only session that never sees what the fixer said. `.gaia/audit/prompts/review-own-fix.md` says what it reports.

A run makes at most two of these reviews, with one repair between them. A fix of a red required check is reviewed past that bound. A break found when no repair is left parks the run when it is a Critical, a Major or a security finding. A Minor is listed.

A Minor that the audit's own fix broke and that breaks no stated requirement is listed without a repair when it is rare and harmless or no user would notice it. Any other is repaired while the run has a repair left, and listed when it has none: tagged with the stated requirement it breaks, when it breaks one. For a Minor not held as a security finding, the full specialist audit follows the same rule in every review of a fix.

- **The next normal run** takes up a break that was still there when the run ended, parked or clean. A follow-up check only keeps it listed. No other parked finding is held this way, nor is a break held as a security finding: when the next run audits in full, such a finding counts again only when the new review raises it.
- **An earlier record that cannot be read**: when the reason names one, every run keeps parking until a person moves or deletes that file.

## Minors the audit only lists

A review can show that no user would notice a Minor and that it breaks no stated requirement. The audit then lists it in the residuals, tagged `No user would notice`: it never fixes it and never parks on it. `.gaia/audit/prompts/record-only.md` says what the review must show, who counts as a user, and which Minors it may never list this way. When the review leaves any of that open, the Minor is handled as [[#Routes]] says.

- **Weak tests**: a weak test is one the pull request wrote and the test judge gives a `fix` verdict. The first fix round a run makes for any other reason also tightens the weak tests found by then. A weak test never starts a round and never parks a run: with no round to join, or when its fix fails, leaves the test as it was, or did not hold by the review of that fix, it is listed in the residuals. The next normal run offers a listed one to its own first round again; a follow-up check only keeps it listed. The run does not ask the test judge about a weak test it changed: the summary counts it as not judged, and the next run's test judge reads it. A fix may only tighten the test, never delete, merge or skip it. When a stated requirement asks for a case that no test really proves, the review reports that, and the audit fixes it as any other finding.
- **A later run** keeps a listed Minor listed, unless a later review raises its severity, marks it as security or says that it breaks a stated requirement.
- **Known limit**: a later review of the whole branch can report the same defect in other words. It is then judged as a new finding, and may be fixed.

## Notes

A **Note** is the one level below Minor: a finding that is true but rare and harmless, so not worth a change. The summary lists up to five and counts the rest. Never fix, file or track one. `.gaia/audit/prompts/note.md` says what may be one and what never is.

Only a review may give this level. No later step lowers a Minor to it.

## A call that fails

A failed or cut-off review is never read as one that found nothing: when a second try does not help, the run parks or stops as interrupted.

**Files set aside.** The driver never deletes an untracked file it did not make. It moves one that is in its way to `set-aside` in the run's audit folder, and `events.jsonl` there lists each. The cleanup after the merge deletes that folder: copy out what you need before then. A file that HEAD's ignore rules cover, such as `.env`, stays in place.

**Do not commit or switch branches in the checkout while the audit runs.** When HEAD moved, the run never ends clean, and the reason names both commits. No review is sure to have read what differs, so look at it before the next audit. The run does not move HEAD back, and its park pushes nothing. A run you interrupt (Ctrl-C or SIGTERM) does not check whether HEAD moved.

## Finding threads

Each run posts its findings as one GitHub review. Its body is the run's summary, and each new finding on a line of the diff has a line comment under it, which the audit answers and resolves itself. A finding on a line outside the diff, or found while fixing, is in the summary alone.

- **A body marked `not final` is no verdict.** The run posts its review before the first fix, with the findings as they stand, and replaces that body with the summary when it ends. With no finding on a line of the diff, it posts the review only at the end.
- **The newest summary is the one to read.** Each new run collapses your account's reviews and summary comments of earlier runs as outdated.
- **The summary can be an ordinary comment.** GitHub refuses a new review while the person has an unsubmitted review of their own on the pull request. A run that has posted no review by then posts its summary as a comment.
- **Details can be missing from a long summary**, never a finding. The whole text is then in `pr-comment-full.md` in the run's audit folder.

- **No thread decides a verdict or a fix.** A reply, an edit or a thread someone resolved changes no verdict and accepts nothing: see [[#Accepting a parked finding]].
- **A security finding gets no thread.** One marked security after its thread was posted stays public, and the audit writes nothing more about it there.
- A post that failed is a `finding-threads-failed` event in `events.jsonl` in the run's audit folder. It changes no verdict. A summary that cannot be posted is different: the publish fails.

## While it runs

The session that started the audit shows a row above its prompt. It works in the terminal and in Claude Desktop, and is meant to work in VS Code too, which nobody has tried yet. Remote Control does not show it.

> Audit of #123: Fix review, 26 min `Details`

- **The row** names the step that works now and the whole minutes since the start. Between two steps it keeps the last one's name. It names `Waiting for CI` only while nothing else runs.
- **Details** opens a card above the row: the total time, then each kind of step with its time, its rounds added up. Steps overlap, so their times can add up to more than the total. There is no percentage, because the steps are not known in advance.
- **No sign of life since 14:05** means that the audit has not renewed its file for longer than a live one goes, usually because its process was killed (`isSilent` in `.claude/skills/gaia-mod/hooks/audit-progress.js`). It can also show for a moment after the computer slept. After 10 more minutes the row goes away.
- **No row**: another session's audit, one a person starts in their own shell, and one that was running at a `/clear`, which starts a new session. A resumed session shows its audit again.
- **Nothing depends on the row.** The driver keeps the steps in `.gaia/local/cache/shared/audit-progress/<session id>.<pr>.json` in the main checkout, and removes the file when the run ends, after the verdict is published and the threads are answered. A file that cannot be written changes nothing in the audit. GAIA's mod, `.claude/skills/gaia-mod/`, only reads it, and no check does.

## The verdict

A run writes `record-<head>.json` in `.gaia/local/protected/audit/` in the main checkout, its summary on the pull request ([[#Finding threads]]), and the `GAIA-Audit` status. While it runs, the `GAIA-Audit progress` status names the stage.

- **A clean run can still leave security findings unfixed.** The summary gives only their count. Their detail is in `security-<pr>.json` beside the record: tell the person, and keep it off the pull request. Never file one as a public issue.
  - The count the end of the run prints can be too low, and its line can be missing: open the file. When a `security-<pr>.<time>.json` exists too, open each.
  - A Critical or Major one normally parks the run. It does not when a check script proves that the merge base already has the behavior. The proofs are the `security-preexisting-<pr>-*.json` files beside the record.
  - The script runs only in the operating system's sandbox, with no network and no credentials: Seatbelt on macOS, bubblewrap (`bwrap`) on Linux and WSL2. It also needs git 2.41 or newer. Without them nothing is checked and the run parks. That includes a Linux machine that does not allow unprivileged user namespaces, which Ubuntu 24.04 and later restrict by default.
- **A story file the merge gate cannot read** ([[Stories as Tests#Where the format is enforced]]) is a Major finding, so a fix round rewrites it. A run that would end clean checks again and parks, with the file and the reason, while one is left. It also parks when the changed tests cannot be listed at all.
- **Past runs**: `gaia audit runs --pr <n>` prints a table of the pull request's runs, their total cost and an estimate of the next one, from `runs.jsonl` beside the record. It counts only runs on this machine. When a run does not start and exits 5: [[PR Merge Workflow#Run it]], **The stop**.
- **The detail of a driver error**, or of a failed command behind a park, is in `events.jsonl` in the run's audit folder (`audit_folder` in the record).

## When a fix is dropped

A fix the run took back out of the tree is kept as `dropped-fix-<round>-<n>.patch` in the run's audit folder. The end of the run prints the path of each one whose finding no later fix repaired, or that belongs to no finding, and the commit to apply it on with `git apply`.

<!-- gaia:maintainer-only:start -->
For a fix that makes a file too long, see [[Claude Integration Fitness]], `### The harness line limit`.
<!-- gaia:maintainer-only:end -->

## Accepting a parked finding

A person types `audit-accept <pr> <n>: <reason>` as the whole prompt, in a session on the audited branch. The numbers are in `stopping-<pr>.json` beside the record. `<n>` is one number, or several findings that share the reason: a list (`1,3,5`), a range (`1-8`) or a mix (`1-3,7`), with no spaces. One line records all its findings or none.

- To clear the park, accept every finding it lists, then run again on the same head. The rerun still runs a full test suite a fix owes, and parks when it does not pass: no accept waives it, nor a story file the merge gate cannot read. After a new commit, a moved merge base, or only some accepts, each accept is just a ruling the next audit weighs. An accept of a security finding is not even that: the next audit's reviewers never see it, so they can raise the finding again.
- A park on a requirement conflict lists only the conflicts: accepting them settles those, and the next run audits again and fixes or parks on the rest.
- No accept counts when the pull request changes `.claude/settings.json`, `apps/web/.claude/settings.json`, `.claude/hooks/audit-loop-grant.sh`, `.claude/hooks/block-scheduled-audit-line.sh`, or a library either hook loads.
