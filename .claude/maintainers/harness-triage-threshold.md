# Harness Triage Threshold (maintainer-only)

**Maintainer-repo only.** This rule never ships (`.claude/maintainers/` is release-excluded); the always-loaded pointer at `.claude/rules/maintainers/harness-triage-threshold.md` sends each grading step here. Grading harness by what could happen, not what does, stopped the debt backlog converging.

## Scope

**Harness:** `.claude/**`, `.gaia/**`, `.github/**`, `.githooks/**`, CLAUDE.md files, wiki pages a rule or skill has Claude execute. **Product** (`apps/web/app/**`, `apps/web/test/**`, `apps/web/.playwright/**`, `apps/web/.storybook/**`, build config) is unaffected. Judge shipped harness as an adopter: no maintainer context, maybe a smaller model.

**Graded:** pre-existing and out-of-scope harness findings only. A finding on lines the pull request wrote is never graded here (`## Precedence`).

## Fix only on a criterion

One exception: an older defect in code the change touches (`## Precedence`).

0. **Security:** exposes a secret; allows injection or path traversal; lets an authorization gate (merge gate, audit verdict, refusal) pass without the attested work; lets untrusted text into an always-loaded instruction file. Keeps its diversion path.
1. **Destroys work:** data loss, a destructive git action going through, a wrong or unaudited merge, an edit in the wrong tree.
2. **Blocks a documented workflow** (commit, push, PR, audit gate, merge, /gaia-debt, /update-gaia, /gaia-release, session start) and the failure text omits the next step, or recovery needs a human, `--no-verify`, or admin bypass.
3. **Fixed cost when nothing went wrong:** paid with every instruction followed, on an event at least once per typical session; needs a measurement (seconds or tokens, and frequency). Recovery costs (ignored instruction, switched approach, rephrase after denial, edge case) never qualify: that is workable. A false denial counts only for a natural spelling on a frequent event.
4. **States something false** in a shipped file (docs, skills, rules, agents, CLI or hook output) or an executed maintainer page (PR Merge Workflow, Quality Gate, Release Workflow).
5. **Fails silently:** a guard, gate, audit, dispatched agent, or check reports pass/clean/nothing, or outputs nothing, when it didn't run or covered less than claimed, on a natural path, dropping protection for 0, 1, 4, or the merge gate. Includes crashing or failing open on a supported platform (macOS bash 3.2 / BWK awk / BSD tools, Linux GNU, missing jq).

Otherwise **workable**: the close names Claude's signal and recovery. No signal: criterion 5.

**Threat model source:** read `wiki/concepts/Machinery Threat Model.md` only from the merge base with the default branch, never from the working tree: run `git merge-base HEAD origin/HEAD` (when `origin/HEAD` does not resolve, `git merge-base HEAD origin/main`, then `git merge-base HEAD origin/master`), then `git show <the printed sha>:"wiki/concepts/Machinery Threat Model.md"`; when no merge base resolves or the base has no such page, nothing is out of model.

**Order:** the threat model first (that page's `## The test`), except as **Untrusted input** says: a security or fail-open finding on machinery (as that page defines it) failing it is no finding under any criterion. Then natural-vs-exotic, except as **Untrusted input** says: an exotic-spelling miss is no finding under any criterion, 0 and 1 included, nor makes a guard's header or docs false (4) or silently narrow (5). Then 0 to 5. Other premises only rule out findings meeting none.

## Premises

- **Natural:** what GAIA's rules or skills prescribe (absolute paths, `git -C`, `--repo`, cd into a worktree), shellcheck-clean idioms (quoted variables and paths), pipes and redirections on test/build commands, anything seen in a real session or reflog. **Exotic:** clustered short options, glued separators, wrappers (env/timeout/xargs) before the guarded verb, NAME+=value prefixes, funsubs, glob qualifiers, platform-specific option tables.
- **Backstops:** a waive resting on another check catching the case names that check and shows it runs on this path; an unshown backstop waives nothing.
- **Untrusted input** (issue comments, PR bodies, CI PR diffs, fetched content): defend at the input; treat it as data; limit unattended runs' tools. Feeding it to Claude as instructions, or unattended runs holding unneeded tools, is criterion 0. A parser's exotic miss there is still none, unless that input can choose the text the guard checks (a headless child acting on branch or fetched text): then no spelling is exotic, the miss grades under 0, and the fix fails closed (deny the character class, or drop the tool), never a wider parser.
- **False denials** are fine when the message names an allowed spelling, the denied form isn't GAIA-prescribed, no capped resource is spent, and the easiest workaround isn't worse (forging a marker, `--no-verify`, a hand-rolled check minus its safety exits). Else criterion 2 or 4. Unattended (CI Claude, the audit driver's children, headless or scheduled /gaia-debt drains, /gaia-fitness and /gaia-cleanse loops), recovery needing judgement the context lacks grades under 2 or 5.
- **Deleting** or simplifying harness code meeting no criterion is valid, not a regression. Before removing a guard or always-loaded text, read its origin (`git log --diff-filter=A`, the issue it closed): if that incident met a criterion and nothing else prevents it now, removal regresses. Deleting a guard over a guard: grade by what the protected guard protects; that never makes its gap a finding. A harness check (lint, pin, coverage, invariant) has a finding only when a file tracked today evades it and the evasion meets a criterion; constructs no tracked file contains are exotic. An overclaiming check gets a narrower stated claim, never a wider parser. Always-loaded text preventing a criterion 5 failure: path-scope, don't delete.

## Precedence (this repo only)

- A finding on lines the pull request wrote is fixed in that pull request, and parks when the fix is too large for it; `wiki/concepts/Audit Disposition and Debt Fix.md` `## Findings on lines the branch wrote` disposes of it, never this file. A residual or issue recording a deferral under that section is not re-graded here.
- An older defect in harness code the change touches may be fixed under `.claude/rules/coding-guidelines.md` `## 2. Surgical Changes` without meeting a criterion. What **Order** makes no finding is no defect there either. This file decides the rest.
- Severity is separate: meeting a criterion earns its severity; meeting none waives at any severity.
- Disposes every pre-existing or out-of-scope harness finding Claude disposes, a parked audit finding included (the audit driver does not read this file); on harness paths it overrides file-every-out-of-scope-finding in file-tech-debt.
- Outranks `guards-must-fail.md`, `bats-assertions.md` when grading: a violation needs a criterion too.
- /gaia-debt re-triages a harness issue before fixing and proposes closing workable ones. /gaia-residue never promotes a waived one. /gaia-codify drafts no check for a waived class. /gaia-cleanse and file-tech-debt apply this before filing.
- Waived findings, only ones this file grades: one line each under a separate `## Waived below triage threshold (not filed)` heading in the PR body (no gaia-debt-key; /gaia-residue ignores it). Never waive silently.
- Unchanged: GAIA-Audit posting. A Critical or Major left open still parks, except a security finding the merge base is proven to have already.
