---
type: concept
status: active
created: 2026-12-15
updated: 2026-12-24
tags: [concept, audit, eval, maintainer]
---

# Audit Reliability Floor

Maintainer only. The floor measures whether `gaia audit run` reviews what it should: real findings, labelled against the maintainer's judgment, and a no-model replay that says which of them a tier or scope rule would stop reviewing. No audit cost cut or scope narrowing ships until it is scored on the floor and holds it.

## The run archive

`.gaia/scripts/audit-run-archive.sh` saves each `gaia audit run` folder of a branch (`.gaia/local/runs/<key>/audit/<stamp>/`) to `.gaia/local/protected/audit-runs/<key>/<stamp>.tar.gz`, and again to `<stamp>.<time>.<pid>.tar.gz` beside it each time the run has changed since its latest archive, never replacing an earlier copy. The branch's pull request review record (`pr-review.json`, which the tier plan reads) goes beside them as `pr-review-<pull request number>.tar.gz`, so a reused branch name keeps the earlier pull request's archives. The archives are readable only by their owner and leave out the driver's child settings files. It archives every run folder at or below the entry it is given, since the backstop reaper removes a prefix folder such as `runs/feat` whole once no live branch sits under it. `gaia_reaper_safe_remove` calls it for every `runs` entry that holds an `audit/` folder or a review record at any depth, so the post-merge `state-cleanup.sh` and the backstop reaper both archive first, and a run folder whose archive fails is kept for a later pass. The backstop reaper also archives before it re-reads the branch refs, so the delete's own call only adds what was written since. The calls sit in maintainer-only blocks; adopters never archive.

## Labels

One row per Major or Critical finding a review raised on a re-run, with re-raises of the same finding (same pull request and file, a nearby line, a different run) folded into one row. A row is `real`, `not-real` or `out-of-scope` by the rubric in `.gaia/cli/test-fixtures/audit-floor/RUBRIC.md`, and its `status` says where the label came from:

- `maintainer`: the maintainer's own park ruling, waiver, decline or `audit-accept` names it. An accept, or a finding routed to a later issue, is a disposition: an accept reads as `real`, and routing alone leaves the row to the labelers. A coordinator's away call does not count.
- `agreed`: two labelers, each in a fresh context and citing code before each label, gave the same label.
- `disputed`: they differed; the maintainer has not ruled. The replay counts it as possibly real.
- `adjudicated`: the maintainer ruled on a disputed or sampled row.

An occurrence's `handedOn` names the earlier run's finding it repeats, as `<run>#<index>` into that run's `standing` list in `runs.json`. Set it only after reading both texts and finding the same defect: one line can hold two different ones, so a shared file and line proves nothing.

The maintainer adjudicates the disagreements plus a random sample of agreed rows. Low agreement on the sample means tightening the rubric and re-running both labelers, never more hand labelling.

Non-security labels are committed in `labels.json` beside the rubric. Security rows go through the same process, and their labels, evidence and sheet stay in the maintainer's `.gaia/local/`: never in the repository, a pull request or an issue.

## Replay

A tape (`.gaia/cli/test-fixtures/audit-floor/tapes/<pr>-<n>.json.gz`, gzipped so the git output it records never reads as live text to the repository's whole-tree guards) holds every answer the tier plan received while planning one recorded re-run, once per scope rule in `scopeRuleSeeds` (`.gaia/cli/src/audit-floor/replay.ts`). Replaying it runs the current `planTier` with no git history and no model call. The replay scores the second pull request review a narrowed run makes after its first review raises a security finding as covering everything, or nothing under a prose plan, and the three reviews a tier narrows, each at the head it read:

- the first review;
- the specialist review a default run escalated to, which covers everything when the record it starts from is not a specialist one;
- the pull request review, which starts from the head the last one read, and covers everything when the run before had none or the run holds a security finding. After a narrowed run with no pull request review of its own, the driver still starts from the earlier head but the tapes do not hold it, so a drop a rule causes there goes unseen.

A labelled row is dropped by a rule when none of these reviews that raised it would review its line. A full run reviews everything, a delta run the lines its scoped review shows (each changed hunk widened to its enclosing function or section, recorded on the tape from the driver's own diff), a prose run no code. A review whose shown files include one git reads as binary is scored full, since the driver widens it.

A row that repeats a finding the plan hands on (`handedOn` above) counts as reviewed even when no hunk shows its line: the driver gives a narrowed first or escalated review every finding the earlier run left standing, except those on the pull request body, to re-check. The score lists such rows apart, in `handedOn`.

A row only a fix review or prose check raised is not scored, since those run whatever the rule. A delta plan whose ancestor or paths the tape never diffed is reported as missing, never scored.

The committed tapes are recorded with no security history: every earlier run is written as reviewed, except one that escalated and stopped before its specialist review finished, and no security-seen marker exists, so no tape shows which pull requests raised a security finding, and CI scores each run as the tier rules would plan it without one. The tests fail if a committed tape holds such a trace. Tapes with the real security history, under which the driver audits every later run in full, are recorded locally for the security half.

- **CI**: `src/audit-floor/__tests__/replay.test.ts`, under the `Vitest (.gaia/cli)` check, fails a pull request whose rule drops differ from `baseline.json`; its test names give the floor's other checks. A drop the maintainer accepts goes into `baseline.json` in the change that causes it, for the `driver` rule as an `id` with the `reason` it was accepted, and an entry whose drop goes away comes out. The replay reads path classes and prompts from the checkout, but a taped script call keeps the answer it was recorded with, so CI's answers can lag those scripts until the next local re-record. CI does not compare them: re-recording needs every audited head in one machine's object store, and routine changes touch the taped scripts often.
- **Locally**: `replay-cli.ts` exits 1 when the rule's drops differ from the `--baseline` file, or, without that flag, when it drops any row. It also exits 1 when a file in `tapes/machinery.json` differs from the checkout, or when the tier plan now runs an inline `bash -c` script whose digest that file does not hold, and names the re-record command.
- **Security half, locally**: build tapes with `--findings` (below) into a folder under `.gaia/local/`, then `pnpm --dir .gaia/cli exec tsx src/audit-floor/replay-cli.ts --tapes <that folder> --labels <absolute path to the local security label file> --rule <rule>`, with `--baseline` when the maintainer has accepted a security drop.

### Re-recording tapes

A driver change that asks the tier plan a new question fails the replay test, since no tape holds the answer. Re-record with git 2.41 or newer, on a machine that still has the audited heads with `pnpm` (the bundle check needs the CLI's packages, which the recorder installs in its own clone), using `src/audit-floor/build-tapes.ts` (its header gives the arguments) from the committed run table `test-fixtures/audit-floor/runs.json`; `--findings` takes the local findings table and is for local tapes only. Once every run is recorded, the recorder removes every `*.json.gz` and `machinery.json` in `--out` and writes the new set, so a run table holding only some runs leaves only their tapes there. The committed run table leaves out the tier each run's live driver chose, since beside a tier replayed with no security history it shows which pull requests that history forced full; local tapes that should carry it are built from a local run table that keeps it. The tapes synthesize each pull request's earlier records the way the driver writes them today, and record each machinery script call's answer from the revision named by `--machinery`, so a replayed tier can differ from the one the run recorded when the protected set has since grown. `src/audit-floor/__tests__/record-tapes.test.ts` builds tapes from a fixture repository, so a change that breaks recording fails without the audited heads.

A new scope rule is a new entry in `scopeRuleSeeds` naming the head it seeds a re-run from, a re-record, and its drops in `baseline.json`.
