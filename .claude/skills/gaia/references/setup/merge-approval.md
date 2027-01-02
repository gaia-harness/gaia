# Approval before a merge

`/setup-gaia` runs this for the `merge-approval` feature, and so does Claude when a person asks for the change. The settings are `project_mode` (`solo` or `team`) and `merge_approval` in the committed `.gaia/project.json`. What they do: `wiki/concepts/PR Merge Workflow.md`, **Approval before a merge** and **Approval by a teammate** (`### 4. Merge`).

Contents: Detect; The questions; Apply; Turn off; Record; Land it.

## Detect

In an `/update-gaia` run, ask, change and record nothing: with a team's answer GitHub would hold the update's own pull request. Report that a repository admin decides this with `/setup-gaia` on the default branch once the update is merged, and stop.

```bash
.gaia/cli/gaia setup detect-remote --json
```

`found: false`, or a `host` other than `github.com`: in a `/setup-gaia` run, record `not-applicable`. Otherwise record nothing and say `Approval before a merge needs a repository on GitHub.` Stop in both cases.

```bash
.gaia/cli/gaia setup check-admin --owner <owner> --repo <repo> --json
```

`admin` is not `true`, or `auth_status` is not `"ok"`: change and record nothing, say `Only a repository admin can change whether Claude waits for an approval before a merge.`, and stop.

```bash
. .gaia/scripts/main-only-lib.sh
if ! default_branch="$(gh api "repos/<owner>/<repo>" --jq .default_branch)" || [ -z "$default_branch" ]; then
  echo UNREADABLE
elif ! gaia_refuse_if_worktree "/setup-gaia --reconfigure" || [ "$(git symbolic-ref --quiet --short HEAD)" != "$default_branch" ]; then
  echo NOT_HERE
elif ! git fetch --quiet origin "+refs/heads/$default_branch:refs/remotes/origin/$default_branch"; then
  echo UNREADABLE
elif ! git merge-base --is-ancestor "refs/remotes/origin/$default_branch" HEAD; then
  echo BEHIND
elif [ "$(git rev-parse HEAD)" != "$(git rev-parse "refs/remotes/origin/$default_branch")" ] || [ -n "$(git status --porcelain -- .gaia/project.json)" ]; then
  echo "UNPUSHED $default_branch"
else
  echo "READY $default_branch"
fi
```

- `READY <default-branch>`: go on.
- `UNPUSHED <default-branch>`: go on in a `/setup-gaia` run, which lands its own records. Otherwise say that the default branch has commits that are not pushed, or `.gaia/project.json` has changes that are not committed, and that landing this setting would push them too. Change and record nothing, and stop.
- `NOT_HERE`: say `This setting can only be changed on the default branch, in the main checkout.`, change and record nothing, and stop.
- `BEHIND`: say that the default branch has to be pulled first, because the setting may have changed there. Change and record nothing, and stop.
- `UNREADABLE`: show the error, change and record nothing, and stop.

```bash
jq -c '{project_mode, merge_approval}' .gaia/project.json
```

These are the **old values**. A missing file or key means nobody has answered.

## The questions

Ask with one `AskUserQuestion` call, in the user's language. Leave out a question that the person's own request already answers. Leave out the first when `project_mode` has an old value, unless `RECONFIGURE` is `true` or the person says that it changed. When you leave it out, keep only the half of the `Yes` text that fits the mode.

Header `Project`: "Do you work on this project alone, or with a team?" Recommend neither.

- **Alone**: GAIA never waits for another person.
- **With a team**: other people also work in this repository.

Header `Approval`: "Should Claude stop before each merge until a person approves it?"

- **No (Recommended)**: Claude merges when you ask, or when a command such as /gaia-debt does it. The audit still runs first.
- **Yes**: alone, Claude Code asks you before the merge. In a team, somebody other than the author has to approve on GitHub, for every pull request, yours included.

Read the answers by their position. "Other" or a dismissal changes and records nothing: stop.

## Apply

1. Do `## Turn off` first when the new answers are not both **With a team** and **Yes**, and one of these holds:
   - the old values are `team` and `true`;
   - the old `project_mode` is `team`, and the new answer is **Alone** or the person asked to turn the approval off.
2. On **With a team** and **Yes**, change GitHub before the file, so that the file never claims an approval GitHub does not require:

   ```bash
   bash .gaia/scripts/teammate-approval.sh require --owner <owner> --repo <repo>
   ```

   - `required`: go on. Say at the end `GitHub now requires one approval before each merge.`
   - `kept <n>`: go on. Say at the end that GitHub already requires `<n>`, and that nothing changed there.
   - `unavailable`: say `GitHub does not offer required reviews for this repository on its current plan, so approval by a teammate stays off.` Go on with `false` for `merge_approval`, and record `not-applicable`.
   - `no-rule`: say that the default branch has no protection rule yet, and that `/setup-gaia --reconfigure` creates it and then asks again. Write and record nothing, and stop.
   - A non-zero exit: show the error, write and record nothing, and stop.
3. Write both answers:

   ```bash
   .gaia/cli/gaia setup write-project-mode <solo|team> && .gaia/cli/gaia setup write-merge-approval <true|false>
   ```

   When it fails, show its error and never write a key by hand. When only the second command failed and `project_mode` had an old value, write that value back. When step 2 printed `required`, run `bash .gaia/scripts/teammate-approval.sh release --owner <owner> --repo <repo>` to undo it. Record and land nothing, say what GitHub requires now if it differs from before, and stop.
4. Do `## Record`, then `## Land it`.

## Turn off

It offers to set the protection rule back to no required approval. While the rule requires one, a person who works alone can merge only as an admin who overrides it.

```bash
bash .gaia/scripts/teammate-approval.sh status --owner <owner> --repo <repo>
```

```bash
bash .gaia/scripts/teammate-approval.sh queued --owner <owner> --repo <repo>
```

A non-zero exit from either: show the error, change nothing, and stop. Never report a list that could not be read as empty.

On `rule 1`, ask with `AskUserQuestion` (header `GitHub rule`), with the queued pull requests in the question. Recommend nothing, because the answer can remove a protection:

> GitHub requires one approval before each merge into <default-branch>. Should it stop requiring it? [With queued pull requests:] These are waiting to merge, and GitHub merges each one at once when nothing else holds it: <list>. [Always:] If your team already required an approval before GAIA did, keep it.

- **Keep the rule on GitHub**: Claude's own setting still changes. Somebody else has to approve each merge, so a person who works alone can merge only as an admin who overrides the rule.
- **Stop requiring it**: GitHub merges without an approval.
- **Cancel**: nothing changes.

On **Stop requiring it**:

```bash
bash .gaia/scripts/teammate-approval.sh release --owner <owner> --repo <repo>
```

On a non-zero exit, show the error, write and record nothing, and stop. On **Cancel** or a dismissal, stop.

On any other status there is nothing to ask. For `rule` with a count above 1, say that an admin set it and that GAIA leaves it. For a `ruleset <n>` line, in every case, say that a ruleset still requires `<n>` approvals, and that an admin changes it in the repository settings, `Settings → Rules → Rulesets`.

Then go on with step 2 of `## Apply`.

## Record

`applied` on **Yes**, `declined` on **No**, and `not-applicable` where the steps above say so:

```bash
.gaia/cli/gaia setup record merge-approval <applied|declined|not-applicable>
```

## Land it

The merge check reads the default branch as last fetched, so the setting does nothing before it is pushed. In a `/setup-gaia` run, Phase 5.5 lands it. Otherwise set `DEFAULT_BRANCH` to `<default-branch>`, and read and run `## Land the decisions` in `.claude/skills/gaia/references/setup/land-decisions.md` now.

When the commit or the push failed, say that Claude's setting does nothing until it is, and, when step 2 of `## Apply` printed `required`, that GitHub requires the approval already.

Once it is pushed, or on `NOTHING_TO_LAND`, say what holds now, unless step 2 of `## Apply` has given you the sentence:

- **Alone** and **Yes**: `Claude now stops before each merge until you approve it.`
- **No**, when it was `true` before: `Claude no longer stops before a merge.`
