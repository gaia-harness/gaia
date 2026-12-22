---
paths:
  - '.gaia/scripts/**/*.sh'
  - '.claude/hooks/**/*.sh'
  - '.github/workflows/**/*.yml'
  - '.gaia/**/*.ts'
  - '**/*.bats'
---
<!-- gaia-harden: promoted from recurring finding_class holistic/ambient-context-resolution; pruned by /gaia-cleanse on obsolescence/redundancy/supersession/duplication only, never for non-recurrence -->

# Act on What the Input Names, Not on Where the Process Runs

Take the repository, tree, base, head or manifest from the argument, hook payload or event payload that names it, and pass it on explicitly (`git -C "$target"`, `--base`, a `cwd` parameter). The working directory, `HEAD` and the default branch may belong to another tree, and nothing fails when they do. Use them only when the input names nothing, and say so there.

- A hook that checks a command acts on the tree the command targets. Handle both `git -C <path> ...` and `cd <path> && git ...`, and test each.
- A workflow step takes its commit and base from the event payload.
- A bats test pins the tree its script acts on.
- The main checkout's root comes from `gaia_resolve_main_root` in `.gaia/scripts/main-root-lib.sh`, and a pull request's diff base from `.claude/hooks/lib/audit-base-provenance.sh`, never from your own `git` commands.
<!-- gaia:maintainer-only:start -->
- GAIA maintainers: in CLI source, the main root comes from `resolveMainWorktreeRoot` in `.gaia/cli/src/util/main-root.ts`.
<!-- gaia:maintainer-only:end -->
