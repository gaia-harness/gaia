---
type: concept
status: active
created: 2026-12-07
updated: 2026-12-25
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

## The verdict

A run writes `record-<head>.json` in `.gaia/local/protected/audit/` in the main checkout, one summary comment on the pull request, and the `GAIA-Audit` status.

- A clean run can still leave security findings unfixed. The comment gives only their count. Their detail is in `security-<pr>.json` beside the record: tell the person, and keep it off the pull request.
- A Critical or Major security finding that nothing fixed does not park the run when the merge base is proven to have the behavior already. It is one of the unfixed findings above: the end of the run prints how many there are and the record's path, and each proof is also kept in its own `security-preexisting-<pr>-<time>-<random>.json`, which no later run replaces. Never file one as a public issue.
  - **The proof**: one model call writes a check script and a small edit that removes the behavior. The run executes the script on the merge base, the audited head, an empty tree and the merge base with the edit. Only present, present, absent, absent is proof. Any other answer, an error or a timeout parks as before, and so does a finding no script can check.
  - **What it never covers**: a security test that fails after a fix, a requirement conflict, an entry joined from two findings on one line, and a finding treated as security only because it shares a file with a security finding.
  - **What it needs**: the script runs only in the operating system's sandbox, with no network and no credentials: Seatbelt on macOS, bubblewrap (`bwrap`) on Linux and WSL2. Where the sandbox cannot start, nothing is checked and the run parks as before. That includes a Linux machine that does not allow unprivileged user namespaces, which Ubuntu 24.04 and later restrict by default.
- The detail of a driver error, or of a failed command behind a park, is in `events.jsonl` in the run's audit folder (`audit_folder` in the record).

## When a fix is dropped

A run may take one of its own fixes back out of the tree, because the gate kept failing or the fix reached past its finding's scope budget, for example.

- **The fix is kept as a patch.** Before it goes, it is saved as `dropped-fix-<round>-<n>.patch` in the run's audit folder. The end of the run prints the path of each one whose finding nothing fixed later, and the commit to apply it on with `git apply`. The pull request never shows the path.
- **One fix past its budget does not cost the others.** When its files are its own, only that fix goes, and the rest are gated again and committed. When it shares a file with another fix, the whole round is reset and runs once more without that finding. The fixer reports files, not lines, so nothing says which lines of a shared file belong to which fix. A finding left out this way still parks the run at its end when it is Critical or Major.

<!-- gaia:maintainer-only:start -->
A fix is never dropped for file length: the file is split or exempted instead, as [[Claude Integration Fitness]] says under `### The harness line limit`.
<!-- gaia:maintainer-only:end -->

## Accepting a parked finding

A person types `audit-accept <pr> <n>: <reason>` as the whole prompt. The numbers are in `stopping-<pr>.json` beside the record.

- To clear the park, accept every finding it lists, then run again on the same head. The rerun still runs a full test suite a fix owes, and parks when it does not pass: no accept waives it. After a new commit, a moved merge base, or only some accepts, each accept is just a ruling the next audit weighs. An accept of a security finding is not even that: the next audit's reviewers never see it, so they can raise the finding again.
- A park on a requirement conflict lists only the conflicts: accepting them settles those, and the next run audits again and fixes or parks on the rest.
- No accept counts when the pull request changes `.claude/settings.json`, `apps/web/.claude/settings.json`, `.claude/hooks/audit-loop-grant.sh`, `.claude/hooks/block-scheduled-audit-line.sh`, or a library either hook loads.
