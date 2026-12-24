---
type: concept
status: active
created: 2026-12-07
updated: 2026-12-24
tags: [concept, audit, review]
---

# Audit Driver

`gaia audit run --pr <n>` is the pre-merge audit. [[PR Merge Workflow]] owns when to run it, what to do with each result, and the merge.

## Routes

- **Default**: one review, one fix of its Critical and Major findings and of the Minors on the pull request's own lines, the final gate, one pass over changed tests, and the CI wait. Other Minors are only recorded.
- **`--specialist`**: adds challengers, fix reviews, a PR review and the advisory tools (react-doctor, knip, the dependency advisories). A small change wholly inside the web app may take a lighter route without the challengers, the fix review of its first fix and the PR review. An unattended run with the autonomy switch on starts this route by itself when the specialist-audit signal fires.
- **`--loop`**: for evaluating the audit only. Never use it as a pull request's merge gate.

A later run on the same pull request reviews only what changed since an earlier reviewed run when it safely can, and the whole branch otherwise. A changed protected or enforcement path means the whole branch, with one exception: once a run has reviewed the whole branch, a change to protected instruction prose (rules, skills, commands and `CLAUDE.md` files) is reviewed like any other change.

<!-- gaia:maintainer-only:start -->
The exception also covers the committed CLI bundles, when the merge base's `.gaia/scripts/verify-cli-bundle-fresh.sh` passes on the audited head. A failed or timed-out check means the full audit; the run parks only when git cannot put the committed bundles back. The kinds are `narrowableKinds` in `.gaia/cli/src/audit/tier-paths.ts`; a new kind is scored on the [[Audit Reliability Floor]] first.
<!-- gaia:maintainer-only:end -->

## What the run trusts

The run uses the merge base's prompts, checklists, scripts, conventions and `.gaia/audit/path-classes.json`. A branch's own edits to them take effect only after it merges.

## The checks after a fix

Each fix passes the Quality Gate's fix tier ([[Quality Gate#The audit's tiers]]) before it is committed, with two more steps. A failure of either goes back to the fixer like any other step's.

- **Undeclared files**, first: an untracked file that the fixer's result does not declare fails it, because the checks would read a file the commit leaves out.
- **Unused exports**, after the typecheck: `.gaia/scripts/push-knip.sh --working-tree` makes the pre-push check's comparison on the uncommitted fix. The event log lists it as skipped when it checked nothing, such as in a project without knip.

## The verdict

A run writes `record-<head>.json` in `.gaia/local/protected/audit/` in the main checkout, one summary comment on the pull request, and the `GAIA-Audit` status.

- A clean run can still leave security findings unfixed. The comment gives only their count. Their detail is in `security-<pr>.json` beside the record: tell the person, and keep it off the pull request.
- The detail of a driver error, or of a failed command behind a park, is in `events.jsonl` in the run's audit folder (`audit_folder` in the record).

## Accepting a parked finding

A person types `audit-accept <pr> <n>: <reason>` as the whole prompt. The numbers are in `stopping-<pr>.json` beside the record.

- To clear the park, accept every finding it lists, then run again on the same head. After a new commit, a moved merge base, or only some accepts, each accept is just a ruling the next audit weighs. An accept of a security finding is not even that: the next audit's reviewers never see it, so they can raise the finding again.
- A park on a requirement conflict lists only the conflicts: accepting them settles those, and the next run audits again and fixes or parks on the rest.
- No accept counts when the pull request changes `.claude/settings.json`, `apps/web/.claude/settings.json`, `.claude/hooks/audit-loop-grant.sh`, `.claude/hooks/block-scheduled-audit-line.sh`, or a library either hook loads.
