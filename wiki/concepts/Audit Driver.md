---
type: concept
status: active
created: 2026-12-07
updated: 2026-12-10
tags: [concept, audit, review]
---

# Audit Driver

`gaia audit run --pr <n>` is the pre-merge audit: one command that reviews the pull request, fixes what the review raises, runs the gates, waits for CI, and publishes one verdict. When to run it and what to do with its verdict is [[PR Merge Workflow#Run the audit]]; this page describes what it does, and that section lists its output lines and exit codes.

## Before any model call

The preflight refuses, exit 2 with one sentence, unless the tree is clean on a branch, the PR is open, the local HEAD is the PR's head (push or pull first), and the running bundle is the main checkout's own `.gaia/cli/gaia` with the content committed on the default branch: a branch's changed driver is code under review, so it never writes a verdict. It then copies the audit's trusted machinery from the merge base: the prompts, checklists, scripts and agent definitions that decide a verdict, plus the project conventions every child loads. A branch that edits its own review prompt is audited by the base's copy, and its edit applies only to audits after it merges. Reading from that copy, it refuses a fork PR, and any required check other than `GAIA-Audit` that is red, cancelled, still running or unreadable on the head (one with no run on the head is not waited for, except when an accepted park would end the run with no CI wait: then every required check must have passed): the CI wait lists a check already red at the start as pre-existing and never fixes it, so a run started there is spent for nothing.

Every model call, gate tier, CI wait, commit and push is a supervised process group with a deadline; a SIGINT or SIGTERM kills the live groups and ends the run `interrupted`.

## The brief

The requirement distiller turns the session captures, the PR description and the closing issues into the brief every stage judges against. Its input, `distiller-input.md`, sits in the audit folder in the main checkout, which each child is granted with `--add-dir`, so a worktree audit reads it too. The distiller must echo the marker that ends its input and every read check (one closes each section, more recur within long ones): a reply missing any is retried once, then parks. The checks catch a skipped `Read` page; a search that collects them without reading the text between still passes. A merge-base prompt that never asks for the marker or the checks is not held to them. When the distiller read its sources and found no requirement, the summary comment says so and that the audit judged against the code alone. A `## Approved wording` section in the PR body bypasses the distiller: it reaches the fixer verbatim as `approved.md`, and a fix that removes an approved line already in the tree is reset, the findings whose repair touched that file (all of the fix's when none can be told apart) become requirement questions, each left open, and the run parks. An approved line no file holds is recorded as a leftover.

## While it runs

Each new stage posts a pending `GAIA-Audit progress` status on the audited head, `<stage> · <minutes> min · <cost>`, and logs a `stage` event; only the newest stage is posted, one post at a time. It is its own context because the CI wait holds on a pending `GAIA-Audit`. When the run ends, each pending head gets `success` where the verdict status landed and `error` anywhere else (a head a fix commit moved past, or any head after an interrupt or a publish that failed before posting its status), so none stays pending. `--progress` also prints each stage to stderr as `gaia audit: <description>`. Progress never reaches stdout.

## Routes

- **The audit, the default**: one review against the brief, one fix of what it raised, the final gate with at most one repair, one worthiness pass and the CI wait. No fix reviews, judge or PR review. After the fix, each non-security Major still open on a path `.gaia/autonomy-protected-paths.json` protects gets one challenger: a refute throws it out when its first sentence cites a `file:line` that resolves at HEAD, a downgrade records it as a Minor, a requirement conflict parks at once, and anything else stays open, so it parks, or unattended escalates through the specialist-audit signal (below), which it computes next.
- **The specialist audit, with `--specialist`**: the bounded flow below. Its first step picks the `light` or `specialist` route: `light` only when the quick classifier clears the whole branch and every changed path is in the web app, anything it cannot establish is `specialist`.
- **Light**: review and one fix, no challengers, fix reviews or PR review. A light review that raises a Critical or Major switches to the specialist route with the same findings.

## Re-audit tiers

Before its first review, a run plans its tier, and anything the plan cannot establish is `full`:

- **Full**: the whole branch, as above.
- **Delta**: only what changed since an earlier run's reviewed head. The seed is the newest record for this pull request that the main checkout's driver wrote, that is not interrupted, whose first review finished, that names `reviewed_head`, and whose `reviewed_head` is an ancestor of HEAD. The delta is the paths changed since that head that the branch's own diff holds. The review reads each changed hunk with its whole enclosing function or section (`git diff -W` with GAIA's attribute file, selecting git's markdown and bash drivers, in place of the repository's `.gitattributes`; a file the merge base marks `linguist-generated` is listed by name only), plus the seed's non-security findings to re-check (`.gaia/audit/prompts/review-delta.md`). If the scope cannot be written, the run widens to full and logs `tier-widened`. A specialist run over a default seed is full. When the seed's chain ran a PR review, the PR review covers only the changes since the head that review read, unless the run holds a security finding.
- **Prose**: a delta after a clean seed, with no merge commit since it, where every changed path is non-instruction Markdown that the driver proves prose only. It runs the final gate, the prose check and the CI wait, with no code review. A comment-only change to code is a delta, and a `--specialist` run never takes the prose tier.

A run is always full when:
- the pull request has ever raised a security finding: the `security-seen-<pr>` marker in the records folder, written the moment a finding is marked security, or a non-empty security record;
- a record for the pull request carries no `tier`: the driver that wrote it wrote no marker either;
- a record in the records folder cannot be read or does not match the record schema, unless it names another pull request (the reason names the file);
- a delta path is protected or an enforcement path, or its class cannot be read;
- the merge base has no path classes or no `review-delta.md`;
- it is the rerun after an accepted park.

Records carry no security finding forward. They do carry the other findings a run leaves recorded, polish or protected, so the next delta run re-checks them; a prose run carries them forward without re-checking.

Within a run, each fix review reads the fix commits with their enclosing function or section, plus the run's open and fixed non-security findings, each with its id; a finding the review re-reports by id is not added again (unless the re-report flags security in another file), a security flag or higher severity on it carries over (an unknown severity is ignored, a finding the challenger downgraded keeps its severity, and a still-open one raised to Critical or Major is challenged), and a fixed one it re-reports reopens without a second challenge. In the bounded fix-review loop and after a judge redirect a reopened finding takes the next fix; after a final-gate, prose or CI fix review a reopened Critical or Major goes to the judge, and in the PR review to the fix path, while a reopened Minor from those is recorded, not fixed again. A fix review re-reviews the whole branch when a fix touches a protected or enforcement path. Once the run holds a security finding, fix reviews read the plain fix range and no earlier findings.

A finding in a file that holds a non-refuted security finding from the same run is kept out of the public summary, whatever the reviewer's flag. This is checked as findings are added and again before publishing.

The plan is logged on a `stage` event, `stage: "tier"`, with `tier`, `reason` and, on a narrow tier, `ancestor`. The record names `tier` and `ancestor`, and the summary comment says `changes since <sha>` or `prose only since <sha>`.

## The specialist bound

Nothing in the flow can add a round.

1. **Review**: one read-only `/code-review` over the branch's range, with the brief and every checklist under `.gaia/audit/checklists` whose globs the range touches.
2. **Challenge**: each Critical or Major goes to a read-only challenger that may refute it, downgrade it, or report a requirement conflict. A Critical or Major that conflicts with a stated requirement parks.
3. **Fix, then fix reviews**: one fix of the open findings (the fixer under the verifier, the security writer, the fix-tier gate with its repairs, the commit and push), then a review of what the fix committed, up to a fixed cap. A Minor a fix review raises joins the next fix.
4. **Judge**: every confirmed Critical or Major still standing at the cap goes to one fresh read-only call that refutes it with evidence, redirects the repair once (one fix, one fix review; still standing parks), or parks. It never accepts a finding.
5. **PR review**: one read-only reviewer over a bundle of the pull request (narrowed on a delta, [[#Re-audit tiers]]), with the brief as its spec. Its Critical and Major findings take the fix path with one fix review; its Minors, polish and PR-body findings are recorded, never fixed. The PR review runs inside the driver only on the specialist route.
6. **Final gate, oracles, worthiness, CI**: the final gate tier with its repairs, the advisory oracles, one worthiness pass that records verdicts only (a `fix` or `delete` becomes a leftover for `/gaia-residue`), and the CI wait, where a required check that was already red at the audit's starting head is listed, never blamed on the audit.

[[Quality Gate]] says which steps the tiers skip. A finding whose own file is outside the repository or on the fix verifier's enforcement list, or in an unattended run on a confirmed protected path, takes the fixer's `cannot_fix` handling with no fixer call; the fixer's prompt lists the enforcement paths, or, when they cannot be read, the merge base's copy to read them from. Whatever is still open at the end is recorded for a human; a Critical or Major left open parks, and a run that will park parks before the CI wait. The next run's preflight refuses a red or pending required check, and on an accepted park a missing one, so the skipped wait costs no CI coverage.

## Disputes

A fixer may dispute a finding instead of fixing it. One read-only call settles the dispute against the brief alone: a brief that requires the fix reopens the finding with that direction, one that contradicts it leaves it disputed, and a silent brief keeps a confirmed Critical or Major open and records anything else, its accepted residual carrying the unsettled question (or that no requirement question was recorded).

## The prose check

The driver checks the prose its own fix commits wrote, after the final gate on both routes and again after a CI fix: a read-only call over those hunks against `.gaia/audit/prompts/prose-check.md`'s criteria, with the prose elsewhere that names the same literals (`.gaia/scripts/prose-neighbours.mjs`), then a fix of what it finds, handed that same neighbours list (less, as for a code fix below, the paths it may not change), the final gate tier, and a recheck of that fix's hunks, until a check finds nothing or three checks have run. A finding still standing after the third check parks, as does a prose fix that commits nothing, commits but leaves one of its findings neither fixed nor refuted, touches a path the signal fires on that no specialist audit was offered for ([[#The specialist-audit signal]]) or would remove approved wording; a gate failure parks too, as does a neighbours lister that fails or answers with no whole list. A prose fix is a code change like any other: it passes the same checks before it commits and gets the re-review a code fix gets on its route. The default audit, which reviews no fix, reads it with the recheck and the final gate; the specialist audit gives the loop's commits one fix review and the judge, and runs the loop again over what that review commits; those later runs spend the same three checks and park when none is left. The check after a CI fix has three of its own. A check with no answer it can parse, or a merge base with no prose-check prompt, is recorded as a leftover and parks; a merge base with no lister, or a truncated neighbours list, is recorded as a leftover and the check goes on. A code fix's fixer is handed the neighbours of the branch's own diff, less those on a path the fix may not change for want of a specialist-audit offer, and goes on without them when the lister gives none.

## The specialist-audit signal

After the audit's fix, the specialist-audit signal decides whether the specialist audit is offered. It fires when a changed path matches the `specialist` class of `.gaia/audit/path-classes.json` ([[Code Audit Team#Path classes]]), an enforcement path, or the audit's own machinery, when the changed paths or the enforcement list cannot be read, or when the review left a Critical or Major neither fixed nor refuted, or raised a security finding.

- **The signal closes its own paths to the later fixes**: a final-gate repair, CI fix or prose fix in a default audit that touches a path the signal fires on, and that the branch had not changed when the signal read it, is abandoned and the run parks, so no such path changes with no offer. The park names the path, except when one of the fix's findings is a security finding: then it leaves the path out and publishes "(recorded locally)". This holds whether or not the signal fired.
- **A PR that edits `.gaia/audit/path-classes.json` fires the offer itself**: the file counts as machinery.
- **An edit to the file applies only to audits after it merges.** The signal reads the file from the merge base, so a branch cannot switch off its own offer. A malformed file at the merge base refuses the audit before any model call; `--specialist` does not read it.

The audit prints the offer line before its verdict line. Unattended, a fired signal runs the specialist flow on top of the audit's fix instead of offering it, since nobody is there to answer.

## The verdict

Once a flow runs, it publishes one verdict, `clean`, `parked` or `interrupted`:

- **The verdict record**, `<main checkout>/.gaia/local/protected/audit/record-<head>.json`, which Claude's tools cannot write. The merge gate reads it ([[PR Merge Workflow]]) and checks no head stamp in the PR body: the driver commits its own fixes, so it strips the stamp when it writes the build cost. The record's `driver` names the bundle that wrote it, as its folder's real path plus `gaia`, and the merge gate takes a clean record only when that is the main checkout's own bundle. `cost_usd` is the run's model cost as the summary comment prices it; `accepted` lists the findings a person accepted, when the run followed their accepts. A clean record is written last, once the comment, status and ready step have landed; until then the head's record reads parked, which also replaces a clean record an earlier run left for it.
- **The local security record**, `security-<pr>.json` in the same folder: the diverted security findings the run left unfixed, with their detail. Nothing public carries that detail; the summary comment gives only the count, `Diverted security findings: N, M not fixed (recorded locally, not shown).` A run that leaves security findings unfixed can still be clean.
- **The summary comment** on the PR, edited in place on a rerun when the account `gh api user` names wrote it, and the build-cost block in the PR body. The comment opens with the verdict, one line of finding counts, cost and time (or, on a parked or interrupted run, the reason it stopped), and the cost and time table folded; below it shows only what needs a person, in this order: a park's `What you can do` block, when the comment carries it; on a parked or interrupted run, the blocking requirement questions and the unfixed findings that the park block does not quote, the accepted residuals do not list and no requirement question row already covers; the specialist audit's rulings and oracles, folded (on a clean run they follow the cost fold directly); why the specialist audit ran or was offered; what the audit judged against; the findings a person accepted as by design; refuted findings, and disputed ones the requirements contradict, with who or what refuted each (challenger, judge or requirements) and why; checks already red; tests needing attention; the diverted count; and the accepted residuals. Fixed findings get no row, and only a clean run's counts show them: the audit's commits carry them. Inside its findings span, hidden `gaia-audit-run: v1` and `gaia-audit-finding: v1` lines carry the run's totals, the audited head and each finding for reads across pull requests. The build-cost block is the PR's own figure from `usage.sh pr --line`, with the audit's children excluded, and reads `At least` when the figure is known to be low.
- **The `GAIA-Audit` status** on the head, then `gh pr ready` on clean, or the park on parked (`autonomy-park.sh --reason audit`, which pushes and marks the branch parked). Interactive, the park posts no comment of its own (`--no-comment`): the summary comment carries a `What you can do` block. Unattended, the park posts the driver's park comment (`--body-file`), edited in place when the account `gh api user` names wrote one, naming what stopped the audit and what a person can do. A clean or interactive publish deletes that account's earlier park comment. A merge-base park script without those two flags is handed the detail alone and writes its own comment. The park detail and park comment are checked before the failure status posts; a comment the machine-local reference scan flags, or cannot check, is dropped (`--no-comment`), and the summary comment then carries the `What you can do` block.

An interrupted run writes the record and the comment, and posts no `GAIA-Audit` status. When the PR's head is no longer the audited head at publish time, the verdict is published as a park on the PR head. A driver error is published as a park whose reason starts `driver error:`; its message goes only to the run's `events.jsonl` and stderr, and any other park's raw command output only to `events.jsonl`; a failed publish (exit 1, `audit publish-failed`) leaves the PR with no verdict, or with a clean status on a PR `gh pr ready` failed to take out of draft.

**Park reasons** are one line each, in the record's `reason`, the summary comment and the status description. They come from the flow (a requirement conflict, the judge, a confirmed Critical or Major left open or whose only fix edits a protected path, CI still red after its fix, a failed bundle or model call). A park holds only its own pull request: `.gaia/scripts/gaia-next.sh` skips it in an unattended run and takes it up in an interactive one ([[GAIA Next#Skips in an unattended run]]).

## Accepting a parked finding

A park that stopped on findings writes them, with every other Critical or Major still standing, numbered, to `stopping-<pr>.json` in the protected folder; any other park, and a clean publish once it lands, empties it. A person accepts one as by design by typing `audit-accept <pr> <n>: <reason>` as the whole prompt of an interactive session on the branch. The UserPromptSubmit grant hook (`.claude/hooks/audit-loop-grant.sh`) records it to `accept-<head>.json`, copying the finding from the stopping file, never from the prompt; Claude's tools cannot write that folder, so only a typed line makes an accept. Any finding park is acceptable, Critical and security included; a CI-red or gate park is not, nor is one listing more findings than the accept line can number, whose comment says so.

- **Same head and merge base, every stopping finding accepted, the park thrown after the last stage**: the next run publishes clean with no model call, the record gains `accepted`, and the summary reads `Accepted by a person as by design: <location> <finding>. Reason: <reason>`; an accepted security finding shows only as a count.
- **Same, but the park cut the flow short** (the judge's, for one): the accepts, security ones aside, enter the brief as rulings and the next run runs the PR review and everything after it, whichever flow parked. Its verdict is the run's own.
- **A new head or merge base, or the same ones with only some accepted**: each accept enters the brief as a human ruling, and the audit runs as usual.

A security finding's accept never enters the brief, which every audit child reads. It still clears a park that ran every stage and routes the rerun of one that cut the flow short, so it binds nothing only in the last case above.

No accept counts for a pull request that changes the files that record one (the grant hook, the guard that keeps Claude from scheduling the line, every library either loads, the settings that register them): none clears its head or enters its brief, and the park comment says so. They run from the audited branch's own tree, so a changed one is code under review.

<!-- gaia:maintainer-only:start -->
## Source

`.gaia/cli/src/audit/`. `index.ts`'s header owns the usage, the output lines and the exit codes; `run.ts`'s header owns the specialist flow's order and counts (`MAXIMUM_FIX_REVIEWS`). Preflight `preflight.ts`; trusted machinery `machinery.ts` (`trustedMachineryPaths`); routes `default-flow.ts`, `run.ts`, `route.ts`; re-audit tiers `tier.ts` and the prose-only proof `prose-only.ts`; security marking by file `run-security.ts`; path classes, their file schema and its maintainer-only keys `path-classes.ts`; the PR body's approved-wording section `approved-wording.ts`; the approved-wording and unoffered-machinery fix checks `fix-guards.ts`; the steps the specialist flow orders `flow-steps.ts`; the exclusions covering untracked output `fix-exclude.ts`; the Quality Gate's changed-path pattern `gate-path-pattern.ts`; stages `review.ts`, `challenge.ts` (with `settleDispute`), `challenge-verdict.ts` (verdict-line parsing), `fix.ts`, `judge.ts`, `pr-review.ts`, `ci.ts`; gate tiers `gate.ts`; the signal `signal.ts`; the brief `brief.ts` and `distiller-input.ts`; progress `progress.ts`; the prose check `prose-check.ts`; the neighbours listing `neighbours.ts`; accepts `accept.ts`; the verdict `publish.ts`, `publish-comments.ts`, `park.ts`, `park-comment.ts`, `park-comment-arguments.ts` (the park script's comment flags), `comment-attention.ts` (the summary's attention sections), `price-calls.ts`, `security-record.ts`, `state.ts` (`recordVerdicts`) and `record.ts` (the record's schema `auditRecordSchema`). Each park reason is thrown where it arises in `run.ts`, `default-flow.ts`, `challenge.ts`, `ci.ts`, `fix.ts` and `discarded-test.ts`.
<!-- gaia:maintainer-only:end -->

See [[PR Merge Workflow]], [[Quality Gate]], [[Autonomy Switch]], [[Code Audit Team]] (the path classes the route classifier reads).
