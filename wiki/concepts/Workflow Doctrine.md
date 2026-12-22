---
type: concept
status: active
created: 2026-10-01
updated: 2026-12-18
tags: [concept, claude, workflow, doctrine]
---

# Workflow Doctrine

The workflow doctrine is one set of working rules for GAIA sessions, split into two halves by the moment each applies. [`.claude/rules/context-discipline.md`](../../.claude/rules/context-discipline.md) is the always-loaded half. [`.claude/doctrine/execution.md`](../../.claude/doctrine/execution.md) is the execution half: it is never auto-loaded, and a hook injects it verbatim the moment a session is on a working branch or in a linked worktree. This page holds the reasoning and the depth behind both.

The halves are split because guidance about executing biases a session toward action. In a discussion that bias is the reactivity failure the project CLAUDE.md names under "Before responding": a stimulus becomes a response before the stimulus is characterized. So a discussion session carries only context discipline, and execution doctrine arrives only when a branch exists, which is the signal that the work has moved from deciding to doing.

## Roles

The doctrine names four roles because each failure it guards against has a different owner. Read-only advisors investigate and write plan JSON, so wide reading never lands in the thread that has to decide. The main thread decides, because decisions need the whole picture and the user. Executors edit files and nothing else: a sub-agent that stages or commits works from a partial view, and several executors share one working tree, so one stray state-changing git command silently discards a sibling's edits. A verifier checks executor output against the plan JSON before the gate, so the gate runs once on work already known to match intent, not as a repair loop.

The main thread alone owns git that changes state, and runs the Quality Gate once per commit. Running it per executor multiplies a slow gate by the number of dispatches and checks half-built states nobody will commit. The operative wording lives in [`.claude/doctrine/execution.md`](../../.claude/doctrine/execution.md). When a running command defines its own contract, such as a debt fix's inline flow (a budget batch runs one gate over its combined diff before its per-part commits), that contract governs where it differs from the doctrine.

No dispatched agent is exempt from the executor and advisor limits. The pre-merge audit is `gaia audit run` ([[Audit Driver]]), whose review and fix stages run in its own child sessions, not in an agent the main thread dispatches.

## Inline floor

Delegation has a fixed cost: a brief to write, a result to read back, and a context the sub-agent does not share. Small work, tightly iterative edit-run-fix work, and anything that needs the user stay on the main thread because the cost exceeds the gain. A platform limit makes this a floor, not a preference: a sub-agent cannot prompt the user, so a task that needs a question answered cannot be pushed down. Nesting is not such a limit: Claude Code lets a sub-agent spawn its own, three levels below the main conversation by default, set by `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`. GAIA keeps delegation depth-1 by choice, so the main thread dispatches every sub-agent and sees every artifact it decides on.

## Model table

Models are ranked by fit to the task class. Fit has two halves: the reasoning depth the task needs, and how tightly the work must keep to the brief. Model and effort set both together: a top model, or any model at its highest effort, reads wider and reaches past the brief, which a review wants and a written plan does not. Narrow focus helps only when the brief carries the judgment; with a loose brief it turns into literal-minded shortcuts. Cost decides only between models that fit equally.

| Task class | Model | Why it fits | Cost note |
| --- | --- | --- | --- |
| extraction, classification, inventory | Haiku | Each item is decided by a written rule and the result is checkable: a JSON array verified with a count, or a fixed template. Narrow focus keeps it on the brief. At a `low` session effort it can stop early in a long agent prompt. Not for code changes. | A twentieth of Sonnet's input and output rates and a tenth of its cache-read rate, for prompts up to 100k tokens. A prompt over 100k tokens pays five times those rates. |
| judgment sweep | Sonnet | Wide reads where each item needs a call, such as research, refutation, or verification reads, returning a small result. The brief carries the judgment, and narrow focus keeps each call inside it. | Half of Opus's rate on every tier, cache reads included. |
| scoped implementation | Sonnet | A bounded change with a written plan and a verifier behind it. The plan carries the judgment, and Sonnet stays inside the brief. At a `max` session effort it reaches for extra review, extra sub-agents, and out-of-scope edits. | Half of Opus's rate on every tier, cache reads included. |
| review and adversarial check | Opus | Finding what a change got wrong needs sustained judgment and the wider view. The audit driver's review, judge, direction-check and prose-check children are this class. | Top-model rates. A missed defect costs more than the rate difference. |
| synthesis | Opus (Fable when the session is on it or the user picks it) | Wording, positioning, architecture, and design decisions where one weak choice propagates into everything after it. | Top-model rates; Fable's input and output rates are two and a half times Opus's. Fit selects it. |
| lookup, scaffold, mechanical | Haiku | The answer is fixed by a template, a rule id, or a written convention: scaffolding from a pattern, a fix keyed to a lint or accessibility rule id, a rule-based check. Reasoning depth adds nothing the template does not already carry. | Fit selects it and the lower price follows. A pin is a ceiling: an inline skill's pin holds for the rest of the turn it loads in, so a skill that triggers in the middle of general implementation work is not this class. |

GAIA pins no effort on any agent or dispatch, with one exception. Every subagent, named, general-purpose or fork, runs at the session's effort level, the same as work the main thread does inline: no agent frontmatter carries `effort:`, and no dispatch passes the `Agent` tool's `effort` parameter. Effort is the user's lever: a low or high session is that way by choice, and a level GAIA chose would raise or lower spend behind the user's back. `CLAUDE_CODE_EFFORT_LEVEL`, when set, overrides the session level machine-wide. The one exception is the review level `high` that `/code-review` always receives: in the audit's code review, which runs it as a separate headless session, and in the pre-audit self-review ([[PR Merge Workflow#Before the first audit: verify your own work]]). That level is review depth, not session effort; the child session's own effort stays unpinned.

The cost ratios come from the published price card, not from measurement. `.gaia/scripts/token-rates.json` carries the same rates for GAIA's cost readouts, with Haiku at its short-prompt rate, so a Haiku cost readout is a lower bound.

Among the doctrine sources (the rule, `.claude/doctrine/execution.md`, and this page), the table is the only text edited when a model ships. A pin site is any other place that names a model for a skill, an agent, or one dispatch. Each follows the table and is re-checked against it in the same change.
<!-- gaia:maintainer-only:start -->
`.gaia/tests/hooks/workflow-doctrine-sources.bats` fails when a file that pins a model matches no entry below.
<!-- gaia:maintainer-only:end -->

### Pin sites

- Frontmatter `model:` in skills and agents: `.claude/skills/*/SKILL.md`, `apps/web/.claude/skills/*/SKILL.md`, `.claude/agents/*.md`. A skill pins only for the lookup, scaffold, mechanical row; [[Deliberate Configuration Asymmetries]] records which skills pin and why.
- Dispatch pins in playbooks: `.claude/skills/gaia/references/cleanse.md`, `.claude/skills/gaia/references/fitness.md`, `.claude/skills/gaia/references/worthiness-step.md` (the test fixer), `.claude/skills/gaia/references/wiki.md` and its stage files `.claude/skills/gaia/references/wiki/*.md`, the update-deps wave and override-audit agents in `.claude/skills/update-deps/SKILL.md`, and the bump agents in `.claude/skills/update-gaia/references/conflict-flow.md`.
<!-- gaia:maintainer-only:start -->
- The audit driver's child pins: the `model:` of each stage's child spec under `.gaia/cli/src/audit/` (`review.ts`, `judge.ts`, `judge-minors.ts`, `direction-check.ts` and `prose-check.ts` on the review and adversarial check row; `brief.ts` and `fix-fixer.ts` on Sonnet).
<!-- gaia:maintainer-only:end -->
- Descriptive wiki pages that restate a pin: `wiki/concepts/Wiki Sync.md`, `wiki/concepts/Wiki Consolidate.md`, `wiki/decisions/Deliberate Configuration Asymmetries.md`.

## Run folder and checkpoint

Each branch gets one folder under `.gaia/local/runs/<key>/`, with the `branch:` prefix of the usage key dropped. One folder per key keeps two branches from clobbering each other's state, and the key is derived from the branch, so a returning session finds its own folder without being told where it is.

`STATE.md` is small and rewritten in place because append-only state files grew past any context window: a checkpoint that has to be read to be trusted must stay cheap to read. It records what is known, what each dispatch was expected to return, and one next step. Each dispatch writes one JSON artifact with its expected count recorded in `STATE.md`, so a missing or truncated artifact is detectable by counting rather than by guessing. `log.md` is append-only and never read on resume: it is a trace for a human, and loading it would reintroduce the growth the checkpoint exists to avoid. The operative layout is in [`.claude/doctrine/execution.md`](../../.claude/doctrine/execution.md), and the registry entry for the folder is in `.gaia/state-registry.json`.

## Resume

A resumed session reads `STATE.md` and the artifact listing and nothing else. The checkpoint says where the run stands, and the listing says which dispatches finished, so the two together answer "what next" without replaying the history that produced them. Reading more than that spends the context the run folder was built to protect. The steps are in [`.claude/doctrine/execution.md`](../../.claude/doctrine/execution.md).

## Context checkpoint

Claude cannot see its own context reading, so a long session has no way to notice it is running heavy. A PostToolUse hook reads the per-session reading the statusline writes and, once per band from red upward, injects [`.claude/doctrine/context-checkpoint.md`](../../.claude/doctrine/context-checkpoint.md) with the session id and the resolved save path above it. That file owns the rule: what each band means, where to save, what to ask, and what to recommend. This page does not restate it.

The hook stays silent for sub-agents and when there is no fresh reading. The bands come from `.gaia/scripts/context-checkpoint-lib.sh`, the same source the statusline reads, so the two never disagree. Marks live per session: a session resumed after `/clear` starts unmarked and is checked afresh, while compaction keeps its marks.

## Rate-limit checkpoint

A session cannot see how much of the account's usage windows it has spent. A PreToolUse hook on the dispatch tools (`Agent`, `Task`, `Workflow`) reads the dispatching session's own rate-limit reading and, once per band per window, injects it with a pointer to [`.claude/doctrine/rate-limit-checkpoint.md`](../../.claude/doctrine/rate-limit-checkpoint.md). It runs in main sessions only and never blocks: the dispatch that triggered it proceeds, and the reading governs the dispatches after it.

The reading comes from `.gaia/scripts/rate-limits-lib.sh`, the same source the statusline draws its usage segments from; [[Claude Integration]] describes where the statusline gets its figures. The doctrine file owns the policy: what to ask, what to recommend, and what to do with no human present. This page does not restate it.

## Concurrency limits

Every worktree shares one `.gaia/local`, which resolves into the main checkout. That is why run folders are keyed by branch and never shared between keys, and why research binding works through a Write made to the main checkout's absolute path and not through a path relative to the worktree.

The injection hook decides from the session's own tree. Two spellings therefore do not inject the doctrine: `git -C <path>` aimed at another tree, and `git worktree add` followed by `cd`. Entering a worktree through EnterWorktree does inject it, because that tool reports the tree the session now works in. A `git worktree add` that creates a tree under `.claude/worktrees/` is caught on the add itself and steered into `EnterWorktree`, a separate injection described in `.claude/skills/gaia/references/work-lifecycle.md` under `## The git worktree add backstop`.

## Initiative linking

A branch's spend is tied to the initiative it serves with `bash .gaia/scripts/usage.sh link branch:<normalized> research:<date>-<topic>`, or with `issue:<n>` when an issue is the anchor. The link is made once per branch. Issue edges the branch name already derives need no link: `debt/<n>` and the `<type>/<n>-` forms, `<type>` being a type the shipped `.gaia/conventional-commits.json` lists; a type added there derives no edge. The key line the hook injects carries the concrete command for the current key. See [[Usage Ledger]].

## Research attribution

A research Write binds to its initiative only when it is made with the Write tool to the main checkout's absolute `.notebook/research/<date>-<topic>/...` path (see [[Notebook]]). A worktree-relative path or a symlinked path does not bind. Research done with Edit or Bash binds with `bash .gaia/scripts/usage.sh declare research:<date>-<topic>`. A binding re-keys only `session:` spend, so spend already attributed to a branch or an issue stays where it is. The research ref is the full folder name, date included.

## Injection hook

`.claude/hooks/workflow-doctrine-inject.sh` injects the execution doctrine through `hookSpecificOutput.additionalContext`. It fires at SessionStart for all four sources (`startup`, `resume`, `clear`, `compact`), after EnterWorktree, and after a Bash call that runs `git checkout`, `git switch`, or `gh pr checkout`. For Bash the command only decides whether to look; the decision is the branch checked out afterwards, in the session's own tree. The hook registrations are described in [[Claude Hooks]].

A per-session marker holds the last injected key. `startup` and PostToolUse skip when the key is unchanged, `compact` and `clear` re-inject because the context they follow is gone, and a new key injects. A resumed session always re-injects, because the platform replays injected text but does not guarantee a resumed session still holds it. The hook fails open: any error or a CI environment produces no output and exit 0, and so does a missing or oversized doctrine file, except on `compact`, which still gets its `STATE.md`. The key line is omitted, never rewritten, when a branch name falls outside the ledger's ref grammar. Without jq only SessionStart injects and no marker is kept.

On `compact` the hook also re-injects the run's `STATE.md`, the resume point the pre-wait checkpoint writes ([[PR Merge Workflow#Run it]]), after the doctrine and cut to fit Claude Code's 10,000-character `additionalContext` cap; a cut file ends with a line naming its full path. A default-branch session in the main checkout, which gets no doctrine, gets its `session-<session id>` `STATE.md` alone. `.claude/hooks/lib/run-state-inject.sh` owns which file is read. It needs jq.

What the platform documents, as current behavior: `startup`, `resume`, `clear`, and `compact` are all SessionStart sources, and compaction fires SessionStart. PostToolUse `additionalContext` is documented generally, but the documentation does not state it for Bash or EnterWorktree specifically, so the mid-session triggers are best-effort and the SessionStart triggers are the guaranteed path. Injected text is saved in the transcript and replayed on resume; whether a resumed session keeps its `session_id` is not documented, which is why resume always re-injects.

## No-op guard against silent subagents

A dispatched agent can return a harness-reminder echo, or nothing, instead of doing the work, and an absent report reads as "it found nothing". `.gaia/scripts/audit-noop-detect.sh --shape agent-report-file` classifies the agent's output file without loading any finding into the caller's context: the dispatcher pre-clears the path (`rm -f`), the agent writes its result there, and the file is real when it exists, parses, and its report array resolves (the top-level value, or the value at `--report-key <key>`). A caller that knows its denominator passes `--expect-count <n>` or `--min-count <n>` (mutually exclusive), because a truncated write parses fine. An empty array with no count is real: "the agent wrote an empty answer" is a result, "the agent wrote nothing" is not. The script's header owns the exit codes.

### The terminal action

On a no-op the caller re-clears the path and re-dispatches that agent exactly once, with a retry prefix that makes a Read of the concrete target its first action. What follows a **second** consecutive no-op is the terminal action, and this section owns the general rule: **inline fallback wherever the caller may legitimately do the work itself**, applying the recovered result exactly as if the agent had returned it and recording the unit as degraded rather than clean or empty. A surface states its own preamble only where it is site-specific (what to restore or snapshot before the one retry).

These surfaces depart from that ending, on purpose:

- The worthiness step (`.claude/skills/gaia/references/worthiness-step.md`) halts: its caller wrote the code under judgment, and an absent verdict is not a keep.
- The audit driver's security-test writer (`gaia audit run`) has no inline fallback, because a security test is never written by the code's own author: a writer that leaves no report is recorded as a security test that could not be written, among the summary comment's tests needing attention.
- The PR review dispatch (`.claude/skills/gaia/references/pr-review.md`) records the review not run and stops `needs-human`: a review written by the main thread would be anchored on the audit ledger.

A surface not named here takes the inline ending.

<!-- gaia:maintainer-only:start -->

## Measurements

Re-measured with `bash .gaia/tests/hooks/workflow-doctrine-timing.sh`.

| Metric | Value | Budget |
| --- | --- | --- |
| p50 SessionStart, default branch | 31.6 ms | 50 ms |
| p50 SessionStart, working branch | 40.2 ms | 50 ms |
| p50 PostToolUse Bash, non-arming | 25.1 ms | 50 ms |
| p50 PostToolUse Bash, arming | 46.9 ms | 50 ms |
| Per-session hook cost estimate | 843.4 ms | none |

The per-session estimate uses the median session's 32 Bash calls and 0 compactions. The timing rows and the estimate keep their earlier quieter-machine values, because a re-run at a 1-minute load above 13 inflated every path and would have recorded a load artifact as a budget miss.

The context checkpoint hook runs after every tool call of every main session, so each exit path of its ladder carries the 50 ms budget. Re-measured with `bash .gaia/tests/hooks/context-checkpoint-timing.sh`, through the registered command string with its rooting step included. The paths are interleaved in blocks next to a no-op baseline so they share the machine's load; read each row beside the baseline.

| Path | p50 | Budget |
| --- | --- | --- |
| Sub-agent payload | 17.2 ms | 50 ms |
| Below red, no marker | 34.2 ms | 50 ms |
| Skull already marked | 18.0 ms | 50 ms |
| Red marked, below fire | 33.7 ms | 50 ms |
| Firing | 52.3 ms (50.0 ms paired, below) | 50 ms |
| 200 KB tool result, below red | 39.8 ms | 50 ms |
| No-op baseline (`/bin/sh -c true`) | 4.3 ms | none |

The figures come from the quietest of several runs on a shared machine, whose 1-minute load stayed above 10 throughout.

Because the firing path's absolute figure tracks machine load, its budget was judged by a paired relative measurement instead. The firing path and the doctrine hook's arming path were each run through their registered commands under bash 3.2 from one fixture, alternating run by run with the order flipped every pair, 200 runs each, at a 1-minute load of 14.6 to 14.8. Doctrine arming read a p50 of 55.3 ms and checkpoint firing 59.0 ms, a ratio of 1.0669. Scaled against the doctrine arming row above (46.9 ms), the firing path reads 50.0 ms (50.04 before rounding). To re-check it, repeat the pairing on any machine and scale the ratio by that row; an idle-machine run of the checkpoint timing tool supersedes it.

The rate-limit checkpoint hook runs before every `Agent`, `Task` and `Workflow` dispatch of every session. The figures below are recorded, not a pass or fail gate. Measured with `bash .gaia/tests/hooks/rate-limit-checkpoint-timing.sh --runs 30`, through the registered command string with its rooting step included, interleaved in blocks next to the same no-op baseline, under bash 3.2, at a 1-minute load of 14.8 at the start and 11.9 at the end (other sessions were running, which inflates every row, so compare the rows with the baseline row, not with a budget).

| Path | p50 | p90 |
| --- | --- | --- |
| Sub-agent payload | 16.8 ms | 18.4 ms |
| No reading for the session | 23.1 ms | 24.1 ms |
| Below the warning band | 89.3 ms | 96.3 ms |
| Band already marked | 88.9 ms | 96.9 ms |
| Firing | 96.4 ms | 101.6 ms |
| The tier read (7-day figure at or above the warning band) | 97.6 ms | 157.9 ms |
| No-op baseline (`/bin/sh -c true`) | 4.3 ms | 4.6 ms |

The no-reading path concludes "absent" from the dispatching session's own file through `gaia_resolve_main_root_fast` (`.gaia/scripts/rate-limit-main-root-probe-lib.sh`) without a git process and exits before any jq runs and before the other libraries are sourced. The paths with a reading run the full `gaia_resolve_main_root` and pay its git calls. A dispatch runs at most two jq processes: the report and, only when the own 7-day figure is at or above the warning band, the tier read.
<!-- gaia:maintainer-only:end -->

## See also

- [[Usage Ledger]]: the keys, links, and attribution the run folder and research rules rely on.
- [[Claude Hooks]]: how the injection hook is registered.
- [[Quality Gate]]: the gate the main thread runs once per commit.