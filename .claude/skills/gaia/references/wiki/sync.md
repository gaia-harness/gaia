# Wiki sync

Decide for every commit since the last sync whether the wiki needs a change, and make it. Commit nothing, and run no branch, push or `gh pr` command.

Contents: Step 1, Find the commits; Step 2, Classify them; Step 3, Change the pages; Step 4, Check that the edits are on disk; Step 5, Advance the state; Step 6, Report; Stopping early.

## Step 1, Find the commits

Run `.gaia/cli/gaia wiki state --json`. When `wiki/.state.json` exists and is not valid JSON, change nothing, say so and stop. `<base>` is where the evaluation starts; the first row that fits decides:

| State | What to do |
|---|---|
| `state_sha` is empty | create the state file with the command below the table, print `SYNC_PARTIAL: true` and stop |
| `drift_count` is 0 | print `Wiki already in sync at <head_short>.`, then `SYNC_COMPLETE: true`, and stop |
| `reachable` is false, `suggested_base` is empty | `.gaia/cli/gaia wiki state-bump last_evaluated_sha "$(git rev-parse HEAD)"`, print `SYNC_PARTIAL: true` and stop |
| `reachable` is false, `suggested_base` is set | `<base>` is `suggested_base`. Some of these commits may already be in the wiki; those need no edit |
| Anything else | `<base>` is `last_evaluated_sha` in `wiki/.state.json` |

```bash
.gaia/cli/gaia wiki state-init "$(git rev-list --max-parents=0 HEAD | tail -1)"
```

## Step 2, Classify them

```bash
.gaia/cli/gaia wiki commit-classify --since "<base>" --json
```

Take its `suggestion` for each commit: `WORTHY` or `SKIP`.

## Step 3, Change the pages

Read `.claude/rules/wiki-style.md` first. Then, for each `WORTHY` commit, in the order printed, read `git show <sha>` and edit the pages it makes false or incomplete, adding only what that rule lets a page hold. Delete a description of behavior that the commit made false instead of rewriting it. When the diff turns out to need no wiki change, count the commit as skipped.

- A service: `wiki/modules/Services.md`. A hook: `wiki/modules/Hooks.md`. A route group: `wiki/decisions/Thin Routes.md` or `wiki/modules/Pages.md`.
- A dependency: `wiki/dependencies/<name>.md`, created when missing. A pattern: its page in `wiki/concepts/`.
- A decision worth recording: a new `wiki/decisions/<title>.md` with this frontmatter, the commit's date from `git show -s --format=%cs <sha>` and today's from `date +%F`:

  ```
  ---
  type: decision
  status: active
  priority: 1
  date: <commit date>
  created: <commit date>
  updated: <today>
  tags: [decision, ...]
  ---
  ```

When you have to stop before the last commit is done, go to `## Stopping early`.

## Step 4, Check that the edits are on disk

`CLAIMED` holds every page you decided to edit or create.

```bash
git status --porcelain --untracked-files=normal -- wiki/ ':(exclude)wiki/.state.json' ':(exclude)wiki/meta/'
for page in "${CLAIMED[@]}"; do
  [ -z "$(git status --porcelain --untracked-files=normal -- "$page")" ] && echo "MISSING: $page"
done
```

It fails when a `WORTHY` commit is left and the first command prints nothing, or when a `MISSING:` line comes out. Then do not do Step 5, change nothing more, print this instead of the summary, and stop:

```
Wiki sync ABORTED, fabrication guard tripped.

  Worthy commits:   <number>
  Pages claimed:    <CLAIMED>
  Pages on disk:    <changed wiki pages>
  Missing:          <claimed and not on disk>

State not advanced. Nothing committed. Run /gaia-wiki again; if this recurs, the
agent reports edits it does not make, so use a stronger model.
```

## Step 5, Advance the state

```bash
.gaia/cli/gaia wiki state-bump last_evaluated_sha "$(git rev-parse HEAD)"
.gaia/cli/gaia wiki state-bump last_evaluated_at "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
```

When `wiki/.state.json` has no `last_consolidated_sha`, set that to the same commit too.

## Step 6, Report

Print this, with the last line on its own and unindented. Print that line only here and where Step 1 says so:

```
Wiki sync complete.

  Range:    <base>..<head>
  Total:    <number> commits
  Worthy:   <number>
  Skipped:  <number>
  Pages edited: <list>
  ADRs created: <list, if any>
  State advanced to <head>.

SYNC_COMPLETE: true
```

## Stopping early

1. Finish the commit you are on, then each one after it, up to the first whose `resume_sha` in the Step 2 output is not null. A `SKIP` commit counts as finished.
2. Do Step 4 for the finished commits only.
3. Instead of Step 5, record that `resume_sha`, with the commit's own time and not today's:

   ```bash
   .gaia/cli/gaia wiki state-bump last_evaluated_sha "<resume_sha>"
   .gaia/cli/gaia wiki state-bump last_evaluated_at "$(TZ=UTC git show -s --date=format-local:%Y-%m-%dT%H:%M:%SZ --format=%cd <resume_sha>)"
   ```

4. Print Step 6's summary for the finished commits, with `Wiki sync stopped early.` as its first line, `<resume_sha>` as `<head>`, the line `  Left:     <number> commits, for the next /gaia-wiki run` after `Skipped`, and `SYNC_PARTIAL: true` as the last line instead of `SYNC_COMPLETE: true`.

When you have to stop before you reach such a commit, leave the state as it is, say that no progress was recorded and that `/gaia-wiki` has to run again, and print neither of the two lines.
