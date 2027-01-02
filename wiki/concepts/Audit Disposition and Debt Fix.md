---
type: concept
status: active
created: 2026-06-30
updated: 2027-01-03
tags: [concept, claude, review]
---

# Audit Disposition and Debt Fix

What happens to a problem that is found and not fixed on the spot.

- **Outside the change at hand**: file it as a `tech-debt` issue with the `file-tech-debt` skill, the only way to file one. `/gaia-debt` fixes the filed issues.
- **On lines the branch wrote**: [[#Findings on lines the branch wrote]].
- **Left open by `gaia audit run`**: the audit lists it in its summary, and `/gaia-residue` decides about it after the merge ([[Audit Driver#The verdict]]).

A repository that takes no issues, or a GitHub failure, never blocks the work that found the problem.

## Filing a tech-debt issue

`.gaia/scripts/file-tech-debt.sh` checks for a security problem, for lines this branch wrote and for a duplicate, then files. Each issue body holds one key line, whose form never changes:

```
<!-- gaia-debt-key: v1 class=<finding_class> path=<repo-relative-posix-path> line=<integer> -->
```

Two findings are the same when path and line match, whatever their class. A finding whose issue was closed as not planned, or carries `wontfix`, is never filed again; one whose issue was fixed is. `.gaia/scripts/debt-dedup.sh`'s header has the rules.

An issue found while working through a milestone joins that milestone. The skill does not set it: use `gh issue edit <n> --milestone <title>` right after filing.
<!-- gaia:maintainer-only:start -->

In GAIA's own repository line 2 of the body names the branch that filed it: [[Maintainer-only Debt Source Record]].
<!-- gaia:maintainer-only:end -->

## Security classification and divert

A finding is treated as a security problem when it is marked so, reads like an exploitable weakness, is Critical, holds text shaped like a secret, or has a missing or malformed class. When in doubt, it is one. `holistic/unclassified` alone does not make it one: most findings have that class.

It becomes an issue only when the repository is confirmed `PRIVATE`. Otherwise its detail never leaves the machine: it goes to `.gaia/local/audit/security/`, and an issue, a comment or a pull request names only the count.

## Findings on lines the branch wrote

A comment of a Copilot review is decided by `.claude/skills/gaia/references/copilot-review.md`, and the answer on its thread is its record. Any other finding on lines the pull request itself wrote is never waived. This rubric disposes of it:

- Critical and Major findings: fix them in the pull request, or park them for a human when the fix is too large. The deferral criteria below never apply to one.
- A security finding `gaia audit run` left unfixed, a Minor included: [[Audit Driver#The verdict]].
- A Minor is fixed in the pull request when `gaia audit run` fixes it ([[Audit Driver#Routes]]), or when the fix rides an audit run already owed (a catch-up, a park, another finding's fix).
- A Minor the audit listed because no user would notice it ([[Audit Driver#Minors the audit only lists]]) needs no fix and none of the criteria below. The residuals track it.
- Otherwise a Minor is deferred when any of these holds:
  1. it is a rare edge case or needs an unusual environment;
  2. the fix needs a design decision the issue did not make;
  3. the fix reaches outside the pull request's paths or into protected files;
  4. the pull request is otherwise ready to merge and the fix would cost an extra audit run, above all when other pull requests wait on it;
  5. it was raised on the fixes of an earlier finding after most of the run budget is used (the audit chasing its own output).
- A deferred finding is tracked in one of the two places below. The audit never waives one: it records it in the residuals, and a person may later keep, file or dismiss it through `/gaia-residue`, which decides when it comes due. "It is only a Minor" is never the reason; one of the criteria must hold.
- A Note ([[Audit Driver#Notes]]) needs none of this: it is listed in the audit's summary, and never fixed, filed or tracked.
- A finding whose only trigger is outside the threat model (crafted input, races) is closed as out of model, not tracked.

The threat model is [[Machinery Threat Model]], which covers GAIA's machinery only: a finding in application code keeps the full review, so crafted input never closes it as out of model.

`file-tech-debt.sh file` refuses such a finding with `refused-authored`: filing debt on work the branch just wrote looks cheaper than fixing it. It reads the committed `HEAD` of the tree that holds the script, so an uncommitted edit does not count. It refuses nothing on the default branch or for a security finding. When the merge base cannot be computed it files the finding with a note, because losing one costs more than one misfile. `/gaia-residue` leaves a refused candidate for a later run from the default branch.

Track a deferred finding in either of these places, and never list it as unfiled:

- the residuals of the audit's summary, when the audit listed it there with a key line. `/gaia-residue` never offers a row without a key.
- queued work in the same area, as a required item.

## The debt count

The statusline shows the open `tech-debt` issues that nobody has claimed, from `.gaia/local/debt/count.json`. `.gaia/scripts/debt-count-refresh.sh` recounts in the background after a `gh` command that changes the number, at a session start that shows a count, and when the cache is old. The headers of that script, `.claude/hooks/debt-sentinel-touch.sh` and `.claude/hooks/debt-session-reconcile.sh` have the details.

## See also

- `/gaia-debt`: `.claude/skills/gaia/references/debt.md`. `/gaia-residue`: `.claude/skills/gaia/references/residue.md`.
- [[Policy-Memory Loop]]: `/gaia-codify` turns a problem that keeps coming back into a guard; `/gaia-debt` fixes single cases.
- [[Worktrees]]: where the debt cache lives.
