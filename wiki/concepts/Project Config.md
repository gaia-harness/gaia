---
type: concept
status: active
created: 2026-10-01
updated: 2027-01-03
tags: [concept, claude, config, workflow]
---

# Project Config

`.gaia/project.json` is the committed, team-shared file where a GAIA project records its own preferences. It holds answers a repository owner gives once and every clone then reads, as opposed to a per-machine choice, which lives in gitignored local settings. Which statusline draws the left side is one such choice: it lives in `.gaia/local/settings.json`; see [[Local Working State]].

## Keys

All keys are optional except `version`, which is `1`.

| Key | Values | Meaning |
| --- | --- | --- |
| `sandbox_recommended` | `true` or `false` | The owner's recommendation to run Claude Code's OS sandbox; absent means not recommended. Each machine still resolves it for itself; see [[OS Sandbox]]. |
| `isolation_policy` | `always-worktree`, `prefer-worktree`, `prefer-branch` | How a session isolates work that closes an issue or is ad-hoc committed work (through `## 3. Isolate` in `.claude/skills/gaia/references/work-lifecycle.md`); absent means `always-worktree`. The reading rules live in `.claude/skills/gaia/references/isolation.md`. |
| `fitness_commit_threshold` | a positive whole number | How many of the team's harness commits since the last `/gaia-fitness` run arm the `/gaia-fitness` statusline nudge; absent or invalid means 15. Set it by editing the file; no command writes it. |
| `project_mode` | `solo` or `team` | Whether one person or a team works on the project. Only `merge_approval` uses it. Set it by editing the file; no command writes it. |
| `merge_approval` | `true` or `false` | With `project_mode` `solo`, `true` makes the merge hook ask the person before a merge: **Approval before a merge** in [[PR Merge Workflow#4. Merge]]. With `team`, GitHub holds a merge until a teammate approves it, where a branch rule or a ruleset requires a review; the hook asks the person before a merge that GitHub neither holds for a review nor shows as approved, and before one with `--admin`. Without a mode it does nothing. Set it by editing the file; no command writes it. |
| `copilot_review` | `true` or `false` | `true` makes Claude ask GitHub Copilot for one review of each pull request that takes the audit, before its first audit: `.claude/skills/gaia/references/copilot-review.md`. Absent means `false`. Set it by editing the file; no command writes it. |
| `setup_decisions` | an object of setup feature id to `applied`, `declined` or `not-applicable` | The project-scope decisions made through `/gaia-init`, `/setup-gaia` and `/update-gaia`. See [[Setup Features]]. |

A reader treats an unknown or invalid value as absent, so a typo or a value a newer GAIA wrote never breaks the file. The known values are enforced when the file is written.

## Writers

These CLI commands write the file, each creating it (with `version` set) when it does not exist:

- `gaia init write-project-config`, called by `/gaia-init` to write the not-recommended sandbox default (see [[GAIA Init Workflow]]).
- `gaia setup write-isolation-policy`, called by `/setup-gaia --reconfigure` when a repo admin answers the isolation policy.
- `gaia setup write-sandbox-recommendation`, called by `/setup-gaia --reconfigure` when a repo admin answers the team sandbox recommendation.
- `gaia setup record`, which merges one setup decision into `setup_decisions`.

A writer merges into the raw file, so a key or a `setup_decisions` entry it does not know survives, and writes atomically.

One write is not a CLI command: `/setup-gaia` removes stale `not-applicable` entries from `setup_decisions` with the block in `.claude/skills/gaia/references/setup/setup-decisions.md` (`## Who records project decisions`).

## Readers

The statusline refresher reads `fitness_commit_threshold` each time it recomputes the `/gaia-fitness` nudge. `/setup-gaia` reads the sandbox recommendation to decide whether a machine is asked about the sandbox. The isolation policy is also read at the start of work that cuts a branch or worktree. `gaia setup drift` reads `setup_decisions` to report the undecided setup features, and `/setup-gaia` uses that to route owed phases. The merge hook reads `project_mode` and `merge_approval` from the default branch's copy, and asks before the merge when it cannot read that copy. `.gaia/scripts/copilot-review.sh` reads `copilot_review` from its own checkout.

### Toggles in shipped workflows

A workflow GAIA ships that needs a toggle reads it from this file, and its credentials from secrets, never from repository variables. The file is versioned with the code, so a pull request that changes a toggle is reviewed like any other change and takes effect on its own head, and a fork or a fresh clone reads the same answer the team committed.

## Ownership

The file is adopter-owned. It is absent from `.gaia/manifest.json`, so `/update-gaia`'s merge never overwrites or deletes it, and it is committed so the whole team shares one answer. `/update-gaia`'s setup drift step records decisions into it, and those records ride the update commit. `/setup-gaia` lands its project decisions on the default branch. No GAIA command creates it before something has a value to record.

See [[Update Workflow]] for the merge rules the file sits outside.
