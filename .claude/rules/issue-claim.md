# In-Progress Issue Claim

The `in-progress` label on a GitHub issue of any type means somebody is working on it now.

Before you cut a branch or a worktree for work that closes an issue, read its labels:

```bash
gh issue view <n> --json labels --jq '[.labels[].name]'
```

When `in-progress` is there, somebody else has it: say so and pick other work. Otherwise claim it: `gh issue edit <n> --add-label in-progress`.

Outside a GAIA skill, before the first edit this session will commit, read and follow `.claude/skills/gaia/references/work-lifecycle.md`.

A hook releases the claim when `gh pr merge <n>`, run as its own command, merges a pull request that closes the issue. When you close that pull request unmerged, or the user drops the work, release it by the work lifecycle's `## Releasing the claim on an unmerged ending`.
