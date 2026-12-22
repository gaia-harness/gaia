---
type: concept
status: active
created: 2026-07-01
updated: 2026-12-10
tags: [concept, claude, hooks]
---

# Local Working State

`.gaia/local/` holds machine-local working state for GAIA's subsystems. Research lives in the notebook, not here; see [[Notebook]]. It is gitignored in full, carries no tracked files, and is absent from `.gaia/manifest.json`, so nothing under it is committed or shipped to adopters. Each developer's copy is private to their machine, and subsystems create the subdirectories they need on demand (`mkdir -p`).

Because the folder is invisible to git, residue a subsystem leaves behind never surfaces in a diff and accumulates silently. Pruning is a registry contract: every row declares a `retention` class that the reaper executes, and `.gaia/scripts/state-registry-lint.sh` fails a row without one, so a reader can tell live state from leftovers and nothing grows unowned.

## Layout

`.gaia/state-registry.json` is the entry-by-entry list of `.gaia/local/` and of the notebook: each entry's `root` (`local` or `notebook`, default `local`), path relative to that root, scope (`shared`, `per-tree`, `main-only`, `ephemeral`) and more, plus known residue from removed features. The registry's own description and the header of `.gaia/scripts/state-reaper-lib.sh` own the fields and the retention classes.

A linked worktree's `.gaia/local` is a single symlink to the main checkout's `.gaia/local`, so every registry entry resolves to one copy rather than forking per tree. `.gaia/state-registry.json` declares each entry's scope, and an entry that has to stay private to one tree gets that isolation from a tree key in its own path rather than from a directory of its own; see [[Worktrees]]. The same linking covers a second, disjoint set: the gitignored `.env` / `.env.*` files at the checkout root and in each package directory `.gaia/packages.json` names, default `web` at `apps/web` (every basename matching `.env` or `.env.*`, excluding the committed `.env.example`). Each linked worktree gets `<worktree>/.env` and `<worktree>/<package>/.env` (and any `.env.*`) symlinked to the main checkout's copy, so the worktree's `pnpm dev` and Playwright runs read the same local secrets without a manual copy. These files live at the checkout root and in package directories, not under `.gaia/local/`, so they aren't registry entries.

An `ephemeral` entry is consumed once and then orphaned; its owner is meant to prune it, and on an `age` row the backstop reaper ages out what the owner leaves.

A removed feature has no owner left to prune what it wrote, so retiring one means adding a `residue` row naming its paths, and the residue sweep does the rest. `bash .gaia/scripts/state-registry-lib.sh residue-sweep` lists every present path a residue row names, with the row's reason, and paths no row claims under a separate Unknown heading; `--apply` deletes exactly the residue paths. It never deletes a live or unknown path, never follows a symlink, and never leaves `.gaia/local/`. A row whose state moves once to a new name carries a `successor`, and the sweep keeps its paths until that successor exists. `/update-gaia` offers the sweep after every update; the script's header owns the exit codes and output format.

## Captures

`.gaia/local/captures/<session id>.jsonl` holds each session's prompts, menu answers and cross-session messages, written by `prompt-capture.sh` ([[Claude Hooks]]). It may hold anything the user pasted, so it stays on this machine; its registry row sets how long it is kept. A `captures.list` in a run folder names the sessions linked there, one id per line; the `prompt-capture.sh` header owns which folder. A tree whose checkout lacks the hook records nothing: a registered command run there does not find the script and exits 127, a non-blocking status ([[Claude Hooks]], "Why `.claude/rules/shell-cwd.md` bans `cd`").

## The blend record

`.gaia/local/fitness/blend-record.json` lists the harness files an `/update-gaia` run blended, each with the update's version. `.gaia/scripts/fitness-blend-record.sh` writes it at the update's record step, and the statusline refresher reads it to arm the `/gaia-fitness` nudge once the main checkout reaches the version. It is a shared, `keep` entry in `.gaia/state-registry.json`, so the reaper never ages it out: an entry stays until a `/gaia-fitness` run answers it, and the writer drops answered entries on its next run.

## Pruning

Two triggers apply the registry's retention classes. The classes decide whether an entry's branch is gone, its tree is gone, it has aged out, another owner prunes it, or it is kept; the header of `.gaia/scripts/state-reaper-lib.sh` owns their semantics, and each row's own `retention` holds its window.

- **Post-merge cleanup.** `.gaia/scripts/state-cleanup.sh --branch <name>` runs from the cleanup step of the work lifecycle (`work-lifecycle.md`, `## 8. Cleanup`) after the branch delete. It removes the merged branch's own run and PR-cache state, refuses while the branch or a worktree holding it still exists, and leaves `protected/` to the backstop.
- **Backstop reaper.** `.claude/hooks/state-reaper-session-start.sh` launches `.gaia/scripts/state-reaper.sh` detached on session start, at most once a day, from any tree. The reaper resolves the main checkout from its own location and walks that checkout's `.gaia/local`, applying every row's class.

The safety rules hold for both. Liveness comes from local state only (git refs and the worktree list), never a network call. Branch state is spent only once its branch and worktree are gone; the backstop reaper also waits until it has been untouched for the row's grace. A liveness source the run cannot read disables what depends on it. `keep`, `owned` and unregistered entries are never touched. Nothing outside `.gaia/local` is reached and no symlink is followed, except the stash stack below. Every reaper exits 0, so it can never block a session.

Both triggers also drop stash entries. The stack is shared by every worktree, so a merged branch's entry would otherwise sit where a later session can take it for its own. Post-merge cleanup drops the merged branch's entries at once; the backstop drops an entry whose branch has no local ref and no worktree once it is past the grace `.gaia/scripts/stash-reap-lib.sh` sets. Both keep an entry whose parent commit is reachable from a live non-default branch but not from the default branch (a renamed branch, for its entries stashed after its first commit). Post-merge cleanup prints each dropped hash; the backstop writes it to `last-run.json` and appends it to a bounded `stash-dropped.log` beside it, which survives later runs. `.gaia/scripts/stash-reap-lib.sh` owns which entries are spent.

## The protected folder

State that only GAIA's own hooks, scripts and audit driver, or a human, may write lives in `.gaia/local/protected/`, and placing a file there protects it from Claude's tools by every spelling the guard covers. `.gaia/state-registry.json` lists the occupants, and a new one still needs its own row there to carry a scope.

`block-audit-loop-write.sh` guards the folder as a whole by prefix, so a file added later is protected by where it sits, with no edit to the guard. The hook's header owns the covered and not-covered spellings. `mkdir` stays allowed, so creating the folder or a directory inside it is not a write. Hooks write it, the hook-launched reaper prunes spent entries, and a human edits it from a terminal outside Claude Code. Claude never writes or deletes there, and the same guard denies it executing the reaper.

## Machine-local settings

`.gaia/local/protected/checkpoint-override.json` is a machine-local override of the context checkpoint line, hand-edited by a human. It is not a `.gaia/project.json` key because teammates can run different models with different context windows, so the line is a per-machine choice (see [[Project Config]]). A value outside the accepted range is clamped and an invalid one reads as the shipped default, each with a warning at session start and on the statusline; `0` turns the checkpoint off. The file's fields, the range and the default live in `.gaia/scripts/context-checkpoint-lib.sh`.

The context readings under `cache/shared/context/` are guarded cache outside the protected folder: the statusline writes one per session, plus an effort reading per session that `usage.sh record` reads for the ledger's close rows, and the backstop reaper sweeps them by age; the context checkpoint reads them, so a session that could forge one would silence its own checkpoint. The same guard denies Claude tool writes to that directory. It is a text guard over commands that name those paths; a separate arm denies running the statusline or `gaia_context_write` from Bash or Monitor, and the hook's header lists the spellings it does not cover.

`.gaia/local/settings.json` is the other machine-local settings file, and the writable one: GAIA's per-machine opt-ins, `{"version":1,"statusline":{"left":"gaia"|"user"}}`. `/setup-gaia` writes it and the statusline reads it (see [[Claude Integration]]); no guard covers it, since nothing in it widens a bound.

## The session-start janitor

`.claude/hooks/local-janitor.sh` runs from the SessionStart hook (`wiki-session-start.sh`) on `startup` and `resume`. It is the side-effect form of a SessionStart hook: it acts on disk and injects nothing into context. It is runnable directly for testing as well (`bash .claude/hooks/local-janitor.sh`).

It runs the wiki-landing local catch-up, the backstop for a `/gaia-wiki` run whose own cleanup never ran. The wiki landing CLI (`gaia wiki chain finish`) lands on a throwaway `wiki/<YYYY-MM-DD-HHMM>` branch and enables auto-merge with `gh pr merge --auto`, which returns before the merge lands. `/gaia-wiki` then waits for the merge and cleans up through the shared work lifecycle; a session that ends first, or a wait that stops short of `MERGED`, leaves the local branch present, HEAD still on it, and the local base branch behind. This catch-up covers both once the user is back on the base branch, which `/gaia-wiki` tells them to do when it leaves a queued PR behind: the reap skips the current branch and the fast-forward needs HEAD on base. It runs in four steps. First an existence gate: the fetch and the reap run only when a local wiki landing branch (`wiki/<YYYY-MM-DD-HHMM>`) is present (the fast-forward also runs for an owed catch-up), so an ordinary session pays nothing. Then a bounded, rate-limited `git fetch --prune` of `origin`, capped by `GAIA_WIKI_FETCH_TIMEOUT_SECONDS` (default 5 seconds, floor 1, ceiling 30; `0` disables the fetch outright) and rate-limited by `GAIA_WIKI_FETCH_MINIMUM_INTERVAL_MINUTES` (default 60, floor 5; `0` removes the rate limit rather than disabling anything). Refs and the object store are shared across every linked worktree, so this fetch's effect is repo-global: a worktree-invoked run updates tracking refs every tree observes. Then a guarded reap of each wiki landing branch whose upstream now reads `[gone]`. `[gone]` is not proof of a merge, only that the remote head ref is absent, and a PR closed without merging and then branch-deleted reads identically; so the reap refuses any branch carrying work no remote-tracking ref has, tested by patch id with `git cherry` (the only test that can tell a squash-merged branch from an abandoned one, since a squash leaves the tip unreachable by ancestry either way), and hard-deletes the rest with `git branch -D`. Finally a `--ff-only` fast-forward of the base branch to `origin/<base>`, so the landing's own commit is actually present locally. That step makes no network call of its own and is gated on HEAD being on base, a clean working tree, base having an upstream, and the fetch not having been left in an unknown state; its safety comes from `--ff-only` against base's own upstream, which can only advance base to a commit the remote already has, and it is a checkout-aware merge rather than a bare ref write. A session that cannot complete the fast-forward records the owed catch-up in `.gaia/local/cache/shared/wiki-base-catchup.state`, at most one file however many landings occur, and a later qualifying session retries with no new landing required. A fast-forward that a gate declines is a silent skip leaving base byte-identical; one that is attempted and fails writes a single line to `.gaia/local/cache/shared/wiki-base-catchup.report`, which `wiki-session-start.sh` prints on SessionStart stdout once the janitor returns. This catch-up is git-scoped, independent of `.gaia/local/`, so a fresh clone can carry an orphaned branch before that directory exists.

The hook is fail-safe throughout. Every gate is cheap and local, `--ff-only` against base's own upstream can only advance base to a commit the remote already has, a failing gate is a silent skip leaving the index and working tree untouched, and an attempt that was made and failed is reported rather than swallowed. It always exits 0, so it can never block a session from starting.

## Deciding by hand

The cleanup verb and the backstop reaper prune spent state, so routine reaping is not a human task. When deciding by hand, three things are load-bearing: the worthiness ledger (`worthiness-ledger/<tree_key>/...`), which is kept while its tree is listed and pruned once git no longer lists it; the telemetry ledgers; and the identity files (`.install-id`, `setup-state.json`, which also holds the machine's setup decisions, so deleting it re-opens them on the next `/setup-gaia`). `.gaia/local/protected/` is a further exception: Claude never deletes anything in it; the hook-launched reaper prunes spent entries there, and a human removes anything else from a terminal outside Claude Code.

Research lives in the notebook, and a write there binds the session's spend to it (see [[Usage Ledger]]). The notebook's catalog is a do-not-delete file (see [[Notebook]]). The old `.gaia/local/research` folder is report-only residue: the residue sweep lists it and `--apply` never deletes anything under it. The state registry stays the source of truth for how each path is classified.

See [[Claude Hooks]] for the hook surface and [[Audit Driver#The verdict]] for the verdict record in the protected folder.
