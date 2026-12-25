---
type: concept
status: active
created: 2026-10-01
updated: 2026-12-23
tags: [concept, claude, workflow, doctrine]
---

# Workflow Doctrine

How a GAIA session works is in two files. `.claude/rules/context-discipline.md` loads in every session. `.claude/doctrine/execution.md` holds roles, git ownership, the run folder and resuming, and a hook injects it once the session is on a working branch or in a linked worktree. A session that is still discussing does not get it, because rules about executing push toward action.

This page holds what those two point to: which model to dispatch, how research binds to its cost, and what to do when an agent returns nothing.

## Model table

Pick the model that fits the task: the reasoning it needs, and how closely the work must keep to the brief. A top model reads wider and reaches past the brief, which a review wants and a written plan does not. A narrow model needs a brief that already carries the judgment. Compare cost only between models that fit equally.

| Task class | Model | When it fits |
| --- | --- | --- |
| extraction, classification, inventory | Haiku | A written rule decides each item and the result can be checked, such as a JSON array with a known count. Reading and sorting only, no edits. |
| lookup, scaffold, mechanical | Haiku | A template, a rule id or a written convention fixes the answer, such as scaffolding from a pattern or a fix for one lint rule. |
| judgment sweep | Sonnet | Wide reads where each item needs a call, such as research, refutation or verification, with a small result. |
| scoped implementation | Sonnet | A bounded change with a written plan and a verifier behind it. |
| review and adversarial check | Opus | Finding what a change got wrong. |
| synthesis | Opus (Fable when the session is on it or the user picks it) | Wording, positioning, architecture and design, where one weak choice spreads into everything after it. |

Haiku costs a twentieth of Sonnet for prompts up to 100k tokens and five times its own rate above that. Sonnet costs half of Opus. Rates: `.gaia/scripts/token-rates.json`.

**Never set an effort level** on an agent or a dispatch: no `effort:` in agent frontmatter, no `effort` parameter on the `Agent` tool. Effort is the user's choice, and every subagent runs at the session's level (`CLAUDE_CODE_EFFORT_LEVEL`, when set, overrides it). The one exception is the level `high` that `/code-review` gets in the audit and in the self-review before it ([[PR Merge Workflow#Before the first audit: verify your own work]]): it sets the depth of the review.

The main thread dispatches every subagent. An agent does not dispatch another one, although Claude Code allows it.

### Pin sites

These places name a model outside the table. When the table changes, change them with it, and add a new one here.

- Agents, in the frontmatter `model:`: `.claude/agents/*.md`. No skill pins a model ([[Deliberate Configuration Asymmetries]]).
- Playbooks that dispatch: `.claude/skills/gaia/references/cleanse.md`, `.claude/skills/gaia/references/fitness.md`, `.claude/skills/gaia/references/worthiness-step.md`, `.claude/skills/gaia/references/wiki.md`, `.claude/skills/gaia/references/wiki/*.md`, `.claude/skills/update-deps/SKILL.md` and `.claude/skills/update-gaia/references/conflict-flow.md`.
- Wiki pages that repeat a pin: `wiki/concepts/Wiki Sync.md`, `wiki/concepts/Wiki Consolidate.md`.
<!-- gaia:maintainer-only:start -->
- The audit driver's children: the `model:` of each stage under `.gaia/cli/src/audit/` (`review.ts`, `judge.ts`, `judge-minors.ts`, `direction-check.ts`, `preexisting-check.ts`, `prose-check.ts`, `brief.ts`, `fix-fixer.ts`).

`.gaia/tests/hooks/workflow-doctrine-sources.bats` fails when a file that pins a model has no entry here.
<!-- gaia:maintainer-only:end -->

## Research attribution

A session's cost counts toward a research topic in one of two ways:

- a file written with the Write tool to the main checkout's absolute path `.notebook/research/<date>-<topic>/...`. A path relative to a worktree, or through its `.notebook` symlink, does not count.
- for research done with Edit or Bash: `bash .gaia/scripts/usage.sh declare research:<date>-<topic>`

The name is the whole folder name, with its date. Both move only cost that is not yet tied to a branch or an issue. On a working branch or in a linked worktree, link the branch instead: `bash .gaia/scripts/usage.sh link branch:<branch> research:<date>-<topic>`. More: [[Usage Ledger]].

## No-op guard against silent subagents

An agent can return nothing, or an echo of a reminder, without doing the work. That is not "it found nothing". `.claude/rules/subagent-dispatch.md` says how to give the agent a file and check it. An empty array is a real answer when you passed no count; a missing or cut-off file never is.

### The terminal action

After a first no-op, clear the path and dispatch the agent once more, with a prompt whose first instruction is to Read the concrete target. For a **second** no-op in a row, this section owns the general rule: **inline fallback wherever the caller may legitimately do the work itself**. Do the work, use the result as if the agent had returned it, and record it as degraded, not as clean or empty.

Three places end differently on purpose:

- The worthiness step (`.claude/skills/gaia/references/worthiness-step.md`) halts: its caller wrote the code under judgment, and an absent verdict is not a keep.
- The PR review (`.claude/skills/gaia/references/pr-review.md`) records the review as not run and stops `needs-human`: the main thread has seen the audit's findings, so its own review would not be independent.
- The security-test writer of `gaia audit run` has no fallback, because the author of the code never writes its security tests. The summary comment lists the test as one that could not be written.

## What the hooks inject

Each hook's header owns the details.

- `.claude/hooks/workflow-doctrine-inject.sh` injects `execution.md` at session start, after EnterWorktree, and after a Bash call that checks out a branch, and the run's `STATE.md` after a compaction. It looks at the session's own tree, so `git -C <path>` into another tree, or `git worktree add` followed by `cd`, does not inject it.
- `.claude/hooks/context-checkpoint-inject.sh` injects `.claude/doctrine/context-checkpoint.md` once per context band, from red upward.
- `.claude/hooks/rate-limit-checkpoint-inject.sh` points at `.claude/doctrine/rate-limit-checkpoint.md` once per usage band and window, before a dispatch. It never blocks the dispatch.

Both checkpoint hooks read what the statusline writes. They stay silent in subagents and without a fresh reading.
<!-- gaia:maintainer-only:start -->

## Measurements

The hooks aim at a p50 of 50 ms on every path. Measure with `workflow-doctrine-timing.sh`, `context-checkpoint-timing.sh` and `rate-limit-checkpoint-timing.sh` in `.gaia/tests/hooks/`, on a quiet machine, and read each row beside the no-op baseline the script prints. Two paths are over it: the context checkpoint when it fires (50 to 52 ms) and every rate-limit path that has a reading (about 90 to 100 ms).
<!-- gaia:maintainer-only:end -->

## See also

- [[Usage Ledger]]
- [[Quality Gate]]
