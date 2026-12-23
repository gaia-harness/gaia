# Isolation: branch vs worktree

Contents: Decide, in this order; Worktree creation; Releasing an isolation that holds nothing; Export: `RESOLVED_MODE` and `RESOLVED_ROOT`.

Where a flow that writes its own work does so: on a branch in this checkout, or in a worktree. Apply it before the first write. The caller supplies `<branch-name>` and four values to fill in below: `{{SUBJECT}}`, `{{WORKER}}`, `{{OWNER}}` and `{{SIBLING}}`.

## Decide, in this order

Stop at the first one that applies. When it overrides an answer the user already gave, say so in one line.

1. **The caller requires a feature branch** (the work cannot run in a worktree). When the session is inside a linked worktree (the command in 2), or HEAD is not on `main`/`master`, create nothing: set `RESOLVED_MODE=blocked`, say which of the two it is, and go back to the caller. Otherwise do `### A feature branch`, and say that the work requires it.

2. **Already inside a linked worktree**: `bash .gaia/scripts/main-root-lib.sh --is-worktree` exits 0. Stay in it, with no new worktree and no new branch, and set `RESOLVED_MODE=worktree`.

3. **HEAD is not on `main`/`master`.** Say so in one line, ask nothing, and go to `## Worktree creation`.

4. **The team's policy**, read with the command below. On `always-worktree`, ask nothing and go to `## Worktree creation`. On the other two, ask `### The isolation question`.

```bash
POLICY="$(jq -r '.isolation_policy // "always-worktree"' .gaia/project.json 2>/dev/null || echo always-worktree)"
case "$POLICY" in
  always-worktree|prefer-worktree|prefer-branch) ;;
  *)
    printf 'Unrecognized isolation_policy "%s": treating as always-worktree.\n' "$POLICY" >&2
    POLICY=always-worktree
    ;;
esac
echo "$POLICY"
```

### The isolation question

When the caller passes an answer the user already gave, do not ask: take it, and say in one line which mode is used.

Otherwise ask with `AskUserQuestion`, header `Branch mode`: "On main. How should {{SUBJECT}} be isolated?" `prefer-worktree` puts the worktree first, everything else the branch. Mark the first one ` (Recommended)`.
- `Create a feature branch in place`: "Branch is cut from HEAD and {{WORKER}} works in the current checkout. Simple, predictable, safe."
- `Create a git worktree`: "Gives {{OWNER}} its own separate working copy, cut from main under .claude/worktrees/. You can keep working on your current branch, or run {{SIBLING}}, at the same time without the two colliding."

When the user types something else, ask what they mean: these are the only two modes.

### A feature branch

`git checkout -b <branch-name>` in the current checkout, and set `RESOLVED_MODE=feature-branch`.

## Worktree creation

Set `RESOLVED_MODE=worktree` and call:

```
EnterWorktree({name: "<branch-name>"})
```

It cuts the branch from the remote's default branch and moves the session into the worktree. Cut no branch yourself, and link or repair nothing: a hook does that.

Its branch is called `worktree-<branch-name>`, with `+` for every `/`. Rename it at once, with three separate commands. Type each value in as printed: a `git` command with a `$(...)` in it is refused in a worktree.

```bash
git rev-parse --show-toplevel
```

The path it prints is `RESOLVED_ROOT`.

```bash
git -C <RESOLVED_ROOT> branch --show-current
```

```bash
git -C <RESOLVED_ROOT> branch -m <the printed name> <branch-name>
```

**When the call or the rename fails**, usually because a crashed run left that worktree or branch behind, say what failed and name the path or branch. Then stop without a question, also when only the rename failed. One exception: when HEAD is on `main` or `master`, `EnterWorktree` itself failed and the policy is `always-worktree`, ask `### The isolation question`, branch first, even when the caller passed an answer. Never go on in the current checkout without saying so.

## Releasing an isolation that holds nothing

For a run that ends with nothing to publish. Two separate commands:

```bash
git -C <RESOLVED_ROOT> status --porcelain --untracked-files=normal
```

```bash
git -C <RESOLVED_ROOT> log --oneline <base>..HEAD
```

`<base>` is `refs/remotes/origin/<default branch>` for a worktree, and the branch HEAD was on before for a feature branch. When either prints something, keep it all, and tell the user its path and branch. When both are empty:

- **Worktree:** `.claude/skills/gaia/references/work-lifecycle.md`, `## Releasing an empty worktree`.
- **Feature branch:** `git checkout <base>`, then `git branch -D <branch-name>`.

## Export: `RESOLVED_MODE` and `RESOLVED_ROOT`

`RESOLVED_MODE` is `feature-branch`, `worktree` or `blocked`. `RESOLVED_ROOT` is the checkout the work happens in: run `git rev-parse --show-toplevel` once, after the switch, and type the printed path in from then on, in every subagent's prompt too.

### Resume

To go back to a worktree of an earlier session, find the `branch refs/heads/<branch-name>` line in `git worktree list --porcelain`; the `worktree <path>` line above it is its path. Then call `EnterWorktree({name: "<branch-name>"})`.
