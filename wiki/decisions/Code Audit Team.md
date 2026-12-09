---
type: decision
status: active
priority: 1
date: 2026-07-09
created: 2026-07-09
updated: 2026-12-10
tags: [decision, claude, audit]
---

# Code Audit Team

`.gaia/audit-ci.yml` is the audit roster: routing config that maps file globs to named members. The names are labels, not agents: no roster entry dispatches anything, and the review itself is `gaia audit run` ([[Audit Driver]]). The roster decides which paths are in audit scope and which member label owns each, and its readers are the merge gate's out-of-scope and `chore(deps)` bypasses ([[PR Merge Workflow#Run the audit]]), the audit driver's route classifier ([[Audit Driver#Routes]]), the wiki land's stamp check, `/update-gaia`'s roster merge, and the release scrub.

## Roster shape

Each `auditors:` entry carries a `name`, a `globs` list, an `audience` (`adopter` or `maintainer`), optional light-review keys, an optional `skip_gaia_release_changes` key (literal `true` or `false`, never on the default member), and, on exactly one entry, `default: true`. The file's header comment owns what each key means. Every member, the default included, declares its own domain in `globs`; there is no implicit domain inferred from anywhere else. Ownership resolves in two precedence tiers: every **claimant** member's (a member without `default: true`) globs are matched first, first-match-wins over roster order, so roster order among claimants is load-bearing; only once every claimant has failed to match does the **default** member's own globs apply, as a catch-all second tier. `audience: maintainer` entries sit inside `# gaia:maintainer-only` marker comments; the release scrub strips them from the shipped config, so an adopter clone's roster carries only the adopter-audience members. `.gaia/audit-ci.yml` is the one enumeration of each member's globs and audience; there is no fallback roster, and a config without an `auditors:` block fails closed with a named reason.

`.claude/settings.json` has a shipped owner, `code-audit-shell`. Without one, a settings-only pull request on an adopter clone would be in scope with no owner, and the out-of-scope allowlist would clear it unaudited.

## Ownership classifier

Roster parsing and per-path ownership live in one shared, sourced module, `.claude/hooks/lib/audit-scope.sh`, that the member resolver, the route classifier and the merge gate consult, rather than each parsing the roster on its own. It parses the roster (`.gaia/audit-ci.yml`'s `auditors:` block, returning non-zero with a named reason when the block is absent or empty) exactly once per run, and answers two separately-named questions that are never interchangeable: which paths the merge gate's out-of-scope allowlist covers, and which member, if any, owns a given path, resolved in the two precedence tiers above (every claimant's glob first, first-match-wins over roster order, then the default member's own declared globs, otherwise ownerless). Conflating any two of those questions is a merge-gate bypass, which is why they stay two distinct predicates in the one module instead of one generalized check.

A member carrying `skip_gaia_release_changes: true` gets a pre-filter applied before both precedence tiers: on a branch that applies a GAIA release (the `.gaia/VERSION` file differs against the merge base), a path GAIA owns does not match that member's globs and falls through to later claimants, the default tier, then ownerless. GAIA-owned means listed as `owned` in the base or head `.gaia/manifest.json`. Every diff-scoped consumer arms the filter with the base it already diffs against; the roster check does not, since it classifies the whole tree with no diff. An unreadable input (no merge base, an unparseable manifest, no `jq`) disarms the filter, so a failure over-reviews and never under-reviews. The module header owns the list of consumers.

The out-of-scope allowlist admits `wiki/`, `.claude/`, `.gaia/`, `docs/` and root-level `*.md`, and nothing else at the root. `apps/web/public/**` is deliberately not on it, since the tree carries executable JavaScript (a service-worker registration) under that prefix, so it stays in scope, and a pull request touching it owes the audit. One predicate serves every consumer (`audit-scope.sh`'s header lists them), so widening the allowlist moves them all together or a merge deadlocks: a path allowlisted in one but not another resolves an empty member set in one place and a nonzero one in the other.

### Base provenance: telling unresolvable apart from genuinely empty

A shared library, `.claude/hooks/lib/audit-base-provenance.sh`, resolves the diff base for a diff and reports a **trust token** and an **anchor token** alongside it. The merge gate and the member resolver both read that one resolver, so neither owns a copy of the rule about whether a given provenance is decisive. The gate additionally binds its own relaxation to the pull-request record (anchor `pr-record`, local HEAD at the pull request's recorded head sha, and the gated command naming that same pull request), so the gate is always the stricter of the two.

The trust token answers one question: is an empty base-to-HEAD range decisive, meaning it holds no audit obligation on its own?

| Trust | How it resolves | Decisive on empty? |
| --- | --- | --- |
| `remote` | A merge base against a fully-qualified `refs/remotes/origin/<branch>` ref | Yes |
| `supplied` | The caller passed a base and it verified in this checkout | Yes |
| `local` | A merge base against a bare local branch name, because no remote-tracking ref existed | No |
| `unresolvable` | Nothing resolved | No |

The fully-qualified spelling is load-bearing rather than pedantic. Git resolves the bare revspec `origin/<name>` through `refs/heads/` before `refs/remotes/`, so a local branch literally named `origin/main` supplies the base while `refs/remotes/origin/main` still verifies, and the ambiguity warning goes to a stderr every call site discards. Such a branch is reachable without insider action, because checking out a pull request names the local branch after the author-chosen head ref.

The predicate has two conjuncts: the diff command exited zero, **and** the trust token is `remote` or `supplied`. A failed diff is never an empty diff, and capturing git's exit status alone is necessary and not sufficient, since a local default branch that has already absorbed a branch's commits puts the merge base at HEAD, making the range empty for a pull request that changes plenty.

The anchor token answers a different question, which branch the base was actually taken against: the repository default or the pull request's own recorded base. It exists for diagnostics and because the merge gate legitimately runs two derivations in one pass; the trust predicate never consults it. A `pr-record` anchor always carries `remote` trust, because every site that prefers the record verifies its remote-tracking ref first.

What each consumer does with the trust-keyed rule:

- The merge gate mirrors the empty-range half at its out-of-scope bypass, under a stricter conjunction: the anchor must be `pr-record`, local HEAD must equal the pull request's recorded head sha, and the `gh pr merge` being gated must name that same pull request. The last conjunct is what makes the other two mean what they say: the record is read for the CURRENT BRANCH, so without it the relaxation proves the checkout sits on *a* pull request rather than on the one being merged. The gate reads the merge's own reference through the shared command scanner in `.claude/hooks/lib/repo-scope.sh`, never a second parser of its own, and confirms a bare number against the record's. Every abstention denies, so what the conjunct proves is bounded to the shapes that scanner reads exactly: the merge is the first command in the tool call, it carries no flag shape the scanner declines to model, no separator or comment puts a second command beside it, which the scanner reports from the same tokenizing pass that read the reference, and every byte of the command is in the small set a merge invocation needs. That last clause is a separate guard rather than part of the scan, and it is an allowlist rather than a list of dangerous spellings: an expansion is ordinary word text to a tokenizer that models words, so a merge carrying one reaches the end of the scan with no separator found while the shell runs the payload first, and which text runs a command is a property of the shell and its version rather than a fixed set of sequences. Two attempts to enumerate that set were both incomplete. A branch name and a URL deny too, since resolving either to a number needs a second network read. Reusing that scanner is what closes the shape a hand-rolled one gets wrong: `gh pr merge` has six value-taking flags, and skipping options by their leading dash alone reads a separated value as the positional, so a flag carrying the record's own number would clear a merge of an entirely different pull request. Every other shape denies. The permit stays a silent zero exit; the provenance reason travels on stderr as a diagnostic line, because the gate has no allow-with-reason channel and giving it one would short-circuit the permission system for `gh pr merge`.
- The member resolver changes no answer: an unresolvable base and an empty range both still yield an empty member set, because its callers hold the provenance and decide there.

A further level sits beside this ladder rather than on it: the **GitHub-verified base**, which the scripts that must measure the branch's own change against GitHub's view of its base use (the PR review's record and guard, the route classifier). They take the PR's base branch name from the pull-request record and that branch's current tip from `gh api` (`audit_github_base_tip` in the same library), require the tip as a commit in the checkout and a unique merge base with it, and deny or decline naming one next step when they cannot (`git fetch origin`; the `gh` failure plus `gh auth status`; `git merge --no-edit refs/remotes/origin/<base>`). They never fall through from it to a local ref, which is why it is a level of its own. Every other caller measures against `refs/remotes/origin/<base>` (`audit_local_base_reference`), whose `<base>` comes from a per-branch cache in git config filled by at most one `gh` lookup per branch, then the remote HEAD, then `main`; a retargeted PR that keeps a stale cached name makes those callers deny or decline, naming `git config --unset branch.<branch>.gaia-audit-base` as the recovery.

The shared resolver, `audit_resolve_base_provenance`, is the one definition tree-wide; every consumer calls it rather than deriving base provenance itself. The worthiness presence gate is a consumer despite failing open: two merge gates scoping different changed sets on one head must not drift apart.

`.claude/hooks/lib/audit-machinery.sh` holds the shell side's one list of **audit-machinery paths**, the files whose bytes change who reviews what or whether a verdict is believed; the driver's own trusted-machinery list is the CLI's `trustedMachineryPaths` ([[Audit Driver#Before any model call]]).

## Dispatch resolver

`.gaia/scripts/resolve-audit-members.sh` turns the current branch's diff into the deduped, lexically sorted list of member labels owning at least one changed file, through the shared ownership classifier above. Empty stdout means the whole diff is out of audit scope; a resolver that cannot answer exits non-zero, and every caller reads that as unknown, never as empty. It is generic over the roster: a new member is a config entry, no resolver edit.

## Deterministic roster check

`.gaia/scripts/verify-audit-roster.sh` asserts a named set of invariants over the roster and ships to every clone (manifest class `owned`, so a roster change reaches adopters through `/update-gaia` with its check). Its header owns the invariant list and the bounded glob dialect it classifies against. Run it after a roster change: `bash .gaia/scripts/verify-audit-roster.sh`. The pre-commit hook runs it too whenever a commit stages the roster.

A named limit: the check verifies coverage over paths, never over globs, so a claimant glob narrow enough to reach no file is invisible to it as a glob and surfaces only through the tracked paths it leaves ownerless.

## Pairs with

- [[Audit Driver]]: the audit itself.
- [[PR Merge Workflow]]: the bypasses that read the roster.
