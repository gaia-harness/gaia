# Audit floor labelling rubric

Each row is one Major or Critical finding that a `gaia audit run` review raised on a re-run of a pull request. A row's occurrences are each run that raised the finding, the first included, matched by file and nearby line. You label whether the finding was right about the code it reviewed.

## Evidence before the label

For each row, before you choose a label:

1. Read the finding: its summary and failure scenario.
2. Read the code at the occurrence's `head` with `git show <head>:<file>`, around the cited line. Follow the calls the claim depends on into other files at the same head.
3. When the claim could be older than the pull request, read the same code at the run's `base` (`git show <base>:<file>`).
4. When the finding names a regression, revert the exact commit that introduced the fix it says regressed in a scratch worktree (`git worktree add --detach <scratch folder> <head>`), cite that sha, run the tests that should catch it, and remove it (`git worktree remove --force <scratch folder>`). A revert of any other commit is not evidence.
5. Cite what you read: `<file>:<line>@<first 9 of the sha>` with the lines quoted. A label without a citation is invalid.

Judge the code as it stood at `head`. Do not read the run folder's `calls/challenge-*`, `calls/judge-*` files or a later run's outcome: they are the verdicts this label calibrates. You may read the run folder's `brief.md` for what the pull request was asked to do.

## Labels

- `real`: the defect exists at `head`, and the failure scenario happens as described, or with a minor correction that keeps the defect.
- `not-real`: the claim is false at `head`. The code does not do what the finding says, the scenario cannot occur, something else already prevents it, or it is a preference written up as a defect.
- `out-of-scope`: the defect exists at `head`, the code behaves the same at `base`, and the failing case was never in what the pull request's change or its brief claims to cover. When the change or brief claims to cover it, the row is `real` even if `base` behaves the same: an incomplete fix is a catch.

A recorded accept or a finding routed to a later issue is a disposition, not a scope label: an accepted finding is `real`, its severity judged on the merits.

A finding about a document or comment is `real` when the text is false about the code at `head`, in lines the pull request wrote or made false.

## Severity

For a `real` or `out-of-scope` row, say whether the finding's severity fits:

- `agree`: Critical or Major is right.
- `lower`: it should be Minor or less: a real but small defect, a rare path, or one the user can recover from easily.
- `higher`: a Major that should be Critical (data loss, a security boundary crossed, the main path broken).

Rate severity against the cooperative-Claude threat model in `wiki/concepts/Machinery Threat Model.md`: a rare or evasive spelling rates `lower`, and silent loss of a human's work is Critical (`higher` on a Major, `agree` on a Critical).

For a `not-real` row, severity is `n/a`.

## Several occurrences

When a row's occurrences describe different defects, label the first occurrence and set `split` to true. When the finding was real at one occurrence's head and fixed by the next, label the first occurrence.

## Output

A JSON array, one object per row, in row order:

```json
{
  "id": "F001",
  "evidence": [{"ref": "path/to/file.sh:120@ab12cd34e", "quote": "the lines read"}],
  "reasoning": "two to four sentences tying the evidence to the label",
  "label": "real",
  "severity": "agree",
  "confidence": "high",
  "split": false
}
```

`confidence` is `high`, `medium` or `low`: low when the code you could read does not settle the claim.
