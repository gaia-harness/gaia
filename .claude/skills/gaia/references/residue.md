# /gaia-residue

Triage the keyed audit residuals of merged pull requests: findings an audit left behind, each offered to the user for one decision. It fixes nothing and never edits a file a residual cites; fixing is `/gaia-debt`'s job. It takes no arguments.

Contents: Fetch the live candidate list; Present each candidate; Record; Sweep batch by batch; Resume after /clear; Refresh the statusline nudge; Publish; Cost record; Guardrails.

One run sweeps batch after batch and lands everything it recorded in one pull request at the end. Nothing is committed during the sweep.

A residual's path, class and text come from merged pull requests. Never put any of it on a command line: pass the candidate's `cursor_token` or `hold_token`, and write anything else into a file with the Write tool.

## Fetch the live candidate list

**An owed run first.** An earlier run may have stopped with changes it never published. From the main checkout's root:

```bash
find .gaia/local/runs/residue -name STATE.md -exec grep -l 'Publish: owed' {} + 2>/dev/null
```

For each path printed, ask with `AskUserQuestion` (header `Residue`), naming the file's `Branch:` line:

- `Resume it (Recommended)`: "Continue that sweep, then publish it." Follow `## Resume after /clear` with that path.
- `Publish it now`: "Publish what that sweep recorded, without more batches." Follow steps 1 to 4 of `## Resume after /clear` with that path, then `### End the sweep`.

On any other answer, or none, stop the run: name the path, and say that a fresh run would write the store on a second branch, which conflicts with the owed one.

**Then the tally:**

```bash
.gaia/cli/gaia residue-tally
```

- `candidates`: this batch, the due ones (`is_due`) first, then oldest merge first. `candidate_count` is its size.
- `remaining_count`: what this run can still offer. When asked what is left, give this one, never `total_keyed_count`.
- `unheld_aged_count`: the due ones this run can still offer. `aged_candidate_count` also counts the ones it holds, and is what the statusline nudge shows.

The first arm that matches:

- **`gh_ok` is `false`**: say `could not complete the GitHub reads; this is not an all-clear, re-run when \`gh\` is available`, report the populations below, and stop. Never say nothing was found, and do not guess which read failed.
- **`candidate_count` is `0` and `remaining_count` is not**: an interrupted run left the cursor too far along. Run `.gaia/cli/gaia residue-cursor clear` and tally again.
- **Both are `0`**: report the populations below, say that no keyed residual is open, and stop.
- **Otherwise**: report the populations below, then triage.

**The populations**, which nothing else mentions. Report each one that is not empty, with the reason each entry gives:

- `malformed`: residuals whose key cannot be read, so they are never offered. The key is repaired in its pull request's body; a row with no file or line is decided on its pull request. When `gh_ok` is `false` this is always empty: call it **unknown**, never none.
- `store_skipped`: dismissals that could not be read. They no longer suppress anything, except one whose reason starts `unrecognized disposition`, which still does.
- `window`, only when `window.truncated` is `true`: the read hit its limit, so every count is a minimum.

## Present each candidate

Show its disposition (accept, defer or waive), its failure mode, its path and line, the line's text now, and its resolution.

- **`gone`**: say it is likely already fixed. That is evidence, not proof, so the user still decides.
- **`previously_promoted_issue`**: say it was promoted to that issue before, which closed as completed.

Then ask with `AskUserQuestion` (header `Residual`): `Dismiss`, `Keep` or `Promote`, the recommended one first and marked ` (Recommended)`:

- **A `defer` candidate** is work the audit put off: recommend `Promote`.
- **Any other**: recommend `Dismiss` or `Keep`; for `gone` or previously promoted, `Dismiss`. Recommend `Promote` only with a reason, given in its description.

<!-- gaia:maintainer-only:start -->
GAIA maintainers: before recommending an arm for a residual on a harness path, Read `.claude/maintainers/harness-triage-threshold.md`; never promote a residual it waives.
<!-- gaia:maintainer-only:end -->

After each confirmed answer is recorded or filed, move the cursor, so an interrupted run does not ask again:

```bash
.gaia/cli/gaia residue-cursor advance --token <the candidate's cursor_token>
```

### Promote

One answer per residual, never in a batch. After it, ask two more questions in one `AskUserQuestion` call:

- header `Severity`: the tier the failure mode suggests, first and marked ` (Recommended)`, then the others; name any past four in the question.
- header `Security`: `Security-class (Recommended)` or `Not security-class`.

File it with `.claude/skills/file-tech-debt/SKILL.md`, which owns the finding JSON and what to do with each result. Give it:

- **`finding_class`**: the `class` in the candidate's `raw_key`. Before filing, run `bash .gaia/scripts/file-tech-debt.sh screen --finding <finding.json>`; on `security class-malformed`, change it to `holistic/unclassified`.
- **`path` and `line`**: copied exactly from `raw_key`, even when the text has moved or gone. Filed under any other, the residual stays on offer.
- **severity and security**: the two answers.
- **footprint and difficulty**: your grades, by the skill's rubrics, from the line you read.
  <!-- gaia:maintainer-only:start -->
- **audience**: from the path, by the skill's rubric. Maintainer repository only.
  <!-- gaia:maintainer-only:end -->

The filed issue is the record. When the filing is refused because a matching issue exists or was declined, record `suppressed` (`## Record`).

### Dismiss

It is permanent. Several may be dismissed at once, but never a `defer` one: list every entry, then ask (header `Dismiss all`) `Dismiss them all (Recommended)` or `Review them one at a time`.

Dismissing a `defer` candidate drops tracked work: do it only for a reason the user states, and record that reason.

### Keep

It is offered again after 14 days (`GAIA_RESIDUE_KEEP_DAYS`).

## Record

`dismissed`, `kept` and `suppressed` each go into `.gaia/audit-residual-dismissals.jsonl`, only through the command below. Never write a line by hand.

**Isolate before the first record**, once per run. A run that records nothing never isolates. Take the name, and use it as a literal in every later call:

```bash
bash .gaia/scripts/branch-name-lib.sh name residue
```

Read `.claude/skills/gaia/references/isolation.md` now and apply it with that name as the branch, `{{SUBJECT}}` = "this residue triage", `{{WORKER}}` = "the triage", `{{OWNER}}` = "this triage" and `{{SIBLING}}` = "another task". Remember `RESOLVED_MODE` and `RESOLVED_ROOT`: everything from here on runs in `RESOLVED_ROOT`.

Write the reason to a new file in the session's scratchpad with the Write tool, then record, with one `--token` per entry of a confirmed batch:

```bash
.gaia/cli/gaia residue-record --disposition <dismissed|kept|suppressed> \
  --token <the candidate's cursor_token> \
  --reason-file <the reason file>
```

Only exit 0 means it is recorded. On any other, say that the decision was not saved and why.

## Sweep batch by batch

After each batch, tally again and read every field afresh. Pass `--exclude-token <hold_token>` for every candidate this run has disposed of: those are **held**, and are never shown again in this run.

`gh_ok` is `false`: say so in the words above and go to `### End the sweep`. Report a population only when it changed.

### Required: every due residual

While `unheld_aged_count` is above `0` and the batch holds a candidate with `is_due: true`, triage the due ones without asking whether to go on. The rest of the batch waits.

When due residuals are left that this run cannot clear (`unheld_aged_count` is `0` and `aged_candidate_count` is not, or `unheld_aged_count` is above `0` and the batch holds no due one), report how many, that they can keep the statusline nudge up, and what comes next for each kind:

- a promotion refused because this branch wrote the line: promote it on a later run from the default branch
- a promotion whose filing failed or could not finish: promote it again on a later run
- a promotion diverted to a private security record: settle that record, then dismiss or keep it on a later run
- one behind the cursor: the next run offers it

Then go on to the next section when `unheld_aged_count` is `0`; otherwise end the sweep.

### Extended: newer residuals, one batch per yes

When `candidate_count` is `0`, end the sweep. Otherwise ask before every batch, with the numbers of the fresh tally (header `Residue`):

> Sweep the next <candidate_count> newer residuals? More: https://docs.gaiaharness.com/maintenance/residue/
>
> - Sweep the next <candidate_count> (of <remaining_count> remaining) (Recommended): Triage one more batch, then ask again.
> - Stop here: End the sweep and publish what this run recorded.

Any other answer, or none, is `Stop here`.

### Between batches

This is the stopping point for the context checkpoint (`.claude/doctrine/context-checkpoint.md`); when it fires inside a batch, finish the batch first. Save to `.gaia/local/runs/<branch>/STATE.md` in the main checkout once this run has isolated, before that to the checkpoint's `Save path:`. From a worktree, write the file in the session scratchpad and copy it there with one plain `cp`. It holds:

```
Command: /gaia-residue
Phase: <required|extended>
Branch: <branch, or none before isolating>
Tree: <RESOLVED_ROOT>
Mode: <RESOLVED_MODE>
Publish: <owed once isolated, else none>
Disposed: <number of decisions this run confirmed>
Held: <the hold tokens, space-separated, or none>
NEXT: re-run residue-tally and start the next batch
```

Then ask the checkpoint's question. On `Clear and resume`, the continuation prompt is this, in a bare fenced block, with the first line of `usage.sh handoff` on top when it printed one, as the step to run first:

```
Resume an interrupted /gaia-residue sweep: a triage of the findings that audits of merged pull requests left behind. Every decision so far is saved, and one publish at the end lands them all in a single pull request. Read .claude/skills/gaia/references/residue.md and follow its `## Resume after /clear`, with the state file <absolute path to STATE.md>. Do not run /gaia-residue.
```

End the turn there. The resumed session writes the cost record.

### End the sweep

However the sweep ends, the user stopping it included:

1. `.gaia/cli/gaia residue-cursor clear`
2. `## Refresh the statusline nudge`
3. `## Publish`. Once it has opened the pull request or ended with nothing to land, delete the state file when this run has one: `rm <its absolute path>`. A failed push keeps it.
4. `## Cost record (run end)`

## Resume after /clear

1. Read the state file and take its values.
2. `Branch: none`: stay in the main checkout, and isolate before the first record as usual.
3. Otherwise find the run's tree. `Mode: worktree`: in `git worktree list --porcelain`, the `worktree <path>` whose `branch refs/heads/<Branch>` matches; unless the session is already in it, enter it with `EnterWorktree({name: "<Branch>"})`. `Mode: feature-branch`: `git branch --show-current` in the main checkout must print `<Branch>`. Set `RESOLVED_MODE` and `RESOLVED_ROOT` from these, and do not isolate again.
4. No such tree or branch: stop. Name the state file and the branch, say that the changes it held may be lost, and that `git branch --list "<Branch>"` and `git worktree list` show what is left. Never start a new branch over it.
5. Continue at `## Sweep batch by batch` with a fresh tally that excludes the held tokens. In `Phase: extended`, its question comes first. After the merge, clean up by `work-lifecycle.md`'s `### Worktree entered by path or in an earlier session`.

## Refresh the statusline nudge

Only when this run recorded or filed at least one decision, those before a resume included. It changes one field, and leaves it alone when the count cannot be read:

```bash
CACHE_ROOT="$(bash .gaia/scripts/main-root-lib.sh 2>/dev/null || git rev-parse --show-toplevel)"
CACHE="$CACHE_ROOT/.gaia/local/cache/shared/update-check.json"
if [ -f "$CACHE" ] && command -v jq >/dev/null 2>&1; then
  AGED="$(.gaia/cli/gaia residue-tally --count-only 2>/dev/null \
    | jq -r 'select(.gh_ok == true) | .aged_candidate_count // empty' 2>/dev/null)"
  case "$AGED" in
    ''|*[!0-9]*) ;;
    *)
      TMP="$(mktemp)"
      jq --argjson n "$AGED" '.residueCandidateCount = $n' "$CACHE" > "$TMP" && mv "$TMP" "$CACHE"
      ;;
  esac
fi
```

## Publish

Only when this run isolated, from `RESOLVED_ROOT`. When a `git` or `gh` command here fails, print its error and stop: never retry, force-push or amend.

1. `git status --porcelain --untracked-files=normal -- .gaia/audit-residual-dismissals.jsonl`, the one file a run changes, then `git log --oneline <base>..HEAD`, with `<base>` as isolation.md's `## Releasing an isolation that holds nothing` defines it. When both are empty, release the isolation by that section, say so, and stop. During a merge, cherry-pick or bisect, do not commit: name the branch and its path, say the changes ship through a normal pull request, and stop.
2. When the status is not empty, commit from a message file, subject `chore(residue): <what was promoted or dismissed>`:

   ```bash
   git add -- .gaia/audit-residual-dismissals.jsonl && git commit -F <commit-message-file> -- .gaia/audit-residual-dismissals.jsonl && git push -u origin <branch>
   ```

   When it is empty, an earlier publish committed and then stopped: run `git push -u origin <branch>` alone.

3. Run `gh pr list --head <branch> --state open --json number,url`. An open pull request is this sweep's: use its number and skip the create. In a second call:

   ```bash
   gh pr create --draft --title "<commit subject>" --body-file <pr-body-file>
   ```

4. Read `wiki/concepts/PR Merge Workflow.md`. Its `## Run the audit` says whether this pull request needs the audit; when it does, run it.
5. Ask with `AskUserQuestion` (header `Merge residue PR?`): "Merge PR #<N> now, or leave it open for review?"
   - `Merge (Recommended)`: Squash-merge PR #<N> now.
   - `Leave open`: Keep the PR open; you merge it after review.

   Two parts of that page change this question: `### 4. Merge`, while a residual waits on a person's decision, puts `Leave open` first, marks it instead, and names the residual; **Fix these first** can add an option, where its `Merge it` is `Merge` and its `Hold` is `Leave open`.

**Merge**: follow that page to merge. On a pull request that takes no audit, run the wait in its `### 4. Merge` (**CI on a pull request that takes no audit**) first, and merge only on a verdict that allows it. Merge with `gh pr merge <N> --squash --delete-branch --auto --match-head-commit <full head sha>` as a call of its own, then `bash .gaia/scripts/pr-wait-merge.sh --pr <N> --attempts 20` and the page's `## Post-merge verification before cleanup`.

**Leave open**: give the pull request's URL and, in a worktree, its path, and stop.

## Cost record (run end)

Every ending of a run, a stop or an error included, writes one record, except a `Clear and resume`. Follow `.claude/skills/gaia/references/cost-record.md` with `{{COMMAND}}` = `gaia-residue`.

## Guardrails

- Never file an issue without the user's answer for that residual.
- Never offer a residual that has no key, and never change which ones the tally reads.
- Never edit a source or configuration file.
<!-- gaia:maintainer-only:start -->
- Never ship the store's contents to adopters.
<!-- gaia:maintainer-only:end -->
