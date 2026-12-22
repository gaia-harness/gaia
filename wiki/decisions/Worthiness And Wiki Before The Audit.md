---
type: decision
status: active
created: 2026-11-01
updated: 2026-12-10
promoted_at: 2026-10-31T15:56:24Z
promoted_hash: sha256:480436ddb170817c90e9e789992a2fc9c6912620862cf3cf4ed824c759697854
pr_number: 3210
tags: [promoted, decisions]
---

# Worthiness And Wiki Before The Audit

A GAIA run finishes its test-worthiness audit before `gaia audit run`, and work a branch wrote stays that branch's work: `file-tech-debt.sh file` refuses a non-security finding on code the branch authored, and routes it to [[Audit Disposition and Debt Fix#Findings on lines the branch wrote]].

## Decisions

**Why the order is what it is.** A fix that lands after the audit moves HEAD past the head its verdict covers, which restarts required CI and owes another audit run. Paying that late makes filing debt look cheaper than fixing, so debt gets filed against tests the same pull request just wrote. Running the step first costs no audit, because none has run yet.

**The order.** The work lifecycle and `/gaia-debt` run the worthiness step after their draft pull request opens and before their audit. The maintainer-only CHANGELOG gate lands its entry in the same pre-audit window and commits after the audit only to correct a missing or false entry. This rests on those instructions being followed: no gate refuses a dispatch that skipped the step.

**The worthiness step.** It runs for the work lifecycle and `/gaia-debt`. `.gaia/scripts/worthiness-step.sh` holds the deterministic half, routing and recording, and `.claude/skills/gaia/references/worthiness-step.md` holds dispatch and the human questions. A stored keep skips a test. A fix verdict on a branch-authored test goes to a fresh fixer, the changed test is judged once more, and a remaining fix verdict is deferred as a residual when a rubric criterion holds, else parked. A delete verdict never removes a test without a human's answer: an approved delete goes to the same fixer, a refused delete keeps the test with no residual, and an unattended run keeps the test and defers it when a criterion holds, else parks it. A fix verdict on a test the branch did not touch follows the filing path. Settlements are keyed by file, full name and signal, so a resume repeats no work and an edit to the test lapses them. A test is branch-authored when any line of its extent falls in a new-side hunk of the branch's diff, with the extent taken from the same parse that produces the test's signal.

**A late fix.** An audit fix can add or edit a test, so `gaia audit run` runs one worthiness pass before its CI wait, over the in-scope tests in the test files the pull request changed; a fix for a red CI commits after that pass. That pass records verdicts only: a `fix` or `delete` becomes a leftover for `/gaia-residue`, never an edit ([[Audit Driver]]). A worthiness refusal at merge recommends the fix and never suggests filing debt.

**The filer's refusal.** `file-tech-debt.sh file` runs the security screen, then for a non-security finding the authorship test, then the existing probe and dedup. An authored site produces a `refused-authored` outcome with no issue created: one stdout line, exit 0, and the section that disposes of it on stderr. The subject is the committed HEAD of the tree holding the script against its merge base with the default branch, so a linked worktree tests its own branch and an uncommitted edit does not count. Nothing is authored on the default branch. An uncomputable merge base files with a recorded note, since losing a finding costs more than one misfile. A security-class finding skips the authorship test and keeps its existing handling.

**Reading the refusal.** A caller that receives `refused-authored` disposes of the finding by the section the filer prints, [[Audit Disposition and Debt Fix#Findings on lines the branch wrote]]. A caller with no residuals heading tracks a deferral as a required item in queued work and never lists the finding as unfiled; the exception is `/gaia-residue`, which leaves the candidate for a later run from the default branch.

**What stays outside this decision.** What the evaluator judges does not change, and neither does the presence check's decision.
