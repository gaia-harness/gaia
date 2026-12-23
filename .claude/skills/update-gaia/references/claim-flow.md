# Update claim flow

A **claim** is an open pull request from a branch named `update/<tag>-...`. It tells teammates that an update is in progress. `../SKILL.md` sends you here at three points.

## Claim check

Run both, in the checkout the run starts in:

```bash
bash .gaia/scripts/update-claim.sh list --tree <starting checkout>
```

```bash
bash .gaia/scripts/update-claim.sh login --tree <starting checkout>
```

The first prints `CLAIM <number> <tag> <login> <createdAt> <headRefName>` per claim, the second `LOGIN <login>`, the current user.

- **Exit 3 from either**: print `Warning: team claim skipped (<reason>).` and continue with no claim for the whole run.
- **Another login's claim, whatever its tag**: stop. For the lowest-numbered one print exactly, with its age in whole days, or hours under a day:

  `GAIA <tag> is already being updated in PR #<number> by @<login>, opened <age> ago. Wait for it to merge, then run /update-gaia again.`

- **The user's own claim for `<LATEST_TAG>`**:
  - Its branch is the current branch (mode 1): continue.
  - In mode 1 on another branch: stop, name the PR and its branch, and send the user to the main checkout.
  - In mode 2: when `git -C <starting checkout> show-ref --verify --quiet refs/heads/<headRefName>` finds no local branch, fetch it (`FETCH_FAILED` stops). Then classify that branch and follow `### Step 3, main checkout: classify the update branch` for the result.

  ```bash
  bash .gaia/scripts/update-claim.sh fetch-branch --tree <starting checkout> --branch <headRefName>
  ```

  ```bash
  bash .gaia/scripts/update-gaia-branch-state.sh classify --tag <LATEST_TAG> --latest <LATEST> --branch <headRefName>
  ```

- **The user's own claim for another tag**: report its number and age, then ask with `AskUserQuestion` (header `Own claim`) `Close it and start fresh (Recommended)` or `Stop`. Never open a second update PR beside it. On close, run this and continue as a fresh run; `CLOSE_REFUSED` or exit 3 stops:

  ```bash
  bash .gaia/scripts/update-claim.sh close-own --tree <starting checkout> --number <number> --branch <headRefName>
  ```

- **No claim**: continue.

## Claim after Proceed

On a resumed run too: it adds no second commit or PR. Read `<default branch>` as Step 11 does.

```bash
bash <main checkout path>/.gaia/scripts/update-claim.sh start --tree <worktree path> --tag <LATEST_TAG> --branch <branch> --base <default branch>
```

`CLAIM_SKIPPED <reason>`: print the warning above and continue with no claim. `CLAIMED <number> <url>`: set `CLAIM_PR` to `<number>`, then settle a race with another run:

```bash
bash <main checkout path>/.gaia/scripts/update-claim.sh tie-break --tree <worktree path> --own <number>
```

`WON` or `TIE_BREAK_SKIPPED`: continue. `LOST <other> <login>`: the script closed this run's PR and deleted its remote branch. Unset `CLAIM_PR` and stop, naming PR `<other>` and its author. When `CREATED_WORKTREE=true`, release the worktree by `.claude/skills/gaia/references/work-lifecycle.md` `## Releasing an empty worktree`; otherwise print the worktree notice.

## Step 11: the claim-aware pull request

**Before the push**, read the `CLAIM` lines of Step 11's `list` call. Exit 3 continues. When the claim check gave no login, run `login --tree <main checkout path>` first.

- A claim on another branch by another login: stop, print the claim check's stop line and the worktree notice, and leave the commit local.
- **Adopt an own open claim when `CLAIM_PR` is unset.** When a line's `headRefName` equals `<branch>` and its login equals the current login, set `CLAIM_PR` to its number. When either call exits 3, or no line matches, `CLAIM_PR` stays unset and the run continues unclaimed. Nothing here closes, creates or forces anything.

**After the push, with `CLAIM_PR` set**, replace the PR's body with the review point's summary (build it now if this run skipped the review point) in Markdown, under the line `Pulls GAIA <LATEST_TAG> into the project.`. Single-quote each line, and write a quote inside one as `'\''`:

```bash
printf '%s\n' '<summary line>' '<summary line>' > <main checkout path>/.gaia/local/cache/shared/update-gaia/run/pr-body.md
```

```bash
gh pr edit <CLAIM_PR> --body-file <main checkout path>/.gaia/local/cache/shared/update-gaia/run/pr-body.md
```

```bash
bash .gaia/scripts/pr-body-stamp.sh write --pr <CLAIM_PR>
```

When the edit fails, print the summary for the user to paste, skip the stamp and continue. Then take the claim off the statusline, reporting a failure without stopping:

```bash
bash <main checkout path>/.gaia/scripts/update-check-bust.sh --cache <main checkout path>/.gaia/local/cache/shared/update-check.json --mode gaia --version <LATEST> --drop-claim <CLAIM_PR>
```
