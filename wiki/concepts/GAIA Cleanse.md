---
type: concept
title: GAIA Cleanse
status: active
created: 2026-04-20
updated: 2026-12-10
tags: [concept, claude, skill, knowledge, hygiene]
---

# GAIA Cleanse

`/gaia-cleanse` runs a two-stage cleanse over every knowledge store in the project (wiki, auto-loaded `CLAUDE.md` files, `.claude/rules/`, machine-local memory) checking for duplication, stale entries, and auto-load token bloat. **Wiki is the source of truth.** It curates memory and the wiki; it does not judge whether two committed instruction files contradict each other (`/doctor prompt-audit` owns that). The opt-in `--cross-file` mode compares instruction files against each other for duplication. The playbook is an entry file at `.claude/skills/gaia/references/cleanse.md` (dispatched by the `/gaia-cleanse` command, which reads this reference and follows it) plus one-level sub-references under `.claude/skills/gaia/references/cleanse/`: research (the Stage 1 procedure and report schema), the classification-verification round, apply (Stage 2), and publish. The entry file names when each is read.

The deterministic inputs come from the `gaia fitness` CLI rather than from the model: the store listing and counts from `gaia fitness inventory --json`, over-budget files and in-repo dead-path candidates from `gaia fitness check --json` findings, and memory dead-path candidates from the inventory's findings. The playbook holds no budget numbers.

## When to use

- After an ingestion spree that may have introduced overlap
- When auto-load payload starts feeling heavy (CLAUDE.md or rules growing)
- Periodic hygiene pass
- When the statusline shows `🔎 /gaia-cleanse (<reason>)`: GAIA nudges on a pending draft to resume, per-machine memory drift (the memory count comes from `gaia fitness inventory --json`), time since the last review, or an auto-load file over budget (`.gaia/scripts/check-updates.sh` owns the reasons and thresholds). The over-budget signal is a live recompute with no debounce of its own.

## Two-stage execution with a decision gate

`/gaia-cleanse` is the intent to cleanse. The default researches, then gates: Stage 1 produces a report, the main conversation summarizes it and asks a single **Apply / Discuss / Decline** question, and only on **Apply** does Stage 2 execute it. The two-stage split is technical (different reasoning loads, a drift-check between stages); the user-confirmation checkpoint is the single decision gate after Stage 1.

A clean cleanse (Stage 1 finds 0 actions) skips the gate and auto-applies, but only after `.gaia/scripts/knowledge-inventory.sh verify` recounts every store (through `gaia fitness inventory --json`) and finds the report's recorded counts match, the run was not scoped, the report is whole, and its Step 2 coverage section names every memory and rules file the recount lists. Applying a clean report finalizes its `status` and clears the statusline nudge, so a truncated or over-narrowed Stage 1, or one that skipped cross-store duplication and conflict detection while still reporting zero of each, would otherwise report a pass nothing backs. A refused check prints one `refuse:` line per mismatch on stderr and falls through to the normal gate. When the CLI cannot run or its output does not parse, `verify` exits 3 and prints no `verified:` line, so a report is never auto-applied on a recount that did not happen.

- **Apply**: execute the report, file any out-of-scope problem as a `tech-debt` issue, then commit, open a PR, and merge it on a main-branch run (the one-keystroke fast path).
- **Discuss / refine**: talk it through, edit the report in place, then re-ask.
- **Decline**: delete the report; nothing is applied, filed, or published.

### Full flow: apply, file, publish

Apply is the single up-front decision; from there the run drives to merge autonomously, the same shape `/update-deps` and `/gaia-debt` use (see [[Audit Disposition and Debt Fix]]). Two mechanical steps ride every finalizing path (gated Apply, 0-action auto-apply, `--apply`) and never the Decline path:

- **Out-of-scope findings become `tech-debt` issues.** A real, durable problem the cleanse surfaces that none of its four action types can fix, wiki-internal redundancy or a broken link, a page-vs-page conflict, a doc whose correct fix is a rewrite rather than a delete, is recorded by Stage 1 and filed by Stage 2 as a `tech-debt` issue through `.gaia/scripts/file-tech-debt.sh`, GAIA's one filing script for tech-debt findings (dedup key, severity label, handler-class label, security screen). The cleanse files, it never fixes. This gives an out-of-scope problem a durable home once the run auto-merges without a human reading the printed Summary. The security screen keys on a finding's content and severity. No particular well-formed class, the fallback `holistic/unclassified` included, is a trigger; only a class the filing check rejects is one (cleanse findings are doc hygiene and carry the fallback by construction). So only a genuinely security-sensitive (or Critical) finding is security-class, unless the class CLI cannot run or `.gaia/finding-classes.json` is malformed, which makes every finding security-class (`security class-malformed`). A security-class finding still files on a confirmed-`PRIVATE` repo and diverts otherwise.
- **The main conversation publishes.** After Stage 2 returns, the main conversation commits the in-repo edits, opens a PR, and merges it, mirroring the `/update-deps` publish phase. The diff touches only out-of-scope surfaces (`wiki/`, `.claude/`, root `CLAUDE.md`), so it clears the merge gate through the out-of-scope bypass ([[PR Merge Workflow#Run the audit]]) with no audit run. A non-main-branch or CI run commits and pushes, leaving the PR to the branch owner. Publish no-ops when the run changed no in-repo file (a memory-only or 0-action run); machine-local memory edits live outside the repo and are never committed.

### Ownership

GAIA is a foundation: a project mixes files GAIA ships, files a third party installed (a vendored or installer-managed skill, a plugin), and its own. The cleanse edits only what the project owns, using the same ownership classifier `/gaia-fitness` heals with ([[Claude Integration Fitness]], `#### Ownership`); `knowledge-inventory.sh classify` wraps it and adds the memory scopes, and its header defines the classes. Stage 1 proposes no edit to a file the project does not own: it lists the finding as report-only with the remediation its class calls for, `/update-gaia` for a GAIA-shipped file and the upstream for third-party content. Machine-local agent memory under `~/.claude/agent-memory/` is user scope, shared by every project on the machine, so it is inventoried and reported on, never edited; project memory and project agent memory are applied after the gate.

The project's own committed files are edited only on a yes per file: after **Apply**, the gate lists every such file an action would edit and asks which may change, none selected by default. `--apply` asks again and never inherits an earlier answer, and a run with no one to answer approves nothing. Stage 2 re-runs the classifier before each write and skips any action whose owner no longer matches, the same shape as its verbatim drift check.

<!-- gaia:maintainer-only:start -->
In the GAIA source repo a GAIA-shipped file is editable, approved by Apply, since there is no upstream.
<!-- gaia:maintainer-only:end -->

### Classification-verification round

When Stage 1 proposes at least one action, a recommended-but-optional **classification-verification round** runs in the main conversation between the report and the decision gate. Low-overlap lenses verify Stage 1's single-pass classifications against ground truth: the cited fact actually lives in the wiki page it names, a STALE entry is genuinely gone rather than renamed, a cross-store CONFLICT is a real contradiction rather than a sanctioned path-scoped rule, and a memory delete's reason citation resolves. The round is biased toward dropping a delete it cannot confirm, because memory deletes are machine-local and have no git undo, so a wrongly-kept entry is cheap clutter while a wrongly-executed delete is permanent. A mis-classified action is dropped or corrected in the report directly; a whole miscalibrated lens re-spawns Stage 1 once with the findings as a correction directive.

The hardened report carries an `audit_hardened` stamp that the decision gate and `--apply` inherit: `--apply` against a stamped report trusts the hardening, while an unstamped draft has the round run non-interactively before applying. The round is recommended by default, and skipping it is a legitimate recommendation only when every proposed action is a git-reversible shrink on an in-repo, non-memory file and the report counts no cross-store conflict; anything irreversible or contradiction-driven is recommended for verification. It never blocks, and is skipped entirely on a report with no actions.

| Invocation             | Path                              | When to use                                                                                                       |
| ---------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `/gaia-cleanse`          | Stage 1 → gate → Stage 2 on Apply | Default. Research, review at the gate, then apply                                                                 |
| `/gaia-cleanse "<hint>"` | Same, scoped to the hint          | Narrow Stage 1 to named stores or files; a scoped run always gates, and never advances the statusline's last-cleanse anchor |
| `/gaia-cleanse --cross-file ["<hint>"]` | Cross-file stage 1 → gate → Stage 2 on Apply | Opt-in. Find an instruction restated across files and replace each copy with a pointer to one owner; always gates |
| `/gaia-cleanse --apply`  | Stage 2 only                      | Retry against the most recent draft or partial report (after drift fix or interrupted apply), within a 72h grace |

Stage 1 (Sonnet) proposes actions (`delete`, `delete-entry`, `promote`, `shrink`), each carrying the drift signals its own schema names, written to `.gaia/local/cleanse/KNOWLEDGE-{timestamp}.md`. Stage 2 (Sonnet) reads the report, verifies drift signals still match, and applies changes verbatim; on mismatch it skips and reports rather than improvising. Drift checks (sha256 + verbatim before/after) carry the safety, so the research stage doesn't need a heavier model. A memory entry that contradicts a wiki page (the CONFLICT research category) emits a `replace` or `delete` action type in the report, not a separate action type.

### Conflict scope

Only conflicts across stores are judged. A memory entry against the wiki is resolved toward the wiki and yields a memory action. A rule, skill, command or `CLAUDE.md` file that contradicts a wiki page is report-only: no action is emitted and the contradiction is recorded in `## Out-of-scope findings`, so it is filed as a `tech-debt` issue naming the file to reconcile. Two committed instruction files that contradict each other are not audited here; the report's Summary points to `/doctor prompt-audit`, which owns that check. No action ever writes a committed instruction file on conflict grounds, and Stage 2 skips any report action that would.

### Report lifecycle

Each report carries a `status:` field. Stage 1 writes it as `draft`; Stage 2 flips it to `applied` when every action lands cleanly, or `applied-partial` when some actions are skipped or fail (kept so `/gaia-cleanse --apply` can retry the remainder). A scoped run ends `scoped-applied` or `scoped-partial` instead, which the statusline nudge does not read, so a narrow run never counts as the last full cleanse. A `draft` survives an interrupted run and is resumable. The Step 0 prune keeps the newest few `applied` reports and never deletes a `draft`; declining at the gate deletes the report immediately. The report itself stays gitignored under `.gaia/local/cleanse/`; 1.x reports under `.gaia/local/audit/` move to `.gaia/local/cleanse/` once, through `knowledge-inventory.sh relocate-reports`, which runs only from the main checkout and never deletes (the newest applied report's mtime is the nudge's 30-day anchor). The applied in-repo edits are what the publish step commits and merges. Recovery before publish is git (`git restore` / `git checkout --` / `git clean`); after a main-branch merge, recovery is a revert of the merged PR.

## Cross-file duplication

`/gaia-cleanse --cross-file [hint]` is opt-in; the default path is unchanged. It finds a procedure, list, threshold or convention stated in two or more instruction files and replaces each copy with a pointer to one owner. Its report is scoped (`scope: cross-file`), so it always gates and never advances the statusline's last-cleanse anchor. It stays opt-in because the cost of a full run is not yet measured.

- **Candidates are deterministic.** `.gaia/scripts/cleanse/cross-file-candidates.mjs` clusters blocks from different files by shared distinctive literals, never by titles, and emits each member block's text, so judges read excerpts, not whole files. Its header owns the file set and thresholds.
- **Judges, then an assembler, on Sonnet.** The main conversation shards the clusters and dispatches one judge per shard, then one assembler turns the verdict files into the report. The dispatches live in `.claude/skills/gaia/references/cleanse.md`.
- **Agreeing copies become `replace` actions** that keep the copy's case-specific detail beside a pointer to the owner. A copy that disagrees with the owner on substance is report-only: it is an out-of-scope finding naming the contradiction, never an edit, so no action picks a winner by rewording.
- **Exceptions are named, not listed here.** The GAIA-specific cases the pass keeps are in `.claude/skills/gaia/references/cleanse/cross-file.md`.
- **The verification round has a cross-file lens** that checks each cross-file action against its owner before the gate.

## What it catches

- **Cross-store duplication**: fact lives in both memory and wiki → wiki wins; the memory entry is deleted
- **Contradictions with the wiki**: a memory entry that asserts the opposite of a wiki page → resolved toward the wiki; an instruction file that contradicts a wiki page → reported, never edited (see Conflict scope).
- **Promotable memory**: durable knowledge stuck in machine-local memory → moves to a specific wiki page
- **Auto-load bloat**: flags `CLAUDE.md` and rules over budget, from the CLI's `claudemd.budget` findings
- **Cross-file instruction duplication** (opt-in `--cross-file`): a procedure, list, threshold or convention restated across instruction files → each copy replaced by a pointer to one owner
- **Stale entries** referencing removed code, branches, or features
- Wiki-internal redundancy and broken links are not fixed here (that is [[Wiki Management]], consolidate / lint), but they are no longer dropped: each is filed as a `tech-debt` issue whose suggested fix names the right `/gaia-wiki` command, or, for a broken wikilink, which `/gaia-wiki` detects and fixes through its lint stage's check #17.

Guardrails and portability details live in `.claude/skills/gaia/references/cleanse.md` and its `cleanse/` sub-references. Key invariants: Stage 2 never deletes unless Stage 1 named the wiki target; it never writes a file the project does not own, or one of its own the human did not approve; Stage 2 never runs `git add` / `git commit` (the main conversation's publish step commits after it returns); the cleanse files out-of-scope findings but never fixes them; reports gitignored under `.gaia/local/cleanse/`.

## Pairs with

- [[Claude Integration]]: registered alongside the other GAIA workflows as a discrete `/gaia-*` command
- [[Quality Gate]]: code-correctness counterpart; knowledge cleansing is the same idea for docs
- [[PR Merge Workflow]]: the publish step drives the cleanse PR to merge through it; the out-of-scope bypass clears it with no audit run
- [[Audit Disposition and Debt Fix]]: the `tech-debt` filing contract the cleanse reuses for its out-of-scope findings, and where `/gaia-debt` later fixes them
