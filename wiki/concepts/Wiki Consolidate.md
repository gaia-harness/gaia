---
type: concept
status: active
created: 2026-05-06
updated: 2026-12-03
tags: [concept, claude, workflow, wiki]
---

# Wiki Consolidate

The consolidate stage of `/gaia-wiki` audits the wiki for redundancy and contradiction across pages. It detects supersession candidates, reversed decisions, near-collision slugs, and subject-orphans, then surfaces each finding as a proposal the maintainer can apply, defer, or acknowledge as intentional. The playbook lives at `.claude/skills/gaia/references/wiki/consolidate.md`.

## Role in the wiki system

Two wiki mechanisms with non-overlapping scopes:

| Mechanism                                    | Scope                                                                      |
| -------------------------------------------- | -------------------------------------------------------------------------- |
| [[Wiki Sync\|Sync stage]]                    | Commit-driven: per-commit updates from code to wiki                        |
| Consolidate stage                            | Cross-page: detects redundancy and contradiction across pages              |

Sync writes each page correctly for its commit. Consolidate is the "are the combined writes still coherent?" pass.

## What it detects

1. **Supersession candidates.** See `.claude/skills/gaia/references/wiki/consolidate.md` (2a. Same-subject pages (supersession)).
2. **Reversed decisions.** See `.claude/skills/gaia/references/wiki/consolidate.md` (2b. Reversed decisions).
3. **Near-collision slugs.** See `.claude/skills/gaia/references/wiki/consolidate.md` (2c. Near-collision slugs).
4. **Subject-orphaned pages.** See `.claude/skills/gaia/references/wiki/consolidate.md` (2d. Subject-orphaned pages).

Findings where the user previously selected "Keep both", or "Confirm relevant" on a subject-orphan, are suppressed via `consolidation_ack` frontmatter on the canonical page.

## Execution model

The skill runs in two stages. Detection (page-index walk, frontmatter reads, the four detection passes, report rendering) runs in a Sonnet subagent so the heavy reads stay out of the parent context. The detection subagent writes its findings as JSON to an output file and stops; the parent checks that file before it applies anything. The parent then iterates findings via `AskUserQuestion`, applies the chosen action per finding, advances state, and prints the summary.

The split is forced by `AskUserQuestion`: dispatched subagents cannot surface it to the user, so the apply loop must stay in the parent.

## Apply actions

- **Supersession / reversed:** move what only the older page says into the newer page: what still holds into its own text, and only what no longer holds under `## Historical context (from <older-title>)`. Then move the older page to `wiki/_archived/`, update `wiki/index.md`.
- **Near-collision:** the user picks the page that stays; the other's text goes into it as current text, and the other page is archived.
- **Subject-orphan:** retire to `wiki/_archived/` or set `consolidation_ack: [self]` to suppress future flags.

Consolidate does NOT commit; it leaves its edits uncommitted and the router commits them with every other stage's in the run's one `gaia wiki chain commit`.

## State tracking

The consolidate stage owns `last_consolidated_sha` and `last_consolidated_at` in `wiki/.state.json`. It advances these fields on every completion (including zero-finding and all-skip runs). Each writer preserves the other stage's fields.

## When it runs

Consolidate runs on every `/gaia-wiki` chain whose sync completes normally. A finding answered `Skip` resurfaces on the next run; `Keep both`, and `Confirm relevant` on a subject-orphan, are the only answers that suppress one.

## Pairs with

- [[Wiki Sync]]: owns the parallel sync-state fields.