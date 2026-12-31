---
type: decision
status: active
priority: 1
date: 2026-07-09
created: 2026-07-09
updated: 2026-12-31
tags: [decision, claude, audit]
---

# Code Audit Team

`.gaia/audit/path-classes.json` is the audit's one path-class definition: named glob classes that decide which changed paths are in audit scope and how an audit routes. It routes; it dispatches nothing. The review itself is `gaia audit run` ([[Audit Driver]]).

## Path classes

Each top-level key is one class, a list of globs:

- `outOfScope`: paths outside audit scope unless an `audited` or `maintainerAudited` glob, or an owner-read glob (below), also claims them.
- `audited` and `maintainerAudited`: paths always reviewed, including where they sit inside `outOfScope`.
- `releaseSkip`: `audited` globs that stop claiming a file GAIA ships (manifest class `owned`) on a branch that changes `.gaia/VERSION`, so applying a GAIA release does not audit GAIA's own files. The owner-read globs and the derived wiki set below stop claiming such a file too. The driver's preflight refuses a `releaseSkip` glob that `audited` does not spell. It and the shell reader both refuse a key that is not a class, `schema`, or a `$comment` or `_`-prefixed note.
- `app`: application paths.
- `lightHardFull`: paths that send a light-eligible diff to the full audit.
- `specialist` and `maintainerSpecialist`: paths whose change offers the specialist audit.
- `instruction`: the files Claude reads as instructions. The class labels nothing itself; it names the files the derived wiki set below is read from, and the audit driver reads it to keep instruction files off the prose tier, and the wiki pages in that set off the prose tier a rerun takes from an earlier record. Besides the files Claude loads on its own, it names Markdown Claude is handed to execute, so a wiki page such a file names is audited too. The class does not audit the instruction files themselves, so an instruction glob under an `outOfScope` glob that no `audited` glob claims, such as GAIA's templates and migration notes under `.gaia/**`, leaves an edit to those files out of audit scope, while the pages they name are audited. A class glob may not hold `?` or `[`: git and picomatch read them as wildcards, the shell glob compiler as literals, so the readers would disagree on which files match.
- `executedWiki` and `maintainerExecutedWiki`: wiki pages whose steps Claude executes. They label nothing; a change to one keeps a wiki-only pull request, and a rerun, off the prose tier ([[Audit Driver#Routes]]), and keeps the pull request from being exempt from the audit ([[PR Merge Workflow#Run the audit]]). A page that instruction files name only for its facts or reasons stays off the list, and one you are unsure about goes on it.

The `maintainer*` keys exist only in GAIA's own repository: the release scrub strips them. The file ships `shared`, so an adopter's tuned globs survive `/update-gaia`. Its globs are the one enumeration; every reader below reads this file and never keeps a copy.

Two sets are deliberately not in the file, because each has its own owner: protected paths (`.gaia/autonomy-protected-paths.json`) and enforcement paths (`ENFORCEMENT_PATHS` in `.gaia/scripts/audit-fix-verify-state-lib.sh`). The audit driver and the shell reader (`.claude/hooks/lib/audit-scope.sh`) both read them from their owners, so a path added to either owner is audited with no glob here. The shell reader takes the protected set's `root` globs, not its `package` globs: a package path such as `apps/web/.claude/**` keeps the `app` label unless ENFORCEMENT_PATHS names it. A change to an enforcement path fires the specialist-audit offer.

A third `audited` set is derived at run time and never stored: each tracked `wiki/**/*.md` page whose repo-relative path appears, as a literal string, in a file an `instruction` glob matches. Claude may follow such a page, so it is audited although `wiki/**` is `outOfScope`. The reports under `wiki/meta/` and the link list `wiki/index.md` are never in the set, for the shell reader and the driver alike: an instruction file names a report as the place to write to, and the index only lists links, so neither is an instruction. The shell reader derives it with one `git grep` per init, from the working tree, or from the merge base for the merge gate's out-of-scope bypass, so a branch that deletes the line naming a page and edits the page still needs an audit. The candidates are the working tree's pages plus the merge base's for the bypass, or the merge base with the base a working-tree caller names, so a named page the branch added, deleted or renamed away is still audited. Outside a git repository the set is empty.

## Labels

Every changed path gets one label or none, in `.claude/hooks/lib/audit-scope.sh`, the shell reader every shell consumer sources (its header owns the label rules and the consumer list): no label for an out-of-scope path, `app` for an application path no audited glob claims, `audited` for everything else, so a path no class names is reviewed, never skipped. The merge gate's exempt bypass reads no label; its out-of-scope bypass needs an empty label set and its `chore(deps)` bypass an empty set or exactly `app` ([[PR Merge Workflow#Run the audit]]); the light router sends any `audited` label to the full audit ([[Audit Driver#Routes]]). One definition serves them all, so a widening moves every consumer at once. Of the shell reader's callers, the out-of-scope bypass alone reads it, and both owners, from the merge base, so a branch that edits its own copy or shortens an owner cannot move its change out of scope; where that disagrees with the resolver, the audit record decides.

`.claude/settings.json` is a protected path, so a settings-only pull request on an adopter clone is reviewed rather than cleared by the out-of-scope bypass. So is every other `root` glob of the protected set, `.claude/skills/**`, `.claude/rules/**` and `CLAUDE.md` included.

The out-of-scope allowlist reaches no path under `apps/`. `apps/web/public/**` stays in scope on purpose, since the tree carries executable JavaScript (a service-worker registration) under that prefix.

## Base provenance: telling unresolvable apart from genuinely empty

A shared library, `.claude/hooks/lib/audit-base-provenance.sh`, resolves the diff base for a diff and reports a **trust token** and an **anchor token** alongside it. The merge gate and the label resolver both read that one resolver, so neither owns a copy of the rule about whether a given provenance is decisive. The gate additionally binds its own relaxation to the pull-request record (anchor `pr-record`, local HEAD at the pull request's recorded head sha, and the gated command naming that same pull request), so the gate is always the stricter of the two.

The trust token answers one question: is an empty base-to-HEAD range decisive, meaning it holds no audit obligation on its own?

| Trust | How it resolves | Decisive on empty? |
| --- | --- | --- |
| `remote` | A merge base against a fully-qualified `refs/remotes/origin/<branch>` ref | Yes |
| `supplied` | The caller passed a base and it verified in this checkout | Yes |
| `local` | A merge base against a bare local branch name, because no remote-tracking ref existed | No |
| `unresolvable` | Nothing resolved | No |

The fully-qualified spelling is required: Git resolves the bare revspec `origin/<name>` through `refs/heads/` before `refs/remotes/`, so a local branch literally named `origin/main` supplies the base while `refs/remotes/origin/main` still verifies, and the ambiguity warning goes to a stderr every call site discards. Such a branch is reachable without insider action, because checking out a pull request names the local branch after the author-chosen head ref.

The predicate has two conjuncts: the diff command exited zero, **and** the trust token is `remote` or `supplied`. A failed diff is never an empty diff, and capturing git's exit status alone is necessary and not sufficient, since a local default branch that has already absorbed a branch's commits puts the merge base at HEAD, making the range empty for a pull request that changes plenty.

The anchor token answers a different question, which branch the base was actually taken against: the repository default or the pull request's own recorded base. It exists for diagnostics and because the merge gate legitimately runs two derivations in one pass; the trust predicate never consults it. A `pr-record` anchor always carries `remote` trust, because every site that prefers the record verifies its remote-tracking ref first.

What each consumer does with the trust-keyed rule:

- The merge gate mirrors the empty-range half at its out-of-scope bypass, under a stricter conjunction: the anchor must be `pr-record`, local HEAD must equal the pull request's recorded head sha, and the `gh pr merge` being gated must name that same pull request. The last conjunct is what makes the other two mean what they say: the record is read for the CURRENT BRANCH, so without it the relaxation proves the checkout sits on *a* pull request rather than on the one being merged. The gate reads the merge's own reference through the shared command scanner in `.claude/hooks/lib/repo-scope.sh`, never a second parser of its own, and confirms a bare number against the record's. Every abstention denies, so what the conjunct proves is bounded to the shapes that scanner reads exactly: the merge is the first command in the tool call, it carries no flag shape the scanner declines to model, no separator or comment puts a second command beside it, which the scanner reports from the same tokenizing pass that read the reference, and every byte of the command is in the small set a merge invocation needs. That last clause is a guard separate from the scan, because an expansion is ordinary word text to a tokenizer that models words, so a merge carrying one reaches the end of the scan with no separator found while the shell runs the payload first. It is an allowlist, not a denylist, because which text runs a command depends on the shell and its version; two attempts at a denylist were both incomplete. A branch name and a URL deny too, since resolving either to a number needs a second network read. Reusing that scanner is what closes the shape a hand-rolled one gets wrong: `gh pr merge` has six value-taking flags, and skipping options by their leading dash alone reads a separated value as the positional, so a flag carrying the record's own number would clear a merge of an entirely different pull request. Every other shape denies. The permit stays a silent zero exit; the provenance reason travels on stderr as a diagnostic line, because the gate has no allow-with-reason channel and giving it one would short-circuit the permission system for `gh pr merge`.
- The label resolver changes no answer: an unresolvable base and an empty range both still yield an empty label set, because its callers hold the provenance and decide there.

Callers that measure the branch's own change against its PR base (the PR review's record, the route classifier, the label resolver) use `refs/remotes/origin/<base>` (`audit_local_base_reference`), whose `<base>` comes from a per-branch cache in git config filled by at most one `gh` lookup per branch, then the remote HEAD, then `main`. A retargeted PR keeps the stale cached name until `git config --unset branch.<branch>.gaia-audit-base` clears it.

The shared resolver, `audit_resolve_base_provenance`, is the one definition tree-wide; every consumer calls it rather than deriving base provenance itself. The worthiness presence gate is a consumer despite failing open: two merge gates scoping different changed sets on one head must not drift apart.

`.claude/hooks/lib/audit-machinery.sh` holds the shell side's one list of **audit-machinery paths**, the files whose bytes change who reviews what or whether a verdict is believed; the driver's own trusted-machinery list is the CLI's `trustedMachineryPaths` ([[Audit Driver#What the run trusts]]).

## Label resolver

`.gaia/scripts/resolve-audit-members.sh` turns the current branch's diff into the sorted, deduplicated set of labels its changed paths carry. Empty stdout means the whole diff is out of audit scope; a resolver that cannot answer exits non-zero, and every caller reads that as unknown, never as empty.

## Pairs with

- [[Audit Driver]]: the audit itself.
- [[PR Merge Workflow]]: the bypasses that read the labels.
