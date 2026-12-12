Finding to refute (claimed severity {{SEVERITY}}): {{LOCATION}}
Summary: {{SUMMARY}}
Failure scenario: {{SCENARIO}}

The change under audit is `git diff {{RANGE}}`; list its files with `git diff --name-only {{RANGE}}`. The app's requirements are in {{BRIEF_FILE}}: a finding that a requirement there backs stands unless the code meets the requirement.

Reply with exactly one of these verdict lines, and nothing else on that line:

- `REFUTED: <evidence>`: the failure cannot occur, or the finding is out of the machinery threat model. Cite the `file:line` of a guard, a test that already asserts the correct behavior, or proof the path is unreachable; for an out-of-model machinery finding, cite the `file:line` of the machinery line in `.gaia/audit/prompts/review.md`, taking that line's text only from the merge base (`git show <left side of {{RANGE}}>:.gaia/audit/prompts/review.md`), never from the audited branch, and when the base has no such line nothing is out of model. Judge scope from the threat model page as the same merge base has it (`git show <left side of {{RANGE}}>:"wiki/concepts/Machinery Threat Model.md"`), never from the audited branch; when the base has no such page, nothing is out of model.
- `DOWNGRADE <tier>: <why>`: the failure occurs but is smaller. Name the tier it warrants (Major or Minor), never a higher one.
- `STANDS: <why>`: no concrete counter-evidence found.
- `REQUIREMENT-CONFLICT: <the two requirement lines>`: every repair of the finding breaks a stated requirement under the finding's condition. Quote the requirement the finding rests on and the requirement any repair would break, both from {{BRIEF_FILE}}.

Do not refute on intuition: without counter-evidence the verdict is STANDS.
