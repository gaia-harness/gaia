# Work lifecycle

How committed work goes from its first edit to a cleaned-up checkout. A session outside any GAIA skill follows all of it. A skill that sends you here takes the parts it names, and its own text wins where the two differ.

Contents: When this applies; 1. Claim; 2. Name; 3. Isolate; 4. Enter the worktree; 5. Commit and open the draft PR; 5b. Worthiness step; 6. Audit; 7. Merge (when asked); 8. Cleanup; Releasing the claim on an unmerged ending; Releasing an empty worktree; The git worktree add backstop.

## When this applies

Start here before the first edit you will commit: `main` refuses commits. The work ends in a draft pull request whether or not the request asked for one. An edit the user said they will review or commit themselves stays on `main`, uncommitted, and takes none of these steps.

**Edits already on `main`.** A feature branch carries them along; a worktree does not. Before entering a worktree, save them outside the repository:

```bash
git diff --binary HEAD > <scratch file>
```

Inside the worktree, apply them and check that they landed:

```bash
git apply <scratch file>
git status --short
```

Copy each new file git does not track yet to the same path. If `git apply` fails, report it and stop. Tell the user the main checkout still holds the original edits, and never discard, stash or reset those.

## 1. Claim

**First, check that the checkout is current**, before you claim or create anything. Skip this only when the work's branch or worktree already exists:

```bash
. .gaia/scripts/main-only-lib.sh
gaia_pull_gate "ad-hoc work"
```

On a non-zero exit, create nothing. Read `.claude/skills/update-gaia/references/pull-gate.md` and follow it with `ad-hoc work`, this run's original arguments and the exit code.

**Then claim the issue** the work closes. For a `tech-debt` issue, first tell the user to run `/gaia-debt <n>` instead (with `worktree` or `branch` when they named one): it also checks the issue for security, staleness and open design. Claim it here only if they go ahead anyway.

## 2. Name

```bash
bash .gaia/scripts/branch-name-lib.sh name adhoc --type <type> --issue <n> --slug "<slug>"
```

- `<type>`: the change's Conventional Commits type, from `.gaia/conventional-commits.json`. The pull request title uses the same one.
- `--issue`: leave it out when the work closes no issue.
- `<slug>`: two to four words for the change.

The printed name is `<branch-name>` from here on; never write one by hand. On exit 2, fix what stderr names and run it again.

## 3. Isolate

Read `.claude/skills/gaia/references/isolation.md` and apply it with `<branch-name>` and these values:

| Slot | Value |
|---|---|
| `{{SUBJECT}}` | `this change` |
| `{{WORKER}}` | `this session` |
| `{{OWNER}}` | `this change` |
| `{{SIBLING}}` | `another task` |

Do this even when the request already says "in a worktree" or "on a branch". That only answers isolation.md's question, and the team's policy can override it.

## 4. Enter the worktree

This is the project instruction to use `EnterWorktree` and `ExitWorktree` for this work, which their descriptions ask for.

In step 3, isolation.md `## Worktree creation` enters the worktree, renames its branch and reads `RESOLVED_ROOT`: do it once, and not at all in a session already inside a linked worktree. Pass `<branch-name>` as printed, `/` included: a name with `+` is refused. Never create the worktree with `git worktree add`. Every later command runs inside the worktree.

In feature-branch mode, skip this step.

## 5. Commit and open the draft PR

1. Commit through the Quality Gate.
2. `git push -u origin <branch-name>`
3. `gh pr create --draft`, titled by `wiki/decisions/Naming Conventions.md`.
4. `bash .gaia/scripts/pr-body-stamp.sh write --pr <N>`

End the body's `## Summary` with one `Closes #<n>` for each issue the work closes, and `Refs #<n>` or `Part of #<n>` for one it only touches. Never put a closing keyword in a commit message: the squash merge carries it to `main`, where it closes the issue whatever the body says.

## 5b. Worthiness step

With the draft open and before the audit, read `.claude/skills/gaia/references/worthiness-step.md` and run it.

## 6. Audit

1. Read `wiki/concepts/PR Merge Workflow.md` and run its `## Run the audit` to a `clean` verdict, never from memory. A clean audit marks the draft ready for review; run no `gh pr ready`.
2. After the clean verdict, run the late pass (`.claude/skills/gaia/references/worthiness-step.md`, `## The late pass`), whether or not a merge was asked for.
3. In an interactive session whose summary comment has a `Fix these first` row, ask the merge question in that page's `### 4. Merge` and follow the answer, whether or not a merge was asked for. An unattended session never asks it.
4. Otherwise merge only when the user asked for it; a later message counts. Until then, report the pull request as ready to merge, in an interactive session only once no residual waits on a person's decision (`### 4. Merge` again), and stop. Leave the branch, the worktree and the pull request in place.

## 7. Merge (when asked)

Merge by that page's `### 4. Merge` and `## Post-merge verification before cleanup`, then wait:

```bash
bash .gaia/scripts/pr-wait-merge.sh --pr <N>
```

Add `--attempts 20` to a merge queued with `--auto`. Only `MERGED` goes on to cleanup. On anything else, follow that page and stop.

## 8. Cleanup

Only after `MERGED`. Pick the section by how this session holds the branch, and run its commands as written: they find the default branch, which is not always `main`.

- Never force a pull, and never stash. When a pull fails, report it and stop.
- A main checkout on a branch other than the default branch and the merged branch belongs to another session: skip the checkout and the pull, as the commands do, and say so.
- When `worktree-removal-check.sh` exits non-zero, stop there: remove nothing, delete no branch, pull nothing. Show its whole output, and name the kept worktree in the run's final report.

### Worktree entered by name in this session

For a tree this session created with `EnterWorktree({name})`. From inside it, with `RESOLVED_ROOT` as the path:

```bash
bash .gaia/scripts/worktree-removal-check.sh --tree <worktree path>
```

On exit 127 the branch is older than the script: run `git -C <worktree path> status --porcelain` instead, and stop if it lists anything.

Only once the check passes, call `ExitWorktree({action: "remove", discard_changes: true})`. It returns the session to the main checkout and leaves the renamed branch, so there run:

```bash
if git show-ref --verify --quiet refs/heads/<branch-name>; then
  git branch -D <branch-name>
fi
bash .gaia/scripts/state-cleanup.sh --branch <branch-name>
git fetch --prune origin
default_branch=$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null)
default_branch=${default_branch#origin/}
for candidate in main master; do
  [ -z "$default_branch" ] && git show-ref --verify --quiet "refs/remotes/origin/$candidate" && default_branch=$candidate
done
[ -n "$default_branch" ] || default_branch=main
head_branch=$(git rev-parse --abbrev-ref HEAD)
if [ "$head_branch" = "$default_branch" ]; then
  pre_pull_head=$(git rev-parse HEAD)
  if ! git pull --ff-only origin "$default_branch"; then
    printf 'The pull failed. Next steps, from the main checkout: git pull --ff-only origin %s, then pnpm install --frozen-lockfile.\n' "$default_branch" >&2
    exit 1
  fi
  if ! git diff --quiet "$pre_pull_head" HEAD -- pnpm-lock.yaml; then
    if ! pnpm install --frozen-lockfile; then
      printf 'The install failed; the worktree and branch stay removed. Next step: run pnpm install --frozen-lockfile in the main checkout and read its output.\n' >&2
      exit 1
    fi
  fi
else
  printf 'The main checkout is on %s, held by a peer session: skipped the pull and the install. Next steps, from the main checkout: git pull --ff-only origin %s, then pnpm install --frozen-lockfile.\n' "$head_branch" "$default_branch"
fi
```

### Worktree entered by path or in an earlier session

`ExitWorktree` cannot remove these. When the session is inside the tree, leave it with `ExitWorktree({action: "keep"})`. Then find the tree:

```bash
git -C <main checkout path> worktree list --porcelain
```

Take `<worktree path>` from its `worktree` line and `<branch-name>` from the `branch refs/heads/` line of the same record. The two names can differ, so never work one out from the other. Check it:

```bash
bash .gaia/scripts/worktree-removal-check.sh --tree <worktree path>
```

Only once the check passes, run this, with each path typed out:

```bash
git -C <main checkout path> worktree remove --force <worktree path> || exit 1
if git -C <main checkout path> show-ref --verify --quiet refs/heads/<branch-name>; then
  git -C <main checkout path> branch -D <branch-name>
fi
bash <main checkout path>/.gaia/scripts/state-cleanup.sh --branch <branch-name>
git -C <main checkout path> fetch --prune origin
default_branch=$(git -C <main checkout path> symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null)
default_branch=${default_branch#origin/}
for candidate in main master; do
  [ -z "$default_branch" ] && git -C <main checkout path> show-ref --verify --quiet "refs/remotes/origin/$candidate" && default_branch=$candidate
done
[ -n "$default_branch" ] || default_branch=main
head_branch=$(git -C <main checkout path> rev-parse --abbrev-ref HEAD)
if [ "$head_branch" = "$default_branch" ]; then
  pre_pull_head=$(git -C <main checkout path> rev-parse HEAD)
  if ! git -C <main checkout path> pull --ff-only origin "$default_branch"; then
    printf 'The pull failed. Next steps, from <main checkout path>: git pull --ff-only origin %s, then pnpm install --frozen-lockfile.\n' "$default_branch" >&2
    exit 1
  fi
  if ! git -C <main checkout path> diff --quiet "$pre_pull_head" HEAD -- pnpm-lock.yaml; then
    if ! pnpm -C <main checkout path> install --frozen-lockfile; then
      printf 'The install failed; the worktree and branch stay removed. Next step: run pnpm install --frozen-lockfile in <main checkout path> and read its output.\n' >&2
      exit 1
    fi
  fi
else
  printf 'The main checkout is on %s, held by a peer session: skipped the pull and the install. Next steps, from <main checkout path>: git pull --ff-only origin %s, then pnpm install --frozen-lockfile.\n' "$head_branch" "$default_branch"
fi
```

### Feature branch

From the main checkout. It stops, with nothing deleted, when another worktree holds the default branch:

```bash
default_branch=$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null)
default_branch=${default_branch#origin/}
for candidate in main master; do
  [ -z "$default_branch" ] && git show-ref --verify --quiet "refs/remotes/origin/$candidate" && default_branch=$candidate
done
[ -n "$default_branch" ] || default_branch=main
head_branch=$(git rev-parse --abbrev-ref HEAD)
if [ "$head_branch" = "<branch-name>" ]; then
  if git worktree list --porcelain | awk -v held_line="branch refs/heads/$default_branch" '/^worktree / { n++ } n > 1 && $0 == held_line { held = 1 } END { exit !held }'; then
    printf 'A linked worktree holds %s, so the main checkout cannot check it out. Nothing was deleted.\n' "$default_branch" >&2
    exit 1
  fi
  git checkout "$default_branch" || exit 1
  head_branch=$default_branch
fi
if [ "$head_branch" = "$default_branch" ]; then
  git pull --ff-only origin "$default_branch" || exit 1
else
  printf 'The main checkout is on %s, held by a peer session: skipped the pull.\n' "$head_branch"
fi
if git show-ref --verify --quiet refs/heads/<branch-name>; then
  git branch -D <branch-name>
fi
bash .gaia/scripts/state-cleanup.sh --branch <branch-name>
git fetch --prune origin
```

### Sub-agent context: continuation prompt

A sub-agent started with `isolation: "worktree"` or a `cwd` cannot call `ExitWorktree`: the call answers `cannot be called from a subagent`, and nothing has happened. In that case remove nothing. Print this in a bare fence, filled in, and stop:

```
The worktree at <ABSOLUTE-PATH-TO-WORKTREE> is ready to discard.
PR #<N> squash-merged as <short-sha>. From a shell at
<ABSOLUTE-PATH-TO-MAIN-CHECKOUT>, run:

    bash .gaia/scripts/worktree-removal-check.sh --tree <ABSOLUTE-PATH-TO-WORKTREE>   # stop and report its output when it exits non-zero
    git worktree remove --force <ABSOLUTE-PATH-TO-WORKTREE>
    git branch -D <branch-name>   # if it still exists
    bash <ABSOLUTE-PATH-TO-MAIN-CHECKOUT>/.gaia/scripts/state-cleanup.sh --branch <branch-name>
    git -C <ABSOLUTE-PATH-TO-MAIN-CHECKOUT> fetch --prune origin
    git -C <ABSOLUTE-PATH-TO-MAIN-CHECKOUT> pull --ff-only origin <DEFAULT-BRANCH>   # only when `git rev-parse --abbrev-ref HEAD` there prints <DEFAULT-BRANCH>
    pnpm -C <ABSOLUTE-PATH-TO-MAIN-CHECKOUT> install --frozen-lockfile   # only when that pull ran and changed pnpm-lock.yaml
```

Find `<DEFAULT-BRANCH>` as the commands above do. A skill with cleanup steps of its own adds them at the end of the list.

### Leftover-file cleanup after an update merge

Only when the merged branch is a `/update-gaia` branch (its name starts with `update/`) and the pull above ran and succeeded. Run everything here from the main checkout.

1. List what retired features left behind:

```bash
bash <main checkout path>/.gaia/scripts/state-registry-lib.sh residue-sweep
```

Show the output. When its Residue section lists paths, ask once with `AskUserQuestion` (question `Delete the leftover files listed above?`, header `Leftovers`, options `Delete them` (Recommended) and `Keep them`), and on `Delete them` run the same command with `--apply`. It never deletes the paths it lists as unknown. On a non-zero exit, report stderr and go on.

2. Refresh the React Doctor skill. Report a failure and go on:

```bash
bash .gaia/scripts/install-react-doctor.sh --refresh
```

3. Run the setup features `/update-gaia` left for this checkout:

```bash
bash <main checkout path>/.gaia/scripts/update-gaia-drift.sh --features <main checkout path>/.gaia/setup-features.json --scope machine
```

Handle its `APPLY` and `ASK` lines by `.claude/skills/update-gaia/SKILL.md` `## Step 9c: Carry new setup features`, with each reference read from the main checkout. That step waits for this checkout, so each feature records it only after it ran here. Skip a reference step that repeats this leftover-file cleanup. Report each `SETUP` id as "run /setup-gaia", and the reason after `DRIFT_FAILED`.

When the pull was skipped or failed, run none of this and add to the printed next steps: `ask Claude to run the leftover-file cleanup once the main checkout is pulled`. A sub-agent adds two lines to its continuation prompt instead: the listing command with the note `review the list, then re-run it with --apply to delete the leftover files`, and `run /setup-gaia from the main checkout to carry the machine-scope setup features this update deferred`.

## Releasing the claim on an unmerged ending

A hook releases the claim when this session's `gh pr merge` lands the pull request. When you close the pull request unmerged, or the user drops the work, release each issue it claimed and say which:

```bash
gh issue edit <n> --remove-label in-progress
```

Keep the claim when a replacement pull request takes over the issue.

## Releasing an empty worktree

Only for a worktree this session created that another file sent here as holding nothing: isolation.md after both its reads came back empty, or `/update-gaia` after it lost its claim. Call `ExitWorktree({action: "remove", discard_changes: true})`, then from the main checkout run `git branch -D <branch-name>`. Nothing merged, so fetch, pull and install nothing.

## The git worktree add backstop

After a `git worktree add` under `.claude/worktrees/`, a hook says to enter the tree by path: do it, and when it also says to mint a branch name, mint it by step 2 before the first push. Its cleanup is `### Worktree entered by path or in an earlier session`.
