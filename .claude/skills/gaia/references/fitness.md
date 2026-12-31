# /gaia-fitness

Check this project's Claude integration, report the grade, and fix the project's own files, each on a yes. Only the CLI grades and decides what can be fixed: a judge's opinion or your own never moves a grade and is never healed. Every ending of the run, an error included, goes through `## Cost record (run end)`.

Contents: Step 1, Is the checkout safe to change?; Step 2, Scratch; Step 3, Run the CLI; Step 4, Judgment; Step 5, Report; Step 6, Heal; Step 7, Verify; Step 8, Publish gate; Step 9, Publish; Cost record (run end).

Run every command from the project root.

## Step 1, Is the checkout safe to change?

```bash
PROJECT_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || printf %s "${CLAUDE_PROJECT_DIR:-$(pwd)}")"
GIT_DIR="$(git -C "$PROJECT_ROOT" rev-parse --absolute-git-dir)"
git -C "$PROJECT_ROOT" symbolic-ref -q HEAD >/dev/null || echo "unsafe: HEAD is detached"
for marker in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD BISECT_LOG; do
  if [ -e "$GIT_DIR/$marker" ]; then echo "unsafe: $marker present"; fi
done
```

On an `unsafe:` line, do Steps 2 to 5 and nothing after them: no fix, no branch, no change. End with `Heal skipped, <reason>. Re-run /gaia-fitness after <how to resolve it>.`

## Step 2, Scratch

```bash
mktemp -d <scratchpad>/gaia-fitness.XXXXXX
```

`<scratchpad>` is this session's scratchpad folder, or `"${TMPDIR:-/tmp}"` when it has none. Use the printed path as `<SCRATCH>` in every later call.

## Step 3, Run the CLI

```bash
.gaia/cli/gaia fitness check --json > <SCRATCH>/check.json
.gaia/cli/gaia fitness builtins --json > <SCRATCH>/builtins.json
```

`check` has worked on exit 0, and on exit 1 when this passes too:

```bash
jq -e 'has("scope") and has("findings") and has("inventory")' <SCRATCH>/check.json
```

Otherwise end the run with its stderr line, and grade nothing. Its `findings` say whether there is anything to report, never the exit code.

When `builtins` fails or its file does not parse, report "built-ins did not run" with the stderr line, and go on.

## Step 4, Judgment

1. Build the input:

   ```bash
   bash .gaia/scripts/fitness-judge-input.sh build --check <SCRATCH>/check.json --out-dir <SCRATCH>/judge
   ```

   Exit 0 prints one `group <g> reply <path>` line per group. Exit 3 means there is nothing to judge. On any other exit the judgment could not run. In both cases go to Step 5 and say so there, with the stderr line of a failure.

2. Print the prompt of each group, then dispatch one `fitness-judge` agent per group with it, all in one message:

   ```bash
   bash .gaia/scripts/fitness-judge-input.sh prompt --manifest <SCRATCH>/judge/manifest.json --group <g> --rule <absolute path of .claude/rules/user-questions.md>
   ```

3. When a judge has finished, write its reply unchanged to its group's reply path with the Write tool, an empty reply as an empty file. The reply is in the completion notification, not in what the dispatch returned.

4. When all have replied:

   ```bash
   bash .gaia/scripts/fitness-judge-input.sh collect --manifest <SCRATCH>/judge/manifest.json --out <SCRATCH>/judgment.json
   ```

   Exit 1 names each group whose reply cannot be used. Remove that reply file, dispatch the group once more, and collect again. When it fails a second time, read the group's parts yourself, write its reply in the format of `.claude/agents/fitness-judge.md`, receipts included, and collect. Never report such a group as clean or skipped.

## Step 5, Report

```bash
.gaia/cli/gaia fitness render-card --cols "$(tput cols 2>/dev/null || echo 100)" < <SCRATCH>/check.json
```

Paste the card into your reply in a code block, every line exactly as printed. After it:

1. **Built-ins**: each entry of `<SCRATCH>/builtins.json`, ran or skipped with its reason. Quote `claude doctor` only where it names a problem.
2. **Judgment**: the findings of `<SCRATCH>/judgment.json` by kind, each with file, line, message and remediation, marked as advice that does not count for the grade. Or say that there was nothing to judge, or that it could not run.
3. **Remediation**: that of every finding. For an `upstream` finding it is `/update-gaia`.
4. One line: `/doctor` and `/doctor prompt-audit`, run interactively, cover what this command does not.
<!-- gaia:maintainer-only:start -->

In the GAIA source repo a `gaia-shipped` finding is fixed in an ordinary pull request, not by `/update-gaia`.
<!-- gaia:maintainer-only:end -->

Go on to Step 6 only when a finding has `fixable: true` and somebody can answer. Otherwise end with `No fixes applied. Each finding above carries its remediation.`, or, with no finding at all, `No findings. Overall A+. No changes made, no branch created.`

## Step 6, Heal

1. **Propose.** Dispatch one `general-purpose` agent, model `sonnet`, with the fixable findings (rule id, file, line, message, remediation) and their files, nothing else. It writes the whole new content of each file to `<SCRATCH>/proposals/<n>.after`, never touches the file itself, and replies with each source path, its `.after` path and a one-line summary. For a fix it finds too invasive it writes no file, only what it recommends.
2. **Ask about one file at a time**, never two in one question. Note the file's digest (`shasum -a 256 <file>`, or `absent` for a new file), show `diff -u <file> <SCRATCH>/proposals/<n>.after` in your reply (`/dev/null` for a new file), then `AskUserQuestion`, header `Apply fix?`, "Apply this fitness fix to <file>?"
   - `Apply (Recommended)`: "Write the proposed change to <file>."
   - `Skip`: "Leave <file> as it is; the finding stays in the report."
3. **Isolate**, once at least one is accepted. Take the branch name:

   ```bash
   bash .gaia/scripts/branch-name-lib.sh name fitness
   ```

   Then Read `.claude/skills/gaia/references/isolation.md` and apply it with that name as the branch, `{{SUBJECT}}` = "this fitness heal", `{{WORKER}}` = "the heal", `{{OWNER}}` = "this heal" and `{{SIBLING}}` = "another task". Everything from here on runs in its `RESOLVED_ROOT`.
4. **Apply** each accepted one:

   ```bash
   .gaia/cli/gaia fitness apply --target <file> --proposal <SCRATCH>/proposals/<n>.after --base-sha256 <digest or absent>
   ```

   Exit 1 with a `refuse: <reason>` line: report the file and the reason and leave it. Never retry it, and never write the file by hand. On any other failure, stop healing and show the stderr line; what was already applied goes on to Step 7.

A skipped, refused or too invasive fix stays in the report as unresolved, with the proposed change or the recommendation. When nothing was applied, release the isolation, if there is one, by isolation.md's `## Releasing an isolation that holds nothing`, and end with the `No fixes applied.` line of Step 5. Commit nothing before Step 9.

## Step 7, Verify

```bash
.gaia/cli/gaia fitness check --json > <SCRATCH>/verify.json
```

Read it as in Step 3 and paste its card as in Step 5. Say which findings are gone and which are new, comparing `rule_id`, `file` and `line`. One that is still there is unresolved. Propose no more fixes in this run, for a new one either.

## Step 8, Publish gate

Ask once with `AskUserQuestion`, header `Publish fixes?`, "Fitness healed <N> finding(s) on branch <branch>. How should they be published?"
- `Publish (Recommended)`: "Commit, push, open a PR and merge it through the project's PR merge gate."
- `Open PR only`: "Commit, push and open a draft PR; do not merge."
- `Keep for review`: "Leave the healed changes in the working tree; commit nothing."

**Keep for review** ends the run with the line for `RESOLVED_MODE`:

- `feature-branch`: `Changes applied on branch <branch>. Review with git diff <base>; discard with git checkout -- . && git checkout <base> && git branch -D <branch>.` `<base>` is the branch the heal came from.
- `worktree`: `Changes applied on branch <branch> in the worktree <RESOLVED_ROOT>. Review with git -C <RESOLVED_ROOT> diff; discard with git worktree remove --force <RESOLVED_ROOT> && git branch -D <branch>.`

## Step 9, Publish

1. Run the Quality Gate. `wiki/decisions/Quality Gate.md` `## When to skip the gate` says which steps a change to docs or config skips.
   <!-- gaia:maintainer-only:start -->
   Then clear the **CHANGELOG gate** of `wiki/concepts/PR Merge Workflow.md`. A heal usually needs no entry; one that does goes in the same commit.
   <!-- gaia:maintainer-only:end -->
2. Write the commit message (subject `chore(fitness): <what was fixed>`) and the pull request body to files in `<SCRATCH>`, then:

   ```bash
   bash .gaia/scripts/fitness-publish.sh open --root <RESOLVED_ROOT> --branch <branch> --message-file <SCRATCH>/commit-message.txt --title "<commit subject>" --body-file <SCRATCH>/pr-body.md
   ```

   It commits, pushes, opens a draft pull request and prints its number. When it fails, end the run with its `fitness-publish: failed:` line: never retry, force-push or amend.
3. **Open PR only** ends here: give the number, and say that it is a draft and that no merge was tried.
4. **Publish**: follow `wiki/concepts/PR Merge Workflow.md` to the merge. Its `## Run the audit` says whether this pull request needs the audit. One that the merge hook lets through without an audit gets the review in `.claude/skills/gaia/references/pr-review.md` instead. Never ask the interactive merge question (`wiki/concepts/PR Merge Workflow.md` `### 4. Merge`); the `audit clean` question about a leftover with no usable file or line still comes first. On a pull request that takes no audit, run the wait in `wiki/concepts/PR Merge Workflow.md` `### 4. Merge` (**CI on a pull request that takes no audit**) first, and merge only on a verdict that allows it. Merge in a Bash call of its own, with this command, all its options included:

   ```bash
   gh pr merge <N> --squash --delete-branch --auto --match-head-commit <full head sha>
   ```

5. Run `bash .gaia/scripts/pr-wait-merge.sh --pr <N> --attempts 20` and do what that page's `## Post-merge verification before cleanup` says for its verdict. Every verdict but `CONFLICTING` and `STALE_CHECK` ends the run.

## Cost record (run end)

Do this before the run's last printed line, each command in a call of its own:

1. Apply the shared record recipe in `.claude/skills/gaia/references/cost-record.md` with `{{COMMAND}}` = `gaia-fitness`. The number for `--pr` is the one `fitness-publish.sh` printed, when it did.
2. Clear the statusline's cache, with the main checkout's path from `bash .gaia/scripts/main-root-lib.sh`:

   ```bash
   bash <main checkout path>/.gaia/scripts/update-check-bust.sh --cache <main checkout path>/.gaia/local/cache/shared/update-check.json --mode fitness
   ```

   `SKIPPED no cache` is fine. Report a failure; it changes nothing else.
3. `rm -rf <SCRATCH>`
