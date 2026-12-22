---
type: decision
status: active
priority: 2
date: 2026-07-20
created: 2026-07-20
updated: 2026-12-23
tags: [decision, claude, configuration]
---

# Decision: Deliberate Configuration Asymmetries

Some of the configuration GAIA ships is deliberately asymmetric: one item in a
set is treated differently from its siblings, on purpose. This page records
those choices and the reasoning behind each, so a project built on GAIA can
keep them, or change them knowingly.

**Absence of a recorded rationale is not evidence that no rationale exists.**
An asymmetry that looks like drift is not automatically drift. Before
"correcting" one of the items below to match its siblings, establish what the
asymmetry protects and what removing it would cost. That question is answered
by reading what the differing thing actually does, not by reading history for
evidence of intent.

## `.claude/hooks/**` is excluded from the Edit allow-list

The `permissions.allow` list in GAIA's `.claude/settings.json` grants `Edit()`
on some of the `.claude/` directories that hold instruction prose (see that
file for the list). It grants nothing on `.claude/hooks/`, so editing a hook script
prompts for confirmation.

Instruction prose *guides* the agent. `.claude/hooks/` holds executable shell
scripts that *constrain* it, and several of them enforce guardrails the agent
itself is subject to: the merge gate that denies `gh pr merge` until an audit
marker exists, the secret-write and env-read blocks, the hook-bypass
(`--no-verify`) block, and the destructive-git blocks on `main`.

Granting unprompted edit access to that directory would let a session weaken
or disable the checks that govern it, without a human seeing the change. The
confirmation prompt is the point, not friction to be removed. Hook edits are
infrequent and deliberate; the prompt is proportionate to what is being
changed. Keep `.claude/hooks/` off the allow-list when adding your own `Edit()`
grants.

See [[Claude Hooks]] for what each script enforces.

## No skill pins a model

No skill sets `model:` in its frontmatter. The field applies only when the user types the skill's command: that whole turn then runs on the pinned model, whatever else it asks for, and re-reads the conversation uncached. When Claude loads the skill itself, the session keeps its model. Agents do pin a model, by the table in [[Workflow Doctrine]].

## The GAIA update check has no opt-out

The statusline's background refresher queries the GitHub releases API for the
latest published GAIA version. It deliberately has no opt-out switch.

It is a version lookup. It reads a public endpoint and compares the result
against the project's installed GAIA version. Update detection is
load-bearing for keeping an installation current, so it stays on.

## The agent-teams flag stays off

GAIA's settings never set `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`, in either
direction. A project is free to carry its own `env` block in
`.claude/settings.json`; this decision concerns only that one variable.

With the flag on, any Agent call that passes `name` (and is not a fork or an
isolated dispatch) launches an agent-team teammate instead of a sub-agent. A
teammate can spawn its own sub-agents, route permission prompts to the user,
message its peers, and self-claim shared tasks. That contradicts the depth-1
star in [[Workflow Doctrine]], where the main thread decides and dispatches,
and sub-agents return JSON artifacts without prompting the user or spawning
further agents. GAIA's multi-agent workflows assume that shape.

No GAIA surface uses a teams-specific API. Every dispatch goes through the
Agent tool, which needs no flag, so leaving it off breaks no GAIA workflow.
Enabling it is a per-developer choice made in user or local settings, with the
tradeoff above. Do not set it to `0` in project settings either: project
settings outrank user settings, so a project-level `0` silently cancels an
opt-in made there.

## Related

- [[Claude Hooks]]
- [[Claude Skills]]
- [[GAIA CLI]]
- [[Workflow Doctrine]]
