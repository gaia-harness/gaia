Finding to refute (claimed severity {{SEVERITY}}): {{LOCATION}}
Summary: {{SUMMARY}}
Failure scenario: {{SCENARIO}}

The change under audit is `git diff {{RANGE}}`; list its files with `git diff --name-only {{RANGE}}`. The app's requirements are in {{BRIEF_FILE}}: a finding that a requirement there backs stands unless the code meets the requirement.

Reply with exactly one of these verdict lines, and nothing else on that line:

- `REFUTED: <evidence>`: the gap cannot occur, or the finding is out of the machinery threat model. Cite the `file:line` of a guard, a test that already asserts the correct behavior, or proof the path is unreachable; for an out-of-model machinery finding, cite the `file:line` of the machinery line in `.gaia/audit/prompts/review.md`. Take that line's text only from the merge base with the default branch (on a stacked pull request, not the left side of {{RANGE}}), never from the audited branch: run `git merge-base HEAD origin/HEAD` (when `origin/HEAD` does not resolve, `git merge-base HEAD origin/main`, then `git merge-base HEAD origin/master`), then `git show <the printed sha>:.gaia/audit/prompts/review.md`. Read the threat model page only at `{{THREAT_MODEL_FILE}}`, the driver's copy from that merge base, never from the audited branch's `wiki/concepts/Machinery Threat Model.md`; when that file does not exist, nothing is out of model. The driver at most checks that the cited line exists in the audited branch's copy, never what it says, so give the line number at which that copy holds the same text; when no merge base resolves or the base has no such line, nothing is out of model, and likewise when the audited branch's copy no longer holds that text.
- `DOWNGRADE <tier>: <why>`: the gap occurs but is smaller. Name the tier it warrants (Major or Minor), never a higher one.
- `STANDS: <why>`: no concrete counter-evidence found.
- `REQUIREMENT-CONFLICT: <the two requirement lines>`: every repair of the finding breaks a stated requirement under the finding's condition. Quote the requirement the finding rests on and the requirement any repair would break, each as its whole line from {{BRIEF_FILE}}, id included, exactly as the file writes it, both on the verdict line joined by ` vs `.

Do not refute on intuition: without counter-evidence the verdict is STANDS. Counter-evidence against the harm the finding argues, while the gap itself still occurs, is DOWNGRADE at most, unless the finding is out of the machinery threat model.
