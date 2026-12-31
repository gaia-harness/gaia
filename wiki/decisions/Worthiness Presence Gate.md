---
type: decision
status: active
priority: 1
date: 2026-06-23
created: 2026-06-23
updated: 2026-12-31
tags: [decision, testing, audit, merge, quality]
---

# Worthiness Presence Gate

A merge-time `gh pr merge` gate that requires each test in the worthiness selection a PR changes to
carry a worthiness-ledger line matching its current content. It is the
merge-time half of the [[Worthiness Audit]]: the evaluator judges each changed
test and one ledger line is appended per judged test, and one with the verdict
`unjudged` for a test the audit left without a judgment; this gate
enforces at merge that such a line exists for the content being merged. It sits
alongside the [[PR Merge Workflow]]'s audit gate, both deny
`gh pr merge` independently.

Machine-enforced by `.claude/hooks/worthiness-presence-check.sh`, a PreToolUse
Bash hook registered in `.claude/settings.json` as a sibling to
`.claude/hooks/pr-merge-audit-check.sh`.

## What the gate proves, and what it does not

The check is a ledger lookup plus a signal recompute. It never re-runs tests and
never re-runs the evaluator. A present, signal-matching ledger line proves only
that the test-identity extractor **ran over the test's current content** and a
verdict was recorded against that exact content. It does **not** prove that
judgement was applied.

A scripted rubber-stamp, run `.gaia/scripts/test-signals/extract-test-signals.mjs`
over the changed files and append a `keep` for every emitted signal, mints every
matching line at near-zero cost and is the cost-minimizing path through this
gate. An `unjudged` line passes too: it says openly that no judge read the test's
current content, and the audit's summary counts it. The judgement guarantee rests
on the human PR rollup, not on the presence of a line. The gate stops a merge when no line was recorded for a test's current
content; it does not prove that an honest audit ran.

The presence decision reads **presence and signal match only**; it never reads
the verdict. That keeps the verdict advisory and avoids
gating the merge on a judgement call.

## Honesty is not re-checked here

The gate reads no verdict and re-runs no lint. What makes a test hollow is
`.claude/doctrine/testing.md` (`## What to test`, **Hollow test.**), and a
fresh-context reader judges it: the worthiness evaluator. Two
mechanical patterns also fail lint, at commit and in CI: a
call-through-only assertion (`vitest/prefer-called-with`) and a server or
internals import (`no-restricted-imports`). No lint enforces the same-module-mock
or literal-tautology patterns; only the reader's judgment covers them. GAIA gates
each invariant once, at its owning gate: this gate owns presence.

## Per-verdict artifact

Each non-keep verdict carries a machine-checkable `artifact` on its ledger line
([[Worthiness Audit#Audit ledger]]), enforced by the ledger writer
`.gaia/scripts/audit-ledger/append-worthiness.mjs`. An all-keep run with no
artifacts is therefore a shape the human PR rollup can scrutinize: a real audit
that found nothing to fix or delete is plausible, but it is also what a scripted
rubber-stamp produces, so the rollup, not this gate, makes that call.

## Scope

The gate scopes to the test files **this PR changed** that the worthiness selection names, the diff against
the merge base with the default branch, not the whole repo's tests. A
whole-repo scope would demand a ledger line for every existing test and
block every unrelated merge.

Membership is decided by the worthiness selection library
(`.claude/hooks/lib/worthiness-selection.sh`): a changed test file that a package's `emergentTests` or `unitTests` globs name ([[Package Descriptor]]) and whose [[Determinism Classifier]] verdict (`.gaia/scripts/classifier/classify-determinism.mjs`) is `emergent`, `strict` or `route` is in scope (a `*.stories.tsx` is in scope through its own globs entry, one ledger line per base story and per attached `.test()`, and per story with a play and no tests; an old-format story file denies, see [[Stories as Tests]]).

When zero in-scope test files changed, the gate is a no-op and allows the merge.

It also allows the merge when the whole pull request is exempt from the audit
because it changes only comments, docs or class names
([[PR Merge Workflow#Run the audit]]). The gate runs that check itself, from the
main checkout's bundle, from the base that `audit_resolve_base_provenance`
(`.claude/hooks/lib/audit-base-provenance.sh`) gives for the pull request's record. A comment edit in a test file of any other pull request
is judged as usual.

## Stale-signal rejection

The `signal` is the `sha256`-of-normalized-test-call that `extract-test-signals.mjs` computes
(wrapped by `.claude/hooks/lib/test-signals.sh`),
the same primitive the worthiness ledger writer uses, so the recomputed signal
byte-matches the ledger. The hash covers the test's comment-free content, so
rewording a comment inside a test leaves the signal unchanged and a matching
line still counts. A line written before an edit to what the test executes
carries the old signal and never matches the recomputed current signal, so such
an edit invalidates the line.

## Cost and latency

The recompute is deliberately linear in the in-scope test files the PR changed:
each is fed through the signal helper once, so wall-clock scales with the in-scope
test count. The per-test token cost is separate and does not scale with suite size.

## Fail-open posture

The `Fail-open vs fail-closed` block in `.claude/hooks/worthiness-presence-check.sh` owns which failures allow and which deny.

## Relationship to the other merge gates

- The audit gate ([[PR Merge Workflow]]) proves a clean `gaia audit run`
  verdict covers HEAD, or that the pull request owes none. This gate proves the in-scope tests the PR changed carry
  worthiness verdicts for their current content. They are independent denials;
  both must clear.
- This gate requires a current ledger line for each changed test the worthiness
  selection names, strict included; it does not judge verdicts (see
  [[Worthiness Audit]]).

See [[Worthiness Audit]], [[PR Merge Workflow]], [[Determinism Classifier]].
