# /gaia-codify

Turns a finding the audits keep raising into something that prevents it: a check, a skill or a rule. The user decides every item. Do the work yourself in this conversation, never through a sub-agent, and write nothing before the user has answered.

Contents: Read the tally; Choose a recommendation; Present the plan, then ask once; Apply the answers; The rule template; Record the review; Publish; Cost record.

**To end the run**: go to `## Cost record (run end)`.

## Read the tally

```bash
mkdir -p .gaia/local/codify && .gaia/cli/gaia codify-tally > .gaia/local/codify/review-tally.json
```

Tell the user each file or error a line on stderr names, with its reason. In the JSON:

- `gh_ok`: `false` when the merged pull requests could not be read.
- `candidates`: the recurring findings to decide on, each with `finding_class`, `distinct_pr_count`, `pr_numbers`, `area_tags`, `severity_max`, `is_oracle` and `example` (`pr_number`, `head`, `path`, `line`, `outcome`, or `null`).
- `team_declined`: the same shape, for classes the team has declined.
- `unclassified`: findings from before `gaia audit run` whose class the vocabulary does not hold, counted together, or `null`.
- `category_counts`: how many pull requests had findings no class was named for, by the audit's category. Never a pattern: offer none of them.
- `audited_pr_count` and `window_days`: what the counts are a share of.

Then take the first that holds:

1. **`gh_ok` is `false`**: say the pull requests could not be read, that this is not an all-clear, and to run it again when `gh` works. End the run.
2. **There are candidates**: go on to the next section.
3. **`unclassified` is not `null`**: explain it as `### Explaining an item` says, then ask with `AskUserQuestion` (header `Unclassified signal`): `Record the suppression (Recommended)` or `Do not record it`. Then `### The unclassified signal`, `## Record the review`, `## Publish`.
4. **`team_declined` is not empty**: show the list from `### Classes the team declined`, then ask (header `Team declines`): `Leave all declined (Recommended)` or `Reconsider some`. On the first, do `## Record the review` and end the run. On the second, ask which, and treat each as a candidate the user is approving.
5. **Nothing**: say no finding recurred often enough in the window. When `category_counts` is not empty, add in one sentence that the audits also raised findings they named no cause for, which cannot be counted as patterns. Then do `## Record the review`, and end the run.

## Choose a recommendation

One for each candidate. Take the first form that fits:

<!-- gaia:maintainer-only:start -->
GAIA maintainers: before judging a candidate whose findings sit on harness paths, Read `.claude/maintainers/harness-triage-threshold.md`; draft no check for a class it waives.
<!-- gaia:maintainer-only:end -->

1. **Enforce the existing check**, when `is_oracle` is `true`: a tool already finds it. Make that check block, or add it to `wiki/decisions/Quality Gate.md`. A `knip/*` class goes to CI, never to the Quality Gate. Never write a rule for one.
2. **A new check**, when a lint rule, a hook or a test can catch it. For a `workflow/*` class, that is usually a workflow linter.
3. **A skill**, when the lesson is a series of steps in order.
4. **A rule**, when it takes judgment.

First search `.claude/rules`, `.claude/skills`, `.claude/hooks`, `apps/web/.claude/rules`, `apps/web/.claude/skills` and the Quality Gate page for something that already covers it. When there is one, recommend editing it, and say what to add.

**Would it work?** A rule only advises. Before recommending one, name cheap evidence that it changes what Claude does, such as one task done with and without it. When you cannot, recommend `defer` or `decline` and say why.

### Explaining an item

Explain in plain words first. A class name or a word from this file means nothing to the user.

- **What keeps going wrong**, in one sentence.
- **One example**: the file and what was wrong there. No path or other text from an issue or a pull request ever goes on a command line you write. The ids and classes the commands on this page ask for are the exception: check each id for its form, and take `finding_class` only from the tally, which has already held it to a safe id shape. When the item has an `example`, read it as `### Reading an example` says. Without an `example`, parse the `gaia-debt-key` comment (`<!-- gaia-debt-key: v1 class=<class> path=<path> line=<n> -->`) out of issue and pull request bodies yourself and match `class=` exactly, because GitHub's search splits on `/`. Search `gh issue list --label tech-debt --state all --limit 1000 --json number,title,body`, read once for all items, then the bodies of the item's five newest pull requests. The unclassified signal's class is `holistic/unclassified`. With no match, write "no recorded example"; never guess from a title.
- **How often**, as a share: "on 106 of the last 394 audited pull requests, about 1 in 4".
- **What the recommendation does**: which file is added or changed and when it loads, or that you write an outline and nothing is switched on. For a decline: the whole team stops seeing it once merged, until it gets noticeably worse or one window passes. For a defer: nothing changes, and it comes back in the next review.
- **Why**, in one sentence they can check against the example and the share.

Then the class, the pull request numbers and the highest severity.

### Reading an example

The `jq` commands below read `path` from the tally file: never write it into a command or copy it into another file. Fill in only these, and run no command with a value that does not have its form:

- `<list>`: `candidates` or `team_declined`
- `<finding_class>`: the item's own, from the tally: letters, digits, `.`, `_`, `-` and `/`
- `<pr_number>`: digits
- `<oid>`, `<head>` and `<sha>`: 40 or 64 hexadecimal characters
- `<scratch>`: the absolute path of the session's scratchpad directory. With no scratchpad, use the folder `mktemp -d "${TMPDIR:-/tmp}/gaia-codify.XXXXXX"` prints, and delete it when you have read the examples.

`path` holds a `-` for each run of spaces in the file's real path.

**When `outcome` is `fixed`**, read what the audit's fix commits changed, because the merged diff leaves out a defect the pull request itself added. List the commits:

```bash
gh pr view <pr_number> --json commits --jq '.commits[] | select(.messageHeadline | startswith("fix(audit): address ")) | .oid'
```

Then for each:

```bash
set -o pipefail; gh api "repos/{owner}/{repo}/commits/<oid>" | jq . > "<scratch>/example-<oid>.json"
```

```bash
jq -r --slurpfile tally .gaia/local/codify/review-tally.json '($tally[0].<list>[] | select(.finding_class == "<finding_class>") | .example.path) as $path | .files[] | select((.filename | gsub("\\s+"; "-")) == $path) | .patch' "<scratch>/example-<oid>.json"
```

When none of the commits changed the file, the fix is in another file: read the patches in the saved commits.

**For any other `outcome`**, read the file as it was at `head`, the commit the audit ended on, never in today's checkout:

```bash
set -o pipefail; gh api "repos/{owner}/{repo}/git/trees/<head>?recursive=1" | jq . > "<scratch>/example-tree-<head>.json"
```

Print the file's `<sha>`, then save the file:

```bash
jq -r --slurpfile tally .gaia/local/codify/review-tally.json '($tally[0].<list>[] | select(.finding_class == "<finding_class>") | .example.path) as $path | .tree[] | select(.type == "blob" and (.path | gsub("\\s+"; "-")) == $path) | .sha' "<scratch>/example-tree-<head>.json"
```

```bash
gh api -H "Accept: application/vnd.github.raw+json" "repos/{owner}/{repo}/git/blobs/<sha>" > "<scratch>/example-file-<sha>.txt"
```

Read `example-file-<sha>.txt` at `line`, or whole when `line` is `null`. A fix from the same audit may have moved the code since `line` was recorded: when that line does not show the problem the class names, look for it in the whole file, and when it is not there, say that the example no longer shows it.

Tell the user that the audited code could not be read, and never show today's code in its place, when a command fails, when a value does not have its form, when `fixed` lists no commit, or when any other outcome has a `null` `head` or no match.

### Classes the team declined

Whenever `team_declined` is not empty, print `#### Declined by the team` apart from the candidates: for each, what keeps going wrong, its share, and when and at what count it was declined (`.gaia/cli/gaia codify-ledger list`). They get no recommendation and stay declined unless the user picks one to approve. Approving one never edits or deletes a decline file.

## Present the plan, then ask once

Print one table with a row for each candidate: number, what keeps going wrong, how often, the recommended action, why. Add `unclassified`, when there is one, as a last row marked **not a candidate**, its action "record a suppression". Under the table, print each row's example and details, then the declined classes.

Then ask one `AskUserQuestion`, header `Codify plan`, options in this order:

1. `Accept all recommendations (Recommended)`
2. `Change some`
3. `Stop without changes`: write and record nothing, and end the run.

On `Change some`, ask which rows (header `Change rows`, multi-select, no recommendation; candidates and declined classes, never the unclassified row). Then ask one question for each chosen row (header `Row action`): `approve`, `decline`, `defer` or `redirect`, the recommended one first and marked; for a declined class, `approve` or `leave declined`. Every other row takes its recommendation. `redirect` means the user picks another form: use it, except that a class with `is_oracle` never becomes a rule, and an enforcement edit needs a check that exists.

## Apply the answers

In table order, once every row has an answer. Commit nothing yet.

**Isolate before the first file is written**, once for the run; a decline and the suppression each write one. A run that writes no file never isolates.

```bash
bash .gaia/scripts/branch-name-lib.sh name codify
```

Then read `.claude/skills/gaia/references/isolation.md` and apply it with the printed name and `{{SUBJECT}}` = "this codify run", `{{WORKER}}` = "the run", `{{OWNER}}` = "this codify run", `{{SIBLING}}` = "another task". Everything after this runs in `RESOLVED_ROOT`.

- **approve, new rule**: write it from `## The rule template`.
- **approve, edit to a rule**: add the guidance under the section of that file it fits, with the marker line for this class beside it. Without the marker the class comes back in the next review. Add the class's glob to the file's own `paths:` when no entry covers it.
- **approve, enforcement edit**: change the tool's configuration, the CI workflow or the Quality Gate page.
- **approve, check**: print an outline of the hook entry and its script for the user to finish. Write no file and switch nothing on.
- **approve, skill**: print an outline of a `SKILL.md` (name, description, when it triggers, the steps) for the user to put in `.claude/skills/<name>/`. Write no file. When the `skill-creator` skill is installed, offer it instead.
- **defer**: write nothing.
- **decline**: record it, and report the path it prints:

```bash
.gaia/cli/gaia codify-ledger record --finding-class "<finding_class>" --pr-count <distinct_pr_count> --audited-pr-count <audited_pr_count>
```

On a non-zero exit, say the decline was not saved and why, and go on with the rest.

### The unclassified signal

Never write a rule, a check or a skill for it. When `unclassified` is not `null` and the user accepted recording it, run the `record` command above with `--finding-class holistic/unclassified` and its own count.

Tell the user that a class of their own is added in `.gaia/finding-classes.json`: `<prefix>/<slug>` under `classes`, or a tool's prefix under `oracle_prefixes`. Findings already recorded as unclassified stay so.
<!-- gaia:maintainer-only:start -->
GAIA maintainers: a class every adopter should get goes in `.gaia/cli/src/schemas/finding-class.ts`, with its parity list, instead.
<!-- gaia:maintainer-only:end -->

## The rule template

Write `.claude/rules/<slug>.md`, the slug a short kebab-case name from the class:

```markdown
---
paths:
  - '<glob>'
---
<!-- gaia-harden: promoted from recurring finding_class <class>; pruned by /gaia-cleanse on obsolescence/redundancy/supersession/duplication only, never for non-recurrence -->

# <Rule Title>

<What goes wrong, and what to do instead.>

## Anti-pattern

<the wrong shape>

## Correct pattern

<the right shape>
```

- **`paths:`** is required, and never `**/*`. Make it from `area_tags`: `["apps/web"]` gives `apps/web/**/*`. When the tags are empty, hold `.` or are not paths, take it from where the findings are, or ask (header `Rule scope`, your glob first and marked).
- **The marker line** is copied exactly, only `<class>` replaced. The tally and `/gaia-cleanse` both search for it.
- **The text** follows `.claude/rules/wiki-style.md` and `.claude/rules/working-doc-ids.md`. Open every file, script and owner it names, and check that it holds what the rule says.
<!-- gaia:maintainer-only:start -->
- GAIA maintainers: in a rule that ships, a path listed in `.gaia/release-exclude` goes inside a maintainer-only block.
<!-- gaia:maintainer-only:end -->

## Record the review

Once every answer is applied, and before publishing. In one call:

```bash
.gaia/cli/gaia codify-ledger snapshot record --tally-file .gaia/local/codify/review-tally.json
record_status=$?
if [ "$record_status" -eq 0 ]; then
  CACHE_ROOT="$(bash .gaia/scripts/main-root-lib.sh 2>/dev/null || git rev-parse --show-toplevel)"
  CACHE="$CACHE_ROOT/.gaia/local/cache/shared/update-check.json"
  if [ -f "$CACHE" ]; then
    if command -v jq >/dev/null 2>&1; then
      tmp="$(mktemp)"
      jq '.codifyNudgeReason = "" | .checkedAt = 0' "$CACHE" > "$tmp" && mv "$tmp" "$CACHE"
    else
      rm -f "$CACHE"
    fi
  fi
fi
```

When the record fails, say that the review is complete but was not recorded, with the error code, and go on.

## Publish

When no rule, enforcement edit, decline or suppression was written, say so and end the run. When `git status --porcelain --untracked-files=normal` is empty, release the isolation by isolation.md `## Releasing an isolation that holds nothing`, say that nothing landed, and end the run. When a merge, cherry-pick or bisect is in progress, commit nothing, name the branch and its path, and end the run.

When any `git` or `gh` command below fails, print its error and end the run. Do not retry, amend or force-push.

1. **Remove lapsed declines**: `git rm --quiet -- <path>` for each path `.gaia/cli/gaia codify-ledger lapsed` prints.
2. **Commit every file this run wrote or removed, and no other, and push**, with the message in a file: `chore(codify): <what was approved and declined>`.
3. **Open the pull request**: `gh pr create --draft --title "<the commit subject>" --body-file <file>`.
4. **Audit it.** Read `wiki/concepts/PR Merge Workflow.md` and run its `## Run the audit`. A pull request that only changes `.gaia/codify-declines/` is out of audit scope: it skips the checks before the first audit too. Give it its review now instead, by `.claude/skills/gaia/references/pr-review.md`. When that review stops, say why and end the run with the pull request open.
5. **Wait for the required checks.** Run `bash .gaia/scripts/pr-wait-merge.sh --pr <N> --until-green --attempts 90` in the background with a `timeout` of 3600000, and run it again when it ends with no verdict line. Run each `gh run watch` below the same way. When `gh pr checks <N>` lists no workflow run, read it again after a minute, and go on without CI only when it still lists none five minutes after the push.
   - `GREEN`: go on. Unless stderr says that GAIA's own CI jobs stood in for the required checks, when `gh pr checks <N> --required` lists no check but `GAIA-Audit`, or none at all, first wait with `gh run watch <run id>` for the workflow runs `gh pr checks <N>` lists, and treat a failed one as `CHECK_FAILED`. `gh pr checks` also exits non-zero when a check failed or is pending, or none is listed: here that does not end the run.
   - `TIMEOUT`: when stderr says that no required check is declared, first wait for the workflow runs as under `GREEN`. Otherwise go on.
   - `CHECK_FAILED`: read the check's log, say which and why, and end the run with the pull request open.
   - `STALE_CHECK`: do what that page's `## Post-merge verification before cleanup` says for it, then come back to this step.
   - `CONFLICTING`: repair it by steps 1 and 2 of that page's `### Conflict found mid-wait`, then come back to this step.
   - `MERGED`: go to step 8.
   - `CLOSED` or exit 2: print what stderr says and end the run.
6. **Ask to merge.** Where that page's **Approval before a merge** applies, do this only when `Fix these first` is offered or a leftover waits on the user's decision; otherwise go on to step 7. Use `AskUserQuestion`, header `Merge codify PR?`, question `Merge PR #<N> now, or leave it open for review?`:
   - `Merge`, first and marked `(Recommended)`.
   - `Leave open`. While a leftover waits on the user's decision (that page's `### 4. Merge`), this one is first and marked instead, and the question names each such leftover.
   - `Fix these first`, only when that page offers it. Its description, place and handling are the page's. After its new audit, go back to step 5.
7. **On `Merge`**, or when step 6 sent you here, run `gh pr merge <N> --squash --delete-branch --auto --match-head-commit <the full head sha>`, or the form **Approval before a merge** gives where it applies, then `bash .gaia/scripts/pr-wait-merge.sh --pr <N> --attempts 20`. On any answer but `MERGED`, do what that page's `## Post-merge verification before cleanup` says for it.
8. **After `MERGED`, clean up now**: read `.claude/skills/gaia/references/work-lifecycle.md` `## 8. Cleanup` and follow it.

A run that ends before the merge, `Leave open` included, reports the pull request's URL and the path of a worktree it leaves behind.

## Cost record (run end)

Every run ends here exactly once, however it ended. Opening the pull request is not an end. Apply `.claude/skills/gaia/references/cost-record.md` with `{{COMMAND}}` = `gaia-codify`.
