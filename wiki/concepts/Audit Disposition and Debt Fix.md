---
type: concept
status: active
created: 2026-06-30
updated: 2026-12-19
tags: [concept, claude, review]
---

# Audit Disposition and Debt Fix

A finding outside the change at hand is filed as a `tech-debt` issue rather than fixed in place, since repairing it would breach surgical changes; `/gaia-debt` fixes the filed backlog. Every filing passes through one door, `.gaia/scripts/file-tech-debt.sh`, which the `file-tech-debt` skill (`.claude/skills/file-tech-debt/SKILL.md`) tells every caller to run: `/gaia-debt`, `/gaia-residue`, the worthiness step, the PR review of a bypassed pull request, `/gaia-cleanse` and wiki lint among them. The pre-merge audit files nothing itself: `gaia audit run` records what it leaves open as leftovers for `/gaia-residue` and its diverted security findings in a local record ([[Audit Driver#The verdict]]).

The system **fails open**. A definitively-absent issue backend makes filing inert. A transient backend failure before the issue is created never silently drops a finding and never blocks a workflow; one at the create or its verify read records `failed`.

## Filing a tech-debt issue

A non-security finding on a present backend files as a `tech-debt` GitHub issue carrying a **frozen versioned dedup key**, a single HTML-comment line present verbatim in the body:

```
<!-- gaia-debt-key: v1 class=<finding_class> path=<repo-relative-posix-path> line=<integer> -->
```

A class the filing check accepts, an unseeded well-shaped closed-bucket slug included, goes into the key as written; `holistic/unclassified` replaces only a rejected class.

The body is self-contained and carries no classification fields: the dedup-key line, the `file:line`, a `## Problem` section holding a concrete failure mode, and a `## Fix` section holding the suggested fix. Both sections are Markdown the filer shapes per [[Issue Writing]]. Every classification axis rides as a label. The issue carries exactly one `severity:*` label (mapped from the finding's report tier, or `severity:investigate` when the tier is not yet knowable, which obliges the body to carry a research block naming the open question and caps how many such issues may be open at once), and exactly one `footprint:*` label (`narrow`, `wide`, or `unknown`, recording how far the fix reaches, advisory only), plus `tech-debt`; a filing that reads the cited code as it files also carries exactly one `difficulty:*` label, and an issue carrying none is ungraded, a normal case; a deliberately-closed finding carries the GitHub `wontfix` label instead so it is not re-filed.
<!-- gaia:maintainer-only:start -->

On the GAIA maintainer repository the issue carries one more, exactly one `audience:*` label (`adopter` or `maintainer`, recording who can observe the defect, resolved from the cited path and overridden by the failure mode where the two disagree).
<!-- gaia:maintainer-only:end -->

A deterministic check reads that metadata back before the issue is created, and the filing does not proceed on a finding. It verifies the label vocabulary and counts, the dedup key's shape, and that no label belonging to a later lifecycle stage (the drain's claim label) has been applied by a filing. It runs offline, so it needs neither network nor `gh`. What it deliberately cannot check is whether a grade was applied honestly: whether a fix carries a design decision is a judgment about code, so the mechanical half of the rules is enforced and the rubric half stays a filer's obligation. The same check has advisory modes that audit one already-filed issue or sweep the whole open backlog, and those relabel nothing: repairing an existing issue is a decision per issue.

`.gaia/scripts/file-tech-debt.sh` screens for security, applies the authorship test to a finding that is not security-class, probes the backend, dedups, files and verifies the filing in that order, and appends one outcome line per finding. The `file-tech-debt` skill (`.claude/skills/file-tech-debt/SKILL.md`) is the source of truth for the filing mechanics: key construction, the `--body-file` invocation, idempotent labels, the metadata check, the body schema, and the sentinel touch.

<!-- gaia:maintainer-only:start -->
On this repository the filing script writes a source line, `<!-- gaia-debt-source: v1 branch=<value> -->`, on line 2 of the issue body, directly after the dedup key line. The branch is the one checked out in the tree holding the running script, so a caller attributes a filing by which tree's copy it runs. The value is a digest of the branch (the library header, `.gaia/scripts/debt-source-lib.sh`, owns the rule), `detached` for a detached HEAD, or `unknown` when the tree cannot be read. A transient filing's retry file keeps the first attempt's branch, so a replay records where the filing started. `.gaia/scripts/debt-source-report.sh` reads the lines back from GitHub with `filed`, `baseline` and `coverage` subcommands (its header owns the output format) to measure how many new issues each pull request's work files. The record and the report stay maintainer-only until the record has been shown complete on this repository.
<!-- gaia:maintainer-only:end -->

### Idempotent dedup

Filing is idempotent. The check runs at step 2 of `.claude/skills/file-tech-debt/SKILL.md` through `.gaia/scripts/debt-dedup.sh`, whose header owns the matching rules, the tiers, and the exit contract. This page keeps the reasons.

- **Local matching, not `gh` search.** Full-text search tokenizes on `/ : @`, so it cannot reliably match a key line. The script lists the `tech-debt` issues and compares parsed fields itself.
- **`class` is ignored.** The same defect is often classified differently by two runs, and one defect at one location is one issue however it was named. Identity is the path plus the line.
- **Declined-closed suppresses re-filing permanently.** A finding closed as `wontfix` or not-planned records a decision. Re-filing it would reopen a question the maintainer already answered, on every audit that rediscovers it. A closed issue that was fixed is not a match, since a recurrence is a new defect.
- **Keyless human-filed issues still suppress.** A bare `<path>:<line>` in an open body with no machine key matches, so a hand-filed issue is not duplicated by the audit.
- **A failed check blocks the filing.** An unreadable input or a saturated result blocks the filing rather than passing as "no match", because a silent miss files a duplicate.

### Milestone assignment

A tech-debt issue filed while draining a milestone joins that same milestone rather than an unmilestoned backlog: fixing one issue routinely turns up another, and that by-product belongs to the same release. When the `file-tech-debt` skill or a manual filing creates an issue during milestone work, set the milestone in the same step: the skill does not do this on its own, so it depends on the filer remembering. The milestone is a live worklist, not a release manifest: set it going forward, but do not backfill already-closed issues into it even when they technically belong to the release. The authoritative release record is `CHANGELOG.md` and git history, which is what release-notes generation reads; the milestone's day-to-day value is showing what is left.

## Security classification and divert

Security classification runs **before** any filing path, and it screens the finding's **security flag, content, severity and class record**. A finding is **security-class** (fail-safe) if any of these hold: it came from the security review dimension, its content reads as a security concern (an exploitable weakness), its severity is Critical, it is secret-shaped, or its `finding_class` field is absent or malformed (a broken finding record). Exact-string matching on the seeded security classes alone is insufficient, severity is demotable and several security dimensions have no seeded class, so when in doubt the audit treats a finding as security-class.

The authoritative `finding_class` vocabulary (`HOLISTIC_FINDING_CLASSES`, `RULE_FINDING_CLASSES`, the oracle prefixes, and the open `audit/<category>` bucket for the audit driver's categories) is defined in the CLI's finding-class schema; this page references it rather than re-listing the security members. `OUT_OF_SCOPE_FALLBACK_FINDING_CLASS` (`holistic/unclassified`) is the class a filer stamps on a finding that fits no seeded class, and the codify tally's bucket for any class `isValidFindingClass` rejects, an unseeded closed-bucket member included. It is not a member of the closed finding-class vocabulary.

**`holistic/unclassified` is not a security trigger by itself.** A class check that cannot answer (the CLI cannot run, or the project vocabulary is malformed) rejects every class, `holistic/unclassified` included, which makes every finding security-class (`security class-malformed`). That is not the same as diverting: the visibility gate below decides. The closed vocabulary is small by design, so the fallback is the *expected* class for most out-of-scope findings, not a signal that a finding is unknown or dangerous. Keying the security screen on it would divert every out-of-scope finding on a public repo, file nothing, and leave the debt backlog permanently empty and `/gaia-debt` unable to fix anything: an off switch rather than a gate.

Because "any Critical" and "security-shaped content" are both security-class triggers, an out-of-scope **Critical** or a finding whose content reads as a security concern is security-class and routes through the visibility gate before any public filing. `gh repo view --json visibility` returns `PUBLIC | PRIVATE | INTERNAL`. A security-class finding files only when it answers exactly `PRIVATE` both times it is read, before the backend probe and again immediately before the first write (a repo can flip); any other answer diverts.

- security-class on **PUBLIC or INTERNAL** → **divert**, never a public or internal issue:
  - a local record at `.gaia/local/audit/security/<hash-of-the-dedup-key>.md` (gitignored) that never leaves the machine, plus a count only (no detail) in the filing's outcome. The record is written whatever the backend probe answers, and no write verb runs for a diverted finding; nothing is auto-drafted or auto-disclosed.
- security-class on **confirmed PRIVATE** → file as a normal private `tech-debt` issue, fully dedupable and fixable.

A security-class finding's detail never reaches a public or internal issue or a PR comment; a diverted finding contributes only to counts on those surfaces. A diverting finding whose class the filing check rejects still gets a fallback-class dedup key, which keeps the operator surface and any future dedup well-formed.

## Filing outcomes

`file-tech-debt.sh file` appends one outcome line per finding to the caller's outcome file:

- `filed`: a new `tech-debt` issue was created and carries the key, verified by a re-query after creation.
- `matched`: a dedup match resolved to an existing issue (open, or declined-closed); nothing was created, and it never counts as a new filing.
- `diverted`: security-class diverted; no public issue, a local record only.
- `refused-authored`: the finding's site is code this branch wrote, so no issue is created; [[#Findings on lines the branch wrote]] disposes of it.
- `absent`: the backend is definitively absent; nothing is filed.
- `transient`: a transient `gh` failure; the finding is retained under the run folder's `filing-retry/` for a later retry, which dedup makes safe.
- `failed`: the filing could not complete (a refused or unavailable check, a failed create, or a failed verify read, after which the issue may exist); the finding has no disposition on record.

Only `failed` is a block, for the caller to resolve and re-run; absent, transient and diverted outcomes fail open.

### Backend probe (three outcomes)

The filing script probes the issue backend before any non-security filing:

- **Definitive-absent** → file nothing and record `absent`: nothing is filed and the caller carries on. Triggers: repo unresolvable, `gh` unauthenticated, Issues disabled (`gh repo view --json hasIssuesEnabled` false or a structurally-failing issue-list probe, never `gh repo view` resolution alone), or the viewer lacks write permission.
- **Transient/ambiguous** → do not drop: timeout, rate-limit, 5xx. Record `transient` and retain the finding for a retry; dedup makes the retry safe. Never block a workflow.
- **Present** → proceed with dedup, filing, or divert.

## Findings on lines the branch wrote

A finding on lines the pull request itself wrote is never waived. This rubric disposes of it:

- Critical, Major and security findings: fixed in the pull request, or parked for a human when the fix is too large. Never deferred.
- A Minor is fixed in the pull request when `gaia audit run` fixes it ([[Audit Driver#Authored Minors]]), or when the fix rides an audit run already owed (a catch-up, a park, another finding's fix).
- Otherwise a Minor is deferred when any of these holds:
  1. it is a rare edge case or needs an unusual environment;
  2. the fix needs a design decision the issue did not make;
  3. the fix reaches outside the pull request's paths or into protected files;
  4. the pull request is otherwise ready to merge and the fix would cost an extra audit run, above all when other pull requests wait on it;
  5. it was raised on the fixes of an earlier finding after most of the run budget is used (the review-fix loop chasing its own output).
- A deferred finding is tracked, never waived: it goes into queued work in the same area as a required item, or is filed. "It is only a Minor" is never the reason; one of the criteria must hold, and the record names which.
- A finding whose only trigger is outside the threat model (crafted input, races) is closed as out of model, not tracked.

The threat model is [[Machinery Threat Model]], which covers GAIA's machinery only: a finding in application code keeps the full review, so crafted input never closes it as out of model.

`file-tech-debt.sh file` refuses such a finding (`refused-authored`), so a deferred one is tracked as a keyed row, tagged by its criterion, in the deferred span of the audit's summary comment, which the residue tally reads under `## Deferred (tracked)`, never as an untracked residual; or as a required item in queued work in the same area. The entry carries the dedup key line ([[#Filing a tech-debt issue]] format, `<!-- gaia-debt-key: v1 class=<finding_class> path=<repo-relative-posix-path> line=<integer> -->`), because [[#/gaia-residue: draining residuals]] never offers a keyless entry. An `audit-recorded` leftover row from the audit driver names no criterion, so it is not a deferral. A test deferred through `worthiness-step.sh defer` is the exception to the deferred span: the next audit run lists it in the leftovers span, tagged `Would need another audit run`, with its criterion kept in the reason text, and the residue tally reads it as `accept`.

## /gaia-debt: fixing the backlog

`/gaia-debt` fixes the `tech-debt` backlog, one fix unit per run (a single issue, a user-approved related batch, an optional budget batch of small unrelated issues, or a batch the operator names), on a fresh isolated branch through the same audit every feature PR passes, then drives to merge through the [[PR Merge Workflow]]. `.claude/commands/gaia-debt.md` and the playbook at `.claude/skills/gaia/references/debt.md` own how it runs: the steps, the prompt shapes, the labels, and the order of the screens. The deterministic parts are scripts the playbook calls, each header owning its own rules: `debt-parse-args.sh` (argument form), `debt-stale-claims.sh` (stale-claim reconcile), `debt-backlog.sh` (exclusions and clustering), `debt-path-probe.sh` (staleness annotation), and `debt-batch-budget.sh` (budget for a named set, and the pick for the optional budget batch). This section keeps the reasons those mechanics exist; it restates none of them.

### Why

**Claim before isolation.** The window a claim closes sits between picking the work and having a branch that names it, so claiming after the branch exists closes nothing. A claim set first also drops the issue from a peer session's offer and its statusline count at once. The same ordering is why the stale-claim reconcile needs an age grace: a just-locked issue has no branch yet, so "no branch means dead" alone would strip a fresh lock. A recent update protects the fresh lock, and the branch check protects every active fix once past branch-cut, regardless of age. The reconcile reads branch names through the same naming library that mints them, so the two cannot disagree about what a drain's branch looks like. It fails closed: when an input cannot be read it names nothing stale and strips nothing.

**Ordering is a pure sort, and no model ranks.** Severity descending then oldest first is one source-checkable expression over fields GitHub returns, so anyone can reproduce the order by re-running it. Clustering is likewise a pure function of parsed fields. A model that ranked or clustered would make the order unreproducible and let the drainer talk itself into the issue it preferred.

**An unlabelled issue sorts with the Minor findings.** A fallback that lands on `investigate` would make "I do not know" the value an issue acquires by default, which is what turned the dedup key's `class=` axis into a graveyard. And because the drain excludes investigate from candidacy, every human-filed fieldless issue would silently leave the fix pool. The fallback assigns a sort position, never a label, so nothing about it is a grade.

**Investigate ranks below every band and is not one.** It records that the severity is not yet known, so it is not a fourth rung on the ramp: its rank only sorts it below the Minor findings. What such an issue asks for is research, and `/gaia-debt` fixes, so the drain excludes it outright. It leaves the pool by answering its question and re-grading it, never by the drain doing that research.

**Clustering needs a real shared cause.** The fallback class `holistic/unclassified` never pairs two issues, because two issues that both fall back to it share no root-cause signal, only the absence of one, and pairing them on a shared directory is clustering on the directory. A shared directory alone is too weak to cluster on: a whole services directory is not one fix. A backlog whose issues all carry the fallback class therefore clusters on a shared path alone, and the class-plus-directory signal contributes for any other class the key carries, including an unseeded closed-bucket slug a caller supplied, so two issues sharing one are paired as if it named a real cause. Clustering is security-blind because the offer is where visibility matters: a security-class issue never anchors a public batch.

**An unrelated batch is budgeted and never recommended.** Unrelated issues share no cause that bounds the work, so the only bound a batch of them has is the budget that `.gaia/scripts/debt-batch-budget.sh` owns, rules included. The offer never recommends it because its value is unmeasured.

**The staleness probe annotates, and decides only the budget batch.** Its one decision: the budget batch leaves out an issue whose path is gone. A missing path is a strong signal and not a verdict: a finding can stay entirely real while the file it cites is renamed out from under the issue, and the right repair is sometimes the issue and sometimes the code. So the probe puts the fact in front of the choice rather than behind it, and an issue with no key is annotated nothing, because a missing key is not evidence of staleness. The probe deliberately does not re-resolve cited lines or re-derive counts. Both need the body read closely against real code, one issue at a time, and paying that for every open issue on every backlog read would make the read cost grow with the whole backlog rather than the unit being fixed. The two tiers are split on cost: quick and total at read time, expensive and single-target at fix time.

**The security screen is a backstop.** The filing screen never files a security-class finding as an issue on a public or internal repo, so every machine-filed issue in a public backlog is non-security by construction. The fix-time screen exists for exactly two cases: a human-filed security-sensitive issue, and a repo that flipped private to public with security issues already in its backlog. It reads content, never the key's `class=`, because the fallback class is the expected class for most out-of-scope findings; a screen keyed on it would peel the whole backlog on a public repo and leave the skill unable to fix anything. Opening a closing PR for a security issue on a public repo completes the disclosure failure the screen exists to prevent.

**Screens run before implementation, in a fixed order.** A member peeled before any commit exists has nothing to rewrite, so the peel is complete once its claim is stripped; moving a screen after the commit step would put every peel on the drop path and owe each one a commit-message rewrite. The staleness screen runs after the security screen and before every later step that reads the cited code, because those steps, the design pass included, would otherwise judge the wrong code.

**The staleness screen blocks.** The failure it prevents is a fix that faithfully implements an issue describing a tree that no longer exists, and the drainer is the same agent that would read its own advisory and rationalize past it. On a mismatch the choice between correcting the issue and correcting the code belongs to the operator, so the screen never repairs the issue in place and never proceeds on a re-derived premise.

**Comments are read per selected unit, not per backlog.** The established way to record "the suggested fix turned out to be wrong" is a correction comment on an unchanged body, so a body-only drain rebuilds work a comment already recorded as reverted, the worst outcome the screen exists to prevent, and one indistinguishable from ordinary progress in the diff. Comments are unbounded text and the backlog read runs over the whole open set, so reading them there would pay across every issue to serve a question about one unit. A comment is a durable correction channel, and nothing asks a corrector to duplicate it into the body; a body edit is the stronger form because it reaches every reader, and both are read.

**An unknown footprint gets a design pass, never a hand-off.** A `footprint:unknown` issue needs thought before code, so `/gaia-debt` runs the design pass itself and asks the user only the calls that are theirs; `.claude/skills/gaia/references/debt/design-pass.md` owns it.

**The PR body is the sole carrier of the closing keyword.** A squash merge concatenates the branch's commit bodies into the merge commit message, and GitHub reads closing keywords out of that message, so a trailer in a commit closes its issue whatever the PR body says. That would close a member dropped from the unit as completed with nothing fixed. Keeping the keyword in one correctable place is what makes a mid-run drop recoverable.

**The post-merge check is scoped to members dropped after their commits.** A member peeled before isolation or dropped at claim time never reached the PR body, so no trailer of that run can close it and there is nothing for the check to catch. Either is legitimately closable by something else while the PR is open, a released member by a peer session. For those, a closed issue is the success case, and reopening it would undo a real fix. The check exists because a wrongly-closed issue is otherwise indistinguishable from a fixed one.

**The claim's close-out is a courtesy.** The closing keyword already drops the issue from the open count independent of the label, so clearing the claim on merge is not a dependency. A claim left dangling after an ungraceful session death is recovered by the next fix-start reconcile, once no branch or open pull request names its issue and the grace window has passed, rather than by a dedicated cleanup step.

**Isolation is the shared machinery.** See [[Worktrees#Choosing isolation]]. Work already on a branch must not tangle with a second branch's work in one checkout, which is why a worktree is forced off the default branch under every policy value.

## Statusline and debt-count refresh

A statusline segment, `🐛 /gaia-debt (N issues)` (`issue` singular at N==1), surfaces the open count, matching the other right-side `<emoji> /<skill> (N noun)` indicators and suppressed before per-clone setup. It reads a pinned cache at `.gaia/local/debt/count.json` (`{"schema":1,"openCount":<int>,"computedAt":<unix-epoch>}`), so the no-network statusline hot path never recomputes inline. The count is one number for the clone, held in shared state under the main checkout, and the nudge that surfaces it renders on the main checkout, which is where a debt fix begins. The fix's own worktree does not re-show it, since the fix is already under way there.

`.gaia/scripts/debt-count-refresh.sh` runs detached in the background each tick. It recomputes `openCount` via `gh issue list --label tech-debt --state open` and subtracts open issues carrying the claim label (the script's `COUNT_FILTER` owns the filter), so a claimed issue does not inflate the `🐛 /gaia-debt` nudge for a peer session on the same checkout, then rewrites the cache when a staleness sentinel (`.gaia/local/debt/refresh-requested`, an empty marker file) is present or the cache is older than its own TTL, independent of the aggregate update-check TTL. On any `gh` failure it preserves the previous count rather than blanking it; a backend-absent run with no prior cache seeds `openCount` 0 so no segment renders. A genuine recompute (one where the `gh` read succeeds) always clears the sentinel; a failed read keeps it armed so the next tick retries.

A single `gh` PostToolUse hook (`.claude/hooks/debt-sentinel-touch.sh`) sets the sentinel deterministically after any of the five commands that move the open count: `gh issue create`, `gh issue edit`, `gh pr merge`, `gh issue close`, and `gh issue reopen`. `gh issue edit` arms the hook alongside the other four because any `in-progress` claim, `/gaia-debt`'s or a hand-set one, toggles the label via that exact command, and since the count excludes a claimed issue, an edit that adds or removes the label changes the displayed count. The hook matches on the command shape alone and does not resolve whether the issue carried the `tech-debt` label: touching the sentinel only schedules a recompute, so a broad match is harmless. The hook does not see a scripted filing, whose command text holds no `gh` verb, so `.gaia/scripts/file-tech-debt.sh file` makes its own best-effort touch, which arms the sentinel once the filed issue is verified. `/gaia-debt` makes no touch of its own and relies on the hook for every claim and release. A mutation performed directly in the **main** session, most notably a `gh issue create` or `gh issue close` a human or the assistant runs by hand, is caught only by the hook, so the hook is what keeps those prompt rather than TTL-delayed. Every sentinel or cache writer runs `mkdir -p .gaia/local/debt` first, because the directory is not assumed to pre-exist on a fresh clone or in CI.

A mutation that never reaches a first-party hook, a close from the GitHub web UI, a teammate, or a plain `gh issue close` in a non-hooked shell, is reconciled on the next session start. The `startup|resume` SessionStart hook (`.claude/hooks/debt-session-reconcile.sh`) arms the sentinel when, and only when, the pinned cache already shows an open count greater than zero, so an empty backlog stays fully network-free (no sentinel, no `gh` call). It therefore reconciles the count **downward** only: a `tech-debt` issue opened externally while the local count is zero still surfaces on the next TTL, not the session start. A count that is stale-high, the case where the nudge lingers after the backlog has actually emptied, clears on the first session start after the close.

## /gaia-residue: draining residuals

`/gaia-residue` (`.claude/commands/gaia-residue.md`, playbook at `.claude/skills/gaia/references/residue.md`) is the triage drain over the keyed residue of merged pull requests: the leftovers and deferred blocks of the audit driver's summary comment, and, for a pull request merged before the driver, the residuals and machinery-waive headings in its body. It writes no code: it enumerates candidates, resolves each one's cited `file:line` against the current tree, and takes exactly one disposition per entry, promote to a `tech-debt` issue (via the same `file-tech-debt` recipe `/gaia-debt`'s producer side uses, so a promoted residual's dedup key is byte-identical to the residual's own), dismiss, or keep (a snooze that re-surfaces the entry once its record ages out). Dismiss is the default disposition, except for a finding the full loop deferred, which is tracked work; promotion is the exception and needs a reason, since a drain whose happy path files issues just grows the backlog it exists to shrink. Every disposition other than promote is recorded in a dedicated append-only store, never hand-written. A deferred finding is due as soon as its pull request merges; any other residual, which covers every row the default and specialist flows record, ages 30 days first. A finding a person kept during the audit carries no debt key, so it never returns for triage. One run sweeps batch after batch until no aged residual is left, the count the statusline nudge reads, so a finished run clears the nudge; newer residuals are optional and swept one batch per yes.

Where `/gaia-debt` fixes the filed backlog, `/gaia-residue` decides what happens to the debt the audit recorded but never filed, so the two commands are siblings over the same disposition vocabulary rather than a pipeline: a residual promoted here becomes an ordinary `tech-debt` issue and joins `/gaia-debt`'s FIFO from that point on.

## Relationship to the Policy-Memory Loop

`/gaia-debt` and `/gaia-codify` (the [[Policy-Memory Loop]]) share the `finding_class` vocabulary but do not overlap. `/gaia-codify` codifies recurring **forms**: when the same `finding_class` recurs across distinct PRs, it drafts the lowest-context-weight guard (a deterministic check, skill, or path-scoped rule) so the class stops recurring. `/gaia-debt` fixes concrete **instances**: the specific defects filed as `tech-debt` issues, one fix PR at a time. One governs the rule that prevents a pattern; the other clears the individual debts already on the books.

## Deferred (not yet built)

The following are intentionally out of scope for the current implementation and are not yet built:

- **Line-drift-tolerant dedup.** The dedup key is `finding_class` + `file:line`; a residual line-drift duplicate risk is accepted.
- **Durable fix for diverted PUBLIC/INTERNAL security findings.** Only the confirmed-PRIVATE-repo private-issue path is dedupable and fixable; a diverted PUBLIC/INTERNAL security finding has no durable backlog.
- **Cross-band fix fairness.** `/gaia-debt` is within-band FIFO, severity-first; cross-band fairness and a starvation guard are out of scope.
- **Schema-level same-run identifier.** The relatedness heuristic clusters on the existing dedup-key `path`/`class`+dirname fields, deriving relatedness without a new field; a same-run identifier for tighter batch grouping is a possible future refinement.

## Pairs with

- [[Audit Driver]]: the audit, whose leftovers `/gaia-residue` drains.
- [[Policy-Memory Loop]]: the sibling `finding_class` consumer; codifies recurring forms while `/gaia-debt` fixes concrete instances.
- [[Worktrees]]: the per-tree/shared state model that `.gaia/local/debt/`'s shared scope and the worktree-mode fix mechanics both follow.
