---
name: file-tech-debt
description: Files a new tech-debt GitHub issue for an out-of-scope code-review finding. Builds the dedup key, skips an open or declined-closed match, else creates the labeled issue and touches the debt-count sentinel. Trigger on asks like "file a tech-debt issue", "record this as tech-debt", "file this finding as debt". Do NOT trigger on listing existing debt, on draining, fixing or prioritizing it (that's `/gaia-debt`), nor on general "clean up the code" or "fix this bug" asks that aren't about filing a new tracked issue.
---

# File a tech-debt issue

Files one real problem you found and are not fixing here. The caller keeps its own records; add none.

<!-- gaia:maintainer-only:start -->
GAIA maintainers: before filing a finding on a harness path, Read `.claude/maintainers/harness-triage-threshold.md`. One it waives is never filed, only listed under `## Waived below triage threshold (not filed)` in the pull request body.
<!-- gaia:maintainer-only:end -->

## 1. Write the finding

Write this JSON with the Write tool, so the text never reaches a command line, to `.gaia/local/audit/finding-<unique>.json` (the session scratchpad if that write is refused), never to a path git tracks or would add:

```json
{
  "title": "<what is wrong, in one line>",
  "path": "<repo-relative path>",
  "line": 42,
  "failure_mode": "<what input or state triggers it, and what goes wrong>",
  "suggested_fix": "<the fix, how to verify it, and what it must not touch>",
  "member": "<who found it, such as the skill or agent name>",
  "security": false,
  "finding_class": "holistic/unclassified",
<!-- gaia:maintainer-only:start -->
  "audience": "adopter",
<!-- gaia:maintainer-only:end -->
  "severity": "minor",
  "footprint": "narrow",
  "grade": "easy"
}
```

- `line`: a line you confirmed in that file, or `0` for the whole file.
- `failure_mode` and `suggested_fix` are Markdown, written to `wiki/concepts/Issue Writing.md`.
- `security`: `true` when the problem reads as an exploitable weakness (missing authentication or authorization, injection, secret exposure, SSRF, path traversal, unsafe deserialization, weak cryptography). When unsure, `true`: the script keeps it out of a public issue.
- `finding_class`: `holistic/unclassified`, unless you know a class that fits and `.gaia/cli/gaia finding-class --filing <class>` exits 0 on it. The script handles a class that check rejects as a security problem.
- `severity`, `footprint`, `grade`: `## Choosing the labels`.
<!-- gaia:maintainer-only:start -->
- GAIA maintainers: `audience` is `adopter` or `maintainer`, by the same section. The script refuses a finding without it.
<!-- gaia:maintainer-only:end -->

## 2. File it

```bash
bash .gaia/scripts/file-tech-debt.sh file --finding <finding.json> --outcome-file .gaia/local/audit/filing-<unique>.jsonl
```

Never file a tech-debt issue with `gh issue create`. The script checks for a security problem and for a duplicate, creates the labels, writes the body and refreshes the debt count. Act on the line it prints:

- `filed <n>`: report the new issue.
- `matched <n>`: `#<n>` already holds it, open or declined. Report that, never a new issue.
- `diverted <count> <path>`: a finding the script treats as a security problem, saved only on this machine, such as one marked `security`, rated `critical`, or holding text shaped like a secret. Report the count and the path, never the detail.
- `refused-authored`: this branch wrote that line. Fix it on the branch, or follow `wiki/concepts/Audit Disposition and Debt Fix.md`, `## Findings on lines the branch wrote`.
- `absent`: this repository takes no issues from you. Nothing was filed; say so.
- `transient`: GitHub did not answer, or could not be read. Nothing was filed; run the same command again later.
- `failed <reason>`: correct what the reason or stderr names, then run it again. After `create` or a `verify-after-file` reason, first check whether the issue exists.

After `filed`, `matched` or `diverted`, delete the finding file.

## Choosing the labels

**`severity`**: `critical`, `major` or `minor`, the finding's own rating. Use `investigate` only when the rating depends on a fact about the code nobody has established. It needs two more fields, `investigate_question` (the fact that decides the rating) and `investigate_settled_by` (the test or measurement that would answer it), and the script refuses it while too many such issues are open. To rate a reviewer's finding again, set `issue_severity` (`Critical`, `Major`, `Minor`, `Investigate`) and leave its `severity` as it was.

**`footprint`**, how far the fix reaches:

| Value | The fix is |
|---|---|
| `narrow` | one unit in one file, with no change to a public contract |
| `wide` | anything larger |
| `unknown` | not known yet: the approach itself needs a design |

**`grade`**, how much design the fix needs. Leave it out when you have not read the cited code. Take the first row that holds:

| Value | The fix carries |
|---|---|
| `easy` | no design decision: the issue and the code determine the change |
| `medium` | a design decision the surrounding code settles |
| `hard` | a design decision the surrounding code does not settle, or the correct behavior is itself in question |

The two are separate: a one-file fix whose correct behavior is in question is `narrow` and `hard`.
<!-- gaia:maintainer-only:start -->

**`audience`** (GAIA maintainers), who can observe the defect or proposed change: `adopter` when something GAIA ships misbehaves, misleads or blocks them, or would change for them; `maintainer` when it shows only in GAIA's own repository. Start from the cited path (release-excluded means `maintainer`), then let the failure or the change decide.
<!-- gaia:maintainer-only:end -->

To decline a tech-debt issue, close it as not planned: only that, or the `wontfix` label, stops it from being filed again. Close a fix as completed and a duplicate as a duplicate.
