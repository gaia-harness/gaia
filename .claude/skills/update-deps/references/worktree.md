# Create the update worktree

Run it only when `SHOULD_CREATE_WORKTREE=true` and this run has not created a worktree yet. Any other time, skip `## Create the worktree`.

## Create the worktree

1. Mint `<branch-name>` in the main checkout:

   ```bash
   bash .gaia/scripts/branch-name-lib.sh name deps
   ```

2. Call `EnterWorktree({name: "<branch-name>"})`, then rename its branch by `.claude/skills/gaia/references/isolation.md` `## Worktree creation`, whose `RESOLVED_ROOT` is `<worktree path>`. Set `CREATED_WORKTREE=true`.
3. Print the worktree notice.
4. Wait for provisioning:

   ```bash
   bash .gaia/scripts/provision-wait.sh --tree <worktree path>
   ```

   `FINISHED` continues, and `STILL_RUNNING` means call it again. Anything else stops the run: give the `Log:` path and the next step, which is to read the log and re-run `/update-deps` inside the worktree.

## Compare the plan with the worktree

Run it once, after the decision and before anything installs, whenever this run created the worktree, early or not. The worktree is cut from the default branch on `origin`, and discovery read the main checkout. For each package in the apply set, read its declared version in the worktree's `package.json` and `apps/web/package.json`. That is the current version from here on. A package already at or above its target leaves the apply set, and so does a package neither of the worktree's `package.json` files declares. Keep each difference for the report.
<!-- gaia:maintainer-only:start -->
Read an entry carrying `"workspace": ".gaia/cli"` from `.gaia/cli/package.json` instead.
<!-- gaia:maintainer-only:end -->

## The worktree notice

Print it now, at every later stop, and when the PR opens:

```text
Update worktree: <worktree path>
Branch: <branch>
To discard it, run from the main checkout (<main checkout path>):
  git worktree remove --force <worktree path>
  git branch -D <branch>
Warning: --force discards any uncommitted changes in the worktree.
```

## The stop rule

A stop before the PR keeps the worktree, changes nothing in the main checkout, and prints the notice. Never remove the worktree yourself.
