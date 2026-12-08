---
type: concept
status: active
created: 2026-12-07
updated: 2026-12-07
tags: [concept, audit, review]
---

# Audit Driver

`gaia audit run --pr <n>` is the pre-merge audit: one command that reviews the pull request, fixes what the review raises, runs the gates, waits for CI, and publishes one verdict. When to run it and what to do with its verdict is [[PR Merge Workflow#Run the audit]]; this page describes what it does, and that section lists its output lines and exit codes.

## Before any model call

The preflight refuses, exit 2 with one sentence, unless the tree is clean on a branch, the PR is open, and the local HEAD is the PR's head (push or pull first). It then copies the audit's trusted machinery from the merge base: the prompts, checklists, scripts and agent definitions that decide a verdict, plus the project conventions every child loads. A branch that edits its own review prompt is audited by the base's copy, and its edit applies only to audits after it merges. A fork PR is refused here as well.

Every model call is a supervised child with a deadline; a SIGINT or SIGTERM kills the live children and ends the run `interrupted`.

## Routes

- **The audit, the default**: one review against the brief, one fix of what it raised, the final gate with at most one repair, one worthiness pass and the CI wait. No challengers, fix reviews, judge or PR review. After the fix it computes the specialist-audit signal (below).
- **The specialist audit, with `--specialist`**: the bounded flow below. Its first step picks the `light` or `specialist` route: `light` only when the quick classifier clears the whole branch and every changed path is in the web app, anything it cannot establish is `specialist`.
- **Light**: review and one fix, no challengers, fix reviews or PR review. A light review that raises a Critical or Major switches to the specialist route with the same findings.

## The specialist bound

Nothing in the flow can add a round.

1. **Review**: one read-only `/code-review` over the branch's range, with the brief and every checklist under `.gaia/audit/checklists` whose globs the range touches.
2. **Challenge**: each Critical or Major goes to a read-only challenger that may refute it, downgrade it, or report a requirement conflict. A Critical or Major that conflicts with a stated requirement parks.
3. **Fix, then fix reviews**: one fix of the open findings (the fixer under the verifier, the security writer, the fix-tier gate with its repairs, the commit and push), then a review of what the fix committed, up to a fixed cap. A Minor a fix review raises joins the next fix.
4. **Judge**: every confirmed Critical or Major still standing at the cap goes to one fresh read-only call that refutes it with evidence, redirects the repair once (one fix, one fix review; still standing parks), or parks. It never accepts a finding.
5. **PR review**: one read-only reviewer over a bundle of the whole pull request, with the brief as its spec. Its Critical and Major findings take the fix path with one fix review; its Minors, polish and PR-body findings are recorded, never fixed. The PR review runs inside the driver only on the specialist route.
6. **Final gate, oracles, worthiness, CI**: the final gate tier with its repairs, the advisory oracles, one worthiness pass that records verdicts only (a `fix` or `delete` becomes a leftover for `/gaia-residue`), and the CI wait, where a required check that was already red at the audit's starting head is listed, never blamed on the audit.

[[Quality Gate]] says which steps the tiers skip. Whatever is still open at the end is recorded for a human; a Critical or Major left open parks.

## Disputes

A fixer may dispute a finding instead of fixing it. One read-only call settles the dispute against the brief alone: a brief that requires the fix reopens the finding with that direction, one that contradicts it leaves it disputed, and a silent brief keeps a confirmed Critical or Major open and records anything else with a requirement question in the summary comment.

## The specialist-audit signal

After the audit's fix, the specialist-audit signal decides whether the specialist audit is offered. It fires when a changed path matches the signal file `.gaia/audit/specialist-audit-signal.json` or the audit's own machinery, or when the review raised a Critical, Major or security finding. The paths are the file's own.

- **A PR that edits `.gaia/audit/specialist-audit-signal.json` fires the offer itself**: the file counts as machinery.
- **An edit to the file applies only to audits after it merges.** The signal reads the file from the merge base, so a branch cannot switch off its own offer. A malformed file at the merge base refuses the audit before any model call; `--specialist` does not read it.

The audit prints the offer line before its verdict line. Unattended, a fired signal runs the specialist flow on top of the audit's fix instead of offering it, since nobody is there to answer.

## The verdict

Once a flow runs, it publishes one verdict, `clean`, `parked` or `interrupted`:

- **The verdict record**, `<main checkout>/.gaia/local/protected/audit/record-<head>.json`, which Claude's tools cannot write. The merge gate reads it ([[PR Merge Workflow]]) and checks no head stamp in the PR body: the driver commits its own fixes, so it strips the stamp when it writes the build cost.
- **The summary comment** on the PR, edited in place on a rerun, and the build-cost block in the PR body. The comment opens with the verdict, which audit ran and why the specialist audit was or was not offered; inside its findings span, hidden `gaia-audit-run: v1` and `gaia-audit-finding: v1` lines carry the run's totals and each finding for reads across pull requests. The build-cost block is the PR's own figure from `usage.sh pr --line`, with the audit's children excluded, and reads `At least` when the figure is known to be low.
- **The `GAIA-Audit` status** on the head, then `gh pr ready` on clean, or the park on parked (`autonomy-park.sh --reason audit`, which pushes, comments and marks the branch parked).

An interrupted run writes the record and the comment only. When the PR's head is no longer the audited head at publish time, the verdict is published as a park on the PR head. A driver error is published as a park whose reason starts `driver error:`; a failed publish (exit 1, `audit publish-failed`) leaves the PR with no verdict, or with a clean status on a PR `gh pr ready` failed to take out of draft.

**Park reasons** are one line each, in the record's `reason`, the summary comment and the status description. They come from the flow (a requirement conflict, the judge, a confirmed Critical or Major left open or whose only fix edits a protected path, CI still red after its fix, a failed bundle or model call).

<!-- gaia:maintainer-only:start -->
## Source

`.gaia/cli/src/audit/`. `index.ts`'s header owns the usage, the output lines and the exit codes; `run.ts`'s header owns the specialist flow's order and counts (`MAXIMUM_FIX_REVIEWS`). Preflight `preflight.ts`; trusted machinery `machinery.ts` (`trustedMachineryPaths`); routes `default-flow.ts`, `run.ts`, `route.ts`; stages `review.ts`, `challenge.ts` (with `settleDispute`), `fix.ts`, `judge.ts`, `pr-review.ts`, `ci.ts`; gate tiers `gate.ts`; the signal and its file schema, including its maintainer-only key, `signal.ts`; the verdict `publish.ts` and `state.ts` (`recordVerdicts`). Each park reason is thrown where it arises in `run.ts`, `default-flow.ts`, `challenge.ts`, `ci.ts`, `fix.ts` and `discarded-test.ts`.
<!-- gaia:maintainer-only:end -->

See [[PR Merge Workflow]], [[Quality Gate]], [[Autonomy Switch]].
