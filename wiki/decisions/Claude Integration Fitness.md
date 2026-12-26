---
type: decision
status: active
created: 2026-05-12
updated: 2026-12-25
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

The rules compare each file with its size at `--base` (CI passes the pull request's base, the verification runner the merge base) and judge only what the change added; without `--base` none reports. Every line counts, comments and blank lines included, except the exemption comments below. For a file that ends over the threshold:

- **New since the base:** it fails (`authoring.harness.new-file`). Its author chose its size, and splitting it costs nothing yet.
- **Existing, grown by more than the growth fraction:** it fails (`authoring.harness.growth`).
- **Existing, grown by less:** it warns (`authoring.harness.max-lines`), because a fix that pushes a file slightly over is no reason to stall the change.
- **Existing, not grown:** nothing is reported, whatever its length, unless the change added an exemption comment.

Test files follow the same rules under ids of their own, `authoring.harness.tests.*`.

A renamed file is measured under its old path when it keeps most of the old file's content. Two renames read as new: one from a file that is not code, and one from a test or fixture file name to a file that is no test.

On every push to main, `.github/workflows/harness-split-issues.yml` runs `.gaia/scripts/harness-split-issues.sh`, which files one tech-debt split issue for each existing file that grew over the threshold, through `file-tech-debt.sh`, or updates the open one's line count. It does the same for each file the push added, grew or newly exempted under an exemption comment, a test included. Any other test file gets no issue: long test files are split when someone works on them.

**The exemption comment** lets a file stay over the threshold until it is split: `gaia-line-limit: exempt until this file is split`, as a comment on the first line or below a shebang. The file then warns (`authoring.harness.exempt`) in the pull request that added the comment or grew it, instead of failing. A file back within the threshold that still holds the comment warns too (`authoring.harness.stale-exemption`). The audit writes these comments; do not add one by hand to get past the limit. A second comment, an `eslint-disable max-lines` whose reason names `gaia-line-limit`, does the same for a file over ESLint's own lower limit.

**In an audit**, a fix to a harness file is dropped for its length in two cases. Either the branch's own check is too old to read the exemption comment: merge the base branch, then audit again. Or the length is not proven to be the fix's own, so it gets an ordinary repair, and the fix is dropped when that repair does not bring the file back within: the author had already pushed the file over ESLint's own limit, or their copy cannot be checked; ESLint's report cannot be read; the harness runner prints no `FAILURES` line (no `jq`); or its line-limit list holds a file the fix did not change. The fix gate measures every harness file from the pull request's base, as CI does, and a file already failing at the head the audit started on is the author's and is excused. When length is all that fails:

- **A TypeScript file is split**, once, a security writer's own test included. The split is outside the fix's scope budget and the count of gate repairs. Anything else that failed in the same round is repaired first.
- **Any other file is exempted** with the comment, and so is one that `.gaia/release-exclude` lists on its own line, since a new file beside it would ship.
- **The driver proves the split only moved code.** It compares the top-level statements before and after with the TypeScript parser: each one taken out stands unchanged in a new file, though a declaration may gain or lose `export`; the ones that stayed keep their order; none that moved can depend on when it runs; and every module the original imported is still imported. Anything added is an import, an export list, a re-export or a comment, and no added comment switches a lint rule or a length limit off. Each new file is TypeScript, stands beside a file the split changed, and is protected when any file the split changed is. No test or assertion leaves its test file.
- **A split that fails is undone alone.** That covers a failed check above, a fixer call that does not finish on its second try, a file still too long, a path the fixer may not change, a later gate failure (another file's length and a release manifest failure that its repair fixes aside), a split file changed after its check, and a failed check of the passing tree, such as approved wording moved into a new file. The fix stays, and its files are exempted instead.

The end of the run names each file the branch gives an exemption comment it did not hold at the merge base, one that already held the other comment included. The audit's comment on the pull request gives only their count. The workflow above files each split issue after the merge.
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
