# /gaia-cleanse publish

The main conversation runs this after Stage 2, from `RESOLVED_ROOT`. When the push, `gh pr create` or `gh pr merge` fails, print its error and end the run: never retry, force-push or amend.

**Nothing to publish**: the report has 0 actions, or Stage 2's `diff footprint:` is empty (memory files are not in it). Commit nothing, also when the footprint of a report with 0 actions lists files: those are the user's own work. Release the isolation, if there was one, by `.claude/skills/gaia/references/isolation.md` `## Releasing an isolation that holds nothing`. Say the audit is finished, and end the run.

Otherwise:

1. Run the Quality Gate. `wiki/decisions/Quality Gate.md` `## When to skip the gate` says which steps a change to docs skips.
2. Commit from a message file, subject `chore(audit): <what was pruned, shrunk or promoted>`:

   ```bash
   git add -A
   git commit -F <commit-message-file>
   ```

3. Push, then open the pull request:

   ```bash
   git push -u origin <branch>
   gh pr create --draft --title "<commit subject>" --body-file <report-summary-file>
   ```

4. Follow `wiki/concepts/PR Merge Workflow.md` to the merge. Its `## Run the audit` says whether this pull request needs the audit. One that the merge hook lets through without an audit gets the review in `.claude/skills/gaia/references/pr-review.md` instead. Never ask the interactive merge question (`wiki/concepts/PR Merge Workflow.md` `### 4. Merge`); the `audit clean` question about a leftover with no usable file or line still comes first.
   <!-- gaia:maintainer-only:start -->

   Before the audit, clear that page's **CHANGELOG gate**: pruning alone usually needs no entry, a change to a rule or a concept page does. When a test in `.gaia/tests/` fails because it pinned a passage this run replaced, change the test to pin what the owner file still says, and never put the copy back.
   <!-- gaia:maintainer-only:end -->

   On a pull request that takes no audit, run the wait in `wiki/concepts/PR Merge Workflow.md` `### 4. Merge` (**CI on a pull request that takes no audit**) first, and merge only on a verdict that allows it.

   Merge with this command, all its options included, in a Bash call of its own:

   ```bash
   gh pr merge <N> --squash --delete-branch --auto --match-head-commit <full head sha>
   ```

5. Run `bash .gaia/scripts/pr-wait-merge.sh --pr <N> --attempts 20` and do what that page's `## Post-merge verification before cleanup` says for its verdict. Every verdict but `CONFLICTING` and `STALE_CHECK` ends the run.
