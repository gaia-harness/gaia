---
type: decision
status: active
created: 2026-05-12
updated: 2026-12-23
tags: [decision, claude, fitness]
---

# Claude Integration Fitness

`/gaia-fitness` answers one question, "how well-configured and coherent is this project's Claude integration?", and heals what it can. A single invocation checks, reports an F-to-A+ grade, heals the findings the project owns (asking per file first), re-runs the check once to verify, and offers a publish gate. The step-by-step flow is the playbook `.claude/skills/gaia/references/fitness.md`; this page records why it is shaped that way.

## Why a deterministic linter

The check is `gaia fitness check`, a fixed rule catalog run by the CLI, not a set of model auditors. A model reading the same files twice returns different findings, so a model-run grade moves between runs and a fix cannot be verified by re-running the check. A script over a fixed catalog gives the same findings for the same files, so the grade is reproducible, the catalog is covered by tests, and the same run can gate GAIA's own CI. Judgment the catalog cannot encode (description substance, trigger overlap between skills, rule scope against its `paths:` globs, terminology consistency) runs as one read-only advisory pass whose findings never move a grade.

The rules themselves live in the catalog, not on this page: `gaia fitness rules --json` prints every rule id, category, severity, the file kinds it applies to and a one-line detection description. A project adds its own checks as a rule (`.claude/rules/`) or a skill, not as a section here.

## Why grade only what the project owns

GAIA is a foundation: a project's `.claude/` mixes files GAIA ships, files the project wrote, and files a third party installed. A grade that counted all of them would charge the project for defects it cannot fix without drift. The grade covers files the project owns; a GAIA-shipped finding is listed under an upstream section, fixed by `/update-gaia`, and does not move the grade.

## Grading

The grade is a pure function of the finding set. The CLI owns the bands and the overall rule, and the report's `categories`, `overall` and `findings` keys carry the result. Optional `.claude/gaia-fitness.json` suppresses a finding by rule id and path with a stated reason; [[Customizing GAIA#Silencing a fitness finding]] shows its shape. This page restates neither the bands nor the rules.

<!-- gaia:maintainer-only:start -->
### The harness line limit (maintainer repo only)

GAIA's own CI also holds harness code to a split threshold, through the `authoring.harness.*` rules. They run only where the maintainer marker those rules name is tracked, so an adopter is never failed on a GAIA-shipped file it cannot split. The threshold and the growth fraction live in `budgets.ts`; the rules' detections say which files count.

The rules compare each file with its size at `--base` (CI passes the pull request's base, the verification runner the merge base) and judge only what the change added; without `--base` none reports. Every line counts, comments and blank lines included. For a file that ends over the threshold:

- **New since the base:** it fails (`authoring.harness.new-file`). Its author chose its size, and splitting it costs nothing yet.
- **Existing, grown by more than the growth fraction:** it fails (`authoring.harness.growth`).
- **Existing, grown by less:** it warns (`authoring.harness.max-lines`), because a fix that pushes a file slightly over is no reason to stall the change.
- **Existing, not grown:** nothing is reported, whatever its length.

Test files follow the same rules under ids of their own, `authoring.harness.tests.*`.

A renamed file is measured under its old path when it keeps most of the old file's content. Two renames read as new: one from a file that is not code, and one from a test or fixture file name to a file that is no test.

On every push to main, `.github/workflows/harness-split-issues.yml` runs `.gaia/scripts/harness-split-issues.sh`, which files one tech-debt split issue for each existing file that grew over the threshold, through `file-tech-debt.sh`, or updates the open one's line count. A test file gets none: long test files are split when someone works on them.

**In an audit**, the fix gate measures each TypeScript file from the pull request's base, as CI does, so a fix that CI would fail for that file's length fails inside the run. It measures every other file from the head the audit started on, and no other file is split. A known limit follows: a fix can take a shell, plain JavaScript or workflow file past the limit as CI measures it, pass the gate, and turn CI red.

A TypeScript file that already failed at the head the audit started on is the author's and is excused. When a fix makes one fail, a security writer's own test included, the fixer splits it, outside its scope budget and the count of gate repairs, and the driver compares the tree before and after: every line taken out, imports, export lists and re-exports aside, must stand in a new file, though a declaration may gain or lose `export`, every module the original imported must still be imported by the original or a new file made from it, every new file must be TypeScript and stand in the folder of a file the split took lines from, and anything else added must be an import, an export list, a re-export or a comment. When the round also names a file that is not TypeScript, or one the fix did not change, nothing is split and the failure is repaired as any other. When a round to be split also fails another check, that failure is repaired first, from a copy of the log without the line-limit failure, and the split follows. When a file that was split is protected, every new file must be protected too, and no test or assertion may leave its test file. A split drops the fix, and the finding keeps the reason, when it fails any of these checks, leaves a file failing, needs a path the fixer may not change, is followed by a failure of any gate step but the release manifest's, or has one of its files changed by the release manifest's repair; so does a file that `.gaia/release-exclude` lists on its own line, which is not split, since the new file would ship.
<!-- gaia:maintainer-only:end -->

## Heal protocol

### Heal phase

Only a finding the CLI marks `fixable: true` is healed, and `gaia fitness apply` is the only writer. The fixable set is a property of the finding the CLI computes (a graded, unsuppressed error or warning on a file the project owns, in the hooks, settings, `CLAUDE.md` or rules categories), never a judgment the playbook makes.

1. A proposer drafts the complete new content of each fixable file without touching it.
2. The main thread shows each file's diff and asks, one file per question. A run with no one to answer drafts no proposals: it reports each finding's remediation and edits nothing.
3. Each accepted proposal goes through `gaia fitness apply`, which re-checks ownership, refuses a symlink escape and refuses a file that changed since the diff was shown. A refusal is reported, never retried, and the file is never written by hand.
4. After all applies, `gaia fitness check` runs once more. A finding that survives a fix stays reported as unresolved; there is no second heal cycle, so no fix is proposed twice in a run.

A fix too invasive to apply without product context (restructuring a rule file, splitting an oversized `CLAUDE.md`, changing the structure of hook logic) gets a recommended approach in the report and no edit.

#### Ownership

The heal edits only the project's own files, and only on a yes for each one. Ownership comes from the project's records (`.gaia/manifest.json`, the `.gaia/vendor/*.json` pins, `.gitignore`), never from a reading of the file; `.gaia/scripts/fitness-ownership.sh` decides it and its header defines the classes and their precedence. Each class gets one treatment:

| Class          | Treatment                                                                                                                                                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `third-party`  | Inventoried, never linted or edited. Upstream-owned.                                                                                                                                                                          |
| `ignored`      | Inventoried, never linted or edited. Whoever manages the file (the tool that installed it, or a machine's owner for a per-machine file) fixes it.                                                                            |
| `gaia-shipped` | Never edited locally: a local edit is drift the next `/update-gaia` has to reconcile. Findings are listed under the upstream section with the remediation `/update-gaia`.                                                    |
| `unknown`      | Graded like an owned file but never healed: the classifier could not decide, so the heal does not guess.                                                                                                                     |
| `adopter`      | Edited only on a yes for that file, through `gaia fitness apply`.                                                                                                                                                             |

A classifier that cannot read its inputs leaves every path `unknown`; that run heals nothing.

### Publish

After a heal that applied at least one fix, a single gate chooses between publishing (commit, push, open a PR and drive it through the merge gate), opening the PR only, or keeping the changes in the working tree. The heal lands on the run's own branch, isolated through `.claude/skills/gaia/references/isolation.md` before the first fix is applied, so a run from any branch publishes through its own PR and never commits onto the branch the checkout holds. The mechanics live in `.gaia/scripts/fitness-publish.sh` and the playbook.

## The statusline nudge

The statusline shows `/gaia-fitness` when one of three reasons holds, in this order:

- **Grade.** The check finds something in a file the project owns and the overall grade is B+ or below. Info findings alone never go below A-, so they do not arm it.
- **Blended files.** An `/update-gaia` run blended the team's edits into harness files and no fitness run has answered them since the update landed.
- **Harness commits.** The team has made at least the configured threshold of harness commits since the last fitness run.

The over-budget `CLAUDE.md` finding belongs to `/gaia-cleanse` and never arms this nudge on its own. A run alone does not clear the grade reason: only a fix, or a suppression with a reason in `.claude/gaia-fitness.json`, removes the finding that arms it. A run does answer the blend and commit reasons, since both count from the run's close record, and it refreshes the nudge at once.

Two limits are accepted. A run whose close record fails to write leaves the blend and commit reasons armed until the next recorded run. The commit reason counts commits reachable from the main checkout's own `HEAD`, so a teammate's harness commits count only once they are pulled into it. `.gaia/scripts/check-updates.sh` holds the arms' detail and [[Project Config]] the threshold.

## See also

[[Wiki Management]]: `gaia wiki dead-paths`, `gaia wiki orphans`, and the other primitives the wiki rules of the catalog run.
