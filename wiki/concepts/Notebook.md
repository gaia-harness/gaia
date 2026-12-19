---
type: concept
status: active
created: 2026-10-15
updated: 2026-12-03
tags: [concept, notebook, working-state]
---

# Notebook

The notebook is the one place GAIA keeps the working material a human reads: research. This page owns its layout, lifecycle and keep rules; every other page points here instead of restating them.

## What it is

The root `.notebook/` holds research folders. It is gitignored and main-anchored: every tree reads and writes the main checkout's copy. A linked worktree reaches it through one `.notebook` symlink that `link-worktree.sh` creates (see [[Worktrees]]), so nothing written there vanishes with the worktree. It fails closed when the main checkout cannot be resolved, never falling back to a relative path.

`.gaia/local/` keeps GAIA's internal state and its generated reports; see [[Local Working State]].

## Layout

`.notebook/` holds `catalog.json` and `research/<slug>/`. Nothing else lives there.

<!-- gaia:maintainer-only:start -->
The truth sweep's ledger and run folders are research folders too, under `research/truth-ledger/`: the next run reads them, so its status stays `active`.
<!-- gaia:maintainer-only:end -->

## The catalog

One file describes every item. Only the notebook library (`.gaia/scripts/notebook/notebook-lib.sh`) opens it, under its catalog write lock; the row schema and the status enums are stated in that library's header.

A catalog that is present but unreadable makes every writer and reaper refuse and change nothing. Treat the file as do-not-delete: it carries each folder's status and reap record, which no other copy holds.

## Lifecycle

A writer registers a research folder and closes it once its outcome lands in tracked output. A migrated or unregistered folder stays `untagged` and is only reported. The research reaper deletes only a closed, aged (`GAIA_RESEARCH_RETENTION_DAYS`), uncited, unsnoozed folder, and only after a human confirms in that run, with an advisory landed verdict.

Two triggers keep it current. The daily SessionStart state-reaper hook (`.claude/hooks/state-reaper-session-start.sh`) launches `bash .gaia/scripts/notebook/reconcile.sh` detached and best-effort, so the catalog converges with the folders on disk. The closing pass of `/gaia-cleanse` asks the reap question, in interactive runs only; `.claude/skills/gaia/references/cleanse.md` owns that pass. The reaper script's header owns its exit codes; the header of `.gaia/scripts/notebook/notebook-lib-research.sh` owns the keep rules and the landed verdict.

## The one-time move

Research still in its pre-notebook location shows in the state registry's report, which names `bash .gaia/scripts/notebook/move.sh run`. The move relocates by rename, registers each folder in the catalog, deletes nothing, and reports auto-memory files that name the old paths (it repoints them only on a yes). `.gaia/migrations/2.0.0.md` says when an adopter runs it.

## Permissions and guards

The state registry's `rm_whitelist` names no notebook path, so no notebook folder is whitelisted for `rm -rf`. The worktree path-mismatch hook exempts writes under the main checkout's `.notebook/` (see [[Claude Hooks]]). A bats guard holds every script and hook outside the library to never naming the catalog file or a kind folder.

Usage binding for research follows the Write path rule in [[Usage Ledger]].
