---
type: concept
status: active
created: 2026-07-23
updated: 2026-12-23
tags: [concept, worktree, claude, hooks, state]
---

# Worktrees

In GAIA each piece of work normally gets its own git worktree, and several run at once. All of them share one `.git`, one stash stack and the main checkout's `.gaia/local` and `.notebook`. Code that touches any of these has to know which tree an action belongs to and where the main checkout is. This page says how, and how to spell a command that the runtime refuses in a worktree.

## Adding state or a hook correctly (the checklist)

- **You need the main checkout's root.** Call `gaia_resolve_main_root` in `.gaia/scripts/main-root-lib.sh`, or run the file as a script. Never derive it by hand, for example as the parent of `git rev-parse --git-common-dir`: that is wrong in a submodule and with a separate git directory, and nothing reports it. The same file has `gaia_is_linked_worktree`, `gaia_resolve_tree_root` and `gaia_tree_key`, and its header says how each one fails.
- **You need the tree an event belongs to.** Follow `## Which tree am I in?`.
- **You add something to `.gaia/local/`.** Choose its scope from `## The four scopes` and add its row to `.gaia/state-registry.json` in the same change, with the scope, the reason, a `retention` class and, for shared or per-tree state, what keys it. The registry is the only list: never write its entries down anywhere else. `bash .gaia/scripts/state-registry-lint.sh` checks the retention.
- **Your hook writes per-tree state.** Write to `.gaia/local/<name>/<tree key>/`, with the key from `gaia_tree_key`. A bare `.gaia/local/<name>` is the same file for every tree.
<!-- gaia:maintainer-only:start -->

GAIA maintainers: `check-main-root-derivation.bats` fails the build on a main root derived by hand. Nothing in CI checks that a new entry has a registry row.
<!-- gaia:maintainer-only:end -->

## Which tree am I in?

1. Read the working directory from the event: `cwd` in a hook's payload, `workspace.current_dir` in the statusline's. When it is absolute and lies in a checkout, the tree is that checkout's root with symlinks resolved. Nothing else has to confirm it.
2. Otherwise use the hook's own process directory, resolved the same way. Take both roots you compare from the same one of the two.
3. When neither lies in a checkout, the tree is unknown. Never fall back to the main checkout or to some worktree. Fail in the direction your kind of code has below.

`session_id` and `agent_id` never identify a tree: subagents share their parent's `session_id`, and the main thread has no `agent_id`. The event for creating a worktree carries the directory of the tree that asked for it, not of the new one.

When the tree is unknown:

- a guard on paths that destroys nothing **allows** the action
- code that writes or deletes the state of one tree **does nothing**
- a guard on destructive commands **refuses**
- a display such as the statusline **shows** what it has
- state that always belongs to the main checkout, such as the notebook, does not ask which tree it is in

When the main root cannot be resolved, a guard on paths allows, a reader or linker stops quietly with exit 0, and a script that needs the root prints the resolver's reason and stops.

### The signal is measured, not promised

Claude Code documents that the directory follows the session into a worktree, but not that each agent's event carries its own tree's. We measured that. So keep the fallback in step 2.

## The four scopes

A linked worktree's `.gaia/local` is one symlink to the main checkout's, so nothing in it is separate unless its path says so. Every entry has one scope:

- **shared**: lasting data that several trees write and that must exist side by side. It needs a key, a lock or an overwrite that does no harm when repeated. Examples: the usage ledger, the count of open debt issues.
- **per-tree**: lasting data of one tree, under a path that holds the tree key. Example: the worthiness ledger.
- **main-only**: one value that the main checkout owns, or short-lived coordination between trees. Example: the notebook.
- **ephemeral**: scratch that can be made again and is thrown away.

In a linked worktree, `.claude/hooks/block-worktree-path-mismatch.sh` denies an Edit or Write to per-tree state without this tree's key, and to a folder the registry does not know. A new file directly in `.gaia/local/` or in a known folder passes, and so does every write through Bash or from the main checkout: nothing reminds you of the missing row. More about the folder: [[Local Working State]].

## When the runtime refuses a command in a worktree

Claude Code itself, not a GAIA hook, refuses what it cannot verify to stay inside the worktree. The messages vary: "too complex to verify", "names git in a form too complex", "can't be verified to stay inside the worktree". A command without `git` can be refused too, and so can one that only mentions git in its text. Spell it like this:

- one plain command in each call, with no `$(...)`, no variable in a path and no chain
- each value that a command printed typed into the next one
- long text, such as a pull request body, in a file, and the file's path in the command
- steps that need several commands in a script, called by its literal path
- no `git` that gets its arguments through `xargs` or `parallel`

A session that entered with `EnterWorktree` is held to this more strictly than a subagent dispatched into a tree. A refusal in one says nothing about the other. Write a subagent's instructions in the form above, which both accept.

**Write and Edit are refused under the worktree's `.gaia/local` and `.notebook`**, because the links lead into the main checkout. The message says to edit the worktree's copy, but there is none. Write the file in the session's scratchpad and copy it in with one plain `cp`. The refusal does not come from `block-worktree-path-mismatch.sh`, so changing that hook does not help.

### The permission check on the links

Claude Code also asks for permission when a path resolves outside the session's directories, as both links do. So `.gaia/scripts/link-worktree.sh` adds `Edit` and `Read` allow rules for them to the main checkout's `.claude/settings.local.json`, when git ignores that file. They stop the prompts, not the refusal above, and GAIA's hooks still deny the protected paths. Rules you delete come back at the next worktree entry. A worktree outside `.claude/worktrees/` gets no rule for its own spelling of the path. While the autonomy switch is on ([[Autonomy Switch]]), the linker writes nothing there.

## Stashes and formatting

- Every worktree reads and writes the same stash stack, so a bare `git stash pop` can take another tree's work. GAIA's guard allows the write verbs only on entries of the current branch ([[Git Workflow]]).
- Never add `--ignore-path` to the root `format` script: it replaces Prettier's own reading of `.gitignore`, and the script then rewrites files in every worktree under `.claude/worktrees/`.

## Ports per worktree

Each checkout has its own dev, Storybook and Playwright ports. How to read them, start and stop servers and fix a missing port file: `apps/web/.claude/rules/ports.md`. Only `apps/web/` has them; for a backend see [[Claude Integration Conventions#A backend and worktrees]]. Changing the base ports: [[Customizing GAIA#Changing the base ports]].

- The main checkout is slot 0. A linked worktree gets the lowest free slot when it is set up, and its ports are the base ports plus the slot. It keeps the slot until the tree is gone, or moves to the next free one when a live worktree of another project claims it. A tree that is moved or made again gets a new one.
- Linked worktrees of different GAIA projects on one machine do not share a slot, as long as the folder where the projects record their slots can be written (`gaia/ports/` under `$XDG_STATE_HOME`, else `~/.local/state`). Without it two projects can take the same one. All main checkouts use the base ports.
- Every entry into the worktree writes `apps/web/.gaia-ports` again, so do not edit it.
- Playwright uses a running server only when it belongs to the same tree.
- GAIA stops a server by itself only when the server's worktree is gone, or when a Claude session that has ended launched it. The gate's smoke test also stops the server it started and this session's own dev server. Everything else is for the user to decide.

The code: `.gaia/scripts/worktree-ports-lib.sh` and `.gaia/scripts/server-process-lib.sh`.

## Choosing isolation

`.claude/skills/gaia/references/isolation.md` decides between a branch and a worktree and creates it, always with `EnterWorktree`. Cleanup after the merge, also for a tree made with `git worktree add`: `## 8. Cleanup` in `.claude/skills/gaia/references/work-lifecycle.md`.

## Kept worktrees

Cleanup, or a direct run of the removal check, keeps a worktree that still holds work, which may not be merged. Later session starts list it with the reason and the next step, once no live Claude session is in it. Remove a listed tree only when the user names it, and confirm each one when the user says to remove them all: someone may be working there outside Claude. A tree listed because its remote branch is gone was never checked, so run the check and the comparison the list prints first. The header of `.gaia/scripts/kept-worktrees.sh` owns the rest.

## See also

- [[Local Working State]]
- [[Notebook]]
- [[Claude Hooks]]
