# /gaia-cleanse

Clean memory and the files every session loads (CLAUDE.md files, rules): text the wiki already holds, text that contradicts it, stale entries, and files over their budget. Two subagents do the work: Stage 1 writes a report, Stage 2 applies it. This conversation asks the questions, commits and publishes. Do not do a stage's work here.

No action edits a committed instruction file (a CLAUDE.md file, rule, skill, command or agent) because it conflicts with something: that is only reported.

Dispatch every subagent below as `general-purpose` on model `sonnet`, with the prompt given and its `<...>` filled in. Relay its final summary word for word. Do not redo its work or paste the report.

## Choose the path

- **`--apply`**: `## Re-apply a report`.
- **`--cross-file`**: `## Cross-file run`, then `## After Stage 1`.
- **Otherwise**: dispatch Stage 1, then `## After Stage 1`. Any argument text is the scope hint.

**Stage 1** (description `Knowledge audit (research)`):

> You are Stage 1 of a knowledge audit. You only write a report: change no file outside `.gaia/local/cleanse/`. Read `.claude/skills/gaia/references/cleanse/research.md` in full and follow it. Scope hint: <the hint word for word, or none>.

## Cross-file run

1. Read `.claude/skills/gaia/references/cleanse/cross-file.md` and follow its `## Run the candidates` and `## Shard and dispatch`.
2. Dispatch the assembler with every verdict file that came back REAL.

**Judge**, one per shard (description `Cross-file judge <n>`):

> You are a cross-file duplication judge. Read the `### Judge brief` and `## Exceptions` sections of `.claude/skills/gaia/references/cleanse/cross-file.md` and follow them over the shard file. Write your verdicts to the output file, which is JSON: an array with one entry per cluster. Change nothing else. Reply with one line of verdict counts.
>
> Shard file: <path>. Clusters in it: <n>. Output file (JSON): <path>.

**Assembler** (description `Knowledge audit (cross-file assemble)`):

> You are Stage 1 of a knowledge audit, in its cross-file form. You only write a report: change no file outside `.gaia/local/cleanse/`. Read `.claude/skills/gaia/references/cleanse/cross-file.md` and follow its `## Assemble`. Never judge a cluster yourself, and propose no edit the verdicts do not name.
>
> Candidates file: <path>. Verdict files: <paths, or none>. Shards: <n>. Scope hint: <the hint word for word, or none>.

## After Stage 1

1. **No report path came back**: show the error and end the run.
2. **0 actions, and not a cross-file run**: run `bash .gaia/scripts/knowledge-inventory.sh verify <report path>`, with `--scope-hint "<hint>"` when there was one.
   - Exit 0: say the audit was clean, and dispatch Stage 2 with `Owner-approved files: none`. Ask nothing.
   - Any other exit: relay each `refuse:` line, or the error, and go to step 4.
3. **1 action or more**: Read `.claude/skills/gaia/references/cleanse/verification-round.md` and run that round.
4. **Ask.** Summarize the report's findings, then use `AskUserQuestion`: header `Apply audit?`, question "Stage 1 found <N> actions. Apply them?"
   - `Apply (Recommended)`: "Execute the report on its own branch, file any out-of-scope problem as a tech-debt issue, then commit, open a PR, and merge it."
   - `Discuss / refine`: "Talk it through; I edit the report in place, then re-ask."
   - `Decline`: "Delete the report; nothing is applied, filed, or published."

**Apply**: ask the owner question, isolate, dispatch Stage 2, publish. **Discuss / refine**: edit the report in place, keep its `status: draft`, then ask again. **Decline**: `rm` the report and end the run.

### The owner question

The files an unchecked action marks `owner: adopter` are the project's own. On a retry, actions marked `[~]` or `[!]` count as unchecked. A promote's wiki page is one of them, also when it does not exist yet. Ask which of them may be edited: one `AskUserQuestion` call, `multiSelect: true`, header `Edit file?`, question "Which of your own files may the audit edit?", one option per file (label its repo-relative path, description the ids of the actions that edit it). No option is recommended. Past four files add questions to the call; past sixteen, another call. Stage 2 skips the actions of a file that was not picked.

With no such file, do not ask. With nobody to answer, nothing is approved.

### Isolate before Stage 2

Only for a report with at least one action. Take the name, and use it as a literal in every later call:

```bash
bash .gaia/scripts/branch-name-lib.sh name cleanse
```

Then Read `.claude/skills/gaia/references/isolation.md` and apply it with that name as the branch, `{{SUBJECT}}` = "this cleanse", `{{WORKER}}` = "the cleanse", `{{OWNER}}` = "this cleanse" and `{{SIBLING}}` = "another task". Remember `RESOLVED_MODE` and `RESOLVED_ROOT`: everything from here on runs in `RESOLVED_ROOT`.

### Stage 2

Description `Knowledge audit (apply)`:

> You are Stage 2 of a knowledge audit. Carry out the report's unchecked actions as written: do not judge them, widen them, merge them or split them. When anything is unclear, skip the action and say so. Read `.claude/skills/gaia/references/cleanse/apply.md` in full and follow it. Never run `git add` or `git commit`: the main conversation commits.
>
> Owner-approved files: <the picked files, or none>

When it returns, Read `.claude/skills/gaia/references/cleanse/publish.md` and follow it.

## Re-apply a report

`--apply` retries the newest report that is not fully applied, with no new research and without the Apply question. Run `bash .gaia/scripts/knowledge-inventory.sh relocate-reports`, then find it: the newest `.gaia/local/cleanse/KNOWLEDGE-*.md` in the main checkout whose `status:` is `draft`, `applied-partial` or `scoped-partial`. When there is none, print `no fresh report, run /gaia-cleanse first` and end the run, with no Stage 2.

1. When the report has an action and no `audit_hardened: true`, Read `.claude/skills/gaia/references/cleanse/verification-round.md` and run that round without its question.
2. Ask the owner question again. An earlier answer never counts.
3. Isolate, dispatch Stage 2 and publish, as above.

Every ending of a run, an error or a stop included, does the two sections below, in this order.

## Closing pass: research reap

Run `bash .gaia/scripts/notebook/research-reaper.sh list`. On a non-zero exit, print its stderr and go on to the cost record. It never changes how the run ended.

- `citation_query.answered` is false: first say that the citation check could not run, and its `reason`.
- Print each `reported` list that is not empty, one line each.
- `eligible` is not empty: ask once with `AskUserQuestion`, header `Reap folders`, naming each slug and its verdict. Options: `Reap all`, `Snooze all`, `Keep for now`, with the one that `recommended` names first and marked ` (Recommended)`. A typed answer may decide per folder. Then run `bash .gaia/scripts/notebook/research-reaper.sh apply` with one `--reap <slug>` or `--snooze <slug>` for each; skip the call when all are kept. On exit 7 or 8, print its stderr and go on.
- Nobody can answer: print how many are eligible, and ask nothing.

## Cost record (run end)

Follow `.claude/skills/gaia/references/cost-record.md` with `{{COMMAND}}` = `gaia-cleanse`.
