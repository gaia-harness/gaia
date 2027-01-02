## Phase 8: Publish

Publish when something landed: a package, the sub-dependency refresh, a security resolution or a react-doctor pin bump. An accepted advisory changes no file. With nothing landed, stop here.
<!-- gaia:maintainer-only:start -->
A re-vendored skill is landed work too, with the subject `chore(deps): re-vendor playwright-cli skill <version>` when it is alone.
<!-- gaia:maintainer-only:end -->

**Commit** without a question. The agents ran the quality gate; only its **Value sets** step is still owed. Run it first, by `wiki/decisions/Quality Gate.md` `## Steps`; a finding, or a check that cannot run, stops the commit.

The message goes in a file, because package-manager words in a command trip the shell hooks:

```bash
git add -A
```

```bash
git commit -F <commit-message-file>
```

The subject is `chore(deps): <what moved>`, and names the security work, such as `chore(deps): resolve 2 security advisories (cookie, tar)`.

- `chore(deps-dev):` when every change is a devDependency version bump.
- `chore(deps): refresh transitive dependencies` for a refresh-only run.
- `chore(deps): bump react-doctor pin to <version>` when that is all that landed.

**Publish** from the worktree. Every run here is a worktree run: one that created its worktree, or a worktree run in place because the session started inside its own update worktree (mode 1). If a push or `gh pr create` fails, print its error and stop: never retry, force or amend.

1. `git push -u origin <branch-name>`
2. `gh pr list --head <branch-name> --state open --json number,url`. An open PR is this branch's own: reuse it.
   With none, open one with `gh pr create --draft` against the default branch: the title is the commit subject, and the body is the report, through `--body-file`.
3. Print the worktree notice (`.claude/skills/update-deps/references/worktree.md`).
4. Merge by `wiki/concepts/PR Merge Workflow.md`. Never ask the interactive merge question (`### 4. Merge` there), but follow **Approval before a merge** beside it; the `audit clean` question about a leftover with no usable file or line still comes first.
   - Run its audit (`## Run the audit`), unless every changed file is a dependency manifest (`.gaia/scripts/chore-deps-skip.sh` holds the list): then the `chore(deps)` title lets the merge gate pass without one, as long as `bash .gaia/scripts/resolve-audit-members.sh` prints nothing or exactly `app`.
<!-- gaia:maintainer-only:start -->
   - A change to `.gaia/cli/package.json` or to a `.gaia/cli` bundle always needs the audit.
<!-- gaia:maintainer-only:end -->
   - A PR that needs no audit gets the PR review in `.claude/skills/gaia/references/pr-review.md` instead.

   On a PR that needs no audit, run the wait in `wiki/concepts/PR Merge Workflow.md` `### 4. Merge` (**CI on a pull request that takes no audit**) first, and merge only on a verdict that allows it.

   Merge with this command, or with the form **Approval before a merge** gives where it applies:

   ```bash
   gh pr merge <N> --squash --delete-branch --auto --match-head-commit <the PR's full head sha>
   ```

   When `gh` refuses `--auto`, follow that page's `## Post-merge verification before cleanup`.
   When the person did not approve the merge, skip step 5 and end the run with the PR open, by that page's **Approval before a merge**.
5. Run `bash .gaia/scripts/pr-wait-merge.sh --pr <N> --attempts 20` to confirm it, whatever the merge call exited with: the merge can still be queued, or be done although `gh` failed to delete the local branch.

   Follow that page's `## Post-merge verification before cleanup` for its verdict, with two additions:

   - **`MERGED`**: clean up by `### Worktree entered by name in this session` when this run created the worktree, else by `### Worktree entered by path or in an earlier session`. Then, only when the cleanup script's last line says the main checkout was pulled, have the statusline recount from the main checkout, reporting a failure without stopping: `bash <main checkout path>/.gaia/scripts/update-check-bust.sh --cache <main checkout path>/.gaia/local/cache/shared/update-check.json --mode recheck`. When the session keeps its worktree, do not run it: put it, with its absolute paths, under the cleanup command in the closing message, to run only when the cleanup says the main checkout was pulled.
   - **`TIMEOUT` or `AWAITING_REVIEW`**: also give the user the cleanup for later: `.claude/skills/gaia/references/work-lifecycle.md` `### Worktree entered by path or in an earlier session`, with the pull request number.

   When the merge call failed and this does not print `MERGED`, print the merge error and stop, except on an `AWAITING_REVIEW` with requested changes not yet made.
