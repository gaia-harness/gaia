# Isolation policy question

Say "Let's set your team's default git isolation policy.", then show this. All of it, options included, is in the user's language:

> GAIA lets you work on several tasks at once (features, fixes, updates), each in its own copy of your project called a git worktree. Tasks run in parallel without touching each other or your own checkout, so you can keep coding while they run.
>
> GAIA is built for this, and it's the fastest way to work. The alternative is one task at a time on a branch in your current checkout: slower, but everything happens in one place.

`AskUserQuestion`, header `Isolation policy`: "How do you want to work: tasks in parallel, or one at a time?", options in this order:

- **Always use worktrees (Recommended)**: every task uses its own worktree, so they can always run in parallel.
- **Prefer worktrees**: GAIA suggests a worktree for each task, or you can choose a branch instead.
- **Prefer branches**: GAIA suggests a branch for a task, or you can choose a worktree instead. Note that if you attempt to start a parallel task while on a branch, GAIA will automatically use a worktree for that task.

Read the answer by its position, since the labels are translated:

- The first option, `Always use worktrees (Recommended)`, is `always-worktree`.
- The second option, `Prefer worktrees`, is `prefer-worktree`.
- The third option, `Prefer branches`, is `prefer-branch`.

"Other" or a dismissal writes nothing. On a choice:

```bash
.gaia/cli/gaia setup write-isolation-policy <always-worktree|prefer-worktree|prefer-branch>
```

If it fails, show its error as printed. Do not retry, and never write the key by hand. If it succeeds, record it with `.gaia/cli/gaia setup record isolation-policy applied`. Phase 5.5 commits and pushes it.
